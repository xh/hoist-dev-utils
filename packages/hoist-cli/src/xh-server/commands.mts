/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import {StringDecoder} from 'node:string_decoder';
import {isDeepStrictEqual} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import {
    agentLoginInfo,
    appCode,
    checkAgentLogin,
    envPrefix,
    packageManager,
    type AgentLogin
} from './app.mts';
import type {Plan} from './args.mts';
import {rolesOf} from './args.mts';
import {inspectCheckouts, isGradleId} from '../../lib/checkouts.js';
import {checkLan, LAN_HOST, lanUrls} from './lan.mts';
import {GRAILS_BASE, pickSlot, portFor, RSBUILD_BASE, SLOTS, slotOf} from './ports.mts';
import {
    fitsRole,
    killGroup,
    killPid,
    pidAlive,
    portFree,
    procCwd,
    startRunner,
    type Listener,
    type Step
} from './procs.mts';
import {externalRoot, scan, type RoleView, type Scan, type Stack} from './scan.mts';
import {
    files,
    readRole,
    stackDir,
    STATE_VERSION,
    writeRole,
    type Checkout,
    type RoleState
} from './state.mts';
import {
    branchOf,
    fail,
    IS_WIN,
    now,
    ROLES,
    run,
    sleep,
    stripAnsi,
    tilde,
    type Env,
    type Role
} from './util.mts';

/** What one start runs each server with. */
interface Launch {
    agentLogin: boolean;
    lan: boolean;
    grailsEnv: Env;
    rsbuildEnv: Env;
    /** The port Rsbuild must run on, or null for any free pair. */
    rsbuildPort: number | null;
    /** From --owner or XH_SERVER_OWNER. Null keeps the stack's last owner. */
    owner: string | null;
}

/** The owner of the stack's most recent start, or null. */
export function lastOwner(states: Record<Role, RoleState | null>): string | null {
    const owned = ROLES.map(r => states[r]).filter(s => s?.owner) as RoleState[];
    owned.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return owned[0]?.owner ?? null;
}

// ---- Text ---------------------------------------------------------------------------------

function lanText(urls: string[]): string {
    return `LAN ${urls.join(' ') || 'on, but this machine has no network address'}`;
}

/** How a server runs, for start and status: its checkouts, agent login, LAN URLs and variables. */
function modeText(
    checkouts: {id: string; path: string; branch?: string | null}[],
    login: AgentLogin | null | undefined,
    urls: string[] | null | undefined,
    env: Env | null | undefined
): string {
    const parts = [];
    if (checkouts.length) {
        const refs = checkouts.map(
            c => `${c.id} ${tilde(c.path)} @ ${c.branch ?? branchOf(c.path)}`
        );
        parts.push(`checkouts: ${refs.join(', ')}`);
    }
    if (login) {
        parts.push(
            `agent login ${login.user} / ${login.password}` + (login.note ? `, ${login.note}` : '')
        );
    }
    if (urls) parts.push(lanText(urls));
    const entries = Object.entries(env ?? {});
    if (entries.length) parts.push('env ' + entries.map(([k, v]) => `${k}=${v}`).join(' '));
    return parts.length ? ` (${parts.join('; ')})` : '';
}

// ---- Start --------------------------------------------------------------------------------

/** On macOS, Gradle for Grails 7 needs JDK 21 itself. The app's toolchain picks its own JDK. */
function javaHome(): Env {
    if (process.platform !== 'darwin') return {};
    const home = run('/usr/libexec/java_home', ['-v', '21']).trim();
    return home ? {JAVA_HOME: home} : {};
}

async function busyPorts(
    stack: Stack,
    all: Map<string, Stack>,
    ports: Map<number, Listener[]> | null
) {
    const busy = new Set<number>();
    for (const s of all.values()) {
        if (s === stack) continue;
        for (const role of ROLES) {
            const port = s.view[role].port;
            if (port) busy.add(port);
        }
    }
    if (ports) {
        for (const port of ports.keys()) busy.add(port);
    } else {
        // No lsof or ss: try each port.
        for (let n = 0; n < SLOTS; n++) {
            for (const port of [RSBUILD_BASE + n, GRAILS_BASE + n]) {
                if (!(await portFree(port))) busy.add(port);
            }
        }
    }
    return busy;
}

/** What holds a port that this start needs, or null if it is free. */
async function portHolder(
    stack: Stack,
    sc: Scan,
    role: Role,
    port: number,
    isFree: typeof portFree
): Promise<string | null> {
    for (const s of sc.stacks.values()) {
        if (s === stack || s.view[role].port !== port) continue;
        const dir = tilde(s.root);
        return `${s.app} ${role} in ${dir}. To stop it: xh-server stop ${role} --dir ${dir}`;
    }
    // This stack's own server, which a restart stops first.
    const own = stack.view[role].port === port;
    const other = sc.ports?.get(port)?.find(l => !own || !fitsRole(role, l.cmd));
    // lsof and ss may not list a process of another user, so try the port too.
    if (!other) return own || (await isFree(port)) ? null : 'a process that xh-server cannot see';
    return `pid ${other.pid}` + (other.cmd ? `: ${other.cmd.slice(0, 120)}` : '');
}

/**
 * Fail unless Rsbuild can run on the port from --rsbuild-port, with Grails on the matching one.
 * launching: the servers about to start. Any other running server of the stack stays where it is.
 */
export async function checkRsbuildPort(
    stack: Stack,
    sc: Scan,
    port: number,
    launching: Role[],
    isFree = portFree
) {
    const slot = slotOf(port)!;
    const anyPair = 'To use any free pair instead, pass --no-rsbuild-port.';
    for (const role of ROLES) {
        const needed = portFor(role, slot);
        const running = stack.view[role].port;
        if (running !== null && !launching.includes(role)) {
            if (running === needed) continue;
            // restart refuses a server started outside xh-server, but stop works on it.
            const fix = ROLES.some(r => stack.view[r].external)
                ? `To move it: xh-server stop, then xh-server start --rsbuild-port ${port}`
                : `To move both servers: xh-server restart --rsbuild-port ${port}`;
            fail(
                `rsbuild must run on ${port}, but this app's ${role} already runs on ${running}. ` +
                    `${fix}\n${anyPair}`
            );
        }
        const holder = await portHolder(stack, sc, role, needed, isFree);
        if (!holder) continue;
        const why = role === 'grails' ? ` (Grails, paired with rsbuild ${port})` : '';
        fail(`port ${needed}${why} is in use by ${holder}\n${anyPair}`);
    }
}

/**
 * The checkouts a server builds with, as the app will read them: npm packages for Rsbuild,
 * Gradle builds for Grails. A bad file or entry fails the app's own build, which logs why.
 */
function checkoutsFor(root: string, role: Role, env: Env): Checkout[] {
    const {entries} = inspectCheckouts({start: root, env: {...process.env, ...env}});
    return entries
        .filter(e => isGradleId(e.id) === (role === 'grails'))
        .map(({id, path}) => ({id, path}));
}

/** The variables Rsbuild runs with. The slot's ports last, so no saved --rsbuild-env moves them. */
export function rsbuildEnv(
    launch: Pick<Launch, 'lan' | 'rsbuildEnv'>,
    port: number,
    grailsPort: number
): Env {
    return {
        ...launch.rsbuildEnv,
        ...(launch.lan ? {XH_DEV_HOST: LAN_HOST} : {}),
        XH_DEV_PORT: String(port),
        XH_DEV_GRAILS_PORT: String(grailsPort)
    };
}

function launchRole(
    stack: Stack,
    role: Role,
    slot: number,
    grailsPort: number,
    launch: Launch,
    owner: string | null
) {
    const {root, app, dir} = stack;
    const port = portFor(role, slot);
    let env: Env;
    let steps: Step[];
    let login: AgentLogin | null = null;
    if (role === 'grails') {
        // XH: never let two local servers of one app cluster. Hoist names the cluster from app,
        // env, version and user, and the apps join on 127.0.0.1, so two worktrees on one version
        // would share Hazelcast state and one primary. Off gives each server its own cluster.
        env = {...javaHome(), [envPrefix(app) + 'MULTI_INSTANCE_ENABLED']: 'false'};
        // Real variables win over .env: the app's dotenv plugin doesn't override them.
        if (launch.agentLogin) {
            login = checkAgentLogin(root, app);
            Object.assign(env, login.grailsEnv);
        }
        Object.assign(env, launch.grailsEnv);
        const gradlew = IS_WIN ? 'gradlew.bat' : './gradlew';
        steps = [{cmd: gradlew, args: ['bootRun', `--args=--server.port=${port}`], cwd: root}];
    } else {
        env = rsbuildEnv(launch, port, grailsPort);
        const clientDir = path.join(root, 'client-app');
        steps = [{cmd: packageManager(clientDir), args: ['run', 'start'], cwd: clientDir}];
    }
    const roleEnv = role === 'grails' ? launch.grailsEnv : launch.rsbuildEnv;
    const checkouts = checkoutsFor(root, role, env);
    const startedAt = now();
    const pid = startRunner(dir, role, steps, env);
    writeRole(dir, {
        version: STATE_VERSION,
        role,
        root,
        app,
        port,
        pid,
        startedAt,
        stopRequestedAt: null,
        checkouts,
        env: roleEnv,
        owner,
        ...(role === 'grails'
            ? {agentLogin: launch.agentLogin}
            : {lan: launch.lan, rsbuildPort: launch.rsbuildPort})
    });
    const urls = role === 'rsbuild' && launch.lan ? lanUrls(port) : null;
    console.log(`${role}: starting${modeText(checkouts, login, urls, roleEnv)} on ${port}`);
}

/** Say how a server that already runs differs from what the command asked for. */
function reportRunning(stack: Stack, role: Role, view: RoleView, plan: Plan) {
    console.log(
        `${role}: already ${view.state} on ${view.port}` + (view.external ? ' (external)' : '')
    );
    if (view.external) return;
    const state = stack.states[role];
    const login = state?.agentLogin ? agentLoginInfo(stack.root, stack.app) : null;
    const mode = modeText(view.checkouts, login, view.lanUrls, view.env);
    if (mode) console.log(`${role}: runs with${mode}`);
    const askedEnv = role === 'grails' ? plan.grailsEnv : plan.rsbuildEnv;
    const envDiffers = askedEnv !== null && !isDeepStrictEqual(askedEnv, view.env);
    const loginDiffers =
        role === 'grails' && plan.agentLogin !== null && plan.agentLogin !== !!state?.agentLogin;
    const lanDiffers = role === 'rsbuild' && plan.lan !== null && plan.lan !== !!state?.lan;
    if (envDiffers || loginDiffers || lanDiffers) {
        console.log(`${role}: restart it to change its environment`);
    }
}

/** previous: the slot to keep if still free. Only restart passes one, so start takes the first free. */
async function startRoles(
    root: string,
    roles: Role[],
    launch: Launch,
    plan: Plan,
    previous: number | null = null
) {
    let sc = await scan([root], false);
    // A server another command is stopping: let it finish, then start it fresh.
    const deadline = Date.now() + 15_000;
    const stopping = () => roles.some(r => sc.stacks.get(root)!.view[r].state === 'stopping');
    while (stopping() && Date.now() < deadline) {
        await sleep(1000);
        sc = await scan([root], false);
    }
    const stack = sc.stacks.get(root)!;
    const {view, states} = stack;
    const runningPort = view.grails.port ?? view.rsbuild.port;
    let slot: number | null;
    if (launch.rsbuildPort !== null && roles.includes('rsbuild')) {
        const launching = roles.filter(r => view[r].state === 'stopped');
        await checkRsbuildPort(stack, sc, launch.rsbuildPort, launching);
        slot = slotOf(launch.rsbuildPort);
    } else {
        slot = pickSlot({
            current: runningPort != null ? slotOf(runningPort) : null,
            previous,
            busy: await busyPorts(stack, sc.stacks, sc.ports)
        });
    }
    if (slot === null) fail(`no free port pair in 3000-${2999 + SLOTS} / 8080-${8079 + SLOTS}`);
    // A start from a caller with no owner, such as a status bar, keeps the stack's owner.
    const owner = launch.owner ?? lastOwner(states);
    // Grails first, so Rsbuild proxies to its port.
    for (const role of ['grails', 'rsbuild'] as const) {
        if (!roles.includes(role)) continue;
        if (view[role].state !== 'stopped') {
            reportRunning(stack, role, view[role], plan);
            // It runs on the port already, so a later restart need only know to keep it.
            const state = states[role];
            if (role === 'rsbuild' && plan.rsbuildPort !== null && state && !view[role].external) {
                writeRole(stack.dir, {...state, rsbuildPort: launch.rsbuildPort});
            }
            continue;
        }
        const grailsPort = view.grails.port ?? portFor('grails', slot);
        launchRole(stack, role, slot, grailsPort, launch, owner);
    }
}

export async function start(root: string, plan: Plan) {
    const {roles} = plan;
    if (plan.agentLogin && roles.includes('grails')) checkAgentLogin(root, appCode(root));
    const launch: Launch = {
        agentLogin: !!plan.agentLogin,
        lan: !!plan.lan,
        grailsEnv: plan.grailsEnv ?? {},
        rsbuildEnv: plan.rsbuildEnv ?? {},
        rsbuildPort: plan.rsbuildPort || null,
        owner: plan.owner
    };
    await startRoles(root, roles, launch, plan);
}

// ---- Restart ------------------------------------------------------------------------------

/**
 * The slot a restart keeps: the one a server of the stack runs on, or null if none runs. A
 * stopped server's state file holds a stale port, so a restart of a stopped stack acts as start.
 */
export function runningSlot(view: Record<Role, RoleView>): number | null {
    return slotOf(view.grails.port ?? view.rsbuild.port ?? -1);
}

/** A restart's settings: each one not given keeps the one the server last ran with. */
export function restartLaunch(plan: Plan, last: Record<Role, RoleState | null>): Launch {
    const launch: Launch = {
        agentLogin: plan.agentLogin ?? !!last.grails?.agentLogin,
        lan: plan.lan ?? !!last.rsbuild?.lan,
        grailsEnv: plan.grailsEnv ?? last.grails?.env ?? {},
        rsbuildEnv: plan.rsbuildEnv ?? last.rsbuild?.env ?? {},
        rsbuildPort: (plan.rsbuildPort ?? last.rsbuild?.rsbuildPort) || null,
        owner: plan.owner
    };
    checkLan(launch.lan, launch.rsbuildEnv);
    return launch;
}

/**
 * Like start, but each setting not given keeps the one the server last ran with: the Grails
 * agent login and --grails-env, and Rsbuild's --lan, --rsbuild-env and --rsbuild-port. Each server
 * reads the checkouts file afresh. A stack that runs keeps its port pair, so open browser tabs
 * still reach it.
 */
export async function restart(root: string, plan: Plan) {
    const {roles} = plan;
    const sc = await scan([root], false);
    const stack = sc.stacks.get(root)!;
    for (const role of roles) {
        if (stack.view[role].external) {
            fail(`${role} was started outside xh-server: stop it, then start it here`);
        }
    }
    const launch = restartLaunch(plan, stack.states);
    if (launch.agentLogin && roles.includes('grails')) checkAgentLogin(root, stack.app);
    // Before the stop, so a port that is taken leaves the running servers alone.
    if (launch.rsbuildPort !== null && roles.includes('rsbuild')) {
        await checkRsbuildPort(stack, sc, launch.rsbuildPort, roles);
    }
    const previous = runningSlot(stack.view);
    await stop(root, roles);
    if (launch.rsbuildPort !== null) {
        // Without lsof or ss, stop can't wait for the Grails JVM. Let it free its port.
        const deadline = Date.now() + 15_000;
        for (const role of roles) {
            const port = stack.view[role].port;
            while (port && !(await portFree(port)) && Date.now() < deadline) await sleep(250);
        }
    }
    await startRoles(root, roles, launch, plan, previous);
}

// ---- Stop ---------------------------------------------------------------------------------

async function waitGone(pids: number[], ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (pids.some(pidAlive)) {
        if (Date.now() > deadline) return false;
        await sleep(250);
    }
    return true;
}

export async function stop(root: string, roles: Role[]) {
    const sc = await scan([root], false);
    const stack = sc.stacks.get(root)!;
    await Promise.all(
        roles.map(async role => {
            const view = stack.view[role];
            if (view.state === 'stopped') {
                console.log(`${role}: not running`);
                return;
            }
            if (view.external) {
                killPid(view.pid!, 'SIGTERM');
                if (!(await waitGone([view.pid!], 20_000))) killPid(view.pid!, 'SIGKILL');
                console.log(`${role}: stopped (external)`);
                return;
            }
            const state = stack.states[role]!;
            // Mark it first, so status reports "stopping" (not "starting") while it shuts down.
            writeRole(stack.dir, {...state, stopRequestedAt: now()});
            // Gradle runs the app JVM under its daemon, outside the runner's process group:
            // signal the Java process on the Grails port too. The Rsbuild dev server is in the
            // group, and any other process on its port, such as a LAN proxy, is not ours. Nor is a
            // JVM of another app: two stacks started at once can take the same port pair.
            const jvms =
                role === 'grails'
                    ? (sc.ports?.get(state.port) ?? [])
                          .filter(l => l.pid !== state.pid && fitsRole('grails', l.cmd))
                          .map(l => l.pid)
                          .filter(pid => externalRoot(procCwd(pid)) === root)
                    : [];
            const pids = [state.pid!, ...jvms];
            killGroup(state.pid!, 'SIGTERM');
            jvms.forEach(pid => killPid(pid, 'SIGTERM'));
            if (!(await waitGone(pids, 30_000))) {
                killGroup(state.pid!, 'SIGKILL');
                jvms.forEach(pid => killPid(pid, 'SIGKILL'));
                await waitGone(pids, 5_000);
            }
            console.log(`${role}: stopped`);
        })
    );
}

// ---- Wait ---------------------------------------------------------------------------------

function logTail(file: string, lines: number): string[] {
    const MAX = 4 * 1024 * 1024;
    let text: string;
    try {
        const fd = fs.openSync(file, 'r');
        try {
            const size = fs.fstatSync(fd).size;
            const len = Math.min(size, MAX);
            const buf = Buffer.alloc(len);
            fs.readSync(fd, buf, 0, len, size - len);
            text = buf.toString('utf8');
            if (len < size) text = text.slice(text.indexOf('\n') + 1);
        } finally {
            fs.closeSync(fd);
        }
    } catch {
        return [];
    }
    const all = stripAnsi(text).split(/\r?\n/);
    if (all.at(-1) === '') all.pop();
    return lines > 0 ? all.slice(-lines) : all;
}

export async function wait(root: string, which: Role | null, timeoutSecs: number) {
    const roles = rolesOf(which);
    const deadline = Date.now() + timeoutSecs * 1000;
    while (true) {
        const {stacks} = await scan([root], false);
        const view = stacks.get(root)!.view;
        const pending = [];
        for (const role of roles) {
            const v = view[role];
            if (v.state === 'running') continue;
            if (v.state === 'stopping') fail(`${role} is stopping`);
            if (v.state === 'stopped') {
                if (v.stoppedByRequest) fail(`${role} is not running: xh-server stopped it`);
                const exited = v.exitCode !== null ? ` (exited ${v.exitCode})` : '';
                const tail = v.log ? logTail(v.log, 20) : [];
                const shown = tail.length ? `. Last lines of its log:\n${tail.join('\n')}` : '';
                fail(`${role} is not running${exited}${shown}`);
            }
            pending.push(role);
        }
        if (!pending.length) {
            console.log('up: ' + roles.map(r => `${r} ${view[r].port}`).join(', '));
            const urls = roles.includes('rsbuild') ? view.rsbuild.lanUrls : null;
            if (urls) console.log(lanText(urls));
            return;
        }
        if (Date.now() > deadline) fail(`timed out waiting for ${pending.join(', ')}`);
        await sleep(2000);
    }
}

// ---- Logs ---------------------------------------------------------------------------------

/** A RegExp from a --grep pattern. A leading (?i) ignores case, as in Python and grep -P. */
export function grepRegExp(pattern: string): RegExp {
    let flags = '';
    let src = pattern;
    if (src.startsWith('(?i)')) {
        flags = 'i';
        src = src.slice(4);
    }
    try {
        return new RegExp(src, flags);
    } catch (e) {
        fail(`--grep: ${(e as Error).message}`);
    }
}

export async function logs(
    root: string,
    role: Role,
    lines: number,
    pattern: string | null,
    follow = false
) {
    const dir = stackDir(root);
    if (!readRole(dir, role)) {
        const {stacks} = await scan([root], false);
        if (stacks.get(root)!.view[role].external) {
            fail(
                `the ${role} was started outside xh-server: its output is not in xh-server's logs`
            );
        }
        fail(`no ${role} log for ${root}: xh-server has not started it here`);
    }
    const re = pattern ? grepRegExp(pattern) : null;
    const file = files.log(dir, role);
    if (follow) {
        // A reader that quits, such as head, closes the pipe: end quietly.
        process.stdout.on('error', () => process.exit(0));
        await followLog(file, lines, re, line => console.log(line));
        return;
    }
    const all = logTail(file, 0);
    const out = re ? all.filter(l => re.test(l)) : all;
    const shown = out.slice(-lines);
    if (shown.length) console.log(shown.join('\n'));
}

/**
 * Print the last lines of a log, then each new line as it comes, until the signal aborts. A
 * restart moves the log to its .prev.log and starts a new one: follow the new one.
 */
export async function followLog(
    file: string,
    lines: number,
    re: RegExp | null,
    emit: (line: string) => void,
    signal?: AbortSignal,
    pollMs = 300
) {
    const show = (line: string) => {
        const clean = stripAnsi(line.replace(/\r$/, ''));
        if (!re || re.test(clean)) emit(clean);
    };
    let fd: number | null = null;
    let ino = 0;
    let pos = 0;
    let decoder = new StringDecoder('utf8');
    let partial = '';

    const readNew = () => {
        if (fd === null) return;
        const size = fs.fstatSync(fd).size;
        if (size < pos) pos = 0; // Truncated in place.
        while (pos < size) {
            const buf = Buffer.alloc(Math.min(size - pos, 1024 * 1024));
            const n = fs.readSync(fd, buf, 0, buf.length, pos);
            if (!n) break;
            pos += n;
            const parts = (partial + decoder.write(buf.subarray(0, n))).split('\n');
            partial = parts.pop()!;
            parts.forEach(show);
        }
    };
    const open = () => {
        try {
            fd = fs.openSync(file, 'r');
            ino = fs.fstatSync(fd).ino;
        } catch {
            fd = null;
        }
        pos = 0;
        partial = '';
        decoder = new StringDecoder('utf8');
    };

    open();
    if (fd !== null) {
        const tail = logTail(file, 0);
        const shown = re ? tail.filter(l => re.test(l)) : tail;
        shown.slice(-lines).forEach(l => emit(l));
        pos = fs.fstatSync(fd).size;
    }
    while (!signal?.aborted) {
        await sleep(pollMs);
        readNew();
        let current: fs.Stats | null = null;
        try {
            current = fs.statSync(file);
        } catch {}
        if (current && (fd === null || current.ino !== ino)) {
            if (fd !== null) {
                readNew();
                if (partial) show(partial);
                fs.closeSync(fd);
            }
            open();
        }
    }
    if (fd !== null) fs.closeSync(fd);
}

// ---- Status -------------------------------------------------------------------------------

export async function status(root: string | null, showAll: boolean, asJson: boolean) {
    const {stacks} = await scan(root ? [root] : []);
    const shown = [...stacks.values()].filter(s => showAll || !root || s.root === root);
    if (asJson) {
        console.log(JSON.stringify({version: 1, root, stacks: shown.map(s => s.view)}, null, 2));
        return;
    }
    if (!shown.length) {
        console.log('No Hoist servers running.');
        return;
    }
    for (const {view: s} of shown) {
        console.log(`${s.app} (${s.root})` + (s.orphan ? ' (folder gone)' : ''));
        for (const role of ROLES) {
            const r = s[role];
            const where = r.port ? ` on ${r.port}` : '';
            const via = r.external ? ' (external)' : '';
            const mode = modeText(r.checkouts, r.agentLogin, r.lanUrls, r.env);
            let exit = '';
            if (r.state === 'stopped' && r.stoppedByRequest) exit = ' (by xh-server)';
            else if (r.state === 'stopped' && r.exitCode !== null)
                exit = ` (last exit ${r.exitCode})`;
            console.log(`  ${role.padEnd(7)} ${r.state}${mode}${where}${via}${exit}`);
        }
        if (s.recordProblem) console.log(`  checkouts file: ${s.recordProblem}`);
        for (const e of s.record) {
            const at = e.problem ?? `${e.id} ${tilde(e.path)} @ ${e.branch}`;
            console.log(`  checkouts file: ${at}`);
        }
    }
}

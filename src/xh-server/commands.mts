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
    readAppConfig,
    type AgentLogin
} from './app.mts';
import type {Plan, Which} from './args.mts';
import {rolesOf} from './args.mts';
import {
    checkInline,
    LIB_ENV,
    LIBS,
    PACKAGES_VAR,
    packageManager,
    resolvePackages
} from './checkouts.mts';
import {CLIENT_BASE, pickSlot, portFor, SERVER_BASE, SLOTS, slotOf} from './ports.mts';
import {
    fitsRole,
    killGroup,
    killPid,
    pidAlive,
    portFree,
    startRunner,
    type Listener,
    type Step
} from './procs.mts';
import {scan, type RoleView, type Stack} from './scan.mts';
import {files, readRole, stackDir, STATE_VERSION, writeRole, type RoleState} from './state.mts';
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
    hoist: Partial<Record<Role, string | null>>;
    agentLogin: boolean;
    serverEnv: Env;
    clientEnv: Env;
    packages: Record<string, string>;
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

function envText(env: Env | null | undefined): string {
    const entries = Object.entries(env ?? {});
    return entries.length ? 'env ' + entries.map(([k, v]) => `${k}=${v}`).join(' ') : '';
}

function serverModeText(login: AgentLogin | null | undefined, env: Env | null | undefined) {
    const parts = [];
    if (login) {
        parts.push(
            `agent login ${login.user} / ${login.password}` + (login.note ? `, ${login.note}` : '')
        );
    }
    const e = envText(env);
    if (e) parts.push(e);
    return parts.length ? ` (${parts.join('; ')})` : '';
}

interface PackageRef {
    name: string;
    path: string;
    branch?: string | null;
}

function clientModeText(packages: PackageRef[], env: Env | null | undefined) {
    let ret = '';
    if (packages.length) {
        const refs = packages.map(
            p => `${p.name} ${tilde(p.path)} @ ${p.branch ?? branchOf(p.path)}`
        );
        ret += ` (packages: ${refs.join(', ')})`;
    }
    const e = envText(env);
    return e ? ret + ` (${e})` : ret;
}

function inlineText(hoist: string | null | undefined, role: Role): string {
    return hoist ? ` (inline: ${LIBS[role]} ${tilde(hoist)} @ ${branchOf(hoist)})` : '';
}

function packageRefs(packages: Record<string, string>): PackageRef[] {
    return Object.entries(packages).map(([name, p]) => ({name, path: p}));
}

function packagesOf(view: RoleView): Record<string, string> {
    return Object.fromEntries((view.packages ?? []).map(p => [p.name, p.path]));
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
            for (const port of [CLIENT_BASE + n, SERVER_BASE + n]) {
                if (!(await portFree(port))) busy.add(port);
            }
        }
    }
    return busy;
}

function launchRole(
    stack: Stack,
    role: Role,
    slot: number,
    serverPort: number,
    launch: Launch,
    owner: string | null
) {
    const {root, app, dir} = stack;
    const port = portFor(role, slot);
    const cfg = readAppConfig(root);
    const hoist = launch.hoist[role] ?? null;
    let env: Env;
    let steps: Step[];
    let mode = inlineText(hoist, role);
    if (role === 'server') {
        // XH: never let two local servers of one app cluster. Hoist names the cluster from app,
        // env, version and user, and the apps join on 127.0.0.1, so two worktrees on one version
        // would share Hazelcast state and one primary. Off gives each server its own cluster.
        env = {
            ...javaHome(),
            [envPrefix(app) + 'MULTI_INSTANCE_ENABLED']: 'false',
            ...cfg.serverEnv
        };
        if (hoist) env[LIB_ENV.server] = hoist;
        // Real variables win over .env: the app's dotenv plugin doesn't override them.
        if (launch.agentLogin) Object.assign(env, checkAgentLogin(root, app).env);
        Object.assign(env, launch.serverEnv);
        const gradlew = IS_WIN ? 'gradlew.bat' : './gradlew';
        const inline = hoist ? ['-PrunHoistInline=true'] : [];
        steps = [
            {cmd: gradlew, args: ['bootRun', ...inline, `--args=--server.port=${port}`], cwd: root}
        ];
        mode += serverModeText(
            launch.agentLogin ? agentLoginInfo(root, app) : null,
            launch.serverEnv
        );
    } else {
        env = {XH_DEV_PORT: String(port), XH_DEV_GRAILS_PORT: String(serverPort), ...cfg.clientEnv};
        if (hoist) env[LIB_ENV.client] = hoist;
        const pkgs = Object.entries(launch.packages);
        if (pkgs.length) env[PACKAGES_VAR] = pkgs.map(([n, p]) => `${n}=${p}`).join(',');
        Object.assign(env, launch.clientEnv);
        // Each inline package needs its own node_modules, as startWithHoist does for hoist-react.
        steps = pkgs.map(([, p]) => ({cmd: packageManager(p), args: ['install'], cwd: p}));
        const clientDir = path.join(root, 'client-app');
        const script = hoist ? 'startWithHoist' : 'start';
        steps.push({cmd: packageManager(clientDir), args: ['run', script], cwd: clientDir});
        mode += clientModeText(packageRefs(launch.packages), launch.clientEnv);
    }
    // A variable from the calling shell must not switch on a mode this run doesn't use.
    const drop = [LIB_ENV.client, LIB_ENV.server, PACKAGES_VAR].filter(v => !(v in env));
    const startedAt = now();
    const pid = startRunner(dir, role, steps, env, drop);
    writeRole(dir, {
        version: STATE_VERSION,
        role,
        root,
        app,
        port,
        pid,
        startedAt,
        stopRequestedAt: null,
        hoist,
        env: role === 'server' ? launch.serverEnv : launch.clientEnv,
        owner,
        ...(role === 'server' ? {agentLogin: launch.agentLogin} : {packages: launch.packages})
    });
    console.log(`${role}: starting${mode} on ${port}`);
}

/** Say how a server that already runs differs from what the command asked for. */
function reportRunning(stack: Stack, role: Role, view: RoleView, plan: Plan, launch: Launch) {
    console.log(
        `${role}: already ${view.state} on ${view.port}` +
            (view.external ? ' (external)' : '') +
            (view.inline ? ' (inline)' : '')
    );
    const asked = plan.modes[role];
    if (asked != null && asked !== view.inline)
        console.log(`${role}: restart it to change its inline mode`);
    if (view.external) return;
    const state = stack.states[role];
    if (role === 'server') {
        const login = state?.agentLogin ? agentLoginInfo(stack.root, stack.app) : null;
        const mode = serverModeText(login, view.env);
        if (mode) console.log(`server: runs with${mode}`);
        const loginDiffers = plan.agentLogin !== null && plan.agentLogin !== !!state?.agentLogin;
        const envDiffers = plan.serverEnv !== null && !isDeepStrictEqual(plan.serverEnv, view.env);
        if (loginDiffers || envDiffers) console.log('server: restart it to change its environment');
    } else {
        const running = packagesOf(view);
        const mode = clientModeText(view.packages ?? [], view.env);
        if (mode) console.log(`client: runs with${mode}`);
        if (plan.packageSpecs !== null && !isDeepStrictEqual(launch.packages, running)) {
            console.log('client: restart it to change its inline packages');
        }
        if (plan.clientEnv !== null && !isDeepStrictEqual(plan.clientEnv, view.env)) {
            console.log('client: restart it to change its environment');
        }
    }
}

async function startRoles(root: string, roles: Role[], launch: Launch, plan: Plan) {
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
    const runningPort = view.server.port ?? view.client.port;
    const slot = pickSlot({
        current: runningPort != null ? slotOf(runningPort) : null,
        previous: slotOf(states.server?.port ?? states.client?.port ?? -1),
        busy: await busyPorts(stack, sc.stacks, sc.ports)
    });
    if (slot === null) fail(`no free port pair in 3000-${2999 + SLOTS} / 8080-${8079 + SLOTS}`);
    // A start from a caller with no owner, such as a status bar, keeps the stack's owner.
    const owner = launch.owner ?? lastOwner(states);
    // Server first, so the client proxies to its port.
    for (const role of ['server', 'client'] as const) {
        if (!roles.includes(role)) continue;
        if (view[role].state !== 'stopped') {
            reportRunning(stack, role, view[role], plan, launch);
            continue;
        }
        const serverPort = view.server.port ?? portFor('server', slot);
        launchRole(stack, role, slot, serverPort, launch, owner);
    }
}

export async function start(root: string, plan: Plan, cwd: string) {
    const {roles} = plan;
    const hoist: Launch['hoist'] = {};
    for (const role of roles) {
        if (plan.modes[role]) hoist[role] = checkInline(root, role, plan.paths[role], cwd);
    }
    if (plan.agentLogin && roles.includes('server')) checkAgentLogin(root, appCode(root));
    const launch: Launch = {
        hoist,
        agentLogin: !!plan.agentLogin,
        serverEnv: plan.serverEnv ?? {},
        clientEnv: plan.clientEnv ?? {},
        packages: plan.packageSpecs ? resolvePackages(root, plan.packageSpecs, cwd) : {},
        owner: plan.owner
    };
    await startRoles(root, roles, launch, plan);
}

// ---- Restart ------------------------------------------------------------------------------

/**
 * Like start, but each setting not given keeps the one the server last ran with: its mode and
 * checkout, the server's agent login and --env, the client's packages and --client-env.
 */
export async function restart(root: string, plan: Plan, cwd: string) {
    const {roles} = plan;
    const sc = await scan([root], false);
    const stack = sc.stacks.get(root)!;
    for (const role of roles) {
        if (stack.view[role].external) {
            fail(`the ${role} was started outside xh-server; stop it, then start it here`);
        }
    }
    const last = stack.states;
    let packages: Record<string, string>;
    if (plan.packageSpecs !== null) {
        packages = resolvePackages(root, plan.packageSpecs, cwd);
    } else {
        packages = last.client?.packages ?? {};
        if (Object.keys(packages).length && roles.includes('client')) {
            // Re-check: a checkout may be gone, or the app's hoist-dev-utils changed.
            const specs = Object.entries(packages).map(([n, p]) => `${n}=${p}`);
            packages = resolvePackages(root, specs, cwd);
        }
    }
    const hoist: Launch['hoist'] = {};
    for (const role of roles) {
        const inline = plan.modes[role] ?? !!last[role]?.hoist;
        if (inline)
            hoist[role] = checkInline(root, role, plan.paths[role] ?? last[role]?.hoist, cwd);
    }
    const launch: Launch = {
        hoist,
        agentLogin: plan.agentLogin ?? !!last.server?.agentLogin,
        serverEnv: plan.serverEnv ?? last.server?.env ?? {},
        clientEnv: plan.clientEnv ?? last.client?.env ?? {},
        packages,
        owner: plan.owner
    };
    if (launch.agentLogin && roles.includes('server')) checkAgentLogin(root, stack.app);
    await stop(root, roles);
    await startRoles(root, roles, launch, plan);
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
            // signal the Java process on the server's port too. The client's dev server is in
            // the group, and any other process on its port, such as a LAN proxy, is not ours.
            const jvms =
                role === 'server'
                    ? (sc.ports?.get(state.port) ?? [])
                          .filter(l => l.pid !== state.pid && fitsRole('server', l.cmd))
                          .map(l => l.pid)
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

export async function wait(root: string, which: Which | null, timeoutSecs: number) {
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
            let mode = r.hoist
                ? ` (inline: ${tilde(r.hoist)} @ ${r.hoistBranch})`
                : r.inline
                  ? ' (inline)'
                  : '';
            mode +=
                role === 'server'
                    ? serverModeText(r.agentLogin, r.env)
                    : clientModeText(r.packages ?? [], r.env);
            let exit = '';
            if (r.state === 'stopped' && r.stoppedByRequest) exit = ' (by xh-server)';
            else if (r.state === 'stopped' && r.exitCode !== null)
                exit = ` (last exit ${r.exitCode})`;
            console.log(`  ${role.padEnd(6)} ${r.state}${mode}${where}${via}${exit}`);
        }
    }
}

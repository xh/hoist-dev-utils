/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import path from 'node:path';
import {agentLoginInfo, appCode, findRoot, type AgentLogin} from './app.mts';
import {resolveHoist} from './checkouts.mts';
import {roleOfPort} from './ports.mts';
import {
    commandLines,
    fitsRole,
    isUp,
    listeners,
    pingHost,
    procCwd,
    runnerAlive,
    type Listener
} from './procs.mts';
import {files, readExit, readRole, stackDir, stackDirs, type RoleState} from './state.mts';
import {branchOf, isDir, ROLES, type Env, type Role} from './util.mts';

export type RunState = 'running' | 'starting' | 'stopping' | 'stopped';

/** One server as status reports it. `status --json` prints these: keep the fields stable. */
export interface RoleView {
    state: RunState;
    port: number | null;
    /** The runner's pid, or for an external server the pid listening on its port. */
    pid: number | null;
    /** Started outside xh-server: status and stop work, restart and logs don't. */
    external: boolean;
    startedAt: string | null;
    /** For a stopped server: the exit code of its last run, if xh-server saw it. */
    exitCode: number | null;
    /** For a stopped server: true if xh-server stopped it, so its exit code is no crash. */
    stoppedByRequest: boolean;
    log: string | null;
    inline: boolean;
    hoist: string | null;
    hoistBranch: string | null;
    /** Variables from --env (server) or --client-env (client). */
    env: Env;
    /** For the next inline start: the checkout it would use, or why it can't. */
    inlineAvailable: boolean;
    inlineProblem: string | null;
    inlinePath: string | null;
    /** Client only. */
    packages?: {name: string; path: string; branch: string | null}[];
    /** Server only. */
    agentLogin?: AgentLogin | null;
    /** Who started it: --owner or XH_SERVER_OWNER, else the stack's last owner. */
    owner: string | null;
}

export interface StackView {
    root: string;
    app: string;
    name: string;
    /** The app folder is gone, such as a deleted worktree. Only status and stop work. */
    orphan: boolean;
    agentLoginAvailable: boolean;
    client: RoleView;
    server: RoleView;
}

export interface Stack {
    root: string;
    app: string;
    dir: string;
    /** The last state xh-server wrote for each role, live or not. */
    states: Record<Role, RoleState | null>;
    view: StackView;
}

export interface Scan {
    stacks: Map<string, Stack>;
    /** {port: listeners} in the dev ranges, or null if they can't be listed. */
    ports: Map<number, Listener[]> | null;
}

function stoppedView(role: Role): RoleView {
    const ret: RoleView = {
        state: 'stopped',
        port: null,
        pid: null,
        external: false,
        startedAt: null,
        exitCode: null,
        stoppedByRequest: false,
        log: null,
        inline: false,
        hoist: null,
        hoistBranch: null,
        env: {},
        inlineAvailable: false,
        inlineProblem: null,
        inlinePath: null,
        owner: null
    };
    if (role === 'client') ret.packages = [];
    else ret.agentLogin = null;
    return ret;
}

/**
 * Every stack with a server running, plus the given roots even if stopped.
 * details: look up git branches, the agent login and inline availability, for status.
 */
export async function scan(
    extraRoots: string[],
    details = true,
    cwd = process.cwd()
): Promise<Scan> {
    const ports = listeners();
    const found: {dir: string; state: RoleState}[] = [];
    const dirs = new Set(stackDirs());
    for (const root of extraRoots) dirs.add(stackDir(root));
    for (const dir of dirs) {
        for (const role of ROLES) {
            const state = readRole(dir, role);
            if (state) found.push({dir, state});
        }
    }
    const lines = commandLines(found.map(f => f.state.pid!).filter(Boolean));
    const live = found
        .map(f => ({...f, alive: runnerAlive(f.state.pid, files.spec(f.dir, f.state.role), lines)}))
        // Live first: a stopped role shows only in a stack that something else puts on the list.
        .sort((a, b) => Number(b.alive) - Number(a.alive));

    const stacks = new Map<string, Stack>();
    const stack = (root: string, dir = stackDir(root)): Stack => {
        let s = stacks.get(root);
        if (!s) {
            const app = appCode(root);
            s = {
                root,
                app,
                dir,
                states: {client: null, server: null},
                view: {
                    root,
                    app,
                    name: path.basename(root),
                    orphan: !isDir(root),
                    agentLoginAvailable: false,
                    client: stoppedView('client'),
                    server: stoppedView('server')
                }
            };
            stacks.set(root, s);
        }
        return s;
    };

    for (const root of extraRoots) stack(root);
    const owned = new Set<number>();
    await Promise.all(
        live.map(async ({dir, state, alive}) => {
            if (!alive && !stacks.has(state.root)) return;
            const s = stack(state.root, dir);
            s.states[state.role] = state;
            const view = s.view[state.role];
            view.log = files.log(dir, state.role);
            if (!alive) {
                view.exitCode = readExit(dir, state)?.code ?? null;
                view.stoppedByRequest = !!state.stopRequestedAt;
                return;
            }
            owned.add(state.port);
            const hosts = (ports?.get(state.port) ?? [])
                .filter(l => fitsRole(state.role, l.cmd))
                .map(l => pingHost(l.host));
            Object.assign(view, {
                state: state.stopRequestedAt
                    ? 'stopping'
                    : (await isUp(state.role, state.port, hosts))
                      ? 'running'
                      : 'starting',
                port: state.port,
                pid: state.pid,
                startedAt: state.startedAt,
                inline: !!state.hoist,
                hoist: state.hoist,
                env: state.env ?? {},
                owner: state.owner ?? null
            });
            if (state.role === 'client') {
                view.packages = Object.entries(state.packages ?? {}).map(([name, p]) => ({
                    name,
                    path: p,
                    branch: null
                }));
            }
        })
    );

    // Servers started some other way (IntelliJ, a plain terminal, an older xh-server).
    const external: Promise<void>[] = [];
    for (const [port, list] of ports ?? []) {
        if (owned.has(port)) continue;
        const role = roleOfPort(port);
        const listener = list.find(l => fitsRole(role, l.cmd));
        if (!listener) continue;
        const root = externalRoot(procCwd(listener.pid));
        if (!root) continue;
        const view = stack(root).view[role];
        if (view.state !== 'stopped') continue;
        Object.assign(view, {
            state: 'starting',
            port,
            pid: listener.pid,
            external: true,
            exitCode: null
        });
        const hosts = list.filter(l => fitsRole(role, l.cmd)).map(l => pingHost(l.host));
        external.push(
            isUp(role, port, hosts).then(up => {
                if (up) view.state = 'running';
            })
        );
    }
    await Promise.all(external);

    if (details) {
        for (const s of stacks.values()) {
            if (s.view.orphan) {
                for (const role of ROLES) s.view[role].inlineProblem = 'the app folder is gone';
                continue;
            }
            const login = agentLoginInfo(s.root, s.app);
            s.view.agentLoginAvailable = !!login;
            for (const role of ROLES) {
                const view = s.view[role];
                if (view.hoist) view.hoistBranch = branchOf(view.hoist);
                for (const p of view.packages ?? []) p.branch = branchOf(p.path);
                if (role === 'server') {
                    const running = view.state !== 'stopped' && !view.external;
                    view.agentLogin = running && s.states.server?.agentLogin ? login : null;
                }
                const {path: p, problem} = resolveHoist(s.root, role, null, cwd);
                Object.assign(view, {
                    inlineAvailable: !problem,
                    inlineProblem: problem,
                    inlinePath: p
                });
            }
        }
    }
    return {stacks, ports};
}

/**
 * The app root for an external server's working folder: the Hoist app above it, or for a folder
 * that is gone (a deleted worktree), the folder itself, less a trailing client-app. Null for a
 * folder that exists outside any Hoist app.
 */
export function externalRoot(cwd: string | null): string | null {
    if (!cwd) return null;
    if (isDir(cwd)) return findRoot(cwd);
    return path.basename(cwd) === 'client-app' ? path.dirname(cwd) : cwd;
}

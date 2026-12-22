/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {HOME, IS_WIN, readJson, type Env, type Role} from './util.mts';

export interface Checkout {
    id: string;
    path: string;
}

/**
 * What xh-server knows about a server it started. One file per role in the stack's state folder,
 * beside the server's log. It stays after the server stops, so restart can keep its settings.
 */
export interface RoleState {
    /** The format of this file. A newer xh-server reads older files. */
    version: number;
    role: Role;
    root: string;
    app: string;
    port: number;
    /** The runner's pid. The runner leads the process group of everything the server starts. */
    pid: number | null;
    startedAt: string;
    /** Set when xh-server stops the server, while it shuts down and after. */
    stopRequestedAt?: string | null;
    /**
     * The local checkouts it started with, from xh-checkouts.local.json: npm packages for
     * Rsbuild, Gradle builds for Grails.
     */
    checkouts: Checkout[];
    /** Variables from --rsbuild-env or --grails-env. */
    env: Env;
    /** Grails: run with the app's agent login. */
    agentLogin?: boolean;
    /** Rsbuild: listen on every network interface, from --lan. */
    lan?: boolean;
    /** Rsbuild: the port it must run on, from --rsbuild-port. */
    rsbuildPort?: number | null;
    /** Who started it, from --owner or XH_SERVER_OWNER, else the stack's last owner. */
    owner?: string | null;
}

export const STATE_VERSION = 1;

/** Written by the runner when the server's last step ends. */
export interface ExitInfo {
    code: number;
    at: string;
}

/** The folder holding every stack's state and logs. */
export function stateHome(): string {
    const env = process.env;
    if (env.XH_SERVER_STATE_DIR) return path.resolve(env.XH_SERVER_STATE_DIR);
    if (IS_WIN)
        return path.join(env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'xh-server');
    // XH: stacks/ keeps clear of owners.json and stopping/, which an older xh-server keeps here.
    return path.join(env.XDG_STATE_HOME || path.join(HOME, '.local', 'state'), 'xh-server');
}

/** A stack's state folder, keyed by its root: <folder name>-<hash of the path>. */
export function stackDir(root: string, home = stateHome()): string {
    const hash = createHash('sha1').update(root).digest('hex').slice(0, 8);
    const name = path.basename(root).replace(/[^\w.-]/g, '_');
    return path.join(home, 'stacks', `${name}-${hash}`);
}

export function stackDirs(home = stateHome()): string[] {
    const dir = path.join(home, 'stacks');
    try {
        return fs
            .readdirSync(dir, {withFileTypes: true})
            .filter(d => d.isDirectory())
            .map(d => path.join(dir, d.name));
    } catch {
        return [];
    }
}

export const files = {
    state: (dir: string, role: Role) => path.join(dir, `${role}.json`),
    exit: (dir: string, role: Role) => path.join(dir, `${role}.exit.json`),
    spec: (dir: string, role: Role) => path.join(dir, `${role}.run.json`),
    log: (dir: string, role: Role) => path.join(dir, `${role}.log`),
    prevLog: (dir: string, role: Role) => path.join(dir, `${role}.prev.log`)
};

export function readRole(dir: string, role: Role): RoleState | null {
    const s = readJson(files.state(dir, role));
    if (!s || s.role !== role || typeof s.root !== 'string' || typeof s.port !== 'number') {
        return null;
    }
    return {version: 1, checkouts: [], env: {}, ...s};
}

export function writeRole(dir: string, state: RoleState) {
    writeJsonAtomic(files.state(dir, state.role), state);
}

/** The exit of the run that state describes, or null if it hasn't exited (or exited unseen). */
export function readExit(dir: string, state: RoleState): ExitInfo | null {
    const e = readJson(files.exit(dir, state.role));
    if (!e || typeof e.code !== 'number' || typeof e.at !== 'string') return null;
    return e.at >= state.startedAt ? e : null;
}

export function writeJsonAtomic(file: string, data: unknown) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
    fs.renameSync(tmp, file);
}

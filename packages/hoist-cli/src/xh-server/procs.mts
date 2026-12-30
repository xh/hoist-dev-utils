/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inRange} from './ports.mts';
import {files, writeJsonAtomic} from './state.mts';
import {hasCommand, IS_WIN, run, type Env, type Role} from './util.mts';

/** One step of a server run: a command in a folder. The runner runs them in order. */
export interface Step {
    cmd: string;
    args: string[];
    cwd: string;
}

export interface RunSpec {
    steps: Step[];
    exitFile: string;
}

export function pidAlive(pid: number | null | undefined): boolean {
    if (!pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
}

/** {pid: command line} for live pids, from ps. Null where ps is missing (Windows). */
export function commandLines(pids: number[]): Map<number, string> | null {
    if (IS_WIN || !pids.length) return null;
    const ret = new Map<number, string>();
    const out = run('ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')]);
    for (const line of out.split('\n')) {
        const m = line.match(/^\s*(\d+)\s+(.*)$/);
        if (m) ret.set(Number(m[1]), m[2]);
    }
    return ret;
}

/**
 * Whether the runner for a spec file is alive. A pid alone could be reused after a reboot, so
 * also look for the spec file in its command line where ps can tell.
 */
export function runnerAlive(
    pid: number | null,
    specFile: string,
    lines: Map<number, string> | null
): boolean {
    if (!pidAlive(pid)) return false;
    if (!lines) return true;
    return lines.get(pid!)?.includes(specFile) ?? false;
}

/** A process listening on a port in the dev ranges. */
export interface Listener {
    pid: number;
    /** The address it listens on: * for all, or one address such as 127.0.0.1 or [::1]. */
    host: string;
    /** Its command line, where ps can tell. */
    cmd: string | null;
}

/** {port: listeners} from the output of `lsof -nP -iTCP -sTCP:LISTEN -Fpn`. */
export function parseLsof(out: string): Map<number, Listener[]> {
    const ret = new Map<number, Listener[]>();
    let pid = 0;
    for (const line of out.split('\n')) {
        if (line.startsWith('p')) pid = Number(line.slice(1));
        else if (line.startsWith('n') && pid) {
            const colon = line.lastIndexOf(':');
            const port = Number(line.slice(colon + 1));
            if (inRange(port)) addListener(ret, port, pid, line.slice(1, colon));
        }
    }
    return ret;
}

/** {port: listeners} from the output of `ss -ltnpH`. */
export function parseSs(out: string): Map<number, Listener[]> {
    const ret = new Map<number, Listener[]>();
    for (const line of out.split('\n')) {
        const m = line.match(/\s(\S+):(\d+)\s+\S+\s+users:\(\("[^"]*",pid=(\d+)/);
        if (m && inRange(Number(m[2]))) addListener(ret, Number(m[2]), Number(m[3]), m[1]);
    }
    return ret;
}

function addListener(map: Map<number, Listener[]>, port: number, pid: number, host: string) {
    const list = map.get(port) ?? [];
    if (!list.some(l => l.pid === pid && l.host === host)) list.push({pid, host, cmd: null});
    map.set(port, list);
}

/**
 * {port: listeners} for listening sockets in the dev port ranges, with their command lines.
 * Null if neither lsof nor ss is available, so the caller can't see servers started outside
 * xh-server.
 */
export function listeners(): Map<number, Listener[]> | null {
    let ret: Map<number, Listener[]>;
    if (hasCommand('lsof')) ret = parseLsof(run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']));
    else if (hasCommand('ss')) ret = parseSs(run('ss', ['-ltnpH']));
    else return null;
    const all = [...ret.values()].flat();
    const lines = commandLines([...new Set(all.map(l => l.pid))]);
    for (const l of all) l.cmd = lines?.get(l.pid) ?? null;
    return ret;
}

/**
 * Whether a listener's command fits the role: Java for Grails, the Rsbuild or webpack dev server
 * for Rsbuild. Keeps other processes on a dev port, such as a LAN proxy, out of status and stop.
 * Without a command line to check, assume it fits.
 */
export function fitsRole(role: Role, cmd: string | null): boolean {
    if (cmd === null) return true;
    if (role === 'grails') return /(^|[\\/])java(\.exe)?(\s|$)/.test(cmd);
    return /rsbuild|webpack/.test(cmd);
}

/** The host to ping a listener on. A wildcard listener answers on localhost. */
export function pingHost(host: string): string {
    return ['*', '0.0.0.0', '::', '[::]'].includes(host) ? 'localhost' : host;
}

/**
 * Whether a port is free to listen on. For when listeners() can't tell. Tries each address, since
 * macOS lets one process listen on all of them while another holds only localhost.
 */
export async function portFree(port: number): Promise<boolean> {
    for (const host of ['::', '0.0.0.0', '::1', '127.0.0.1']) {
        const busy = await new Promise<boolean>(resolve => {
            const srv = net.createServer();
            // Any other error means this machine lacks the address, such as with IPv6 off.
            srv.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRINUSE'));
            srv.listen(port, host, () => srv.close(() => resolve(false)));
        });
        if (busy) return false;
    }
    return true;
}

/** A process's working folder, or null if it can't be read. The folder itself may be gone. */
export function procCwd(pid: number): string | null {
    if (process.platform === 'linux') {
        try {
            // Linux marks a folder that is gone, such as a deleted worktree.
            return fs.readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, '');
        } catch {
            return null;
        }
    }
    for (const line of run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).split('\n')) {
        if (line.startsWith('n')) return line.slice(1);
    }
    return null;
}

/**
 * Whether a server is up on any of the hosts. Grails answers /xh/ping. Rsbuild is up once it
 * answers any request.
 */
export async function isUp(role: Role, port: number, hosts = ['localhost']): Promise<boolean> {
    for (const host of new Set(hosts.length ? hosts : ['localhost'])) {
        if (await isUpOn(role, port, host)) return true;
    }
    return false;
}

async function isUpOn(role: Role, port: number, host: string): Promise<boolean> {
    const url = `http://${host}:${port}/` + (role === 'grails' ? 'xh/ping' : '');
    try {
        const res = await fetch(url, {signal: AbortSignal.timeout(1500), redirect: 'manual'});
        if (role === 'rsbuild') return true;
        const body: any = await res.json().catch(() => null);
        return !!body?.success;
    } catch {
        return false;
    }
}

/** Signal a runner and everything it started. */
export function killGroup(pid: number, signal: NodeJS.Signals) {
    if (IS_WIN) {
        run('taskkill', ['/pid', String(pid), '/T', '/F']);
        return;
    }
    try {
        process.kill(-pid, signal);
    } catch {
        try {
            process.kill(pid, signal);
        } catch {}
    }
}

export function killPid(pid: number, signal: NodeJS.Signals) {
    try {
        process.kill(pid, signal);
    } catch {}
}

/**
 * Variables a package manager set for the script that runs xh-server, as with
 * `pnpm exec xh-server`. npm, pnpm and yarn all set npm_execpath. Passed on, they would steer the package manager the server runs:
 * npm_config_* are config to pnpm and npm. Outside a script, a user's own variables pass.
 */
function isRunnerNoise(key: string): boolean {
    if (!process.env.npm_execpath) return false;
    return /^(npm_|pnpm_config_|PNPM_SCRIPT_SRC_DIR$|INIT_CWD$)/.test(key);
}

/**
 * Start a server's steps in a detached runner, with its output in the role's log. The runner
 * leads a new process group and outlives this process. Returns the runner's pid.
 */
export function startRunner(dir: string, role: Role, steps: Step[], env: Env): number {
    fs.mkdirSync(dir, {recursive: true});
    const log = files.log(dir, role);
    if (fs.existsSync(log)) fs.renameSync(log, files.prevLog(dir, role));
    fs.rmSync(files.exit(dir, role), {force: true});
    const specFile = files.spec(dir, role);
    const spec: RunSpec = {steps, exitFile: files.exit(dir, role)};
    writeJsonAtomic(specFile, spec);

    const baseEnv = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !isRunnerNoise(k))
    ) as Env;
    const self = fileURLToPath(import.meta.url);
    const runner = path.join(path.dirname(self), 'runner' + path.extname(self));
    const fd = fs.openSync(log, 'w');
    try {
        const child = spawn(process.execPath, [runner, specFile], {
            cwd: steps[0]?.cwd,
            env: {...baseEnv, ...env},
            detached: true,
            stdio: ['ignore', fd, fd],
            windowsHide: true
        });
        child.unref();
        return child.pid!;
    } finally {
        fs.closeSync(fd);
    }
}

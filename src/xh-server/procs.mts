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

/**
 * {port: pid} for listening sockets in the dev port ranges. Null if neither lsof nor ss is
 * available, so the caller can't see servers started outside xh-server.
 */
export function listeners(): Map<number, number> | null {
    const ret = new Map<number, number>();
    if (hasCommand('lsof')) {
        let pid = 0;
        for (const line of run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn']).split('\n')) {
            if (line.startsWith('p')) pid = Number(line.slice(1));
            else if (line.startsWith('n') && pid) {
                const port = Number(line.slice(line.lastIndexOf(':') + 1));
                if (inRange(port) && !ret.has(port)) ret.set(port, pid);
            }
        }
        return ret;
    }
    if (hasCommand('ss')) {
        for (const line of run('ss', ['-ltnpH']).split('\n')) {
            const m = line.match(/:(\d+)\s+\S+\s+users:\(\("[^"]*",pid=(\d+)/);
            if (m && inRange(Number(m[1])) && !ret.has(Number(m[1]))) {
                ret.set(Number(m[1]), Number(m[2]));
            }
        }
        return ret;
    }
    return null;
}

/** Whether a port is free to listen on. For when listeners() can't tell. */
export function portFree(port: number): Promise<boolean> {
    return new Promise(resolve => {
        const srv = net.createServer();
        srv.once('error', () => resolve(false));
        srv.listen(port, () => srv.close(() => resolve(true)));
    });
}

export function procCwd(pid: number): string | null {
    if (process.platform === 'linux') {
        try {
            return fs.readlinkSync(`/proc/${pid}/cwd`);
        } catch {
            return null;
        }
    }
    for (const line of run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).split('\n')) {
        if (line.startsWith('n')) return line.slice(1);
    }
    return null;
}

/** The server answers /xh/ping; the client is up once it answers any request. */
export async function isUp(role: Role, port: number): Promise<boolean> {
    const url = `http://localhost:${port}/` + (role === 'server' ? 'xh/ping' : '');
    try {
        const res = await fetch(url, {signal: AbortSignal.timeout(1500), redirect: 'manual'});
        if (role === 'client') return true;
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
 * Variables a package manager sets for the command it runs. Passed on, they would steer the
 * package manager the server runs: npm_config_* are config to pnpm and npm.
 */
function isRunnerNoise(key: string): boolean {
    return /^(npm_|PNPM_SCRIPT_SRC_DIR$|INIT_CWD$)/i.test(key);
}

/**
 * Start a server's steps in a detached runner, with its output in the role's log. The runner
 * leads a new process group and outlives this process. drop: variables of this process to leave
 * out. Returns the runner's pid.
 */
export function startRunner(
    dir: string,
    role: Role,
    steps: Step[],
    env: Env,
    drop: string[] = []
): number {
    fs.mkdirSync(dir, {recursive: true});
    const log = files.log(dir, role);
    if (fs.existsSync(log)) fs.renameSync(log, files.prevLog(dir, role));
    fs.rmSync(files.exit(dir, role), {force: true});
    const specFile = files.spec(dir, role);
    const spec: RunSpec = {steps, exitFile: files.exit(dir, role)};
    writeJsonAtomic(specFile, spec);

    const baseEnv = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !isRunnerNoise(k) && !drop.includes(k))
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

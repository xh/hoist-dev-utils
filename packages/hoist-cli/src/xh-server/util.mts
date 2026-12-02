/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const IS_WIN = process.platform === 'win32';
export const HOME = os.homedir();

/** The two dev servers of a stack: the Rsbuild dev server and the Grails server. */
export type Role = 'rsbuild' | 'grails';
export const ROLES: readonly Role[] = ['rsbuild', 'grails'];
export type Env = Record<string, string>;

/** An error for the user: the CLI prints its message after `xh-server:` and exits 1. */
export class XhServerError extends Error {}

export function fail(msg: string): never {
    throw new XhServerError(msg);
}

export function readText(file: string): string {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return '';
    }
}

export function readJson(file: string): any {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

export function isDir(p: string): boolean {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

export function isFile(p: string): boolean {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
}

export function realpath(p: string): string {
    try {
        return fs.realpathSync(p);
    } catch {
        return path.resolve(p);
    }
}

/** Run a command and return its stdout, or '' if it fails or is missing. */
export function run(cmd: string, args: string[], timeout = 15000): string {
    try {
        return execFileSync(cmd, args, {
            encoding: 'utf8',
            timeout,
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true
        });
    } catch {
        return '';
    }
}

/** Whether a command can be found on the PATH. */
export function hasCommand(cmd: string): boolean {
    const dirs = (process.env.PATH ?? '').split(path.delimiter);
    const exts = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
    return dirs.some(d => exts.some(e => isFile(path.join(d, cmd + e))));
}

export function expandTilde(p: string): string {
    return p === '~' || p.startsWith('~/') ? path.join(HOME, p.slice(1)) : p;
}

export function tilde(p: string | null | undefined): string {
    if (!p) return '';
    return p.startsWith(HOME + path.sep) ? '~' + p.slice(HOME.length) : p;
}

export function branchOf(dir: string): string {
    return run('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']).trim() || '?';
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;

export function stripAnsi(text: string): string {
    return text.replace(ANSI, '');
}

export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export function now(): string {
    return new Date().toISOString();
}

/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
    expandTilde,
    fail,
    isDir,
    isFile,
    readJson,
    readText,
    realpath,
    type Role
} from './util.mts';

/** The Hoist library each server runs against inline, and the variable that passes its path. */
export const LIBS = {client: 'hoist-react', server: 'hoist-core'} as const;
export const LIB_ENV = {client: 'XH_HOIST_REACT_PATH', server: 'XH_HOIST_CORE_PATH'} as const;
export const PACKAGES_VAR = 'XH_INLINE_PACKAGES';

export interface Located {
    path: string | null;
    problem: string | null;
}

function inWorktree(root: string): boolean {
    return path.basename(path.dirname(root)).endsWith('-worktrees');
}

/** The folder that holds the checkouts and the <lib>-worktrees folders, e.g. ~/dev. */
function devDir(root: string): string {
    return path.dirname(inWorktree(root) ? path.dirname(root) : root);
}

/** A few worktree names in <lib>-worktrees, to suggest in an error. */
function worktreeNames(root: string, lib: string): string {
    let names: string[];
    try {
        names = fs
            .readdirSync(path.join(devDir(root), `${lib}-worktrees`), {withFileTypes: true})
            .filter(d => d.isDirectory() && !d.name.startsWith('.'))
            .map(d => d.name)
            .sort();
    } catch {
        return '';
    }
    if (!names.length) return '';
    const shown = names.slice(0, 8).join(', ') + (names.length > 8 ? ', ...' : '');
    return `. Its worktrees: ${shown}`;
}

/**
 * The checkout of lib for an app root. No checks on what the folder holds.
 *
 * given (from a flag) wins: a path, or a bare name for a worktree in <lib>-worktrees. A relative
 * path is from cwd. Else a worktree <x>-worktrees/<name> pairs with <lib>-worktrees/<name> beside
 * it, and a main checkout uses its sibling ../<lib>. A worktree with no pair is an error: falling
 * back to the main checkout would run the wrong code.
 */
export function locateCheckout(
    root: string,
    lib: string,
    given: string | null | undefined,
    cwd: string
): Located {
    let p: string;
    if (given) {
        p = path.resolve(cwd, expandTilde(given));
        const bareName = !/[\\/]/.test(given) && given !== '.' && given !== '..';
        if (bareName && !isDir(p)) p = path.join(devDir(root), `${lib}-worktrees`, given);
    } else if (inWorktree(root)) {
        const name = path.basename(root);
        p = path.join(devDir(root), `${lib}-worktrees`, name);
        if (!isDir(p)) {
            return {
                path: null,
                problem: `no ${lib} worktree named ${name} at ${p}` + worktreeNames(root, lib)
            };
        }
    } else {
        p = path.join(path.dirname(root), lib);
    }
    if (!isDir(p)) return {path: null, problem: `no ${lib} checkout at ${p}`};
    return {path: realpath(p), problem: null};
}

/**
 * Why the app can't take its Hoist checkout from LIB_ENV[role], or null if it can.
 *
 * Older apps only build against ../<lib>: their startWithHoist script runs
 * `cd ../../hoist-react && pnpm install`, and their settings.gradle includes '../hoist-core'.
 * The client also needs a hoist-dev-utils that reads the variable. Look for the variable in its
 * code, not at its version, so a linked or snapshot build counts.
 */
export function envSupportProblem(root: string, role: Role): string | null {
    const v = LIB_ENV[role];
    if (role === 'server') {
        return readText(path.join(root, 'settings.gradle')).includes(v)
            ? null
            : `its settings.gradle doesn't read ${v} yet`;
    }
    const script = readJson(path.join(root, 'client-app', 'package.json'))?.scripts?.startWithHoist;
    if (typeof script !== 'string' || !script.includes(v)) {
        return `its startWithHoist script doesn't read ${v} yet`;
    }
    const devUtils = path.join(root, 'client-app', 'node_modules', '@xh', 'hoist-dev-utils');
    if (!readText(path.join(realpath(devUtils), 'lib', 'hoistCompile.js')).includes(v)) {
        return `its installed @xh/hoist-dev-utils doesn't read ${v} (needs 17.0.0 or later)`;
    }
    return null;
}

/** The checkout a role runs against inline, or why it can't run inline. */
export function resolveHoist(
    root: string,
    role: Role,
    given: string | null | undefined,
    cwd: string
): Located {
    const lib = LIBS[role];
    const found = locateCheckout(root, lib, given, cwd);
    if (!found.path) {
        const hint = given ? '' : `. Pass --${lib} PATH to pick a checkout`;
        return {path: null, problem: found.problem + hint};
    }
    const p = found.path;
    if (role === 'client') {
        if (readJson(path.join(p, 'package.json'))?.name !== '@xh/hoist') {
            return {
                path: null,
                problem: `${p} is not a hoist-react checkout (no package.json for @xh/hoist)`
            };
        }
        if (!readText(path.join(root, 'client-app', 'package.json')).includes('startWithHoist')) {
            return {
                path: null,
                problem: 'needs a startWithHoist script in client-app/package.json'
            };
        }
    } else if (!isFile(path.join(p, 'settings.gradle'))) {
        return {path: null, problem: `${p} is not a hoist-core checkout (no settings.gradle)`};
    }
    if (p !== realpath(path.join(path.dirname(root), lib))) {
        const problem = envSupportProblem(root, role);
        if (problem) {
            return {
                path: null,
                problem: `this app can only use ../${lib}: ${problem}. Wanted ${p}`
            };
        }
    }
    return {path: p, problem: null};
}

export function checkInline(
    root: string,
    role: Role,
    given: string | null | undefined,
    cwd: string
) {
    const {path: p, problem} = resolveHoist(root, role, given, cwd);
    return p ?? fail(`inline ${role}: ${problem}`);
}

/** Why the app's client can't take XH_INLINE_PACKAGES, or null if it can. */
export function packagesSupportProblem(root: string): string | null {
    const devUtils = realpath(
        path.join(root, 'client-app', 'node_modules', '@xh', 'hoist-dev-utils')
    );
    for (const dir of [devUtils, path.join(devUtils, 'lib')]) {
        let names: string[];
        try {
            names = fs.readdirSync(dir).filter(n => /\.m?js$/.test(n));
        } catch {
            continue;
        }
        if (names.some(n => readText(path.join(dir, n)).includes(PACKAGES_VAR))) return null;
    }
    return `its installed @xh/hoist-dev-utils doesn't read ${PACKAGES_VAR} (needs 16.4.0 or later)`;
}

const PACKAGE_NAME = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/;

/** {name: checkout} for --inline-package NAME[=PATH] specs. Fails on a bad one. */
export function resolvePackages(
    root: string,
    specs: string[],
    cwd: string
): Record<string, string> {
    const ret: Record<string, string> = {};
    for (const spec of specs) {
        const eq = spec.indexOf('=');
        const name = (eq < 0 ? spec : spec.slice(0, eq)).trim();
        const given = eq < 0 ? null : spec.slice(eq + 1).trim();
        if (!PACKAGE_NAME.test(name)) fail(`--inline-package takes NAME[=PATH], not '${spec}'`);
        if (name === '@xh/hoist') {
            fail(
                'run hoist-react inline with --inline-client or --hoist-react, not --inline-package'
            );
        }
        if (name in ret) fail(`--inline-package lists ${name} twice`);
        const lib = name.split('/').pop()!;
        const {path: p, problem} = locateCheckout(root, lib, given, cwd);
        if (!p) {
            fail(
                `inline package ${name}: ${problem}. Pass --inline-package ${name}=PATH to pick a checkout`
            );
        }
        if (p.includes(',')) {
            fail(`inline package ${name}: ${PACKAGES_VAR} can't hold a path with a comma: ${p}`);
        }
        const found = readJson(path.join(p, 'package.json'))?.name;
        if (found !== name) {
            fail(
                `inline package ${name}: ${p} holds ` +
                    (found ? `${found}, not ${name}` : 'no package.json')
            );
        }
        ret[name] = p;
    }
    if (Object.keys(ret).length) {
        const problem = packagesSupportProblem(root);
        if (problem) fail(`inline packages: ${problem}`);
    }
    return ret;
}

/** The package manager a checkout uses, from its lockfile. */
export function packageManager(dir: string): 'pnpm' | 'yarn' | 'npm' {
    if (isFile(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (isFile(path.join(dir, 'package-lock.json'))) return 'npm';
    return 'pnpm';
}

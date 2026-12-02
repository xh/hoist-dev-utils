/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * Local checkouts: the packages a repo builds, tests and type-checks from a local checkout, in
 * place of their installed releases. They come from one file at the repo root,
 * `xh-checkouts.local.json`, which git ignores. It maps a package id to a checkout path, relative
 * to the file:
 *
 *      {"@xh/hoist": "../hoist-react-worktrees/my-branch", "io.xh:hoist-core": "../hoist-core"}
 *
 * An npm id builds from its checkout. A Gradle id (`group:name`) is a build that the app's
 * settings.gradle includes. `XH_CHECKOUTS=off` ignores the file for one run.
 *
 * Every reader uses this module: configureRsbuild(), configureVitest(), `xh-checkouts` and
 * `xh-server`. Plain Node with no dependencies, so any script can use it.
 */

const fs = require('fs'),
    os = require('os'),
    path = require('path');

const CHECKOUTS_FILE = 'xh-checkouts.local.json',
    /** Set to 'off' to ignore the checkouts file. */
    CHECKOUTS_VAR = 'XH_CHECKOUTS',
    HOIST = '@xh/hoist',
    HOIST_CORE = 'io.xh:hoist-core',
    /** Repo names that stand for an id that is hard to guess. */
    SHORT_NAMES = {'hoist-react': HOIST, 'hoist-core': HOIST_CORE},
    NPM_ID = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/,
    GRADLE_ID = /^[\w.-]+:[\w.-]+$/;

/**
 * Read the checkouts file for a folder, and check each entry. Never throws, for tools that report
 * problems rather than stop on them.
 *
 * @param {Object} opts
 * @param {string} opts.start - the folder to look up from, such as an app's client-app.
 * @param {Object} [opts.env] - the environment, process.env by default.
 * @returns {{repo: string, file: ?string, off: boolean, problem: ?string, entries: Object[]}} -
 *      file is null when there is none, or when it is ignored. problem says why the file cannot
 *      be read. Each entry is `{id, path, problem}`, path absolute.
 */
function inspectCheckouts({start, env = process.env}) {
    start = path.resolve(start);
    const repo = repoRoot(start),
        off = String(env[CHECKOUTS_VAR] ?? '').toLowerCase() === 'off',
        file = off ? null : fileIn(repo),
        ret = {repo, file, off, problem: null, entries: []};
    if (!file) return ret;

    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        ret.problem = `${file} is not valid JSON: ${e.message}`;
        return ret;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        ret.problem = `${file} must hold an object that maps package ids to checkout paths.`;
        return ret;
    }
    for (const [id, p] of Object.entries(data)) {
        if (!isNpmId(id) && !isGradleId(id)) {
            ret.problem = `${file} lists "${id}", which is not an npm package or a Gradle group:name.`;
            return ret;
        }
        if (typeof p !== 'string' || !p) {
            ret.problem = `${file} maps "${id}" to ${JSON.stringify(p)}, which is not a path.`;
            return ret;
        }
        const abs = realpath(path.resolve(repo, p));
        ret.entries.push({id, path: abs, problem: checkoutProblem(id, abs)});
    }
    return ret;
}

/**
 * The checkouts for a build, test run or tool. Throws a one-line message for the first problem
 * with the file or an npm entry. A Gradle entry with a problem is left out: only Gradle reads it,
 * and reports it there.
 *
 * @returns {{repo: string, file: ?string, off: boolean, hoist: ?Object, packages: Object[],
 *      gradle: Object[]}} - hoist and each of packages and gradle are `{id, path}`.
 */
function resolveCheckouts({start, env = process.env}) {
    const {repo, file, off, problem, entries} = inspectCheckouts({start, env});
    if (problem) throw problem;
    const bad = entries.find(it => it.problem && !isGradleId(it.id));
    if (bad) throw `${bad.problem} Fix it in ${file}, or run xh-checkouts remove ${bad.id}.`;
    const all = entries.map(({id, path: p}) => ({id, path: p}));
    return {
        repo,
        file,
        off,
        hoist: all.find(it => it.id === HOIST) ?? null,
        packages: all.filter(it => it.id !== HOIST && isNpmId(it.id)),
        gradle: entries
            .filter(it => isGradleId(it.id) && !it.problem)
            .map(({id, path: p}) => ({id, path: p}))
    };
}

/** The path of one checkout, or null when the package comes from its installed release. */
function checkoutPath(id, {start = process.cwd(), env = process.env} = {}) {
    const ret = resolveCheckouts({start, env});
    return [ret.hoist, ...ret.packages, ...ret.gradle].find(it => it?.id === id)?.path ?? null;
}

/**
 * Where a checkout of a package usually is, for `xh-checkouts set` without a path. In a worktree
 * `<repo>-worktrees/<name>`: `<lib>-worktrees/<name>` beside it, if it exists. Otherwise the
 * sibling `<lib>` of the main checkout.
 */
function defaultCheckout(repo, id) {
    const lib = libName(id),
        parent = path.dirname(repo),
        inWorktree = path.basename(parent).endsWith('-worktrees'),
        dev = inWorktree ? path.dirname(parent) : parent;
    if (inWorktree) {
        const paired = path.join(dev, `${lib}-worktrees`, path.basename(repo));
        if (isDir(paired)) return paired;
    }
    return path.join(dev, lib);
}

/** Why a path cannot serve as a checkout of a package, or null if it can. */
function checkoutProblem(id, p) {
    if (!isDir(p)) return `${id}: ${p} does not exist.`;
    if (isGradleId(id)) {
        const builds = [
            'settings.gradle',
            'settings.gradle.kts',
            'build.gradle',
            'build.gradle.kts'
        ];
        return builds.some(f => fs.existsSync(path.join(p, f)))
            ? null
            : `${id}: ${p} holds no Gradle build.`;
    }
    let name;
    try {
        name = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')).name;
    } catch (e) {
        return `${id}: ${p} holds no package.json.`;
    }
    return name === id ? null : `${id}: ${p} holds "${name}" instead.`;
}

/** The id for a name as typed: a short name such as hoist-core, or the id itself. */
function idOf(name) {
    const id = SHORT_NAMES[name] ?? name;
    if (!isNpmId(id) && !isGradleId(id)) {
        throw `"${name}" is not a package id. Use an npm name such as @xh/hoist-chat-kit, a Gradle group:name, or hoist-react / hoist-core.`;
    }
    return id;
}

/**
 * The repo root at or above a folder: the first with a `.git`. Outside git, the app root: the
 * folder itself, or its parent for an app's client-app.
 */
function repoRoot(start) {
    start = path.resolve(start);
    for (let dir = start; ; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, '.git'))) return dir;
        if (path.dirname(dir) === dir) {
            return path.basename(start) === 'client-app' ? path.dirname(start) : start;
        }
    }
}

/** The checkouts file at a repo root, or null. */
function fileIn(repo) {
    const file = path.join(repo, CHECKOUTS_FILE);
    return fs.existsSync(file) ? file : null;
}

/** The library folder name for a package id: hoist-react for @xh/hoist, else the bare name. */
function libName(id) {
    return id === HOIST ? 'hoist-react' : id.split(/[/:]/).pop();
}

function isNpmId(id) {
    return NPM_ID.test(id);
}

function isGradleId(id) {
    return !id.startsWith('@') && GRADLE_ID.test(id);
}

function expandHome(p) {
    return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

function isDir(p) {
    try {
        return fs.statSync(p).isDirectory();
    } catch (e) {
        return false;
    }
}

function realpath(p) {
    try {
        return fs.realpathSync(p);
    } catch (e) {
        return p;
    }
}

module.exports = {
    CHECKOUTS_FILE,
    CHECKOUTS_VAR,
    HOIST,
    HOIST_CORE,
    inspectCheckouts,
    resolveCheckouts,
    checkoutPath,
    defaultCheckout,
    checkoutProblem,
    idOf,
    repoRoot,
    libName,
    isGradleId,
    expandHome
};

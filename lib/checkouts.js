/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * Local checkouts: which packages a repo builds, tests and type-checks from a local checkout, and
 * where each one lives. This module is the one place that decides it. configureRsbuild(),
 * configureVitest(), the `xh-checkouts` bin and `xh-server` all call resolveCheckouts().
 *
 * The answer comes from, in order of precedence:
 *   1. Environment variables, for one-off runs - see resolveCheckouts().
 *   2. The record: `xh-checkouts.local.json`, a gitignored file at the repo root. It maps a
 *      package id to a checkout path, relative to the file. A listed npm package builds inline. A
 *      listed Gradle id (`io.xh:hoist-core`) is a build the app's settings.gradle includes. A null
 *      value parks an entry: it is off, but stays in the file for easy toggling.
 *   3. Project config: packages a project requires inline, as a library whose dependencies have no
 *      release yet does. Its paths are defaults that the record overrides.
 *   4. For a package required inline with no path from the above: a paired worktree
 *      `<lib>-worktrees/<name>` beside the repo's worktree, else the sibling `../<lib>`.
 *
 * No bundler API, as for `lib/common.js`, and no dependencies, so any Node script can use it.
 */

const fs = require('fs'),
    os = require('os'),
    path = require('path');

const RECORD_FILE = 'xh-checkouts.local.json',
    /** Set to 'off' to ignore the record. Environment variables still apply. */
    CHECKOUTS_VAR = 'XH_CHECKOUTS',
    /** 'true' runs Hoist inline, 'false' never does, whatever the record says. */
    INLINE_HOIST_VAR = 'XH_INLINE_HOIST',
    /** A checkout for hoist-react, used in place of the record's. Turns inline Hoist on. */
    HOIST_REACT_PATH_VAR = 'XH_HOIST_REACT_PATH',
    /** A checkout for hoist-core, used in place of the record's. */
    HOIST_CORE_PATH_VAR = 'XH_HOIST_CORE_PATH',
    /** 'false' leaves hoist-core out, whatever the record says. */
    INLINE_HOIST_CORE_VAR = 'XH_INLINE_HOIST_CORE',
    /**
     * Packages to run inline, comma-separated, each `name` or `name=/abs/path`. Added to the record
     * and project config. 'false' drops the record's packages, but not Hoist or required ones.
     */
    INLINE_PACKAGES_VAR = 'XH_INLINE_PACKAGES';

const HOIST = '@xh/hoist',
    HOIST_CORE = 'io.xh:hoist-core',
    NPM_ID = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/,
    GRADLE_ID = /^[\w.-]+:[\w.-]+$/;

/**
 * Resolve the local checkouts for a build, test run or tool.
 *
 * @param {Object} opts
 * @param {string} opts.start - the folder to look up from: an app's client-app, or a library root.
 * @param {boolean} [opts.inlineHoist] - true when project config requires inline Hoist.
 * @param {{name: string, path: ?string}[]} [opts.packages] - packages project config requires
 *      inline, each with an optional default path.
 * @param {Object} [opts.env] - the environment, process.env by default.
 * @returns {{repo: string, file: ?string, off: boolean, hoist: ?Object, packages: Object[],
 *      gradle: Object[], parked: string[], warnings: string[]}} - hoist, each of packages and
 *      each of gradle are `{id, path, source}`. Source says where the path came from: 'record',
 *      'project', an environment variable's name, 'paired worktree' or 'sibling'.
 */
function resolveCheckouts({start, inlineHoist = false, packages = [], env = process.env}) {
    start = path.resolve(start);
    const repo = repoRoot(start),
        off = isOff(env[CHECKOUTS_VAR]),
        file = off ? null : findRecord(start, repo),
        entries = new Map(),
        parked = [],
        warnings = [];

    // The record.
    if (file) {
        for (const [id, p] of readRecord(file)) {
            if (p === null) parked.push(id);
            else entries.set(id, {id, path: p, source: 'record'});
        }
    }

    // Project config: required packages, with the record's paths winning over the defaults.
    const require = id => {
        if (!entries.has(id)) entries.set(id, {id, path: null, source: null});
    };
    if (inlineHoist) require(HOIST);
    for (const {name, path: p} of packages) {
        if (entries.has(name)) continue;
        entries.set(name, {
            id: name,
            path: p ? path.resolve(p) : null,
            source: p ? 'project' : null
        });
    }

    // Environment overrides.
    const pkgEnv = env[INLINE_PACKAGES_VAR];
    if (pkgEnv !== undefined && isOff(pkgEnv)) {
        const required = new Set(packages.map(it => it.name));
        for (const id of [...entries.keys()]) {
            if (id !== HOIST && !isGradleId(id) && !required.has(id)) entries.delete(id);
        }
    } else if (pkgEnv) {
        for (const spec of String(pkgEnv).split(',')) {
            const [name, p] = spec.split('=').map(s => s.trim());
            if (!name) continue;
            if (!NPM_ID.test(name))
                throw `${INLINE_PACKAGES_VAR} lists "${name}", which is not a package name.`;
            if (p)
                entries.set(name, {
                    id: name,
                    path: absolute(p, INLINE_PACKAGES_VAR),
                    source: INLINE_PACKAGES_VAR
                });
            else require(name);
        }
    }
    const hoistReactPath = env[HOIST_REACT_PATH_VAR];
    if (hoistReactPath) {
        entries.set(HOIST, {
            id: HOIST,
            path: absolute(hoistReactPath, HOIST_REACT_PATH_VAR),
            source: HOIST_REACT_PATH_VAR
        });
    }
    if (env[INLINE_HOIST_VAR] === 'true') require(HOIST);
    if (env[INLINE_HOIST_VAR] === 'false') entries.delete(HOIST);
    const hoistCorePath = env[HOIST_CORE_PATH_VAR];
    if (hoistCorePath) {
        entries.set(HOIST_CORE, {
            id: HOIST_CORE,
            path: absolute(hoistCorePath, HOIST_CORE_PATH_VAR),
            source: HOIST_CORE_PATH_VAR
        });
    }
    if (env[INLINE_HOIST_CORE_VAR] === 'false') entries.delete(HOIST_CORE);

    // Defaults for what is required but has no path.
    for (const entry of entries.values()) {
        if (entry.path) continue;
        const found = defaultCheckout(repo, libName(entry.id));
        Object.assign(entry, {path: found.path, source: found.source});
        if (found.warning) warnings.push(`${entry.id}: ${found.warning}`);
    }

    for (const entry of entries.values()) checkEntry(entry, file);
    const all = [...entries.values()].map(it => ({...it, path: realpath(it.path)}));
    return {
        repo,
        file,
        off,
        hoist: all.find(it => it.id === HOIST) ?? null,
        packages: all.filter(it => it.id !== HOIST && !isGradleId(it.id)),
        gradle: all.filter(it => isGradleId(it.id)),
        parked,
        warnings
    };
}

/** The path of one checkout, or null if it is not resolved as a local checkout. */
function checkoutPath(id, opts = {}) {
    const ret = resolveCheckouts({start: process.cwd(), ...opts});
    return [ret.hoist, ...ret.packages, ...ret.gradle].find(it => it?.id === id)?.path ?? null;
}

/**
 * The checkout a package uses when nothing names one. In a worktree `<repo>-worktrees/<name>`:
 * `<lib>-worktrees/<name>` beside it, else the main checkout's sibling, with a warning, as that
 * checkout likely holds another branch. In a main checkout: the sibling `../<lib>`.
 */
function defaultCheckout(repo, lib) {
    const parent = path.dirname(repo),
        inWorktree = path.basename(parent).endsWith('-worktrees'),
        dev = inWorktree ? path.dirname(parent) : parent,
        sibling = path.join(dev, lib);
    if (!inWorktree) return {path: sibling, source: 'sibling'};

    const paired = path.join(dev, `${lib}-worktrees`, path.basename(repo));
    if (isDir(paired)) return {path: paired, source: 'paired worktree'};
    return {
        path: sibling,
        source: 'sibling',
        warning:
            `${repo} is a worktree, but this uses the main checkout ${sibling}, which may be on ` +
            `another branch. List the checkout to use in ${RECORD_FILE}.`
    };
}

/** The repo root at or above a folder: the first with a `.git`, else the folder's parent. */
function repoRoot(start) {
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
        if (fs.existsSync(path.join(dir, '.git'))) return dir;
        if (path.dirname(dir) === dir) return path.dirname(path.resolve(start));
    }
}

/** The record at or above a folder, up to the repo root, or null. */
function findRecord(start, repo = repoRoot(start)) {
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
        const file = path.join(dir, RECORD_FILE);
        if (fs.existsSync(file)) return file;
        if (dir === repo || path.dirname(dir) === dir) return null;
    }
}

/** The record's entries as a Map of id to absolute path, or to null for a parked entry. */
function readRecord(file) {
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        throw `${file} is not valid JSON: ${e.message}`;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw `${file} must hold an object of package id to checkout path.`;
    }
    const ret = new Map();
    for (const [id, p] of Object.entries(data)) {
        if (!NPM_ID.test(id) && !isGradleId(id)) {
            throw `${file} lists "${id}", which is not a package name or a Gradle group:name id.`;
        }
        if (p !== null && typeof p !== 'string') {
            throw `${file}: "${id}" must map to a path, or to null to park it.`;
        }
        ret.set(id, p === null ? null : path.resolve(path.dirname(file), expandHome(p)));
    }
    return ret;
}

function checkEntry({id, path: p, source}, file) {
    const from = source === 'record' ? ` in ${file}` : ` (from ${source})`;
    if (!isDir(p)) {
        throw source === 'sibling' || source === 'paired worktree'
            ? `${id} found no checkout at ${p}. Clone it there, or list its checkout in ${RECORD_FILE}.`
            : `${id}${from} points at ${p}, which does not exist.`;
    }
    if (isGradleId(id)) {
        const gradle = [
            'settings.gradle',
            'settings.gradle.kts',
            'build.gradle',
            'build.gradle.kts'
        ];
        if (!gradle.some(f => fs.existsSync(path.join(p, f)))) {
            throw `${id}${from} points at ${p}, which holds no Gradle build.`;
        }
        return;
    }
    let name;
    try {
        name = JSON.parse(fs.readFileSync(path.join(p, 'package.json'), 'utf8')).name;
    } catch (e) {
        throw `${id}${from} points at ${p}, which holds no package.json.`;
    }
    if (name !== id) throw `${id}${from} points at ${p}, which holds "${name}" instead.`;
}

/** The library folder name for a package id: hoist-react for @xh/hoist, else the bare name. */
function libName(id) {
    return id === HOIST ? 'hoist-react' : id.split(/[/:]/).pop();
}

function isGradleId(id) {
    return !id.startsWith('@') && GRADLE_ID.test(id);
}

function isOff(val) {
    return ['off', 'false', '0'].includes(String(val ?? '').toLowerCase());
}

function absolute(p, varName) {
    const ret = expandHome(p);
    if (!path.isAbsolute(ret)) throw `${varName} must hold absolute paths - found "${p}".`;
    return ret;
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
    RECORD_FILE,
    CHECKOUTS_VAR,
    INLINE_HOIST_VAR,
    HOIST_REACT_PATH_VAR,
    HOIST_CORE_PATH_VAR,
    INLINE_HOIST_CORE_VAR,
    INLINE_PACKAGES_VAR,
    HOIST,
    HOIST_CORE,
    resolveCheckouts,
    checkoutPath,
    defaultCheckout,
    findRecord,
    readRecord,
    repoRoot,
    libName,
    isGradleId
};

/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * The `xh-checkouts` commands. Plain Node with no dependencies, as for lib/checkouts.js.
 */
const {spawnSync} = require('child_process'),
    fs = require('fs'),
    path = require('path'),
    {RECORD_FILE, resolveCheckouts} = require('./checkouts');

const HELP = `xh-checkouts: the local checkouts this repo builds, tests and type-checks against.

  xh-checkouts show [--json]       each checkout, its path and where the path came from
  xh-checkouts path <id>           one checkout's path, e.g. @xh/hoist. Exits 1 if not local.
  xh-checkouts install             install each listed npm checkout's dependencies
  xh-checkouts tsconfig            write tsconfig.local.json: tsconfig.json with the checkouts' paths
  xh-checkouts typecheck [ARGS]    write tsconfig.local.json, then run tsc with it

The checkouts come from ${RECORD_FILE} at the repo root, a gitignored file that maps a
package id to a checkout path, relative to the file:

  {"@xh/hoist": "../hoist-react-worktrees/my-branch", "io.xh:hoist-core": "../hoist-core"}

A listed npm package builds inline. A null value parks an entry. Environment variables override
the file for one run: XH_HOIST_REACT_PATH, XH_INLINE_HOIST, XH_INLINE_PACKAGES,
XH_HOIST_CORE_PATH, XH_INLINE_HOIST_CORE, and XH_CHECKOUTS=off to ignore the file.

This command sees only the file and the environment. Packages a project requires inline in its
build config are not shown.

Options for tsconfig and typecheck: --project FILE (default tsconfig.json), --out FILE (default
tsconfig.local.json). Arguments after typecheck that are not these go to tsc.`;

/** Run the CLI. Returns the exit code. */
function run(argv, {cwd = process.cwd(), env = process.env, out = console.log} = {}) {
    const [command, ...rest] = argv;
    try {
        switch (command) {
            case undefined:
            case 'help':
            case '--help':
            case '-h':
                out(HELP);
                return 0;
            case 'show':
                return show(cwd, env, rest.includes('--json'), out);
            case 'path': {
                if (!rest[0]) throw 'path needs a package id, e.g. @xh/hoist';
                const p = entriesOf(resolveCheckouts({start: cwd, env})).find(
                    it => it.id === rest[0]
                )?.path;
                if (p) out(p);
                return p ? 0 : 1;
            }
            case 'install':
                return install(cwd, env, out);
            case 'tsconfig': {
                const {project, outFile} = tsOptions(rest, cwd);
                writeTsconfig({project, outFile, checkouts: resolveCheckouts({start: cwd, env})});
                out(`Wrote ${outFile}`);
                return 0;
            }
            case 'typecheck':
                return typecheck(rest, cwd, env, out);
            default:
                throw `unknown command '${command}'. See xh-checkouts --help`;
        }
    } catch (e) {
        console.error(`xh-checkouts: ${e?.message ?? e}`);
        return 1;
    }
}

function entriesOf(ret) {
    return [ret.hoist, ...ret.packages, ...ret.gradle].filter(Boolean);
}

function show(cwd, env, asJson, out) {
    const ret = resolveCheckouts({start: cwd, env});
    if (asJson) {
        out(JSON.stringify(ret, null, 2));
        return 0;
    }
    out(
        ret.file
            ? `Record: ${ret.file}`
            : ret.off
              ? 'Record: off (XH_CHECKOUTS)'
              : `Record: none (no ${RECORD_FILE})`
    );
    const all = entriesOf(ret);
    if (!all.length) out('No local checkouts: every package comes from its installed release.');
    all.forEach(it => out(`  ${it.id}  ${it.path}  (${it.source})`));
    ret.parked.forEach(id => out(`  ${id}  parked`));
    ret.warnings.forEach(w => out(`Warning: ${w}`));
    return 0;
}

/** Install the dependencies of each npm checkout, with the package manager its lockfile names. */
function install(cwd, env, out) {
    const ret = resolveCheckouts({start: cwd, env}),
        npm = [ret.hoist, ...ret.packages].filter(Boolean);
    for (const {id, path: dir} of npm) {
        const pm = packageManager(dir);
        out(`xh-checkouts: ${pm} install in ${dir} (${id})`);
        const res = spawnSync(pm, ['install'], {
            cwd: dir,
            stdio: 'inherit',
            shell: process.platform === 'win32'
        });
        if (res.status !== 0) throw `${pm} install failed in ${dir}`;
    }
    return 0;
}

function packageManager(dir) {
    if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (fs.existsSync(path.join(dir, 'package-lock.json'))) return 'npm';
    return 'pnpm';
}

function tsOptions(args, cwd) {
    let project = 'tsconfig.json',
        outFile = 'tsconfig.local.json';
    const rest = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--project') project = args[++i];
        else if (args[i] === '--out') outFile = args[++i];
        else rest.push(args[i]);
    }
    if (!project || !outFile) throw '--project and --out need a file';
    return {project: path.resolve(cwd, project), outFile: path.resolve(cwd, outFile), rest};
}

/**
 * Write a tsconfig that extends the project's and maps each npm checkout to its local path. A
 * config's own paths replace those it extends, so the base paths are carried over, made absolute.
 * References are not inherited: carry them over too, less any to an installed copy of a package
 * that now comes from a checkout.
 */
function writeTsconfig({project, outFile, checkouts}) {
    const base = readJsonc(project),
        baseDir = path.dirname(project),
        outDir = path.dirname(outFile),
        opts = base.compilerOptions ?? {},
        pathsDir = opts.baseUrl ? path.resolve(baseDir, opts.baseUrl) : baseDir,
        npm = [checkouts.hoist, ...checkouts.packages].filter(Boolean),
        ids = new Set(npm.map(it => it.id)),
        paths = {};

    for (const [key, targets] of Object.entries(opts.paths ?? {})) {
        if (ids.has(key) || ids.has(key.replace(/\/\*$/, ''))) continue;
        paths[key] = targets.map(t => path.resolve(pathsDir, t));
    }
    for (const {id, path: dir} of npm) {
        paths[id] = [dir];
        paths[`${id}/*`] = [path.join(dir, '*')];
    }
    const references = (base.references ?? [])
        .map(r => path.resolve(baseDir, r.path))
        .filter(
            p => ![...ids].some(id => p.split(path.sep).join('/').endsWith(`node_modules/${id}`))
        )
        .map(p => ({path: relative(outDir, p)}));

    const config = {
        extends: relative(outDir, project),
        compilerOptions: {paths},
        ...(references.length ? {references} : {})
    };
    const header =
        `// Generated by xh-checkouts from ${path.basename(project)} and ` +
        `${checkouts.file ? path.basename(checkouts.file) : 'the environment'}. Do not edit.\n`;
    fs.writeFileSync(outFile, header + JSON.stringify(config, null, 4) + '\n');
}

function typecheck(args, cwd, env, out) {
    const {project, outFile, rest} = tsOptions(args, cwd);
    writeTsconfig({project, outFile, checkouts: resolveCheckouts({start: cwd, env})});
    out(`xh-checkouts: tsc -p ${path.basename(outFile)}`);
    const tsc = findTsc(path.dirname(project)),
        res = spawnSync(process.execPath, [tsc, '-p', outFile, ...rest], {cwd, stdio: 'inherit'});
    return res.status ?? 1;
}

function findTsc(dir) {
    let pkgFile;
    try {
        pkgFile = require.resolve('typescript/package.json', {paths: [dir]});
    } catch (e) {
        throw `found no typescript package from ${dir}. Add it to the project's devDependencies.`;
    }
    const bin = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).bin,
        tsc = typeof bin === 'string' ? bin : bin?.tsc;
    if (!tsc) throw `the typescript package at ${path.dirname(pkgFile)} has no tsc bin`;
    return path.resolve(path.dirname(pkgFile), tsc);
}

function relative(from, to) {
    const ret = path.relative(from, to).split(path.sep).join('/');
    return ret.startsWith('.') ? ret : `./${ret}`;
}

/** Parse JSON with comments and trailing commas, as tsconfig files allow. */
function readJsonc(file) {
    const text = fs.readFileSync(file, 'utf8');
    let ret = '',
        inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i],
            next = text[i + 1];
        if (inString) {
            ret += c;
            if (c === '\\') ret += text[++i];
            else if (c === '"') inString = false;
        } else if (c === '"') {
            inString = true;
            ret += c;
        } else if (c === '/' && next === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            ret += '\n';
        } else if (c === '/' && next === '*') {
            i = text.indexOf('*/', i + 2);
            if (i < 0) break;
            i++;
        } else {
            ret += c;
        }
    }
    try {
        return JSON.parse(ret.replace(/,(\s*[}\]])/g, '$1'));
    } catch (e) {
        throw `${file} is not valid JSON: ${e.message}`;
    }
}

module.exports = {run, writeTsconfig, readJsonc, HELP};

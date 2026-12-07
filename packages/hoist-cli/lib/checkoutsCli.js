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
    {
        CHECKOUTS_FILE,
        CHECKOUTS_VAR,
        checkoutProblem,
        defaultCheckout,
        expandHome,
        HOIST,
        idOf,
        inspectCheckouts,
        repoRoot,
        resolveCheckouts
    } = require('./checkouts');

const HELP = `xh-checkouts: the local checkouts a repo builds, tests and type-checks against.

  xh-checkouts show                  each checkout, its path and its branch
  xh-checkouts set ID [PATH]         build ID from the checkout at PATH
  xh-checkouts remove ID             build ID from its installed release again
  xh-checkouts install               install each npm checkout's dependencies
  xh-checkouts tsconfig              write tsconfig.local.json: tsconfig.json with the checkouts
  xh-checkouts typecheck [ARGS]      write tsconfig.local.json, then run tsc with it

The checkouts live in ${CHECKOUTS_FILE} at the repo root. Keep it out of git. It maps a
package id to a checkout path, relative to the file:

  {"@xh/hoist": "../hoist-react-worktrees/my-branch", "io.xh:hoist-core": "../hoist-core"}

ID is an npm package name or a Gradle group:name. hoist-react and hoist-core also work.
Without PATH, set uses <lib>-worktrees/<name> beside a worktree <repo>-worktrees/<name>, if it
exists, else the sibling <lib> of the main checkout. Restart a running dev server after a change.

Options:
  --dir DIR                  act on the repo that holds DIR, not the current folder
  --project FILE, --out FILE tsconfig and typecheck: the config to extend (tsconfig.json) and the
                             file to write (tsconfig.local.json). Other typecheck args go to tsc.

${CHECKOUTS_VAR}=off ignores the file for one run.`;

/** Run the CLI. Returns the exit code. */
function run(argv, {cwd = process.cwd(), env = process.env, out = console.log} = {}) {
    try {
        const {command, args, dir} = parseArgs(argv, cwd);
        switch (command) {
            case 'help':
                out(HELP);
                return 0;
            case 'show':
                noArgs(command, args);
                return show(dir, env, out);
            case 'set':
                return set(args, dir, cwd, out);
            case 'remove':
                return remove(args, dir, out);
            case 'install':
                noArgs(command, args);
                return install(dir, env, out);
            case 'tsconfig': {
                const {project, outFile, rest} = tsOptions(args, dir);
                noArgs(command, rest);
                writeTsconfig({project, outFile, checkouts: resolveCheckouts({start: dir, env})});
                out(`Wrote ${outFile}`);
                return 0;
            }
            case 'typecheck':
                return typecheck(args, dir, env, out);
            default:
                throw `unknown command '${command}'. See xh-checkouts --help`;
        }
    } catch (e) {
        console.error(`xh-checkouts: ${e?.message ?? e}`);
        return 1;
    }
}

/** The command, its other arguments, and the folder --dir names (else cwd). */
function parseArgs(argv, cwd) {
    const args = [];
    let dir = cwd,
        command = null;
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--dir') {
            if (!argv[i + 1]) throw '--dir needs a folder';
            dir = path.resolve(cwd, expandHome(argv[++i]));
        } else if (a.startsWith('--dir=')) {
            dir = path.resolve(cwd, expandHome(a.slice(6)));
        } else if (command === null && ['-h', '--help'].includes(a)) {
            command = 'help';
        } else if (command === null) {
            command = a;
        } else {
            args.push(a);
        }
    }
    return {command: command ?? 'help', args, dir};
}

function noArgs(command, args) {
    if (args.length) throw `${command} takes no argument '${args[0]}'. See xh-checkouts --help`;
}

function show(dir, env, out) {
    const ret = inspectCheckouts({start: dir, env});
    if (ret.off) out(`${CHECKOUTS_VAR}=off: ignoring ${path.join(ret.repo, CHECKOUTS_FILE)}`);
    else if (!ret.file) out(`No ${CHECKOUTS_FILE} in ${ret.repo}.`);
    else out(`${ret.file}:`);
    if (ret.problem) throw ret.problem;
    if (!ret.entries.length) out('Every package comes from its installed release.');
    for (const {id, path: p, problem} of ret.entries) {
        out(problem ? `  ${problem}` : `  ${id}  ${p} @ ${branchOf(p)}`);
    }
    return ret.entries.some(it => it.problem) ? 1 : 0;
}

function set(args, dir, cwd, out) {
    const [name, given, ...extra] = args;
    if (!name) throw 'set needs a package id, such as hoist-react or @xh/hoist-chat-kit';
    if (extra.length) throw `set takes an id and a path, not '${extra[0]}'`;
    const id = idOf(name),
        repo = repoRoot(dir),
        target = given ? path.resolve(cwd, expandHome(given)) : defaultCheckout(repo, id),
        problem = checkoutProblem(id, target);
    if (problem) throw given ? problem : `${problem} Pass the checkout's path.`;

    const {file, data} = readFile(repo);
    data[id] = relative(repo, fs.realpathSync(target));
    writeFile(file, data);
    out(`${id}: ${fs.realpathSync(target)} @ ${branchOf(target)}`);
    warnIfTracked(repo, file, out);
    return 0;
}

function remove(args, dir, out) {
    const [name, ...extra] = args;
    if (!name) throw 'remove needs a package id, such as hoist-react or @xh/hoist-chat-kit';
    if (extra.length) throw `remove takes one id, not '${extra[0]}'`;
    const id = idOf(name),
        {file, data} = readFile(repoRoot(dir));
    if (!(id in data)) {
        out(`${id} is not in ${file}.`);
        return 0;
    }
    delete data[id];
    if (Object.keys(data).length) writeFile(file, data);
    else fs.rmSync(file);
    out(`${id}: from its installed release.`);
    return 0;
}

/** The checkouts file of a repo and its entries. Empty when there is no file yet. */
function readFile(repo) {
    const file = path.join(repo, CHECKOUTS_FILE);
    if (!fs.existsSync(file)) return {file, data: {}};
    let data;
    try {
        data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        throw `${file} is not valid JSON: ${e.message}`;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw `${file} must hold an object that maps package ids to checkout paths.`;
    }
    return {file, data};
}

function writeFile(file, data) {
    fs.writeFileSync(file, JSON.stringify(data, null, 4) + '\n');
}

/** Warn when git would commit the checkouts file: its paths are local to this machine. */
function warnIfTracked(repo, file, out) {
    const res = spawnSync('git', ['-C', repo, 'check-ignore', '-q', file], {stdio: 'ignore'});
    if (res.status === 1) out(`Warning: add ${CHECKOUTS_FILE} to ${repo}/.gitignore.`);
}

function branchOf(dir) {
    const res = spawnSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
    });
    return res.status === 0 ? res.stdout.trim() : '?';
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
 *
 * The config only checks types. A library's config may emit declarations, which would write a
 * .d.ts beside each checkout source, and its rootDir and composite would reject those sources as
 * outside the project. So emit is off, and the options that emit or limit sources are reset.
 *
 * A checkout's own node_modules holds a second copy of its peers, such as Hoist and React. Its
 * source would get its types from there, and tsc would report each type from Hoist or React as
 * not assignable to the app's. So the peers and Hoist map to one copy, as the build shares them.
 * See sharedPaths().
 */
function writeTsconfig({project, outFile, checkouts}) {
    const base = readJsonc(project),
        baseDir = path.dirname(project),
        outDir = path.dirname(outFile),
        opts = base.compilerOptions ?? {},
        pathsDir = opts.baseUrl ? path.resolve(baseDir, opts.baseUrl) : baseDir,
        npm = [checkouts.hoist, ...checkouts.packages].filter(Boolean),
        ids = new Set(npm.map(it => it.id)),
        mapped = {};

    for (const {id, path: dir} of npm) {
        mapped[id] = [dir];
        mapped[`${id}/*`] = [path.join(dir, '*')];
    }
    Object.assign(mapped, sharedPaths({appDir: baseDir, checkouts, ids}));

    const paths = {};
    for (const [key, targets] of Object.entries(opts.paths ?? {})) {
        if (!mapped[key]) paths[key] = targets.map(t => path.resolve(pathsDir, t));
    }
    Object.assign(paths, mapped);
    const references = (base.references ?? [])
        .map(r => path.resolve(baseDir, r.path))
        .filter(
            p => ![...ids].some(id => p.split(path.sep).join('/').endsWith(`node_modules/${id}`))
        )
        .map(p => ({path: relative(outDir, p)}));

    const config = {
        extends: relative(outDir, project),
        compilerOptions: {
            noEmit: true,
            composite: false,
            emitDeclarationOnly: false,
            declarationDir: null,
            rootDir: null,
            paths
        },
        ...(references.length ? {references} : {})
    };
    const header =
        `// Generated by xh-checkouts from ${path.basename(project)} and ` +
        `${checkouts.file ? path.basename(checkouts.file) : 'no checkouts file'}. Do not edit.\n`;
    fs.writeFileSync(outFile, header + JSON.stringify(config, null, 4) + '\n');
}

/**
 * Paths for the packages a companion checkout shares with the app: Hoist and each of its peers. As
 * in the build, each maps to the app's copy, else to the copy Hoist loads, and a package that is
 * itself a checkout keeps its checkout. A peer found in neither resolves as usual.
 */
function sharedPaths({appDir, checkouts, ids}) {
    if (!checkouts.packages.length) return {};
    const hoistDir = checkouts.hoist?.path ?? findPackage(HOIST, appDir),
        names = new Set([HOIST]),
        ret = {};
    for (const {path: dir} of checkouts.packages) {
        const pkg = readJson(path.join(dir, 'package.json'));
        Object.keys(pkg?.peerDependencies ?? {}).forEach(name => names.add(name));
    }
    for (const name of names) {
        if (ids.has(name)) continue;
        const dir = findShared(name, appDir, hoistDir);
        if (!dir) continue;
        // A package with no types of its own gets them from its @types package, so map to that.
        const typesDir = hasOwnTypes(dir) ? null : findShared(typesName(name), appDir, hoistDir),
            target = typesDir ?? dir;
        ret[name] = [target];
        ret[`${name}/*`] = [path.join(target, '*')];
    }
    return ret;
}

/** The app's own copy of a package, else the one Hoist loads, by its real path, or null. */
function findShared(name, appDir, hoistDir) {
    const own = path.join(appDir, 'node_modules', name);
    if (fs.existsSync(path.join(own, 'package.json'))) return fs.realpathSync(own);
    return hoistDir ? findPackage(name, hoistDir) : null;
}

/** A package's real path as Node would find it from a folder, up the tree, or null. */
function findPackage(name, fromDir) {
    for (let dir = fromDir; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name);
        if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
        if (path.dirname(dir) === dir) return null;
    }
}

function hasOwnTypes(dir) {
    const pkg = readJson(path.join(dir, 'package.json')) ?? {};
    return !!(pkg.types || pkg.typings) || fs.existsSync(path.join(dir, 'index.d.ts'));
}

/** The @types package for a name: `react` is `@types/react`, `@scope/pkg` is `@types/scope__pkg`. */
function typesName(name) {
    return `@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`;
}

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        return null;
    }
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

/** A relative path with forward slashes, starting with ./ or ../, or an absolute path. */
function relative(from, to) {
    const rel = path.relative(from, to);
    if (path.isAbsolute(rel)) return rel; // On another Windows drive.
    const ret = rel.split(path.sep).join('/');
    return ret === '..' || ret.startsWith('../') ? ret : `./${ret}`;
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

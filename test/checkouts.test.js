/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

const assert = require('node:assert/strict'),
    fs = require('node:fs'),
    os = require('node:os'),
    path = require('node:path'),
    {after, describe, it} = require('node:test');

const {
    CHECKOUTS_FILE,
    defaultCheckout,
    idOf,
    inspectCheckouts,
    resolveCheckouts
} = require('../packages/hoist-cli/lib/checkouts');
const {run, readJsonc} = require('../packages/hoist-cli/lib/checkoutsCli');

//------------------------
// Fixtures - throwaway layouts under the OS temp dir.
//------------------------
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-checkouts-')));
after(() => fs.rmSync(tmpRoot, {recursive: true, force: true}));
let count = 0;

/** A dev folder with an app repo at `rel`, and checkouts at the given folders: {folder: id}. */
function makeDev(rel = 'app', checkouts = {}) {
    const dev = path.join(tmpRoot, `dev${++count}`),
        repo = path.join(dev, rel),
        client = path.join(repo, 'client-app');
    fs.mkdirSync(client, {recursive: true});
    fs.mkdirSync(path.join(repo, '.git'));
    for (const [folder, id] of Object.entries(checkouts)) {
        const dir = path.join(dev, folder);
        fs.mkdirSync(dir, {recursive: true});
        if (id.includes(':')) fs.writeFileSync(path.join(dir, 'settings.gradle'), '');
        else fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name: id}));
    }
    return {dev, repo, client};
}

/** The options each tsconfig.local.json sets so tsc only checks types. */
const TYPECHECK_ONLY = {
    noEmit: true,
    composite: false,
    emitDeclarationOnly: false,
    declarationDir: null,
    rootDir: null
};

const writeFile = (repo, data) =>
    fs.writeFileSync(
        path.join(repo, CHECKOUTS_FILE),
        typeof data === 'string' ? data : JSON.stringify(data)
    );
const readFile = repo => JSON.parse(fs.readFileSync(path.join(repo, CHECKOUTS_FILE), 'utf8'));

const cli = (argv, cwd) => {
    const lines = [],
        errors = [],
        error = console.error;
    console.error = msg => errors.push(msg);
    try {
        const code = run(argv, {cwd, env: {}, out: l => lines.push(l)});
        return {code, text: lines.join('\n'), err: errors.join('\n')};
    } finally {
        console.error = error;
    }
};

describe('resolveCheckouts', () => {
    it('finds nothing without a checkouts file', () => {
        const {client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        const ret = resolveCheckouts({start: client, env: {}});
        assert.deepEqual([ret.file, ret.hoist, ret.packages, ret.gradle], [null, null, [], []]);
    });

    it('reads each entry from the file at the repo root, relative to it', () => {
        const {dev, repo, client} = makeDev('app', {
            'hoist-react-worktrees/x': '@xh/hoist',
            kit: '@xh/hoist-chat-kit',
            'hoist-core': 'io.xh:hoist-core'
        });
        writeFile(repo, {
            '@xh/hoist': '../hoist-react-worktrees/x',
            '@xh/hoist-chat-kit': path.join(dev, 'kit'),
            'io.xh:hoist-core': '../hoist-core'
        });
        const ret = resolveCheckouts({start: client, env: {}});
        assert.equal(ret.file, path.join(repo, CHECKOUTS_FILE));
        assert.deepEqual(ret.hoist, {
            id: '@xh/hoist',
            path: path.join(dev, 'hoist-react-worktrees/x')
        });
        assert.deepEqual(ret.packages, [{id: '@xh/hoist-chat-kit', path: path.join(dev, 'kit')}]);
        assert.deepEqual(ret.gradle, [
            {id: 'io.xh:hoist-core', path: path.join(dev, 'hoist-core')}
        ]);
    });

    it('ignores the file with XH_CHECKOUTS=off', () => {
        const {repo, client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        writeFile(repo, {'@xh/hoist': '../hoist-react'});
        const ret = resolveCheckouts({start: client, env: {XH_CHECKOUTS: 'off'}});
        assert.deepEqual([ret.file, ret.off, ret.hoist], [null, true, null]);
    });

    it('fails fast on a bad file or entry, with one line that names the fix', () => {
        const {repo, client} = makeDev('app', {kit: '@xh/other', gradle: 'io.xh:x'});
        const fails = (data, re) => {
            writeFile(repo, data);
            assert.throws(
                () => resolveCheckouts({start: client, env: {}}),
                e => re.test(e) && !e.includes('\n')
            );
        };
        fails('{oops', /is not valid JSON/);
        fails([], /must hold an object/);
        fails({'Not A Name': '../x'}, /is not an npm package or a Gradle group:name/);
        fails({'@xh/kit': null}, /maps "@xh\/kit" to null, which is not a path/);
        fails({'@xh/kit': '../nope'}, /nope does not exist. Fix it in .*, or run xh-checkouts/);
        fails({'@xh/hoist-chat-kit': '../kit'}, /holds "@xh\/other" instead/);
        writeFile(repo, {'io.xh:hoist-core': '../kit'});
        assert.match(
            inspectCheckouts({start: client, env: {}}).entries[0].problem,
            /holds no Gradle build/
        );
    });

    it('leaves out a Gradle entry with a problem, which only Gradle reads', () => {
        const {repo, client} = makeDev('app');
        writeFile(repo, {'io.xh:hoist-core': '../moved'});
        assert.deepEqual(resolveCheckouts({start: client, env: {}}).gradle, []);
    });

    it('takes the app root as the repo outside git, from the app or its client-app', () => {
        const {repo, client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        fs.rmSync(path.join(repo, '.git'), {recursive: true});
        writeFile(repo, {'@xh/hoist': '../hoist-react'});
        for (const start of [repo, client]) {
            assert.equal(resolveCheckouts({start, env: {}}).file, path.join(repo, CHECKOUTS_FILE));
        }
    });

    it('reports problems without throwing, for status', () => {
        const {repo, client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        writeFile(repo, {'@xh/hoist': '../hoist-react', '@xh/kit': '../nope'});
        const ret = inspectCheckouts({start: client, env: {}});
        assert.equal(ret.problem, null);
        assert.deepEqual(
            ret.entries.map(it => [it.id, !!it.problem]),
            [
                ['@xh/hoist', false],
                ['@xh/kit', true]
            ]
        );
    });
});

describe('defaultCheckout and idOf', () => {
    it('pairs a worktree with a same-named library worktree, else takes the sibling', () => {
        const {dev, repo} = makeDev('app-worktrees/feat', {
            'hoist-react-worktrees/feat': '@xh/hoist'
        });
        const at = id => defaultCheckout(repo, id);
        assert.equal(at('@xh/hoist'), path.join(dev, 'hoist-react-worktrees/feat'));
        assert.equal(at('io.xh:hoist-core'), path.join(dev, 'hoist-core'));
        assert.equal(
            defaultCheckout(path.join(dev, 'main'), '@xh/hoist-chat-kit'),
            path.join(dev, 'hoist-chat-kit')
        );
    });

    it('maps the short names, and rejects what is not an id', () => {
        assert.equal(idOf('hoist-react'), '@xh/hoist');
        assert.equal(idOf('hoist-core'), 'io.xh:hoist-core');
        assert.equal(idOf('@acme/hoist-ext'), '@acme/hoist-ext');
        assert.equal(idOf('com.acme:acme-core'), 'com.acme:acme-core');
        assert.throws(() => idOf('Not An Id'), /is not a package id/);
    });
});

describe('xh-checkouts', () => {
    it('sets and removes checkouts, from any folder with --dir', () => {
        const {dev, repo, client} = makeDev('app', {
            'hoist-react': '@xh/hoist',
            'hoist-core': 'io.xh:hoist-core',
            kit: '@acme/kit'
        });
        assert.equal(cli(['set', 'hoist-react', '--dir', client], tmpRoot).code, 0);
        assert.equal(cli(['set', '--dir', repo, 'hoist-core'], tmpRoot).code, 0);
        assert.equal(cli(['set', '@acme/kit', path.join(dev, 'kit')], client).code, 0);
        assert.deepEqual(readFile(repo), {
            '@xh/hoist': '../hoist-react',
            'io.xh:hoist-core': '../hoist-core',
            '@acme/kit': '../kit'
        });

        assert.equal(cli(['remove', 'hoist-core'], client).code, 0);
        assert.equal(cli(['remove', 'hoist-core'], client).code, 0, 'removing twice is fine');
        assert.deepEqual(Object.keys(readFile(repo)), ['@xh/hoist', '@acme/kit']);
        cli(['remove', 'hoist-react'], client);
        cli(['remove', '@acme/kit'], client);
        assert.ok(!fs.existsSync(path.join(repo, CHECKOUTS_FILE)), 'an empty file is deleted');
    });

    it('refuses a set it cannot resolve, with one line on stderr', () => {
        const {client} = makeDev('app', {other: '@xh/other'});
        for (const argv of [
            ['set', 'hoist-react'],
            ['set', '@xh/hoist-chat-kit', '../../other'],
            ['set', 'Bad Id'],
            ['set']
        ]) {
            const {code, err} = cli(argv, client);
            assert.equal(code, 1, argv.join(' '));
            assert.match(err, /^xh-checkouts: [^\n]+$/);
        }
    });

    it('shows each checkout and its branch', () => {
        const {repo, client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        assert.match(cli(['show'], client).text, /No xh-checkouts.local.json in .*\nEvery package/);
        writeFile(repo, {'@xh/hoist': '../hoist-react', '@xh/kit': '../nope'});
        const {code, text} = cli(['show'], client);
        assert.equal(code, 1);
        assert.match(text, /@xh\/hoist {2}.*hoist-react @ /);
        assert.match(text, /\n {2}@xh\/kit: .*nope does not exist/);
    });

    it('writes a tsconfig that extends the project and maps each checkout', () => {
        const {dev, repo, client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        fs.writeFileSync(
            path.join(client, 'tsconfig.json'),
            `{
    // A comment, and a "string // with slashes".
    "compilerOptions": {
        "paths": {"@xh/hoist/*": ["../../hoist-react/*"], "~/*": ["./src/*"],},
    },
    "references": [{"path": "./node_modules/@xh/hoist"}, {"path": "./other"}]
}`
        );
        writeFile(repo, {'@xh/hoist': '../hoist-react'});
        assert.equal(cli(['tsconfig', '--dir', client], tmpRoot).code, 0);
        const out = fs.readFileSync(path.join(client, 'tsconfig.local.json'), 'utf8');
        assert.match(out, /^\/\/ Generated by xh-checkouts/);
        assert.deepEqual(readJsonc(path.join(client, 'tsconfig.local.json')), {
            extends: './tsconfig.json',
            compilerOptions: {
                ...TYPECHECK_ONLY,
                paths: {
                    '~/*': [path.join(client, 'src/*')],
                    '@xh/hoist': [path.join(dev, 'hoist-react')],
                    '@xh/hoist/*': [path.join(dev, 'hoist-react', '*')]
                }
            },
            references: [{path: './other'}]
        });
    });

    it('maps Hoist and the peers of a companion checkout to the shared copies', () => {
        const {dev, repo, client} = makeDev('app');
        const pkg = (dir, json, files = {}) => {
            fs.mkdirSync(dir, {recursive: true});
            fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
            for (const [f, text] of Object.entries(files))
                fs.writeFileSync(path.join(dir, f), text);
        };
        const appNm = path.join(client, 'node_modules'),
            kit = path.join(dev, 'kit');
        pkg(kit, {
            name: '@xh/kit',
            peerDependencies: {'@xh/hoist': '*', react: '*', mobx: '*', missing: '*'},
            peerDependenciesMeta: {missing: {optional: true}}
        });
        // The kit's own copies, which the paths must bypass.
        pkg(path.join(kit, 'node_modules/@xh/hoist'), {name: '@xh/hoist'});
        pkg(path.join(kit, 'node_modules/react'), {name: 'react'});
        // The app has Hoist and React with its types. Only Hoist has MobX.
        pkg(path.join(appNm, '@xh/hoist'), {name: '@xh/hoist', types: 'index.d.ts'});
        pkg(path.join(appNm, 'react'), {name: 'react', main: 'index.js'});
        pkg(path.join(appNm, '@types/react'), {name: '@types/react'}, {'index.d.ts': ''});
        pkg(path.join(appNm, '@xh/hoist/node_modules/mobx'), {name: 'mobx', types: 'm.d.ts'});
        fs.writeFileSync(
            path.join(client, 'tsconfig.json'),
            '{"compilerOptions": {"paths": {"react": ["./stale"]}}}'
        );
        writeFile(repo, {'@xh/kit': '../kit'});

        assert.equal(cli(['tsconfig', '--dir', client], tmpRoot).code, 0);
        const map = (id, dir) => ({[id]: [dir], [`${id}/*`]: [path.join(dir, '*')]});
        assert.deepEqual(readJsonc(path.join(client, 'tsconfig.local.json')).compilerOptions, {
            ...TYPECHECK_ONLY,
            paths: {
                ...map('@xh/kit', kit),
                ...map('@xh/hoist', path.join(appNm, '@xh/hoist')),
                ...map('react', path.join(appNm, '@types/react')),
                ...map('mobx', path.join(appNm, '@xh/hoist/node_modules/mobx'))
            }
        });
    });

    it('type-checks a library that emits declarations without writing into the checkout', () => {
        const {dev, repo, client} = makeDev('lib', {'hoist-react': '@xh/hoist'}),
            hoist = path.join(dev, 'hoist-react');
        fs.writeFileSync(path.join(hoist, 'index.ts'), 'export const foo: number = 1;\n');
        fs.mkdirSync(path.join(client, 'src'));
        fs.writeFileSync(
            path.join(client, 'src/a.ts'),
            "import {foo} from '@xh/hoist';\nexport const bar = foo + 1;\n"
        );
        fs.writeFileSync(
            path.join(client, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    composite: true,
                    emitDeclarationOnly: true,
                    declarationDir: './build/types',
                    rootDir: './src',
                    module: 'ES2022',
                    moduleResolution: 'bundler',
                    target: 'ES2022'
                },
                include: ['src']
            })
        );
        fs.mkdirSync(path.join(client, 'node_modules'));
        fs.symlinkSync(
            path.dirname(require.resolve('typescript/package.json')),
            path.join(client, 'node_modules/typescript')
        );
        writeFile(repo, {'@xh/hoist': '../hoist-react'});

        assert.equal(cli(['typecheck', '--dir', client], tmpRoot).code, 0);
        const written = fs
            .readdirSync(dev, {recursive: true})
            .filter(f => /\.(d\.ts|tsbuildinfo)$/.test(f) && !f.includes('node_modules'));
        assert.deepEqual(written, []);
    });

    it('reports an unknown command or argument as an error', () => {
        const {client} = makeDev('app');
        assert.equal(cli(['nope'], client).code, 1);
        assert.equal(cli(['show', 'extra'], client).code, 1);
        assert.equal(cli(['--help'], client).code, 0);
    });
});

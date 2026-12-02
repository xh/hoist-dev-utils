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

const {resolveCheckouts, RECORD_FILE} = require('../lib/checkouts');

//------------------------
// Fixtures - throwaway layouts under the OS temp dir.
//------------------------
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-checkouts-')));
after(() => fs.rmSync(tmpRoot, {recursive: true, force: true}));
let count = 0;

/** A dev folder with an app repo at `rel` and npm checkouts for the given names and folders. */
function makeDev(rel = 'app', checkouts = {}) {
    const dev = path.join(tmpRoot, `dev${++count}`),
        repo = path.join(dev, rel),
        client = path.join(repo, 'client-app');
    fs.mkdirSync(client, {recursive: true});
    fs.mkdirSync(path.join(repo, '.git'));
    for (const [folder, name] of Object.entries(checkouts)) {
        const dir = path.join(dev, folder);
        fs.mkdirSync(dir, {recursive: true});
        if (name.includes(':')) fs.writeFileSync(path.join(dir, 'settings.gradle'), '');
        else fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({name}));
    }
    return {dev, repo, client};
}

const writeRecord = (repo, data) =>
    fs.writeFileSync(path.join(repo, RECORD_FILE), JSON.stringify(data));

const summary = ret => ({
    hoist: ret.hoist && [ret.hoist.path, ret.hoist.source],
    packages: ret.packages.map(it => [it.id, it.path, it.source]),
    gradle: ret.gradle.map(it => [it.id, it.path, it.source])
});

describe('resolveCheckouts', () => {
    it('runs nothing inline with no record, project config or environment', () => {
        const {client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        assert.deepEqual(summary(resolveCheckouts({start: client, env: {}})), {
            hoist: null,
            packages: [],
            gradle: []
        });
    });

    it('takes every listed entry from the record at the repo root, relative to it', () => {
        const {dev, repo, client} = makeDev('app', {
            'hoist-react-worktrees/x': '@xh/hoist',
            kit: '@xh/hoist-chat-kit',
            'hoist-core': 'io.xh:hoist-core'
        });
        writeRecord(repo, {
            '@xh/hoist': '../hoist-react-worktrees/x',
            '@xh/hoist-chat-kit': path.join(dev, 'kit'),
            'io.xh:hoist-core': '../hoist-core',
            '@xh/parked': null
        });
        const ret = resolveCheckouts({start: client, env: {}});
        assert.equal(ret.file, path.join(repo, RECORD_FILE));
        assert.deepEqual(summary(ret), {
            hoist: [path.join(dev, 'hoist-react-worktrees/x'), 'record'],
            packages: [['@xh/hoist-chat-kit', path.join(dev, 'kit'), 'record']],
            gradle: [['io.xh:hoist-core', path.join(dev, 'hoist-core'), 'record']]
        });
        assert.deepEqual(ret.parked, ['@xh/parked']);
    });

    it('adds the packages project config requires, with the record path winning', () => {
        const {dev, repo, client} = makeDev('app', {
            'hoist-blueprints/blueprints': '@xh/hoist-blueprints',
            'bp-worktree': '@xh/hoist-blueprints',
            'hoist-chat-kit': '@xh/hoist-chat-kit'
        });
        writeRecord(repo, {'@xh/hoist-blueprints': '../bp-worktree'});
        const ret = resolveCheckouts({
            start: client,
            packages: [
                {name: '@xh/hoist-blueprints', path: path.join(dev, 'hoist-blueprints/blueprints')},
                {name: '@xh/hoist-chat-kit', path: null}
            ],
            env: {}
        });
        assert.deepEqual(summary(ret).packages, [
            ['@xh/hoist-blueprints', path.join(dev, 'bp-worktree'), 'record'],
            ['@xh/hoist-chat-kit', path.join(dev, 'hoist-chat-kit'), 'sibling']
        ]);
    });

    it('lets the environment override and switch entries', () => {
        const {dev, repo, client} = makeDev('app', {
            'hoist-react': '@xh/hoist',
            'other-hoist': '@xh/hoist',
            'hoist-chat-kit': '@xh/hoist-chat-kit',
            'hoist-core': 'io.xh:hoist-core'
        });
        writeRecord(repo, {
            '@xh/hoist-chat-kit': '../hoist-chat-kit',
            'io.xh:hoist-core': '../hoist-core'
        });
        const at = env => summary(resolveCheckouts({start: client, env}));

        assert.deepEqual(at({XH_INLINE_HOIST: 'true'}).hoist, [
            path.join(dev, 'hoist-react'),
            'sibling'
        ]);
        assert.deepEqual(at({XH_HOIST_REACT_PATH: path.join(dev, 'other-hoist')}).hoist, [
            path.join(dev, 'other-hoist'),
            'XH_HOIST_REACT_PATH'
        ]);
        assert.equal(
            at({XH_HOIST_REACT_PATH: path.join(dev, 'other-hoist'), XH_INLINE_HOIST: 'false'})
                .hoist,
            null
        );
        assert.deepEqual(at({XH_INLINE_PACKAGES: 'false'}).packages, []);
        assert.deepEqual(at({XH_INLINE_HOIST_CORE: 'false'}).gradle, []);
        assert.deepEqual(at({XH_CHECKOUTS: 'off'}), {hoist: null, packages: [], gradle: []});
    });

    it('pairs a worktree with a same-named library worktree, else warns', () => {
        const {dev, client} = makeDev('app-worktrees/feat', {
            'hoist-react': '@xh/hoist',
            'hoist-chat-kit-worktrees/feat': '@xh/hoist-chat-kit'
        });
        const ret = resolveCheckouts({
            start: client,
            inlineHoist: true,
            packages: [{name: '@xh/hoist-chat-kit', path: null}],
            env: {}
        });
        assert.deepEqual(summary(ret), {
            hoist: [path.join(dev, 'hoist-react'), 'sibling'],
            packages: [
                [
                    '@xh/hoist-chat-kit',
                    path.join(dev, 'hoist-chat-kit-worktrees/feat'),
                    'paired worktree'
                ]
            ],
            gradle: []
        });
        assert.equal(ret.warnings.length, 1);
        assert.match(
            ret.warnings[0],
            /^@xh\/hoist: .* is a worktree, but this uses the main checkout/
        );
    });

    it('fails fast on a bad record or a checkout that is missing or holds another package', () => {
        const {dev, repo, client} = makeDev('app', {kit: '@xh/other'});
        const fails = (data, re) => {
            fs.writeFileSync(
                path.join(repo, RECORD_FILE),
                typeof data === 'string' ? data : JSON.stringify(data)
            );
            assert.throws(
                () => resolveCheckouts({start: client, env: {}}),
                e => re.test(e)
            );
        };
        fails('{oops', /is not valid JSON/);
        fails([], /must hold an object/);
        fails({'Not A Name': '../x'}, /not a package name/);
        fails({'@xh/hoist-chat-kit': 3}, /must map to a path, or to null/);
        fails({'@xh/hoist-chat-kit': '../nope'}, /in .* points at .*nope, which does not exist/);
        fails({'@xh/hoist-chat-kit': '../kit'}, /holds "@xh\/other" instead/);
        fails({'io.xh:hoist-core': '../kit'}, /holds no Gradle build/);
        fs.rmSync(path.join(repo, RECORD_FILE));
        assert.throws(
            () => resolveCheckouts({start: client, inlineHoist: true, env: {}}),
            e => /@xh\/hoist found no checkout at .*hoist-react. Clone it there/.test(e)
        );
        assert.throws(
            () => resolveCheckouts({start: client, env: {XH_HOIST_REACT_PATH: 'relative/path'}}),
            e => /must hold absolute paths/.test(e)
        );
        assert.ok(dev);
    });
});

describe('xh-checkouts', () => {
    const {run, readJsonc} = require('../lib/checkoutsCli');
    const cli = (argv, cwd, env = {}) => {
        const lines = [];
        const code = run(argv, {cwd, env, out: l => lines.push(l)});
        return {code, text: lines.join('\n')};
    };

    it('shows each checkout and where it came from', () => {
        const {dev, repo, client} = makeDev('app', {'hoist-react': '@xh/hoist'});
        assert.match(cli(['show'], client).text, /Record: none[\s\S]*No local checkouts/);
        writeRecord(repo, {'@xh/hoist': '../hoist-react', '@xh/kit': null});
        const {text} = cli(['show'], client);
        assert.match(text, new RegExp(`@xh/hoist  ${path.join(dev, 'hoist-react')}  \\(record\\)`));
        assert.match(text, /@xh\/kit {2}parked/);
        assert.equal(cli(['path', '@xh/hoist'], client).text, path.join(dev, 'hoist-react'));
        assert.equal(cli(['path', '@xh/other'], client).code, 1);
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
        writeRecord(repo, {'@xh/hoist': '../hoist-react'});
        assert.equal(cli(['tsconfig'], client).code, 0);
        const out = fs.readFileSync(path.join(client, 'tsconfig.local.json'), 'utf8');
        assert.match(out, /^\/\/ Generated by xh-checkouts/);
        assert.deepEqual(readJsonc(path.join(client, 'tsconfig.local.json')), {
            extends: './tsconfig.json',
            compilerOptions: {
                paths: {
                    '~/*': [path.join(client, 'src/*')],
                    '@xh/hoist': [path.join(dev, 'hoist-react')],
                    '@xh/hoist/*': [path.join(dev, 'hoist-react', '*')]
                }
            },
            references: [{path: './other'}]
        });
    });

    it('reports errors without a stack', () => {
        const {repo, client} = makeDev('app');
        writeRecord(repo, {'@xh/hoist': '../nope'});
        assert.equal(cli(['show'], client).code, 1);
        assert.equal(cli(['nope'], client).code, 1);
    });
});

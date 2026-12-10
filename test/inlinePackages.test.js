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
    planInlinePackages,
    replacedAppAliases,
    withInlineCacheDigest
} = require('../lib/inlinePackages');

//------------------------
// Fixtures - throwaway layouts under the OS temp dir.
//------------------------
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-inline-pkgs-')));
let fixtureCount = 0;
after(() => fs.rmSync(tmpRoot, {recursive: true, force: true}));

function writePkg(dir, pkg) {
    fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
}

/**
 * A workspace dir holding an app at `app/client-app` with Hoist installed pnpm-style (a symlink
 * into a store holding Hoist's own dependencies), a hoist-react checkout, and sibling checkouts of
 * the given packages. Each package holds its peers and @xh/hoist in its own node_modules, as an
 * install of its devDependencies does.
 */
function makeWorkspace({
    hoistVersion = '91.0.0-SNAPSHOT.1794870436776',
    appDeps = {react: '19.3.1', 'react-dom': '19.3.1'},
    appPkgDeps = null,
    packages = {}
} = {}) {
    const ws = path.join(tmpRoot, `ws${++fixtureCount}`),
        appRoot = path.join(ws, 'app', 'client-app'),
        appNm = path.join(appRoot, 'node_modules'),
        store = path.join(appNm, '.pnpm', 'hoist', 'node_modules'),
        hoistInstalled = path.join(store, '@xh', 'hoist'),
        hoistCheckout = path.join(ws, 'hoist-react');

    writePkg(appRoot, {
        name: 'app',
        dependencies: appPkgDeps ?? Object.fromEntries(Object.keys(packages).map(n => [n, '*']))
    });
    Object.entries(appDeps).forEach(([name, version]) =>
        writePkg(path.join(appNm, name), {name, version})
    );
    writePkg(hoistInstalled, {name: '@xh/hoist', version: hoistVersion});
    writePkg(path.join(store, 'mobx'), {name: 'mobx', version: '6.15.0'});
    fs.mkdirSync(path.join(appNm, '@xh'), {recursive: true});
    fs.symlinkSync(hoistInstalled, path.join(appNm, '@xh', 'hoist'));
    writePkg(hoistCheckout, {name: '@xh/hoist', version: '91.0.0-SNAPSHOT'});

    const dirs = {};
    Object.entries(packages).forEach(([name, pkg]) => {
        const dir = path.join(ws, name.split('/').pop());
        writePkg(dir, {name, version: '1.0.0', ...pkg});
        ['@xh/hoist', ...Object.keys(pkg.peerDependencies ?? {})].forEach(dep =>
            writePkg(path.join(dir, 'node_modules', dep), {name: dep, version: '0.0.1-own-copy'})
        );
        dirs[name] = dir;
    });

    return {ws, appRoot, hoistInstalled, hoistCheckout, dirs};
}

/** Specs as the checkouts file gives them: `name` for the sibling checkout, or `name=/abs/path`. */
const specsOf = (w, names) =>
    names
        .split(',')
        .filter(Boolean)
        .map(entry => {
            const [name, p] = entry.split('=');
            return {name, path: p ?? path.join(w.ws, name.split('/').pop())};
        });

const plan = (w, names, {inlineHoist = false, extraSingletons} = {}) =>
    planInlinePackages({
        appRoot: w.appRoot,
        specs: specsOf(w, names),
        hoistPath: inlineHoist ? w.hoistCheckout : w.hoistInstalled,
        inlineHoist,
        extraSingletons
    });

const sharedMap = p => Object.fromEntries(p.shared.map(it => [it.name, it]));

const KIT = {
    peerDependencies: {'@xh/hoist': '>=91.0.0-SNAPSHOT', react: '^19.3.0', 'react-dom': '^19.3.0'},
    dependencies: {rxjs: '7.8.1', lodash: '^4.18.1'}
};

//------------------------
// Specs
//------------------------
describe('planInlinePackages', () => {
    describe('locating checkouts', () => {
        it('plans nothing when nothing is inline', () => {
            const w = makeWorkspace();
            assert.deepEqual(plan(w, ''), {packages: [], shared: [], warnings: []});
        });

        it('plans inline Hoist alone: the checkout, and the singletons the app installs', () => {
            const w = makeWorkspace({
                appDeps: {react: '19.3.1', 'ag-grid-react': '36.3.0', msw: '3.0.0'}
            });
            // A copy above the app - Node would find it, but the app does not install it.
            writePkg(path.join(w.ws, 'app', 'node_modules', 'react-dom'), {name: 'react-dom'});

            const p = plan(w, '', {inlineHoist: true, extraSingletons: ['msw']}),
                nm = path.join(w.appRoot, 'node_modules');
            assert.deepEqual(p, {
                packages: [],
                shared: [
                    {name: '@xh/hoist', dir: w.hoistCheckout, source: 'inline'},
                    {name: 'react', dir: path.join(nm, 'react'), source: 'app'},
                    {name: 'ag-grid-react', dir: path.join(nm, 'ag-grid-react'), source: 'app'},
                    {name: 'msw', dir: path.join(nm, 'msw'), source: 'app'}
                ],
                warnings: []
            });
        });

        it('defaults to a sibling of the app repo, named without the scope', () => {
            const w = makeWorkspace({packages: {'@xh/hoist-chat-kit': KIT}}),
                [kit] = plan(w, '@xh/hoist-chat-kit').packages;
            assert.equal(kit.path, w.dirs['@xh/hoist-chat-kit']);
            assert.equal(kit.nodeModules, path.join(kit.path, 'node_modules'));
        });

        it('takes an explicit path, e.g. a worktree, as its real path', () => {
            const w = makeWorkspace({packages: {'@xh/hoist-chat-kit': KIT}}),
                link = path.join(w.ws, 'kit-link');
            fs.symlinkSync(w.dirs['@xh/hoist-chat-kit'], link);
            const [kit] = plan(w, `@xh/hoist-chat-kit=${link}`).packages;
            assert.equal(kit.path, w.dirs['@xh/hoist-chat-kit']);
        });

        it('fails fast on a missing checkout', () => {
            const w = makeWorkspace();
            assert.throws(
                () => plan(w, '@xh/hoist-chat-kit=/no/such/dir'),
                /points at \/no\/such\/dir, which holds no package.json/
            );
        });

        it('fails fast on a checkout with dependencies but no node_modules', () => {
            const w = makeWorkspace({packages: {'@xh/hoist-chat-kit': KIT, 'acme-hoist': {}}});
            fs.rmSync(path.join(w.dirs['@xh/hoist-chat-kit'], 'node_modules'), {recursive: true});
            fs.rmSync(path.join(w.dirs['acme-hoist'], 'node_modules'), {recursive: true});
            assert.throws(
                () => plan(w, '@xh/hoist-chat-kit'),
                e => e.includes('has no node_modules') && e.includes('`xh-checkouts install`')
            );
            // No dependencies of its own, nothing to install.
            assert.equal(plan(w, 'acme-hoist').packages.length, 1);
        });

        it('fails fast when the checkout holds another package', () => {
            const w = makeWorkspace({packages: {'@xh/other': {}}});
            assert.throws(
                () => plan(w, `@xh/hoist-chat-kit=${w.dirs['@xh/other']}`),
                /holds "@xh\/other" instead/
            );
        });
    });

    describe('shared copies', () => {
        it("sends the kit's peers and Hoist to the app's copies, not the checkout's", () => {
            const w = makeWorkspace({packages: {'@xh/hoist-chat-kit': KIT}}),
                p = plan(w, '@xh/hoist-chat-kit'),
                shared = sharedMap(p);

            assert.deepEqual(shared['@xh/hoist-chat-kit'], {
                name: '@xh/hoist-chat-kit',
                dir: w.dirs['@xh/hoist-chat-kit'],
                source: 'inline'
            });
            // The installed Hoist, by its real path in the store - not the kit's devDependency.
            assert.deepEqual(shared['@xh/hoist'], {
                name: '@xh/hoist',
                dir: w.hoistInstalled,
                source: 'app'
            });
            assert.equal(shared.react.dir, path.join(w.appRoot, 'node_modules', 'react'));
            assert.equal(shared['react-dom'].source, 'app');
            // The kit's own dependencies are left to resolve from its checkout.
            assert.equal(shared.rxjs, undefined);
            assert.equal(shared.lodash, undefined);
            assert.deepEqual(p.warnings, []);
        });

        it('sends Hoist to the inline checkout under inline Hoist', () => {
            const w = makeWorkspace({packages: {'@xh/hoist-chat-kit': KIT}}),
                shared = sharedMap(plan(w, '@xh/hoist-chat-kit', {inlineHoist: true}));
            assert.deepEqual(shared['@xh/hoist'], {
                name: '@xh/hoist',
                dir: w.hoistCheckout,
                source: 'inline'
            });
        });

        it('shares the singletons and extras the app has, and skips those it lacks', () => {
            const w = makeWorkspace({
                    appDeps: {react: '19.3.1', 'react-dom': '19.3.1', 'ag-grid-react': '36.3.0'},
                    packages: {'@xh/hoist-chat-kit': KIT}
                }),
                shared = sharedMap(
                    plan(w, '@xh/hoist-chat-kit', {extraSingletons: ['msw', 'ag-grid-react']})
                );
            assert.equal(shared['ag-grid-react'].source, 'app');
            assert.equal(shared['ag-grid-community'], undefined);
            assert.equal(shared.msw, undefined);
        });

        // A checkout that sets the AG Grid license must set it on the app's copy.
        it('shares ag-grid-enterprise when a checkout installs its own copy', () => {
            const w = makeWorkspace({
                    appDeps: {react: '19.3.1', 'ag-grid-enterprise': '36.3.0'},
                    packages: {
                        'acme-hoist': {
                            peerDependencies: {'@xh/hoist': '*'},
                            devDependencies: {'ag-grid-enterprise': '36.3.0'}
                        }
                    }
                }),
                p = plan(w, 'acme-hoist');
            assert.deepEqual(sharedMap(p)['ag-grid-enterprise'], {
                name: 'ag-grid-enterprise',
                dir: path.join(w.appRoot, 'node_modules', 'ag-grid-enterprise'),
                source: 'app'
            });
            assert.deepEqual(p.warnings, []);
        });

        it("takes a peer the app does not install from Hoist's own dependencies", () => {
            const w = makeWorkspace({
                    packages: {'acme-hoist': {peerDependencies: {mobx: '^6'}}}
                }),
                shared = sharedMap(plan(w, 'acme-hoist'));
            assert.deepEqual(shared.mobx, {
                name: 'mobx',
                dir: path.join(path.dirname(path.dirname(w.hoistInstalled)), 'mobx'),
                source: 'hoist'
            });
        });

        it("shares Hoist's CodeMirror core: the app's copy, else Hoist's, else none", () => {
            const w = makeWorkspace({appDeps: {react: '19.3.1', '@codemirror/view': '6.44.2'}}),
                hoistNm = path.join(w.hoistCheckout, 'node_modules');
            ['@codemirror/state', '@codemirror/view'].forEach(name =>
                writePkg(path.join(hoistNm, name), {name})
            );
            // The app's @codemirror/autocomplete then gets the same state and view as Hoist.
            const shared = sharedMap(plan(w, '', {inlineHoist: true}));
            assert.deepEqual(shared['@codemirror/state'], {
                name: '@codemirror/state',
                dir: path.join(hoistNm, '@codemirror/state'),
                source: 'hoist'
            });
            assert.deepEqual(shared['@codemirror/view'], {
                name: '@codemirror/view',
                dir: path.join(w.appRoot, 'node_modules', '@codemirror/view'),
                source: 'app'
            });
            assert.equal(shared['@codemirror/language'], undefined);
        });

        it("ignores a stray copy of a peer above the app, for Hoist's own", () => {
            const w = makeWorkspace({packages: {'acme-hoist': {peerDependencies: {mobx: '^6'}}}});
            writePkg(path.join(w.ws, 'app', 'node_modules', 'mobx'), {name: 'mobx'});
            assert.equal(sharedMap(plan(w, 'acme-hoist')).mobx.source, 'hoist');
        });

        it('fails fast on a missing required peer, naming package, peer and where it looked', () => {
            const w = makeWorkspace({
                packages: {'acme-hoist': {peerDependencies: {'acme-charts': '^2'}}}
            });
            assert.throws(
                () => plan(w, 'acme-hoist'),
                e =>
                    e.startsWith('Inline package acme-hoist needs peer "acme-charts"') &&
                    e.includes(path.join(w.appRoot, 'node_modules')) &&
                    e.includes(w.hoistInstalled)
            );
        });

        it('skips a missing optional peer', () => {
            const w = makeWorkspace({
                    packages: {
                        'acme-hoist': {
                            peerDependencies: {'acme-charts': '^2'},
                            peerDependenciesMeta: {'acme-charts': {optional: true}}
                        }
                    }
                }),
                shared = sharedMap(plan(w, 'acme-hoist'));
            assert.equal(shared['acme-charts'], undefined);
        });
    });

    describe('an overlay that peers on the kit, both inline', () => {
        const overlay = {
            peerDependencies: {'@xh/hoist': '>=91', '@xh/hoist-chat-kit': '>=2', react: '^19'}
        };

        [false, true].forEach(inlineHoist => {
            it(`shares one Hoist and one kit, ${inlineHoist ? 'inline' : 'installed'} Hoist`, () => {
                const w = makeWorkspace({
                        appDeps: {
                            react: '19.3.1',
                            'react-dom': '19.3.1',
                            '@xh/hoist-chat-kit': '2.1.0'
                        },
                        packages: {
                            '@xh/hoist-chat-kit': {...KIT, version: '2.1.0'},
                            'acme-hoist-react': overlay
                        }
                    }),
                    // Listed overlay first - its peer on the kit must still reach the checkout.
                    p = plan(w, 'acme-hoist-react,@xh/hoist-chat-kit', {inlineHoist}),
                    shared = sharedMap(p);

                assert.deepEqual(
                    p.packages.map(it => it.name),
                    ['acme-hoist-react', '@xh/hoist-chat-kit']
                );
                assert.equal(shared['@xh/hoist-chat-kit'].dir, w.dirs['@xh/hoist-chat-kit']);
                assert.equal(shared['@xh/hoist-chat-kit'].source, 'inline');
                assert.equal(shared['acme-hoist-react'].dir, w.dirs['acme-hoist-react']);
                assert.equal(
                    shared['@xh/hoist'].dir,
                    inlineHoist ? w.hoistCheckout : w.hoistInstalled
                );
                assert.equal(shared.react.dir, path.join(w.appRoot, 'node_modules', 'react'));
                // Nothing shared from a checkout's own node_modules.
                p.shared.forEach(({dir}) =>
                    Object.values(w.dirs).forEach(d =>
                        assert.ok(!dir.startsWith(path.join(d, 'node_modules')), dir)
                    )
                );
                assert.deepEqual(p.warnings, []);
            });
        });
    });

    describe('warnings', () => {
        it('accepts a Hoist snapshot against a release floor and a snapshot floor', () => {
            ['>=89.3.1', '>=91.0.0-SNAPSHOT', '^91.0.0-SNAPSHOT'].forEach(range => {
                const w = makeWorkspace({
                    packages: {'@xh/hoist-chat-kit': {peerDependencies: {'@xh/hoist': range}}}
                });
                assert.deepEqual(plan(w, '@xh/hoist-chat-kit').warnings, [], range);
            });
        });

        it("warns when a peer range misses the version the app will run, inline Hoist's too", () => {
            const w = makeWorkspace({
                packages: {
                    '@xh/hoist-chat-kit': {
                        peerDependencies: {'@xh/hoist': '>=92', react: '^18 || ^19.4'}
                    }
                }
            });
            assert.deepEqual(plan(w, '@xh/hoist-chat-kit').warnings, [
                '@xh/hoist-chat-kit wants @xh/hoist ">=92", but the app will run ' +
                    '91.0.0-SNAPSHOT.1794870436776.',
                '@xh/hoist-chat-kit wants react "^18 || ^19.4", but the app will run 19.3.1.'
            ]);
            assert.match(
                plan(w, '@xh/hoist-chat-kit', {inlineHoist: true}).warnings[0],
                /will run 91.0.0-SNAPSHOT\.$/
            );
        });

        it('warns on a shared name or @xh package listed under dependencies', () => {
            const w = makeWorkspace({
                appPkgDeps: {'acme-hoist': '*', react: '^19'},
                packages: {
                    'acme-hoist': {
                        peerDependencies: {'@xh/hoist': '*'},
                        dependencies: {react: '^19', '@xh/hoist-chat-kit': '^2', zod: '^4'}
                    }
                }
            });
            assert.deepEqual(plan(w, 'acme-hoist').warnings, [
                'acme-hoist lists "react" in dependencies - it should be a peerDependency.',
                'acme-hoist lists "@xh/hoist-chat-kit" in dependencies - it should be a peerDependency.'
            ]);
        });

        it('allows a singleton under dependencies when the app does not list it', () => {
            const agGrid = {'ag-grid-community': '36.3.0', 'ag-grid-react': '36.3.0'},
                packages = {
                    'acme-hoist': {peerDependencies: {'@xh/hoist': '*'}, dependencies: agGrid}
                },
                appDeps = {react: '19.3.1', 'react-dom': '19.3.1', ...agGrid};
            // The app's node_modules holds the package's copy, hoisted.
            assert.deepEqual(plan(makeWorkspace({appDeps, packages}), 'acme-hoist').warnings, []);

            // The app lists it too, so two packages own it.
            const w = makeWorkspace({
                appDeps,
                appPkgDeps: {'acme-hoist': '*', 'ag-grid-react': '36.3.0'},
                packages
            });
            assert.deepEqual(plan(w, 'acme-hoist').warnings, [
                'acme-hoist lists "ag-grid-react" in dependencies - it should be a peerDependency.'
            ]);
        });

        it("warns when the app's package.json does not list the package", () => {
            const w = makeWorkspace({appPkgDeps: {}, packages: {'@xh/hoist-chat-kit': KIT}});
            assert.deepEqual(plan(w, '@xh/hoist-chat-kit').warnings, [
                "@xh/hoist-chat-kit is not in the app's package.json - running it inline anyway."
            ]);
        });
    });
});

describe('replacedAppAliases', () => {
    it('names the app aliases for a shared package, exact-match keys included', () => {
        const shared = [{name: '@xh/hoist-chat-kit'}, {name: 'react'}];
        assert.deepEqual(
            replacedAppAliases(
                {'@xh/hoist-chat-kit': '../../kit', react$: '/r', '@xh/hoist-chat-kit-x': '/x'},
                shared
            ),
            ['@xh/hoist-chat-kit', 'react$']
        );
        assert.deepEqual(replacedAppAliases(undefined, shared), []);
    });
});

describe('withInlineCacheDigest', () => {
    const kit = {name: '@xh/hoist-chat-kit', path: '/w/hoist-chat-kit'},
        inline = {inlineHoist: true, hoistPath: '/w/hoist-react', packages: [kit]};

    it('keys an enabled cache on the inline Hoist path and each inline package', () => {
        assert.deepEqual(withInlineCacheDigest(true, inline), {
            cacheDigest: [
                'inlineHoist:/w/hoist-react',
                'inlinePackage:@xh/hoist-chat-kit=/w/hoist-chat-kit'
            ]
        });
        assert.deepEqual(withInlineCacheDigest(true, {...inline, inlineHoist: false}).cacheDigest, [
            'inlinePackage:@xh/hoist-chat-kit=/w/hoist-chat-kit'
        ]);
    });

    it("keeps the app's options and digest, ahead of the inline settings", () => {
        const appCache = {cacheDirectory: '/c', cacheDigest: ['v2']};
        assert.deepEqual(withInlineCacheDigest(appCache, {...inline, packages: []}), {
            cacheDirectory: '/c',
            cacheDigest: ['v2', 'inlineHoist:/w/hoist-react']
        });
        assert.deepEqual(appCache.cacheDigest, ['v2']);
    });

    it('returns the setting as passed when the cache is off or nothing is inline', () => {
        assert.equal(withInlineCacheDigest(false, inline), false);
        const none = {inlineHoist: false, hoistPath: '/h', packages: []},
            appCache = {cacheDigest: ['v2']};
        assert.equal(withInlineCacheDigest(true, none), true);
        assert.equal(withInlineCacheDigest(appCache, none), appCache);
    });
});

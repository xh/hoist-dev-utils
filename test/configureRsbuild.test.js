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
    {after, before, describe, it, mock} = require('node:test');

//------------------------
// Fixture - configureRsbuild() reads the app root from the cwd when first required, so this
// file moves into a throwaway app before requiring it. Each test file runs in its own process.
//------------------------
const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-rsbuild-config-'))),
    appRoot = path.join(tmpRoot, 'client-app'),
    origCwd = process.cwd();

function write(file, content = '') {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, content);
}

write(path.join(appRoot, 'package.json'), JSON.stringify({name: 'app', version: '1.0.0'}));
write(
    path.join(appRoot, 'node_modules/@xh/hoist/package.json'),
    JSON.stringify({name: '@xh/hoist', version: '92.0.0'})
);
['app.ts', 'admin.ts'].forEach(f => write(path.join(appRoot, 'src/apps', f), 'export {};'));

process.chdir(appRoot);
const configureRsbuild = require('../configureRsbuild'),
    {readCliEnv} = configureRsbuild;

after(() => {
    process.chdir(origCwd);
    fs.rmSync(tmpRoot, {recursive: true, force: true});
});

// The build banner logs to the console.
async function configure(env = {}) {
    mock.method(console, 'log', () => {});
    mock.method(console, 'warn', () => {});
    try {
        return await configureRsbuild({appCode: 'test', ...env});
    } finally {
        mock.restoreAll();
    }
}

//------------------------
// Specs
//------------------------
describe('configureRsbuild', () => {
    it('rejects a renamed option with a pointer to its replacement', async () => {
        await assert.rejects(
            () => configure({babelIncludePaths: ['lib']}),
            /"babelIncludePaths" is not supported .* use `extraIncludePaths`/
        );
        await assert.rejects(
            () => configure({babelExcludePaths: ['lib']}),
            /"babelExcludePaths" is not supported .* use `extraExcludePaths`/
        );
    });

    describe('devLazyCompilation', () => {
        it('leaves lazy compilation to the Rsbuild default when unset', async () => {
            const {dev} = await configure();
            assert.equal('lazyCompilation' in dev, false);
        });

        it('turns lazy compilation off when false', async () => {
            const {dev} = await configure({devLazyCompilation: false});
            assert.equal(dev.lazyCompilation, false);
        });

        it('is read from XH_DEV_LAZY_COMPILATION', () => {
            assert.deepEqual(readCliEnv({XH_DEV_LAZY_COMPILATION: 'false'}), {
                devLazyCompilation: false
            });
        });
    });

    describe('dev server port', () => {
        it('defaults to 3000', async () => {
            assert.equal((await configure()).server.port, 3000);
        });

        it('is a number when XH_DEV_PORT sets it as a string', async () => {
            const {server} = await configure(readCliEnv({XH_DEV_PORT: '3012'}));
            assert.equal(server.port, 3012);
        });
    });

    describe('dev server host', () => {
        const hostAndTarget = async env => {
            const {server} = await configure(env);
            return [server.host, server.proxy[0].target];
        };

        it('is also the host of the Grails proxy target', async () => {
            assert.deepEqual(await hostAndTarget({}), ['localhost', 'http://localhost:8080']);
            assert.deepEqual(await hostAndTarget({devHost: '10.0.1.42'}), [
                '10.0.1.42',
                'http://10.0.1.42:8080'
            ]);
        });

        it('proxies to localhost when the host is a wildcard', async () => {
            for (const devHost of ['0.0.0.0', '::']) {
                assert.deepEqual(await hostAndTarget({devHost}), [
                    devHost,
                    'http://localhost:8080'
                ]);
            }
        });
    });

    describe('API proxy', () => {
        async function proxyFor(env) {
            return (await configure(env)).server.proxy[0];
        }

        it('matches the default API path and the paths below it', async () => {
            const {pathFilter} = await proxyFor();
            assert.ok(pathFilter('/api/xh/version'));
            assert.ok(!pathFilter('/apiDocs'));
        });

        it('follows a custom baseUrl', async () => {
            const {pathFilter, pathRewrite} = await proxyFor({baseUrl: '/xh-api/'});
            assert.ok(pathFilter('/xh-api/xh/version'));
            assert.ok(!pathFilter('/xh-apiDocs'));
            assert.ok(!pathFilter('/api/xh/version'));
            assert.deepEqual(pathRewrite, {'^/xh-api': ''});
        });
    });

    describe('history fallback', () => {
        let rewrites;
        before(async () => {
            rewrites = (await configure()).server.historyApiFallback.rewrites;
        });

        const target = pathname => rewrites.find(it => it.from.test(pathname))?.to;

        it('sends app routes and deep links to the app index', () => {
            assert.equal(target('/app'), '/app/index.html');
            assert.equal(target('/app/'), '/app/index.html');
            assert.equal(target('/app/grids/standard'), '/app/index.html');
            assert.equal(target('/admin/general/config'), '/admin/index.html');
        });

        it('does not send root assets that start with an app name to an index', () => {
            assert.equal(target('/app.deadbeef.hot-update.js'), undefined);
            assert.equal(target('/admin.deadbeef.hot-update.json'), undefined);
            assert.equal(target('/apple'), undefined);
        });
    });

    describe('local checkouts', () => {
        const file = path.join(tmpRoot, 'xh-checkouts.local.json'),
            checkout = path.join(tmpRoot, 'hoist-react');
        write(
            path.join(checkout, 'package.json'),
            JSON.stringify({name: '@xh/hoist', version: '93.0.0-SNAPSHOT'})
        );
        after(() => fs.rmSync(file, {force: true}));

        it('builds Hoist from the checkout that xh-checkouts.local.json lists', async () => {
            write(file, JSON.stringify({'@xh/hoist': './hoist-react'}));
            const {resolve} = await configure();
            assert.equal(resolve.alias['@xh/hoist'], checkout);
        });

        it('shares ag-grid-enterprise and the inlineSingletons the app installs', async () => {
            write(file, JSON.stringify({'@xh/hoist': './hoist-react'}));
            ['ag-grid-enterprise', 'extra-lib'].forEach(name =>
                write(
                    path.join(appRoot, 'node_modules', name, 'package.json'),
                    JSON.stringify({name, version: '1.0.0'})
                )
            );
            const nm = path.join(appRoot, 'node_modules'),
                {resolve} = await configure({inlineSingletons: ['extra-lib', 'missing-lib']});
            assert.equal(resolve.alias['ag-grid-enterprise'], path.join(nm, 'ag-grid-enterprise'));
            assert.equal(resolve.alias['extra-lib'], path.join(nm, 'extra-lib'));
            assert.equal(resolve.alias['missing-lib'], undefined);
        });

        it('ignores the file for a production build', async () => {
            write(file, '{oops');
            await assert.doesNotReject(() => configure({prodBuild: true}));
            await assert.rejects(() => configure(), /is not valid JSON/);
        });
    });
});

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
    checkHoistReactVersion,
    checkRspackVersion,
    discoverClientApps,
    gitBranch,
    isVersionBelow,
    manifestContent,
    pathPrefixFilter,
    resolveScreenshots
} = require('../lib/common');

describe('discoverClientApps', () => {
    const src = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-client-apps-')));
    after(() => fs.rmSync(src, {recursive: true, force: true}));

    it('makes an entry of each script in src/apps, skipping spec and test files', () => {
        fs.mkdirSync(path.join(src, 'apps'));
        ['app.ts', 'admin.js', 'app.spec.ts', 'admin.test.js', 'notes.md'].forEach(f =>
            fs.writeFileSync(path.join(src, 'apps', f), '')
        );
        const names = discoverClientApps(src).map(it => it.name);
        assert.deepEqual(names.sort(), ['admin', 'app']);
    });
});

describe('isVersionBelow', () => {
    it("compares a version with a 'major[.minor]' minimum", () => {
        assert.ok(isVersionBelow('88.1.0', '89'));
        assert.ok(isVersionBelow('89.0.0', '89.1'));
        assert.ok(!isVersionBelow('89.0.0', '89'));
        assert.ok(!isVersionBelow('90.0.0', '89.1'));
    });

    it('ignores a snapshot suffix, and never ranks a non-numeric version below', () => {
        assert.ok(!isVersionBelow('89.0.0-SNAPSHOT.1790701102970', '89'));
        assert.ok(isVersionBelow('88.0.0-SNAPSHOT', '89'));
        assert.ok(!isVersionBelow('NOT_FOUND', '89'));
    });
});

describe('checkHoistReactVersion', () => {
    it('fails the build below the floor, except for an inline checkout', () => {
        assert.throws(
            () => checkHoistReactVersion({version: '91.2.0'}, false),
            /requires hoist-react/
        );
        assert.doesNotThrow(() => checkHoistReactVersion({version: '91.2.0'}, true));
        assert.doesNotThrow(() => checkHoistReactVersion({version: '92.0.0-SNAPSHOT'}, false));
        assert.doesNotThrow(() => checkHoistReactVersion({version: 'NOT_FOUND'}, false));
    });
});

describe('checkRspackVersion', () => {
    it('fails on a blocked version', () => {
        assert.throws(() => checkRspackVersion('2.3.2'), /@rspack\/core v2\.3\.2 is not supported/);
        assert.throws(() => checkRspackVersion('2.3.3'), /"@rspack\/core": "2\.3\.7"/);
    });

    it('allows versions that are not blocked', () => {
        for (const v of ['2.3.0', '2.3.1', '2.3.4', '2.3.7']) {
            assert.doesNotThrow(() => checkRspackVersion(v));
        }
    });
});

describe('gitBranch', () => {
    it('returns the branch of a git checkout', () => {
        const branch = gitBranch(path.resolve(__dirname, '..'));
        assert.ok(branch && typeof branch === 'string');
    });

    it('returns null outside a git checkout', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xh-git-branch-'));
        try {
            assert.equal(gitBranch(dir), null);
        } finally {
            fs.rmSync(dir, {recursive: true, force: true});
        }
    });
});

describe('pathPrefixFilter', () => {
    it('matches the prefix and the paths below it, not a path that only begins with it', () => {
        const filter = pathPrefixFilter('/api');
        assert.ok(filter('/api'));
        assert.ok(filter('/api/xh/version'));
        assert.ok(!filter('/apiDocs'));
        assert.ok(!filter('/apiDocs/index.html'));
        assert.ok(!filter('/app'));
    });
});

describe('manifestContent', () => {
    const app = {appName: 'Toolbox', appVersion: '1.0', preloadBackgroundColor: '#fff', icons: []};

    it('scopes the manifest to the client app, including its bare path without a slash', () => {
        const {start_url, scope} = manifestContent('app', app, {});
        assert.equal(start_url, '/app/');
        assert.equal(scope, '/app');
    });

    it('lets manifestConfig override the scope', () => {
        assert.equal(manifestContent('app', app, {scope: '/'}).scope, '/');
    });

    it('gives each client app a stable id, and names non-default apps after the client app', () => {
        assert.equal(manifestContent('app', app, {}).id, '/app/');
        assert.equal(manifestContent('app', app, {}).name, 'Toolbox');
        const admin = manifestContent('admin', app, {});
        assert.equal(admin.name, 'Toolbox Admin');
        assert.equal(admin.short_name, 'Toolbox');
    });

    it('includes screenshots only when there are some', () => {
        assert.ok(!('screenshots' in manifestContent('app', app, {})));
        const screenshots = [{src: '/public/screenshot-wide.png'}];
        assert.deepEqual(
            manifestContent('app', {...app, screenshots}, {}).screenshots,
            screenshots
        );
    });
});

describe('resolveScreenshots', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xh-screenshots-'));
    after(() => fs.rmSync(dir, {recursive: true, force: true}));

    // A PNG signature and IHDR header are all resolveScreenshots reads.
    const writePng = (file, width, height) => {
        const buf = Buffer.alloc(24);
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf);
        buf.writeUInt32BE(13, 8);
        buf.write('IHDR', 12, 'ascii');
        buf.writeUInt32BE(width, 16);
        buf.writeUInt32BE(height, 20);
        fs.writeFileSync(path.join(dir, file), buf);
    };

    it('lists the screenshots found, with their sizes and form factors', () => {
        writePng('screenshot-wide.png', 1280, 800);
        assert.deepEqual(resolveScreenshots(dir, true), [
            {
                src: '/public/screenshot-wide.png',
                sizes: '1280x800',
                type: 'image/png',
                form_factor: 'wide'
            }
        ]);
    });

    it('lists none when public assets are not copied', () => {
        assert.deepEqual(resolveScreenshots(dir, false), []);
    });
});

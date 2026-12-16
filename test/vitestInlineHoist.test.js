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
    {spawnSync} = require('node:child_process'),
    {after, describe, it} = require('node:test');

const HOOK = path.resolve(__dirname, '../lib/vitestInlineHoist.mjs'),
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-inline-hook-')));
after(() => fs.rmSync(tmp, {recursive: true, force: true}));

function write(file, content) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, content);
}

/** Run a CJS file under the hook, and return what it prints. */
function runWithHook(file, cfg) {
    const res = spawnSync(process.execPath, ['--import', HOOK, file], {
        encoding: 'utf8',
        env: {...process.env, XH_VITEST_INLINE_HOIST_CFG: JSON.stringify(cfg)}
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout.trim();
}

describe('vitestInlineHoist', () => {
    // A hoist-react checkout, pnpm-style, holding a peer the app does not install.
    const hoistNm = path.join(tmp, 'hoist-react', 'node_modules'),
        store = path.join(hoistNm, '.pnpm', 'peer@1.0.0', 'node_modules'),
        peer = path.join(store, 'peer');
    write(path.join(peer, 'package.json'), JSON.stringify({name: 'peer', main: 'index.js'}));
    write(path.join(peer, 'index.js'), 'module.exports = 1;');
    fs.symlinkSync(peer, path.join(hoistNm, 'peer'));

    it("sends a checkout dependency's require to the shared copy in Hoist's own node_modules", () => {
        const user = path.join(hoistNm, 'user', 'index.js');
        write(user, "console.log(require.resolve('peer'));");
        const out = runWithHook(user, {
            fromDirs: [hoistNm],
            singletons: [{name: 'peer', from: path.dirname(store)}]
        });
        assert.equal(out, path.join(peer, 'index.js'));
    });
});

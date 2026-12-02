/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after, describe, it} from 'node:test';
import {agentLoginInfo, appCode, envPrefix, findRoot} from '../src/xh-server/app.mts';
import {parseArgs, plan, rolesOf} from '../src/xh-server/args.mts';
import {locateCheckout, resolveHoist, resolvePackages} from '../src/xh-server/checkouts.mts';
import {followLog, grepRegExp, lastOwner} from '../src/xh-server/commands.mts';
import {pickSlot, portFor, slotOf} from '../src/xh-server/ports.mts';
import {
    fitsRole,
    parseLsof,
    parseSs,
    pidAlive,
    pingHost,
    startRunner
} from '../src/xh-server/procs.mts';
import {externalRoot} from '../src/xh-server/scan.mts';
import {
    files,
    readExit,
    readRole,
    stackDir,
    stackDirs,
    writeRole
} from '../src/xh-server/state.mts';
import {sleep, XhServerError} from '../src/xh-server/util.mts';

//------------------------
// Fixtures - throwaway layouts under the OS temp dir.
//------------------------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-server-')));
after(() => fs.rmSync(tmp, {recursive: true, force: true}));

function write(file: string, text: string) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
}

/** A Hoist app at dev/<rel>, with a startWithHoist script and a dev-utils that reads the vars. */
function makeApp(dev: string, rel: string, code = 'toolbox') {
    const root = path.join(dev, rel);
    write(path.join(root, 'build.gradle'), '');
    write(
        path.join(root, 'settings.gradle'),
        `rootProject.name = '${code}'\n// XH_HOIST_CORE_PATH`
    );
    const scripts = {
        start: 'rsbuild dev',
        startWithHoist: 'cd ${XH_HOIST_REACT_PATH:-../../hoist-react}'
    };
    write(
        path.join(root, 'client-app', 'package.json'),
        JSON.stringify({scripts, dependencies: {'@xh/hoist': '^92.0.0'}})
    );
    const devUtils = path.join(root, 'client-app', 'node_modules', '@xh', 'hoist-dev-utils');
    write(path.join(devUtils, 'lib', 'hoistCompile.js'), "'XH_HOIST_REACT_PATH'");
    write(path.join(devUtils, 'lib', 'inlinePackages.js'), "'XH_INLINE_PACKAGES'");
    return root;
}

function makeHoistReact(dir: string) {
    write(path.join(dir, 'package.json'), JSON.stringify({name: '@xh/hoist'}));
    return dir;
}

function makeHoistCore(dir: string) {
    write(path.join(dir, 'settings.gradle'), '');
    return dir;
}

let devCount = 0;
function newDev() {
    return path.join(tmp, `dev${++devCount}`);
}

const throwsUser = (fn: () => unknown, msg: RegExp) =>
    assert.throws(fn, (e: unknown) => e instanceof XhServerError && msg.test(e.message));

//------------------------
// Arguments
//------------------------
describe('parseArgs', () => {
    it('reads the command, role and options in any order', () => {
        const a = parseArgs(['--dir', '/x', 'logs', 'server', '-n', '20', '--grep=ERROR', '-f']);
        assert.equal(a.follow, true);
        assert.equal(a.command, 'logs');
        assert.equal(a.which, 'server');
        assert.equal(a.dir, '/x');
        assert.equal(a.n, 20);
        assert.equal(a.grep, 'ERROR');
    });

    it('reads switches and their --no- forms', () => {
        const a = parseArgs([
            'restart',
            '--no-inline-client',
            '--inline-server',
            '--no-agent-login'
        ]);
        assert.equal(a.inlineClient, false);
        assert.equal(a.inlineServer, true);
        assert.equal(a.agentLogin, false);
        assert.equal(a.inline, null);
    });

    it('collects repeated list options', () => {
        const a = parseArgs(['start', '--env', 'A=1', '--env=B=2', '--client-env', 'C=3']);
        assert.deepEqual(a.env, ['A=1', 'B=2']);
        assert.deepEqual(a.clientEnv, ['C=3']);
    });

    it('shows help with no command, -h or --help', () => {
        assert.equal(parseArgs([]).command, 'help');
        assert.equal(parseArgs(['status', '-h']).command, 'help');
        assert.equal(parseArgs(['--help']).command, 'help');
    });

    it('rejects unknown commands, roles and options', () => {
        throwsUser(() => parseArgs(['launch']), /unknown command 'launch'/);
        throwsUser(() => parseArgs(['start', 'db']), /'db' is not client, server or both/);
        throwsUser(() => parseArgs(['start', '--inlin']), /unknown option --inlin/);
        throwsUser(() => parseArgs(['start', '-x']), /unknown option -x/);
        throwsUser(() => parseArgs(['start', 'client', 'extra']), /unexpected argument 'extra'/);
        throwsUser(() => parseArgs(['logs', 'client', '-n', 'ten']), /positive whole number/);
        throwsUser(() => parseArgs(['start', '--dir']), /--dir needs a value/);
        throwsUser(() => parseArgs(['start', '--json=yes']), /takes no value/);
    });
});

describe('plan', () => {
    const planOf = (...argv: string[]) => plan(parseArgs(argv));

    it('targets both servers by default', () => {
        assert.deepEqual(rolesOf(null), ['client', 'server']);
        assert.deepEqual(planOf('start').roles, ['client', 'server']);
        assert.deepEqual(planOf('start', 'server').roles, ['server']);
    });

    it('leaves modes unset unless a flag sets them', () => {
        assert.deepEqual(planOf('restart').modes, {client: null, server: null});
        assert.deepEqual(planOf('start', '--inline').modes, {client: true, server: true});
        assert.deepEqual(planOf('start', '--inline', '--no-inline-server').modes, {
            client: true,
            server: false
        });
    });

    it('takes a checkout path as inline for its server', () => {
        const p = planOf('start', 'client', '--hoist-react', 'my-branch');
        assert.deepEqual(p.modes, {client: true});
        assert.equal(p.paths.client, 'my-branch');
    });

    it('rejects a checkout path that contradicts its flags or role', () => {
        throwsUser(() => planOf('start', 'server', '--hoist-react', 'x'), /needs the client/);
        throwsUser(
            () => planOf('start', '--hoist-core', 'x', '--no-inline'),
            /drop the --no-inline/
        );
        throwsUser(() => planOf('start', 'client', '--inline-server'), /needs the server/);
        throwsUser(() => planOf('stop', '--inline'), /only apply to start and restart/);
    });

    it('parses server and client environments', () => {
        const p = planOf(
            'start',
            '--env',
            'A=1=2',
            '--client-env',
            'XH_DEV_LAZY_COMPILATION=false'
        );
        assert.deepEqual(p.serverEnv, {A: '1=2'});
        assert.deepEqual(p.clientEnv, {XH_DEV_LAZY_COMPILATION: 'false'});
        assert.deepEqual(planOf('restart', '--no-env').serverEnv, {});
        assert.deepEqual(planOf('restart', '--no-client-env').clientEnv, {});
        assert.equal(planOf('restart').serverEnv, null);
        assert.equal(planOf('restart').clientEnv, null);
    });

    it('rejects environments that do not fit', () => {
        throwsUser(() => planOf('start', '--env', 'NOEQUALS'), /--env takes KEY=VAL/);
        throwsUser(() => planOf('start', '--env', '1A=x'), /--env takes KEY=VAL/);
        throwsUser(() => planOf('start', 'client', '--agent-login'), /include the server/);
        throwsUser(() => planOf('start', 'server', '--client-env', 'A=1'), /include the client/);
        throwsUser(() => planOf('start', '--env', 'A=1', '--no-env'), /not both/);
        throwsUser(
            () => planOf('wait', '--client-env', 'A=1'),
            /only applies to start and restart/
        );
    });

    it('reads inline packages', () => {
        assert.deepEqual(
            planOf('start', '--inline-package', '@xh/a', '--inline-package', 'b=.').packageSpecs,
            ['@xh/a', 'b=.']
        );
        assert.deepEqual(planOf('restart', '--no-inline-packages').packageSpecs, []);
        assert.equal(planOf('restart').packageSpecs, null);
        throwsUser(() => planOf('start', 'server', '--inline-package', 'x'), /include the client/);
    });
});

//------------------------
// Ports
//------------------------
describe('ports', () => {
    it('maps slots to port pairs', () => {
        assert.equal(portFor('client', 2), 3002);
        assert.equal(portFor('server', 2), 8082);
        assert.equal(slotOf(8089), 9);
        assert.equal(slotOf(3010), null);
        assert.equal(slotOf(-1), null);
    });

    it('joins the slot a server of the stack runs on', () => {
        assert.equal(pickSlot({current: 4, previous: 1, busy: new Set([3004])}), 4);
    });

    it('keeps the previous slot while both its ports are free', () => {
        assert.equal(pickSlot({previous: 3, busy: new Set([3000])}), 3);
        assert.equal(pickSlot({previous: 3, busy: new Set([8083])}), 0);
    });

    it('takes the first slot with both ports free', () => {
        assert.equal(pickSlot({busy: new Set([3000, 8081, 3002])}), 3);
        const all = new Set<number>();
        for (let n = 0; n < 10; n++) all.add(3000 + n);
        assert.equal(pickSlot({busy: all}), null);
    });
});

//------------------------
// Apps and checkouts
//------------------------
describe('apps', () => {
    it('finds the app root from any folder inside it', () => {
        const root = makeApp(newDev(), 'toolbox');
        fs.mkdirSync(path.join(root, 'client-app', 'src'), {recursive: true});
        assert.equal(findRoot(path.join(root, 'client-app', 'src')), root);
        assert.equal(findRoot(root), root);
        assert.equal(findRoot(tmp), null);
    });

    it('reads the app code and its env prefix', () => {
        const root = makeApp(newDev(), 'tb', 'my-app');
        assert.equal(appCode(root), 'my-app');
        assert.equal(envPrefix('my-app'), 'APP_MY_APP_');
    });

    it("reads the agent login from the app's xh-server.json", () => {
        const root = makeApp(newDev(), 'toolbox');
        assert.equal(agentLoginInfo(root, 'toolbox'), null);
        write(
            path.join(root, 'xh-server.json'),
            JSON.stringify({
                agentLogin: {user: 'u', password: 'p', note: 'n', env: {APP_TOOLBOX_USE_H2: 'true'}}
            })
        );
        assert.deepEqual(agentLoginInfo(root, 'toolbox'), {
            user: 'u',
            password: 'p',
            note: 'n',
            env: {
                APP_TOOLBOX_USE_H2: 'true',
                APP_TOOLBOX_BOOTSTRAP_ADMIN_USER: 'u',
                APP_TOOLBOX_BOOTSTRAP_ADMIN_PASSWORD: 'p'
            }
        });
        write(path.join(root, 'xh-server.json'), '{"serverEnv": {"A": 1}}');
        throwsUser(() => agentLoginInfo(root, 'toolbox'), /serverEnv must map variable names/);
        write(path.join(root, 'xh-server.json'), '{oops');
        throwsUser(() => agentLoginInfo(root, 'toolbox'), /not valid JSON/);
    });
});

describe('checkouts', () => {
    it('uses the sibling checkout from a main checkout', () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox');
        makeHoistReact(path.join(dev, 'hoist-react'));
        makeHoistCore(path.join(dev, 'hoist-core'));
        assert.deepEqual(resolveHoist(root, 'client', null, root), {
            path: path.join(dev, 'hoist-react'),
            problem: null
        });
        assert.equal(resolveHoist(root, 'server', null, root).path, path.join(dev, 'hoist-core'));
    });

    it('pairs a worktree with the same-named library worktree, else fails with a hint', () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox-worktrees/feat');
        makeHoistReact(path.join(dev, 'hoist-react'));
        makeHoistReact(path.join(dev, 'hoist-react-worktrees', 'other'));
        const missing = resolveHoist(root, 'client', null, root);
        assert.equal(missing.path, null);
        assert.match(missing.problem!, /no hoist-react worktree named feat/);
        assert.match(missing.problem!, /Its worktrees: other/);
        assert.match(missing.problem!, /Pass --hoist-react PATH/);

        makeHoistReact(path.join(dev, 'hoist-react-worktrees', 'feat'));
        assert.equal(
            resolveHoist(root, 'client', null, root).path,
            path.join(dev, 'hoist-react-worktrees', 'feat')
        );
    });

    it('takes a bare worktree name, a relative path or a tilde-free absolute path', () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox-worktrees/feat');
        const other = makeHoistReact(path.join(dev, 'hoist-react-worktrees', 'other'));
        assert.equal(resolveHoist(root, 'client', 'other', root).path, other);
        assert.equal(resolveHoist(root, 'client', '.', other).path, other);
        assert.equal(resolveHoist(root, 'client', other, '/').path, other);
        assert.equal(locateCheckout(root, 'hoist-react', 'nope', root).path, null);
    });

    it("refuses a non-sibling checkout for an app that can't read the variable", () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox');
        write(path.join(root, 'settings.gradle'), "rootProject.name = 'toolbox'");
        const core = makeHoistCore(path.join(dev, 'hoist-core-worktrees', 'x'));
        const r = resolveHoist(root, 'server', core, root);
        assert.equal(r.path, null);
        assert.match(
            r.problem!,
            /can only use \.\.\/hoist-core: its settings.gradle doesn't read XH_HOIST_CORE_PATH/
        );
    });

    it('checks that a checkout holds the right library', () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox');
        fs.mkdirSync(path.join(dev, 'hoist-react'));
        assert.match(
            resolveHoist(root, 'client', null, root).problem!,
            /not a hoist-react checkout/
        );
    });

    it('resolves inline packages by name, with or without a path', () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox');
        const kit = path.join(dev, 'hoist-chat-kit');
        write(path.join(kit, 'package.json'), JSON.stringify({name: '@xh/hoist-chat-kit'}));
        assert.deepEqual(resolvePackages(root, ['@xh/hoist-chat-kit'], root), {
            '@xh/hoist-chat-kit': kit
        });
        assert.deepEqual(resolvePackages(root, [`@xh/hoist-chat-kit=${kit}`], '/'), {
            '@xh/hoist-chat-kit': kit
        });
        throwsUser(() => resolvePackages(root, ['@xh/hoist'], root), /not --inline-package/);
        throwsUser(() => resolvePackages(root, ['Bad Name'], root), /takes NAME\[=PATH\]/);
        throwsUser(() => resolvePackages(root, ['@xh/other'], root), /no other checkout/);
        throwsUser(
            () => resolvePackages(root, [`@xh/other=${kit}`], root),
            /holds @xh\/hoist-chat-kit, not @xh\/other/
        );
    });
});

//------------------------
// State and processes
//------------------------
describe('state', () => {
    const home = path.join(tmp, 'state');

    it('keys stack folders by root, readably', () => {
        const a = stackDir('/dev/toolbox-worktrees/feat', home);
        const b = stackDir('/dev/jobsite-worktrees/feat', home);
        assert.notEqual(a, b);
        assert.match(path.basename(a), /^feat-[0-9a-f]{8}$/);
        assert.equal(stackDir('/dev/toolbox-worktrees/feat', home), a);
    });

    it('writes and reads role state, and ignores an exit from an earlier run', () => {
        const dir = stackDir('/dev/toolbox', home);
        const state = {
            version: 1,
            role: 'server' as const,
            root: '/dev/toolbox',
            app: 'toolbox',
            port: 8080,
            pid: 123,
            startedAt: '2026-12-02T10:00:00.000Z',
            hoist: null,
            env: {A: '1'},
            agentLogin: true
        };
        writeRole(dir, state);
        assert.deepEqual(readRole(dir, 'server'), state);
        assert.equal(readRole(dir, 'client'), null);
        assert.deepEqual(stackDirs(home), [dir]);

        write(files.exit(dir, 'server'), JSON.stringify({code: 1, at: '2026-12-02T09:00:00.000Z'}));
        assert.equal(readExit(dir, state), null);
        write(
            files.exit(dir, 'server'),
            JSON.stringify({code: 143, at: '2026-12-02T11:00:00.000Z'})
        );
        assert.equal(readExit(dir, state)?.code, 143);
    });
});

describe('runner', {skip: process.platform === 'win32'}, () => {
    const node = process.execPath;

    it('runs the steps in order, logs their output and records the exit code', async () => {
        const dir = path.join(tmp, 'runner1');
        const steps = [
            {cmd: node, args: ['-e', 'console.log("one", process.env.XH_TEST)'], cwd: tmp},
            {cmd: node, args: ['-e', 'console.log("two"); process.exit(3)'], cwd: tmp},
            {cmd: node, args: ['-e', 'console.log("never")'], cwd: tmp}
        ];
        const pid = startRunner(dir, 'client', steps, {XH_TEST: 'hi'});
        for (let i = 0; i < 100 && pidAlive(pid); i++) await sleep(100);
        const log = fs.readFileSync(files.log(dir, 'client'), 'utf8');
        assert.match(log, /one hi/);
        assert.match(log, /two/);
        assert.doesNotMatch(log, /never/);
        assert.equal(JSON.parse(fs.readFileSync(files.exit(dir, 'client'), 'utf8')).code, 3);
    });

    it('stops its whole process group on SIGTERM', async () => {
        const dir = path.join(tmp, 'runner2');
        const steps = [{cmd: node, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: tmp}];
        const pid = startRunner(dir, 'server', steps, {});
        await sleep(500);
        assert.ok(pidAlive(pid));
        process.kill(-pid, 'SIGTERM');
        for (let i = 0; i < 50 && pidAlive(pid); i++) await sleep(100);
        assert.ok(!pidAlive(pid));
        assert.equal(JSON.parse(fs.readFileSync(files.exit(dir, 'server'), 'utf8')).code, 143);
    });
});

describe('grepRegExp', () => {
    it('takes a leading (?i) as ignore-case', () => {
        assert.ok(grepRegExp('(?i)error').test('ERROR here'));
        assert.ok(!grepRegExp('error').test('ERROR here'));
        throwsUser(() => grepRegExp('('), /--grep/);
    });
});

describe('owner', () => {
    const planOf = (argv: string[], env = {}) => plan(parseArgs(argv), env);

    it('comes from --owner, else XH_SERVER_OWNER, for start and restart only', () => {
        assert.equal(planOf(['start', '--owner', 'a1'], {XH_SERVER_OWNER: 'b2'}).owner, 'a1');
        assert.equal(planOf(['restart'], {XH_SERVER_OWNER: 'b2'}).owner, 'b2');
        assert.equal(planOf(['start'], {}).owner, null);
        assert.equal(planOf(['stop'], {XH_SERVER_OWNER: 'b2'}).owner, null);
        throwsUser(() => planOf(['stop', '--owner', 'a1']), /only applies to start and restart/);
    });

    it("falls back to the stack's most recent owner", () => {
        const base = {version: 1, root: '/r', app: 'a', port: 1, pid: 1, hoist: null, env: {}};
        const client = {
            ...base,
            role: 'client' as const,
            startedAt: '2026-12-02T10:00:00Z',
            owner: 'old'
        };
        const server = {
            ...base,
            role: 'server' as const,
            startedAt: '2026-12-02T11:00:00Z',
            owner: 'new'
        };
        assert.equal(lastOwner({client, server}), 'new');
        assert.equal(lastOwner({client, server: {...server, owner: null}}), 'old');
        assert.equal(lastOwner({client: null, server: null}), null);
    });
});

describe('listeners', () => {
    it('reads every listener and its address from lsof', () => {
        const out = [
            'p11',
            'f3',
            'n127.0.0.1:3001',
            'p12',
            'f4',
            'n192.168.1.5:3001',
            'p13',
            'n*:8081',
            'n[::1]:9000'
        ].join('\n');
        const map = parseLsof(out);
        assert.deepEqual(map.get(3001), [
            {pid: 11, host: '127.0.0.1', cmd: null},
            {pid: 12, host: '192.168.1.5', cmd: null}
        ]);
        assert.deepEqual(map.get(8081), [{pid: 13, host: '*', cmd: null}]);
        assert.equal(map.has(9000), false);
    });

    it('reads listeners from ss', () => {
        const out =
            'LISTEN 0 511 *:3000 *:* users:(("node",pid=1234,fd=20))\nLISTEN 0 50 [::ffff:127.0.0.1]:8080 *:* users:(("java",pid=99,fd=5))';
        const map = parseSs(out);
        assert.deepEqual(map.get(3000), [{pid: 1234, host: '*', cmd: null}]);
        assert.deepEqual(map.get(8080), [{pid: 99, host: '[::ffff:127.0.0.1]', cmd: null}]);
    });

    it('counts only Java as a server and Rsbuild or webpack as a client', () => {
        assert.ok(
            fitsRole('server', '/Library/Java/jdk-25/Contents/Home/bin/java -Dx=1 Application')
        );
        assert.ok(!fitsRole('server', 'node server.js'));
        assert.ok(fitsRole('client', 'node /app/node_modules/@rsbuild/core/bin/rsbuild.js dev'));
        assert.ok(fitsRole('client', 'node node_modules/.bin/webpack serve'));
        assert.ok(!fitsRole('client', 'node /tmp/lanproxy.mjs 192.168.1.241 3002 3002'));
        assert.ok(fitsRole('client', null));
    });

    it('pings a wildcard listener on localhost and others on their address', () => {
        assert.equal(pingHost('*'), 'localhost');
        assert.equal(pingHost('[::]'), 'localhost');
        assert.equal(pingHost('192.168.1.5'), '192.168.1.5');
        assert.equal(pingHost('[::1]'), '[::1]');
    });

    it('takes the folder of a server whose app is gone as its root', () => {
        const gone = path.join(tmp, 'gone-worktree');
        assert.equal(externalRoot(path.join(gone, 'client-app')), gone);
        assert.equal(externalRoot(gone), gone);
        assert.equal(externalRoot(tmp), null);
        const root = makeApp(newDev(), 'toolbox');
        assert.equal(externalRoot(path.join(root, 'client-app')), root);
    });
});

describe('followLog', () => {
    it('prints the tail, then new lines, and moves to the new log after a restart', async () => {
        const dir = path.join(tmp, 'follow');
        fs.mkdirSync(dir);
        const log = path.join(dir, 'server.log');
        fs.writeFileSync(log, 'a\nb\nERROR c\n');
        const seen: string[] = [];
        const ctl = new AbortController();
        const done = followLog(log, 2, null, l => seen.push(l), ctl.signal, 20);
        await sleep(60);
        fs.appendFileSync(log, 'd\x1b[31m!\x1b[0m\npart');
        await sleep(60);
        fs.appendFileSync(log, 'ial\n');
        await sleep(60);
        fs.renameSync(log, path.join(dir, 'server.prev.log'));
        await sleep(60);
        fs.writeFileSync(log, 'new 1\n');
        await sleep(80);
        fs.appendFileSync(log, 'new 2\n');
        await sleep(80);
        ctl.abort();
        await done;
        assert.deepEqual(seen, ['b', 'ERROR c', 'd!', 'partial', 'new 1', 'new 2']);
    });

    it('filters with --grep', async () => {
        const log = path.join(tmp, 'follow', 'client.log');
        fs.writeFileSync(log, 'x\nERROR 1\n');
        const seen: string[] = [];
        const ctl = new AbortController();
        const done = followLog(log, 5, /ERROR/, l => seen.push(l), ctl.signal, 20);
        await sleep(40);
        fs.appendFileSync(log, 'y\nERROR 2\n');
        await sleep(60);
        ctl.abort();
        await done;
        assert.deepEqual(seen, ['ERROR 1', 'ERROR 2']);
    });
});

/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {after, describe, it} from 'node:test';
import {
    agentLoginInfo,
    appCode,
    envPrefix,
    findRoot
} from '../packages/hoist-cli/src/xh-server/app.mts';
import {parseArgs, plan, rolesOf} from '../packages/hoist-cli/src/xh-server/args.mts';
import {main} from '../packages/hoist-cli/src/xh-server/cli.mts';
import {
    checkRsbuildPort,
    followLog,
    grepRegExp,
    lastOwner,
    restartLaunch,
    rsbuildEnv,
    runningSlot,
    stop
} from '../packages/hoist-cli/src/xh-server/commands.mts';
import {lanUrls} from '../packages/hoist-cli/src/xh-server/lan.mts';
import {pickSlot, portFor, slotOf} from '../packages/hoist-cli/src/xh-server/ports.mts';
import {
    fitsRole,
    parseLsof,
    parseSs,
    pidAlive,
    pingHost,
    portFree,
    startRunner
} from '../packages/hoist-cli/src/xh-server/procs.mts';
import {externalRoot, scan} from '../packages/hoist-cli/src/xh-server/scan.mts';
import {
    files,
    readExit,
    readRole,
    stackDir,
    stackDirs,
    writeRole
} from '../packages/hoist-cli/src/xh-server/state.mts';
import {hasCommand, sleep, XhServerError} from '../packages/hoist-cli/src/xh-server/util.mts';

//------------------------
// Fixtures - throwaway layouts under the OS temp dir.
//------------------------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xh-server-')));
after(() => fs.rmSync(tmp, {recursive: true, force: true}));

function write(file: string, text: string) {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, text);
}

/** A Hoist app at dev/<rel>, a git repo. */
function makeApp(dev: string, rel: string, code = 'toolbox') {
    const root = path.join(dev, rel);
    write(path.join(root, 'build.gradle'), '');
    write(path.join(root, '.git', 'HEAD'), '');
    write(path.join(root, 'settings.gradle'), `rootProject.name = '${code}'`);
    write(
        path.join(root, 'client-app', 'package.json'),
        JSON.stringify({scripts: {start: 'rsbuild dev'}, dependencies: {'@xh/hoist': '^92.0.0'}})
    );
    return root;
}

function makeHoistReact(dir: string) {
    write(path.join(dir, 'package.json'), JSON.stringify({name: '@xh/hoist'}));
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
    it('reads the command, server and options in any order', () => {
        const a = parseArgs(['--dir', '/x', 'logs', 'grails', '-n', '20', '--grep=ERROR', '-f']);
        assert.equal(a.follow, true);
        assert.equal(a.command, 'logs');
        assert.equal(a.which, 'grails');
        assert.equal(a.dir, '/x');
        assert.equal(a.n, 20);
        assert.equal(a.grep, 'ERROR');
        assert.equal(parseArgs(['start']).which, null);
    });

    it('reads switches and their --no- forms', () => {
        assert.equal(parseArgs(['restart', '--agent-login']).agentLogin, true);
        assert.equal(parseArgs(['restart', '--no-agent-login']).agentLogin, false);
        assert.equal(parseArgs(['restart', '--no-grails-env']).noGrailsEnv, true);
    });

    it('collects repeated list options', () => {
        const a = parseArgs([
            'start',
            '--grails-env',
            'A=1',
            '--grails-env=B=2',
            '--rsbuild-env',
            'C=3'
        ]);
        assert.deepEqual(a.grailsEnv, ['A=1', 'B=2']);
        assert.deepEqual(a.rsbuildEnv, ['C=3']);
    });

    it('shows help with no command, -h or --help', () => {
        assert.equal(parseArgs([]).command, 'help');
        assert.equal(parseArgs(['status', '-h']).command, 'help');
        assert.equal(parseArgs(['--help']).command, 'help');
    });

    it('rejects unknown commands, servers and options, the old ones included', () => {
        throwsUser(() => parseArgs(['launch']), /unknown command 'launch'/);
        throwsUser(() => parseArgs(['start', 'both']), /'both' is not rsbuild or grails/);
        throwsUser(() => parseArgs(['start', 'client']), /'client' is not rsbuild or grails/);
        for (const old of ['--inline', '--inline-client', '--hoist-react=x', '--env=A=1']) {
            throwsUser(() => parseArgs(['start', old]), /unknown option/);
        }
        throwsUser(() => parseArgs(['start', '-x']), /unknown option -x/);
        throwsUser(() => parseArgs(['start', 'grails', 'extra']), /unexpected argument 'extra'/);
        throwsUser(() => parseArgs(['logs', 'grails', '-n', 'ten']), /positive whole number/);
        throwsUser(() => parseArgs(['start', '--dir']), /--dir needs a value/);
        throwsUser(() => parseArgs(['start', '--json=yes']), /takes no value/);
    });
});

describe('plan', () => {
    const planOf = (...argv: string[]) => plan(parseArgs(argv), {});

    it('targets both servers by default', () => {
        assert.deepEqual(rolesOf(null), ['rsbuild', 'grails']);
        assert.deepEqual(planOf('start').roles, ['rsbuild', 'grails']);
        assert.deepEqual(planOf('start', 'grails').roles, ['grails']);
    });

    it('parses each server environment', () => {
        const p = planOf(
            'start',
            '--grails-env',
            'A=1=2',
            '--rsbuild-env',
            'XH_DEV_LAZY_COMPILATION=false'
        );
        assert.deepEqual(p.grailsEnv, {A: '1=2'});
        assert.deepEqual(p.rsbuildEnv, {XH_DEV_LAZY_COMPILATION: 'false'});
        assert.deepEqual(planOf('restart', '--no-grails-env').grailsEnv, {});
        assert.deepEqual(planOf('restart', '--no-rsbuild-env').rsbuildEnv, {});
        assert.equal(planOf('restart').grailsEnv, null);
        assert.equal(planOf('restart').rsbuildEnv, null);
    });

    it('rejects options that do not fit the command or server', () => {
        throwsUser(() => planOf('start', '--grails-env', 'NOEQUALS'), /--grails-env takes KEY=VAL/);
        throwsUser(() => planOf('start', '--grails-env', '1A=x'), /--grails-env takes KEY=VAL/);
        throwsUser(() => planOf('start', 'rsbuild', '--agent-login'), /include grails/);
        throwsUser(() => planOf('start', 'grails', '--rsbuild-env', 'A=1'), /include rsbuild/);
        throwsUser(
            () => planOf('restart', 'rsbuild', '--rsbuild-env', 'XH_DEV_PORT=3007'),
            /cannot set XH_DEV_PORT/
        );
        throwsUser(
            () => planOf('start', '--rsbuild-env', 'XH_DEV_GRAILS_PORT=8087'),
            /cannot set XH_DEV_GRAILS_PORT/
        );
        throwsUser(() => planOf('start', '--grails-env', 'A=1', '--no-grails-env'), /not both/);
        throwsUser(
            () => planOf('wait', '--rsbuild-env', 'A=1'),
            /only applies to start and restart/
        );
        throwsUser(() => planOf('stop', '--agent-login'), /only applies to start and restart/);
        throwsUser(() => planOf('start', '-f'), /--follow only applies to logs/);
    });
});

//------------------------
// Ports
//------------------------
describe('ports', () => {
    it('maps slots to port pairs', () => {
        assert.equal(portFor('rsbuild', 2), 3002);
        assert.equal(portFor('grails', 2), 8082);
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

    it('restart keeps only the slot a server runs on', () => {
        const view = (rsbuild: number | null, grails: number | null) =>
            ({rsbuild: {port: rsbuild}, grails: {port: grails}}) as any;
        assert.equal(runningSlot(view(3002, 8082)), 2);
        assert.equal(runningSlot(view(3004, null)), 4);
        assert.equal(runningSlot(view(null, 8083)), 3);
        assert.equal(runningSlot(view(null, null)), null);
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
        const config = (data: unknown) =>
            write(path.join(root, 'xh-server.json'), JSON.stringify(data));
        config({
            agentLogin: {
                user: 'u',
                password: 'p',
                note: 'n',
                grailsEnv: {APP_TOOLBOX_USE_H2: 'true'}
            }
        });
        assert.deepEqual(agentLoginInfo(root, 'toolbox'), {
            user: 'u',
            password: 'p',
            note: 'n',
            grailsEnv: {
                APP_TOOLBOX_USE_H2: 'true',
                APP_TOOLBOX_BOOTSTRAP_ADMIN_USER: 'u',
                APP_TOOLBOX_BOOTSTRAP_ADMIN_PASSWORD: 'p'
            }
        });
    });

    it('rejects a config with keys it does not know, so none is silently ignored', () => {
        const root = makeApp(newDev(), 'toolbox');
        const fails = (text: string, re: RegExp) => {
            write(path.join(root, 'xh-server.json'), text);
            throwsUser(() => agentLoginInfo(root, 'toolbox'), re);
        };
        fails('{"serverEnv": {}}', /holds "serverEnv". It may hold only agentLogin/);
        fails('{"agentLogin": {"user": "u", "env": {}}}', /agentLogin holds "env"/);
        fails('{"agentLogin": {"grailsEnv": {"A": 1}}}', /grailsEnv must map variable names/);
        fails('{oops', /not valid JSON/);
    });
});

describe('cli', () => {
    it('never acts on an app above a folder that is gone', async () => {
        const root = makeApp(newDev(), 'toolbox');
        const gone = path.join(root, '.claude', 'worktrees', 'gone');
        const errors: string[] = [];
        const error = console.error;
        console.error = (msg: string) => errors.push(msg);
        process.env.XH_SERVER_STATE_DIR = path.join(tmp, 'cli-state');
        try {
            assert.equal(await main(['stop', '--dir', gone]), 1);
            assert.match(
                errors.join('\n'),
                /does not exist, and no running stack was started there/
            );
        } finally {
            console.error = error;
            delete process.env.XH_SERVER_STATE_DIR;
        }
    });
});

describe('status of the checkouts file', () => {
    it('reports the file, each entry and the default checkouts, without throwing', async () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox');
        makeHoistReact(path.join(dev, 'hoist-react-worktrees', 'x'));
        write(
            path.join(root, 'xh-checkouts.local.json'),
            JSON.stringify({'@xh/hoist': '../hoist-react-worktrees/x', '@xh/kit': '../nope'})
        );
        process.env.XH_SERVER_STATE_DIR = path.join(tmp, 'status-state');
        try {
            const view = (await scan([root])).stacks.get(root)!.view;
            assert.deepEqual(
                view.record.map(e => [e.id, e.path, !!e.problem]),
                [
                    ['@xh/hoist', path.join(dev, 'hoist-react-worktrees', 'x'), false],
                    ['@xh/kit', path.join(dev, 'nope'), true]
                ]
            );
            assert.equal(view.recordProblem, null);
            assert.equal(view.defaults['@xh/hoist'].path, path.join(dev, 'hoist-react'));
            assert.match(view.defaults['@xh/hoist'].problem!, /does not exist/);
            assert.deepEqual(Object.keys(view.defaults), ['@xh/hoist', 'io.xh:hoist-core']);
            assert.equal(view.rsbuild.state, 'stopped');
            assert.deepEqual(view.grails.checkouts, []);

            write(path.join(root, 'xh-checkouts.local.json'), '{oops');
            const bad = (await scan([root])).stacks.get(root)!.view;
            assert.match(bad.recordProblem!, /not valid JSON/);
            assert.deepEqual(bad.record, []);
        } finally {
            delete process.env.XH_SERVER_STATE_DIR;
        }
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
            role: 'grails' as const,
            root: '/dev/toolbox',
            app: 'toolbox',
            port: 8080,
            pid: 123,
            startedAt: '2026-12-02T10:00:00.000Z',
            checkouts: [{id: 'io.xh:hoist-core', path: '/dev/hoist-core'}],
            env: {A: '1'},
            agentLogin: true
        };
        writeRole(dir, state);
        assert.deepEqual(readRole(dir, 'grails'), state);
        assert.equal(readRole(dir, 'rsbuild'), null);
        assert.deepEqual(stackDirs(home), [dir]);

        write(files.exit(dir, 'grails'), JSON.stringify({code: 1, at: '2026-12-02T09:00:00.000Z'}));
        assert.equal(readExit(dir, state), null);
        write(
            files.exit(dir, 'grails'),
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
        const pid = startRunner(dir, 'rsbuild', steps, {XH_TEST: 'hi'});
        for (let i = 0; i < 100 && pidAlive(pid); i++) await sleep(100);
        const log = fs.readFileSync(files.log(dir, 'rsbuild'), 'utf8');
        assert.match(log, /one hi/);
        assert.match(log, /two/);
        assert.doesNotMatch(log, /never/);
        assert.equal(JSON.parse(fs.readFileSync(files.exit(dir, 'rsbuild'), 'utf8')).code, 3);
    });

    it('stops its whole process group on SIGTERM', async () => {
        const dir = path.join(tmp, 'runner2');
        const steps = [{cmd: node, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: tmp}];
        const pid = startRunner(dir, 'grails', steps, {});
        await sleep(500);
        assert.ok(pidAlive(pid));
        process.kill(-pid, 'SIGTERM');
        for (let i = 0; i < 50 && pidAlive(pid); i++) await sleep(100);
        assert.ok(!pidAlive(pid));
        assert.equal(JSON.parse(fs.readFileSync(files.exit(dir, 'grails'), 'utf8')).code, 143);
    });
});

/** Whether listeners() can see processes here. Without lsof or ss, stop signals no JVM. */
const canList = process.platform !== 'win32' && (hasCommand('lsof') || hasCommand('ss'));

describe('stop', {skip: !canList}, () => {
    const node = process.execPath;
    const idle = ['-e', 'setInterval(() => {}, 1000)'];
    const gone = async (pid: number) => {
        for (let i = 0; i < 50 && pidAlive(pid); i++) await sleep(100);
        return !pidAlive(pid);
    };

    /**
     * Stop the Grails of one app while a JVM that runs in cwd listens on its port. The JVM is
     * node under the name java, outside the runner's process group as under a Gradle daemon.
     */
    async function stopWithJvm(root: string, cwd: string) {
        const java = path.join(newDev(), 'java');
        fs.mkdirSync(path.dirname(java), {recursive: true});
        fs.symlinkSync(node, java);
        let port = 8089;
        while (!(await portFree(port))) port--;
        assert.ok(slotOf(port) !== null, 'no free Grails port to test with');

        const listen = `require('net').createServer().listen(${port}, () => console.log('up'))`;
        const jvm = spawn(java, ['-e', listen], {cwd, stdio: ['ignore', 'pipe', 'inherit']});
        const home = process.env.XH_SERVER_STATE_DIR;
        process.env.XH_SERVER_STATE_DIR = path.join(newDev(), 'state');
        let runner: number | null = null;
        try {
            await once(jvm.stdout, 'data');
            const dir = stackDir(root);
            runner = startRunner(dir, 'grails', [{cmd: node, args: idle, cwd: root}], {});
            writeRole(dir, {
                version: 1,
                role: 'grails',
                root,
                app: 'toolbox',
                port,
                pid: runner,
                startedAt: new Date().toISOString(),
                checkouts: [],
                env: {}
            });
            await sleep(500);
            await stop(root, ['grails']);
            assert.ok(await gone(runner), 'the runner still runs');
            await sleep(300);
            return {jvmAlive: pidAlive(jvm.pid) && jvm.exitCode === null && !jvm.signalCode};
        } finally {
            if (home === undefined) delete process.env.XH_SERVER_STATE_DIR;
            else process.env.XH_SERVER_STATE_DIR = home;
            jvm.kill('SIGKILL');
            if (runner && pidAlive(runner)) process.kill(-runner, 'SIGKILL');
        }
    }

    it("stops the app's own JVM, which runs outside the runner's process group", async () => {
        const root = makeApp(newDev(), 'toolbox');
        assert.equal((await stopWithJvm(root, root)).jvmAlive, false);
    });

    it("leaves another app's JVM on the same port alone", async () => {
        const dev = newDev();
        const root = makeApp(dev, 'toolbox');
        const other = makeApp(dev, 'jobsite', 'jobsite');
        assert.equal((await stopWithJvm(root, other)).jvmAlive, true);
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
        const base = {version: 1, root: '/r', app: 'a', port: 1, pid: 1, checkouts: [], env: {}};
        const rsbuild = {
            ...base,
            role: 'rsbuild' as const,
            startedAt: '2026-12-02T10:00:00Z',
            owner: 'old'
        };
        const grails = {
            ...base,
            role: 'grails' as const,
            startedAt: '2026-12-02T11:00:00Z',
            owner: 'new'
        };
        assert.equal(lastOwner({rsbuild, grails}), 'new');
        assert.equal(lastOwner({rsbuild, grails: {...grails, owner: null}}), 'old');
        assert.equal(lastOwner({rsbuild: null, grails: null}), null);
    });
});

//------------------------
// Required port
//------------------------
describe('--rsbuild-port', () => {
    const planOf = (...argv: string[]) => plan(parseArgs(argv), {});
    type Ports = {rsbuild?: number; grails?: number};
    const stackOf = (root: string, {rsbuild, grails}: Ports = {}) =>
        ({
            root,
            app: path.basename(root),
            view: {rsbuild: {port: rsbuild ?? null}, grails: {port: grails ?? null}}
        }) as any;
    const RSBUILD = 'node /a/node_modules/.bin/rsbuild dev';
    /** Check port 3000 for /dev/mine. listening: {port: command}. */
    const check = (
        mine: Ports,
        launching: ('rsbuild' | 'grails')[],
        listening: Record<number, string> = {},
        others: any[] = [],
        isFree = true
    ) => {
        const stack = stackOf('/dev/mine', mine);
        const ports = new Map(
            Object.entries(listening).map(([p, cmd]) => [Number(p), [{pid: 42, host: '*', cmd}]])
        );
        const stacks = new Map([stack, ...others].map(s => [s.root, s]));
        return checkRsbuildPort(stack, {stacks, ports}, 3000, launching, async () => isFree);
    };
    const both: ('rsbuild' | 'grails')[] = ['rsbuild', 'grails'];

    it('takes a port in the Rsbuild range, on start and restart', () => {
        assert.equal(planOf('start').rsbuildPort, null);
        assert.equal(planOf('start', '--rsbuild-port', '3000').rsbuildPort, 3000);
        assert.equal(planOf('restart', 'rsbuild', '--rsbuild-port=3009').rsbuildPort, 3009);
        assert.equal(planOf('restart', '--no-rsbuild-port').rsbuildPort, false);
        for (const bad of ['2999', '3010', '8080']) {
            throwsUser(() => planOf('start', '--rsbuild-port', bad), /from 3000 to 3009/);
        }
        throwsUser(() => planOf('start', 'grails', '--rsbuild-port', '3000'), /include rsbuild/);
        throwsUser(() => planOf('stop', '--rsbuild-port', '3000'), /only applies to start/);
        throwsUser(
            () => planOf('start', '--rsbuild-port', '3000', '--no-rsbuild-port'),
            /not both/
        );
    });

    it('is kept by a restart until dropped or changed', () => {
        const last = {rsbuild: {rsbuildPort: 3000}, grails: null} as any;
        assert.equal(restartLaunch(planOf('restart'), last).rsbuildPort, 3000);
        assert.equal(restartLaunch(planOf('restart', '--no-rsbuild-port'), last).rsbuildPort, null);
        const moved = planOf('restart', '--rsbuild-port', '3002');
        assert.equal(restartLaunch(moved, last).rsbuildPort, 3002);
    });

    it('passes when the pair is free or held by the servers it restarts', async () => {
        await check({}, both, {3001: RSBUILD});
        await check({rsbuild: 3000, grails: 8080}, both, {3000: RSBUILD, 8080: '/bin/java -jar'});
        await check({grails: 8080}, ['rsbuild'], {8080: '/bin/java -jar'});
        await check({rsbuild: 3001, grails: 8081}, both, {3001: RSBUILD});
    });

    it('names what holds either port of the pair', async () => {
        await assert.rejects(check({}, both, {3000: 'python -m http.server'}), {
            message: /port 3000 is in use by pid 42: python -m http.server/
        });
        await assert.rejects(check({}, both, {8080: 'nginx'}), {
            message: /port 8080 \(Grails, paired with rsbuild 3000\) is in use by pid 42: nginx/
        });
        // A server that is still starting holds its port before it listens.
        await assert.rejects(check({}, both, {}, [stackOf('/dev/jobsite', {rsbuild: 3000})]), {
            message: /jobsite rsbuild in .*xh-server stop rsbuild --dir \/dev\/jobsite/
        });
        // Another process shares the port with the server to restart.
        await assert.rejects(check({rsbuild: 3000}, both, {3000: 'socat proxy'}), {
            message: /pid 42: socat proxy/
        });
    });

    it('fails when a server that stays up is on another pair', async () => {
        await assert.rejects(check({grails: 8081}, ['rsbuild']), {
            message: /grails already runs on 8081.*restart --rsbuild-port 3000/
        });
        await assert.rejects(check({rsbuild: 3001}, ['grails']), {
            message: /rsbuild already runs on 3001/
        });
        const stack = stackOf('/dev/mine', {grails: 8081});
        stack.view.grails.external = true;
        const sc = {stacks: new Map([[stack.root, stack]]), ports: new Map()};
        await assert.rejects(
            checkRsbuildPort(stack, sc, 3000, ['rsbuild'], async () => true),
            {
                message: /xh-server stop, then xh-server start --rsbuild-port 3000/
            }
        );
    });

    it('fails on a port held by a process that lsof and ss do not list', async () => {
        await assert.rejects(check({}, both, {}, [], false), {
            message: /port 3000 is in use by a process that xh-server cannot see/
        });
        const stack = stackOf('/dev/mine');
        const sc = {stacks: new Map([[stack.root, stack]]), ports: null};
        await checkRsbuildPort(stack, sc, 3000, both, async () => true);
        await assert.rejects(checkRsbuildPort(stack, sc, 3000, both, async () => false));
    });

    it('sees a port held on one address only', async () => {
        const srv = net.createServer();
        await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
        const {port} = srv.address() as net.AddressInfo;
        assert.equal(await portFree(port), false);
        await new Promise(resolve => srv.close(resolve));
        assert.equal(await portFree(port), true);
    });

    it('leaves the server running when a restart cannot have the port', async () => {
        const root = makeApp(newDev(), 'toolbox');
        process.env.XH_SERVER_STATE_DIR = path.join(tmp, 'port-state');
        const dir = stackDir(root);
        const steps = [
            {cmd: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: tmp}
        ];
        const pid = startRunner(dir, 'rsbuild', steps, {});
        // Hold 3009. If something else holds it already, that serves as well.
        const srv = net.createServer();
        await new Promise<void>(resolve => {
            srv.once('error', () => resolve());
            srv.listen(3009, resolve);
        });
        try {
            writeRole(dir, {
                version: 1,
                role: 'rsbuild',
                root,
                app: 'toolbox',
                port: 3999,
                pid,
                startedAt: '2026-12-02T10:00:00.000Z',
                checkouts: [],
                env: {}
            });
            const argv = ['restart', 'rsbuild', '--rsbuild-port', '3009', '--dir', root];
            assert.equal(await main(argv), 1);
            assert.ok(pidAlive(pid));
            assert.equal(readRole(dir, 'rsbuild')!.stopRequestedAt, undefined);

            // A start that finds Rsbuild on the port records it for later restarts.
            writeRole(dir, {...readRole(dir, 'rsbuild')!, port: 3008});
            assert.equal(await main(['start', 'rsbuild', '--rsbuild-port=3008', '--dir', root]), 0);
            assert.equal(readRole(dir, 'rsbuild')!.rsbuildPort, 3008);
        } finally {
            srv.close();
            if (pidAlive(pid)) process.kill(-pid, 'SIGKILL');
            delete process.env.XH_SERVER_STATE_DIR;
        }
    });
});

//------------------------
// LAN
//------------------------
describe('--lan', () => {
    const planOf = (...argv: string[]) => plan(parseArgs(argv), {});

    it('is a switch for rsbuild, on start and restart', () => {
        assert.equal(planOf('start', '--lan').lan, true);
        assert.equal(planOf('restart', 'rsbuild', '--no-lan').lan, false);
        assert.equal(planOf('restart').lan, null);
        throwsUser(() => planOf('wait', '--lan'), /--lan only applies to start and restart/);
        throwsUser(() => planOf('start', 'grails', '--lan'), /include rsbuild/);
    });

    it('rejects an XH_DEV_HOST that it would replace', () => {
        const host = ['--rsbuild-env', 'XH_DEV_HOST=toolbox-local.xh.io'];
        throwsUser(() => planOf('start', '--lan', ...host), /--lan and XH_DEV_HOST/);
        assert.equal(planOf('restart', '--no-lan', ...host).lan, false);
    });

    it('binds Rsbuild to every interface, and leaves the host alone without it', () => {
        const env = {A: '1'};
        assert.deepEqual(rsbuildEnv({lan: true, rsbuildEnv: env}, 3002, 8082), {
            A: '1',
            XH_DEV_HOST: '0.0.0.0',
            XH_DEV_PORT: '3002',
            XH_DEV_GRAILS_PORT: '8082'
        });
        assert.ok(!('XH_DEV_HOST' in rsbuildEnv({lan: false, rsbuildEnv: env}, 3002, 8082)));
    });

    it('is kept by a restart, and conflicts with a saved XH_DEV_HOST', () => {
        const rsbuild = {
            version: 1,
            role: 'rsbuild' as const,
            root: '/r',
            app: 'a',
            port: 3000,
            pid: 1,
            startedAt: '2026-12-02T10:00:00Z',
            checkouts: [],
            env: {}
        };
        const on = {rsbuild: {...rsbuild, lan: true}, grails: null};
        assert.equal(restartLaunch(planOf('restart'), on).lan, true);
        assert.equal(restartLaunch(planOf('restart', '--no-lan'), on).lan, false);
        assert.equal(restartLaunch(planOf('restart'), {rsbuild, grails: null}).lan, false);

        const host = {rsbuild: {...rsbuild, env: {XH_DEV_HOST: '10.0.1.42'}}, grails: null};
        const conflict = /--lan and XH_DEV_HOST/;
        throwsUser(() => restartLaunch(planOf('restart', '--lan'), host), conflict);
        assert.equal(restartLaunch(planOf('restart', '--lan', '--no-rsbuild-env'), host).lan, true);
        throwsUser(
            () => restartLaunch(planOf('restart', '--rsbuild-env', 'XH_DEV_HOST=x'), on),
            conflict
        );
    });

    it('gives a URL for each IPv4 address that another device can reach', () => {
        const addr = (address: string, family = 'IPv4', internal = false) =>
            ({address, family, internal}) as os.NetworkInterfaceInfo;
        const urls = lanUrls(3001, {
            lo0: [addr('127.0.0.1', 'IPv4', true)],
            en0: [addr('fe80::1', 'IPv6'), addr('192.168.1.241')],
            en13: [addr('169.254.219.22')],
            utun4: [addr('100.90.12.17')]
        });
        assert.deepEqual(urls, ['http://192.168.1.241:3001', 'http://100.90.12.17:3001']);
    });

    it('shows in status as URLs while the server runs', async () => {
        const root = makeApp(newDev(), 'toolbox');
        process.env.XH_SERVER_STATE_DIR = path.join(tmp, 'lan-state');
        const dir = stackDir(root);
        const steps = [
            {cmd: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], cwd: tmp}
        ];
        const pid = startRunner(dir, 'rsbuild', steps, {});
        try {
            const state = {
                version: 1,
                role: 'rsbuild' as const,
                root,
                app: 'toolbox',
                port: 3999,
                pid,
                startedAt: '2026-12-02T10:00:00.000Z',
                checkouts: [],
                env: {}
            };
            const urlsOf = async () => (await scan([root])).stacks.get(root)!.view.rsbuild.lanUrls;
            writeRole(dir, {...state, lan: true});
            assert.deepEqual(await urlsOf(), lanUrls(3999));
            writeRole(dir, state);
            assert.equal(await urlsOf(), null);

            writeRole(dir, {...state, lan: true});
            process.kill(-pid, 'SIGTERM');
            for (let i = 0; i < 50 && pidAlive(pid); i++) await sleep(100);
            assert.equal(await urlsOf(), null);
        } finally {
            if (pidAlive(pid)) process.kill(-pid, 'SIGKILL');
            delete process.env.XH_SERVER_STATE_DIR;
        }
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

    it('counts only Java as Grails and Rsbuild or webpack as Rsbuild', () => {
        assert.ok(
            fitsRole('grails', '/Library/Java/jdk-25/Contents/Home/bin/java -Dx=1 Application')
        );
        assert.ok(!fitsRole('grails', 'node server.js'));
        assert.ok(fitsRole('rsbuild', 'node /app/node_modules/@rsbuild/core/bin/rsbuild.js dev'));
        assert.ok(fitsRole('rsbuild', 'node node_modules/.bin/webpack serve'));
        assert.ok(!fitsRole('rsbuild', 'node /tmp/lanproxy.mjs 192.168.1.241 3002 3002'));
        assert.ok(fitsRole('rsbuild', null));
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
    // Wait for what followLog has printed, not a fixed time, so a slow machine does not fail.
    async function until(seen: string[], line: string) {
        for (const end = Date.now() + 5000; !seen.includes(line); await sleep(10)) {
            if (Date.now() > end) assert.fail(`never printed '${line}': ${JSON.stringify(seen)}`);
        }
    }

    it('prints the tail, then new lines, and moves to the new log after a restart', async () => {
        const dir = path.join(tmp, 'follow');
        fs.mkdirSync(dir);
        const log = path.join(dir, 'server.log');
        fs.writeFileSync(log, 'a\nb\nERROR c\n');
        const seen: string[] = [];
        const ctl = new AbortController();
        const done = followLog(log, 2, null, l => seen.push(l), ctl.signal, 20);
        await until(seen, 'ERROR c');
        fs.appendFileSync(log, 'd\x1b[31m!\x1b[0m\npart');
        await until(seen, 'd!');
        fs.appendFileSync(log, 'ial\n');
        await until(seen, 'partial');
        fs.renameSync(log, path.join(dir, 'server.prev.log'));
        fs.writeFileSync(log, 'new 1\n');
        await until(seen, 'new 1');
        fs.appendFileSync(log, 'new 2\n');
        await until(seen, 'new 2');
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
        await until(seen, 'ERROR 1');
        fs.appendFileSync(log, 'y\nERROR 2\n');
        await until(seen, 'ERROR 2');
        ctl.abort();
        await done;
        assert.deepEqual(seen, ['ERROR 1', 'ERROR 2']);
    });
});

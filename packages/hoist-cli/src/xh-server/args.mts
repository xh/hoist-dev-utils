/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import {checkLan} from './lan.mts';
import {RSBUILD_BASE, SLOTS} from './ports.mts';
import {fail, ROLES, type Env, type Role} from './util.mts';

export const COMMANDS = ['status', 'start', 'wait', 'stop', 'restart', 'logs'] as const;
export type Command = (typeof COMMANDS)[number];

export interface Args {
    command: Command | 'help';
    /** The server the command names, or null for both. */
    which: Role | null;
    dir: string | null;
    help: boolean;
    all: boolean;
    json: boolean;
    timeout: number;
    n: number;
    grep: string | null;
    follow: boolean;
    owner: string | null;
    agentLogin: boolean | null;
    lan: boolean | null;
    grailsEnv: string[] | null;
    noGrailsEnv: boolean;
    rsbuildEnv: string[] | null;
    noRsbuildEnv: boolean;
    rsbuildPort: number | null;
    noRsbuildPort: boolean;
}

// Flags by kind. A switch has a --no- form; null means not given.
const FLAGS = {
    all: 'all',
    json: 'json',
    help: 'help',
    follow: 'follow',
    f: 'follow',
    'no-grails-env': 'noGrailsEnv',
    'no-rsbuild-env': 'noRsbuildEnv',
    'no-rsbuild-port': 'noRsbuildPort'
} as const;
const SWITCHES = {'agent-login': 'agentLogin', lan: 'lan'} as const;
const VALUES = {dir: 'dir', owner: 'owner', grep: 'grep'} as const;
const NUMBERS = {timeout: 'timeout', n: 'n', 'rsbuild-port': 'rsbuildPort'} as const;
const LISTS = {'grails-env': 'grailsEnv', 'rsbuild-env': 'rsbuildEnv'} as const;

function has<T extends object>(o: T, k: string): k is Extract<keyof T, string> {
    return Object.hasOwn(o, k);
}

/** Parse the command line. Options may come before, between or after the positionals. */
export function parseArgs(argv: string[]): Args {
    const a: Args = {
        command: 'help',
        which: null,
        dir: null,
        help: false,
        all: false,
        json: false,
        timeout: 600,
        n: 80,
        grep: null,
        follow: false,
        owner: null,
        agentLogin: null,
        lan: null,
        grailsEnv: null,
        noGrailsEnv: false,
        rsbuildEnv: null,
        noRsbuildEnv: false,
        rsbuildPort: null,
        noRsbuildPort: false
    };
    const positionals: string[] = [];
    const rest = [...argv];
    while (rest.length) {
        const tok = rest.shift()!;
        if (tok === '-h') {
            a.help = true;
            continue;
        }
        if (!tok.startsWith('-') || tok === '-') {
            positionals.push(tok);
            continue;
        }
        const m = tok.match(/^--?([a-z][a-z-]*)(?:=(.*))?$/s);
        if (!m || (!tok.startsWith('--') && m[1] !== 'n' && m[1] !== 'f')) {
            fail(`unknown option ${tok}. See xh-server --help`);
        }
        const name = m[1];
        const inlineVal = m[2];
        const value = (): string => {
            if (inlineVal !== undefined) return inlineVal;
            if (!rest.length) fail(`--${name} needs a value`);
            return rest.shift()!;
        };
        const noValue = () => {
            if (inlineVal !== undefined) fail(`--${name} takes no value`);
        };
        if (has(FLAGS, name)) {
            noValue();
            a[FLAGS[name]] = true;
        } else if (has(SWITCHES, name)) {
            noValue();
            a[SWITCHES[name]] = true;
        } else if (name.startsWith('no-') && has(SWITCHES, name.slice(3))) {
            noValue();
            a[SWITCHES[name.slice(3) as keyof typeof SWITCHES]] = false;
        } else if (has(VALUES, name)) {
            a[VALUES[name]] = value();
        } else if (has(NUMBERS, name)) {
            const v = value();
            const num = Number(v);
            if (!/^\d+$/.test(v) || num <= 0)
                fail(`--${name} takes a positive whole number, not '${v}'`);
            a[NUMBERS[name]] = num;
        } else if (has(LISTS, name)) {
            (a[LISTS[name]] ??= []).push(value());
        } else {
            fail(`unknown option ${tok}. See xh-server --help`);
        }
    }
    if (a.help) {
        a.command = 'help';
        return a;
    }
    const [command, which, ...extra] = positionals;
    if (!command) return a;
    if (!(COMMANDS as readonly string[]).includes(command)) {
        fail(`unknown command '${command}'. Use one of: ${COMMANDS.join(', ')}`);
    }
    a.command = command as Command;
    if (which !== undefined) {
        if (!(ROLES as readonly string[]).includes(which)) {
            fail(`'${which}' is not rsbuild or grails. Leave it out for both.`);
        }
        a.which = which as Role;
    }
    if (extra.length) fail(`unexpected argument '${extra[0]}'`);
    return a;
}

export function rolesOf(which: Role | null): Role[] {
    return which === null ? [...ROLES] : [which];
}

/** What a start or restart was asked for. Null means not given: start's default, restart keeps. */
export interface Plan {
    roles: Role[];
    agentLogin: boolean | null;
    lan: boolean | null;
    grailsEnv: Env | null;
    rsbuildEnv: Env | null;
    /** The port Rsbuild must run on. False for any free pair. */
    rsbuildPort: number | false | null;
    /** Who starts it: --owner, else XH_SERVER_OWNER. Null keeps the stack's last owner. */
    owner: string | null;
}

/** The ports xh-server gives Rsbuild, from the stack's slot. */
const SLOT_PORT_VARS = ['XH_DEV_PORT', 'XH_DEV_GRAILS_PORT'];

function parseEnv(items: string[], flag: string): Env {
    const ret: Env = {};
    for (const item of items) {
        const eq = item.indexOf('=');
        const key = item.slice(0, eq);
        if (eq < 0 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            fail(`${flag} takes KEY=VAL, not '${item}'`);
        }
        ret[key] = item.slice(eq + 1);
    }
    return ret;
}

/** Check that the flags fit the command, and say what they ask for. */
export function plan(a: Args, env: NodeJS.ProcessEnv = process.env): Plan {
    const roles = rolesOf(a.which);
    const startLike = a.command === 'start' || a.command === 'restart';

    const envFor = (role: Role, items: string[] | null, none: boolean): Env | null => {
        const flag = `--${role}-env`;
        if (items === null && !none) return null;
        if (!startLike) fail(`${flag} only applies to start and restart`);
        if (!roles.includes(role)) fail(`${flag} sets ${role}'s environment: include ${role}`);
        if (items !== null && none) fail(`pass ${flag} or --no-${role}-env, not both`);
        return items !== null ? parseEnv(items, flag) : {};
    };
    const grailsEnv = envFor('grails', a.grailsEnv, a.noGrailsEnv);
    const rsbuildEnv = envFor('rsbuild', a.rsbuildEnv, a.noRsbuildEnv);
    // status and the tools that read it take each port from the stack's slot.
    for (const key of SLOT_PORT_VARS) {
        if (rsbuildEnv && key in rsbuildEnv) {
            fail(
                `--rsbuild-env cannot set ${key}: xh-server sets it from the stack's port pair. ` +
                    'To require a port, use --rsbuild-port.'
            );
        }
    }

    if (a.agentLogin !== null) {
        if (!startLike) fail('--agent-login only applies to start and restart');
        if (!roles.includes('grails')) fail('--agent-login is for grails: include grails');
    }
    if (a.lan !== null) {
        if (!startLike) fail('--lan only applies to start and restart');
        if (!roles.includes('rsbuild')) fail('--lan is for rsbuild: include rsbuild');
        checkLan(a.lan, rsbuildEnv);
    }
    if (a.rsbuildPort !== null || a.noRsbuildPort) {
        if (!startLike) fail('--rsbuild-port only applies to start and restart');
        if (!roles.includes('rsbuild')) fail('--rsbuild-port is for rsbuild: include rsbuild');
    }
    if (a.rsbuildPort !== null) {
        if (a.noRsbuildPort) fail('pass --rsbuild-port or --no-rsbuild-port, not both');
        const last = RSBUILD_BASE + SLOTS - 1;
        if (a.rsbuildPort < RSBUILD_BASE || a.rsbuildPort > last) {
            fail(`--rsbuild-port takes a port from ${RSBUILD_BASE} to ${last}`);
        }
    }
    const rsbuildPort = a.noRsbuildPort ? false : a.rsbuildPort;
    if (a.owner !== null && !startLike) fail('--owner only applies to start and restart');
    if (a.follow && a.command !== 'logs') fail('--follow only applies to logs');
    const owner = startLike ? a.owner || env.XH_SERVER_OWNER || null : null;
    return {roles, agentLogin: a.agentLogin, lan: a.lan, grailsEnv, rsbuildEnv, rsbuildPort, owner};
}

export const HELP = `xh-server: run a Hoist app's dev servers, Rsbuild and Grails.

Works for any Hoist app: a repo or worktree with a Grails build.gradle at its root and a
client-app/package.json on @xh/hoist. Each stack gets a port pair: Rsbuild on 3000+n, Grails on
8080+n. start takes the first free pair, or joins the pair its other server runs on. restart
keeps the pair the stack runs on.

  xh-server status  [--all] [--json]   the stack for this folder (--all: every stack)
  xh-server start   [rsbuild|grails]   start what isn't running (returns at once)
  xh-server wait    [rsbuild|grails]   wait until up. Fails fast if one exits.
  xh-server stop    [rsbuild|grails]
  xh-server restart [rsbuild|grails]
  xh-server logs    rsbuild|grails [-n 80] [--grep RE] [-f]

Leave out rsbuild or grails to act on both. Servers run in the background, outlive the shell
that started them, and log to a file that \`logs\` reads. Run from anywhere in the app, or pass
--dir <folder>.

Rsbuild runs the app's \`start\` script in client-app. Grails runs \`./gradlew bootRun\`. Both build
against the local checkouts in xh-checkouts.local.json at the repo root. Change those with
xh-checkouts set or remove, then restart.

Port, for an app that only works on one, such as for CORS or an OAuth callback:
  --rsbuild-port PORT     rsbuild: run on this port, 3000 to 3009, or fail and say what holds it.
                          Grails takes the matching port, so 3000 needs 8080 free too. restart
                          keeps it. --no-rsbuild-port goes back to any free pair.

Environment, for that run only (.env files are untouched):
  --agent-login           grails: the app's throwaway agent login, from agentLogin in the app's
                          xh-server.json. --no-agent-login turns it off.
  --lan                   rsbuild: listen on every network interface, so a phone can load the app.
                          wait and status show the URLs. localhost still works. --no-lan turns it
                          off.
  --grails-env KEY=VAL    grails: any variable. Repeat for more. --no-grails-env drops them.
  --rsbuild-env KEY=VAL   rsbuild: any variable, such as XH_DEV_LAZY_COMPILATION=false, except
                          XH_DEV_PORT and XH_DEV_GRAILS_PORT. --no-rsbuild-env drops them.
restart keeps all of these unless a flag says otherwise. A new --grails-env or --rsbuild-env
replaces the earlier set. start runs without them unless asked. Values show in status: no secrets.

Owner, for tools that group servers by who started them:
  --owner ID   start/restart: tag the servers with this owner. XH_SERVER_OWNER sets it when
               --owner is not given. Without either, a server keeps the stack's last owner.

Every Grails server runs with APP_<APP>_MULTI_INSTANCE_ENABLED=false, so two local servers of one
app never join one Hazelcast cluster.

Other options: --timeout SECONDS (wait, default 600), -n LINES, --grep RE and -f / --follow
(logs: start RE with (?i) to ignore case. --follow streams new lines, across restarts, until
killed).`;

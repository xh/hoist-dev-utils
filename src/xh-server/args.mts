/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import {LIBS} from './checkouts.mts';
import {fail, ROLES, type Env, type Role} from './util.mts';

export const COMMANDS = ['status', 'start', 'wait', 'stop', 'restart', 'logs'] as const;
export type Command = (typeof COMMANDS)[number];
export type Which = Role | 'both';

export interface Args {
    command: Command | 'help';
    which: Which | null;
    dir: string | null;
    help: boolean;
    all: boolean;
    json: boolean;
    timeout: number;
    n: number;
    grep: string | null;
    follow: boolean;
    owner: string | null;
    inline: boolean | null;
    inlineClient: boolean | null;
    inlineServer: boolean | null;
    hoistReact: string | null;
    hoistCore: string | null;
    agentLogin: boolean | null;
    env: string[] | null;
    noEnv: boolean;
    clientEnv: string[] | null;
    noClientEnv: boolean;
    inlinePackage: string[] | null;
    noInlinePackages: boolean;
}

// Flags by kind. A switch has a --no- form; null means not given.
const FLAGS = {
    all: 'all',
    json: 'json',
    help: 'help',
    follow: 'follow',
    f: 'follow',
    'no-env': 'noEnv'
} as const;
const MORE_FLAGS = {
    'no-client-env': 'noClientEnv',
    'no-inline-packages': 'noInlinePackages'
} as const;
const SWITCHES = {
    inline: 'inline',
    'inline-client': 'inlineClient',
    'inline-server': 'inlineServer',
    'agent-login': 'agentLogin'
} as const;
const VALUES = {
    dir: 'dir',
    owner: 'owner',
    grep: 'grep',
    'hoist-react': 'hoistReact',
    'hoist-core': 'hoistCore'
} as const;
const NUMBERS = {timeout: 'timeout', n: 'n'} as const;
const LISTS = {env: 'env', 'client-env': 'clientEnv', 'inline-package': 'inlinePackage'} as const;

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
        inline: null,
        inlineClient: null,
        inlineServer: null,
        hoistReact: null,
        hoistCore: null,
        agentLogin: null,
        env: null,
        noEnv: false,
        clientEnv: null,
        noClientEnv: false,
        inlinePackage: null,
        noInlinePackages: false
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
        if (!m || (tok.startsWith('-') && !tok.startsWith('--') && m[1] !== 'n' && m[1] !== 'f')) {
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
        } else if (has(MORE_FLAGS, name)) {
            noValue();
            a[MORE_FLAGS[name]] = true;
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
    if (!command) {
        a.command = 'help';
        return a;
    }
    if (!(COMMANDS as readonly string[]).includes(command)) {
        fail(`unknown command '${command}'. Use one of: ${COMMANDS.join(', ')}`);
    }
    a.command = command as Command;
    if (which !== undefined) {
        if (!['client', 'server', 'both'].includes(which)) {
            fail(`'${which}' is not client, server or both`);
        }
        a.which = which as Which;
    }
    if (extra.length) fail(`unexpected argument '${extra[0]}'`);
    return a;
}

export function rolesOf(which: Which | null): Role[] {
    return which === null || which === 'both' ? [...ROLES] : [which];
}

/** What a start or restart was asked for. Null means not given: start's default, restart keeps. */
export interface Plan {
    roles: Role[];
    /** True runs the role inline, false normally. */
    modes: Partial<Record<Role, boolean | null>>;
    /** The --hoist-react / --hoist-core checkout, for an inline role. */
    paths: Partial<Record<Role, string | null>>;
    agentLogin: boolean | null;
    serverEnv: Env | null;
    clientEnv: Env | null;
    /** --inline-package specs. [] for --no-inline-packages. */
    packageSpecs: string[] | null;
    /** Who starts it: --owner, else XH_SERVER_OWNER. Null keeps the stack's last owner. */
    owner: string | null;
}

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
    const flags: Record<Role, boolean | null> = {client: a.inlineClient, server: a.inlineServer};
    const paths: Record<Role, string | null> = {client: a.hoistReact, server: a.hoistCore};

    const inlineGiven =
        a.inline !== null || ROLES.some(r => flags[r] !== null || paths[r] !== null);
    if (inlineGiven && !startLike) fail('the inline flags only apply to start and restart');
    for (const role of ROLES) {
        if (!paths[role]) continue;
        const lib = LIBS[role];
        if (!roles.includes(role))
            fail(`--${lib} needs the ${role} in the command (${role} or both)`);
        if (flags[role] === false || (flags[role] === null && a.inline === false)) {
            fail(`--${lib} runs the ${role} inline: drop the --no-inline flag`);
        }
        flags[role] = true; // A checkout implies inline for its server.
    }
    for (const role of ROLES) {
        const v = flags[role];
        if (v !== null && !roles.includes(role)) {
            fail(
                `--${v ? '' : 'no-'}inline-${role} needs the ${role} in the command (${role} or both)`
            );
        }
    }

    let serverEnv: Env | null = null;
    if (a.env !== null || a.noEnv || a.agentLogin !== null) {
        if (!startLike) fail('--agent-login and --env only apply to start and restart');
        if (!roles.includes('server')) {
            fail(
                "--agent-login and --env set the server's environment: include the server (server or both)"
            );
        }
        if (a.env !== null && a.noEnv) fail('pass --env or --no-env, not both');
        if (a.env !== null) serverEnv = parseEnv(a.env, '--env');
        else if (a.noEnv) serverEnv = {};
    }

    let clientEnv: Env | null = null;
    if (a.clientEnv !== null || a.noClientEnv) {
        if (!startLike) fail('--client-env only applies to start and restart');
        if (!roles.includes('client')) {
            fail("--client-env sets the client's environment: include the client (client or both)");
        }
        if (a.clientEnv !== null && a.noClientEnv)
            fail('pass --client-env or --no-client-env, not both');
        clientEnv = a.clientEnv !== null ? parseEnv(a.clientEnv, '--client-env') : {};
    }

    let packageSpecs: string[] | null = null;
    if (a.inlinePackage !== null || a.noInlinePackages) {
        if (!startLike) fail('--inline-package only applies to start and restart');
        if (!roles.includes('client')) {
            fail('inline packages run in the client: include the client (client or both)');
        }
        if (a.inlinePackage !== null && a.noInlinePackages) {
            fail('pass --inline-package or --no-inline-packages, not both');
        }
        packageSpecs = a.inlinePackage ?? [];
    }

    if (a.owner !== null && !startLike) fail('--owner only applies to start and restart');
    if (a.follow && a.command !== 'logs') fail('--follow only applies to logs');
    const owner = startLike ? a.owner || env.XH_SERVER_OWNER || null : null;

    // A role's own flag wins over --inline.
    const modes: Partial<Record<Role, boolean | null>> = {};
    for (const role of roles) modes[role] = flags[role] ?? a.inline;
    return {
        roles,
        modes,
        paths,
        agentLogin: a.agentLogin,
        serverEnv,
        clientEnv,
        packageSpecs,
        owner
    };
}

export const HELP = `xh-server: run a Hoist app's dev servers - the client (Rsbuild) and the server (Grails).

Works for any Hoist app: a repo or worktree with a Grails build.gradle at its root and a
client-app/package.json on @xh/hoist. Each stack gets a port pair: 3000+n / 8080+n.

  xh-server status  [--all] [--json]          the stack for this folder (--all: every stack)
  xh-server start   [client|server|both]      start what isn't running (returns at once)
  xh-server wait    [client|server|both]      wait until up; fails fast if one exits
  xh-server stop    [client|server|both]
  xh-server restart [client|server|both]
  xh-server logs    client|server [-n 80] [--grep RE] [-f]

Servers run in the background, outlive the shell that started them, and log to a file that
\`logs\` reads. Run from anywhere in the app, or pass --dir <folder>.

start and restart can run each server inline, against a local Hoist checkout:
  --inline-client   the client via \`startWithHoist\`, against hoist-react
  --inline-server   the server with -PrunHoistInline=true, against hoist-core
  --inline          every server the command targets
Each has a --no- form. restart keeps each server's current mode unless a flag says otherwise.
start runs a server normally unless a flag says otherwise.

Which checkout an inline server uses, passed to the app as XH_HOIST_REACT_PATH (client) or
XH_HOIST_CORE_PATH (server):
  --hoist-react PATH / --hoist-core PATH   this checkout (implies inline for that server). PATH
                                           can be . (the folder you're in) or a bare worktree
                                           name: css-var-simplify = <lib>-worktrees/css-var-simplify
  in a worktree <x>-worktrees/<name>       <lib>-worktrees/<name> beside it, else an error
  in a main checkout                       its sibling, ../hoist-react or ../hoist-core
restart keeps the checkout a server runs against unless a path flag says otherwise.

Companion packages inline in the client, passed to the app as XH_INLINE_PACKAGES:
  --inline-package NAME[=PATH]   repeat for more. PATH takes the forms --hoist-react takes.
                                 Without it: in a worktree, <lib>-worktrees/<same name>; in a
                                 main checkout, ../<lib>. <lib> is NAME without its scope.
  --no-inline-packages           run the client without them.
xh-server installs each checkout's dependencies first. restart keeps the list; a new
--inline-package replaces it.

Environment, for that run only (.env files are untouched):
  --agent-login        server: the app's throwaway agent login, from agentLogin in the app's
                       xh-server.json. --no-agent-login turns it off.
  --env KEY=VAL        server: any variable; repeat for more. --no-env drops them.
  --client-env KEY=VAL client: any variable, e.g. XH_DEV_LAZY_COMPILATION=false.
                       --no-client-env drops them.
restart keeps all of these unless a flag says otherwise; a new --env or --client-env replaces
the earlier set. start runs without them unless asked. Values show in status: no secrets.

Owner, for tools that group servers by who started them:
  --owner ID           start/restart: tag the servers with this owner. XH_SERVER_OWNER sets it
                       when --owner is not given. Without either, a server keeps the stack's
                       last owner. status --json shows it as owner.

Every server runs with APP_<APP>_MULTI_INSTANCE_ENABLED=false, so two local servers of one app
never join one Hazelcast cluster.

Other options: --timeout SECONDS (wait, default 600), -n LINES, --grep RE and -f / --follow
(logs: start RE with (?i) to ignore case; --follow streams new lines, across restarts, until
killed).`;

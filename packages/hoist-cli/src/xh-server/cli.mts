/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import path from 'node:path';
import {findRoot} from './app.mts';
import {HELP, parseArgs, plan} from './args.mts';
import {logs, restart, start, status, stop, wait} from './commands.mts';
import {scan} from './scan.mts';
import {fail, isDir, XhServerError} from './util.mts';

/** Run xh-server with the given arguments. Returns the exit code. */
export async function main(argv: string[]): Promise<number> {
    try {
        const a = parseArgs(argv);
        if (a.command === 'help') {
            console.log(HELP);
            return 0;
        }
        const cwd = process.cwd();
        const dir = path.resolve(cwd, a.dir ?? '.');
        // A folder that is gone, such as a deleted worktree, may be an orphan stack. Never climb
        // from it to an app above, which could be another stack: stop would act on that one.
        const root = isDir(dir) ? findRoot(dir) : await orphanRoot(dir);
        if (!root && !isDir(dir) && a.command !== 'status') {
            fail(`${dir} does not exist, and no running stack was started there`);
        }
        if (a.command === 'status') {
            await status(root, a.all, a.json);
            return 0;
        }
        if (!root)
            fail(`${dir} is not inside a Hoist app (build.gradle + client-app on @xh/hoist)`);
        const p = plan(a);
        if ((a.command === 'start' || a.command === 'restart') && !findRoot(root)) {
            fail(`${root} is gone: stop its servers, then start them from the app's folder`);
        }
        switch (a.command) {
            case 'start':
                await start(root, p);
                break;
            case 'restart':
                await restart(root, p);
                break;
            case 'stop':
                await stop(root, p.roles);
                break;
            case 'wait':
                await wait(root, a.which, a.timeout);
                break;
            case 'logs':
                if (!a.which) fail('logs needs rsbuild or grails');
                await logs(root, a.which, a.n, a.grep, a.follow);
                break;
        }
        return 0;
    } catch (e) {
        if (e instanceof XhServerError) {
            console.error(`xh-server: ${e.message}`);
            return 1;
        }
        throw e;
    }
}

/** The root of a running stack whose folder is gone (a deleted worktree) at or above dir. */
async function orphanRoot(dir: string): Promise<string | null> {
    const {stacks} = await scan([], false);
    for (const s of stacks.values()) {
        if (s.view.orphan && (dir === s.root || dir.startsWith(s.root + path.sep))) return s.root;
    }
    return null;
}

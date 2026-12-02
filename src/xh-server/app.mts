/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fail, isFile, readText, realpath, type Env} from './util.mts';

/** The app's own xh-server settings, in this file at the root of its repo. */
export const CONFIG_FILE = 'xh-server.json';

export interface AppConfig {
    /** A throwaway login for agents. Its env holds the app's own settings for it. */
    agentLogin?: {user: string; password: string; note?: string; env?: Env};
    /** Variables for every server and client run. */
    serverEnv?: Env;
    clientEnv?: Env;
}

export interface AgentLogin {
    user: string;
    password: string;
    note: string | null;
    env: Env;
}

/** A Hoist app root: a Grails build.gradle beside a client-app on @xh/hoist. */
export function isHoistRoot(dir: string): boolean {
    if (!isFile(path.join(dir, 'build.gradle'))) return false;
    return readText(path.join(dir, 'client-app', 'package.json')).includes('"@xh/hoist"');
}

/** The Hoist app root at or above a folder, or null. */
export function findRoot(start: string | null | undefined): string | null {
    if (!start) return null;
    let dir = realpath(start);
    while (true) {
        if (isHoistRoot(dir)) return dir;
        const parent = path.dirname(dir);
        if (parent === dir) return null;
        dir = parent;
    }
}

/** The app code: rootProject.name in settings.gradle, else the folder name. */
export function appCode(root: string): string {
    const m = readText(path.join(root, 'settings.gradle')).match(
        /rootProject\.name\s*=\s*['"]([^'"]+)/
    );
    return m ? m[1] : path.basename(root);
}

/** hoist-core reads instance configs from APP_<CODE>_<KEY>: my-app -> APP_MY_APP_. */
export function envPrefix(app: string): string {
    return 'APP_' + app.toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_';
}

export function readAppConfig(root: string): AppConfig {
    const file = path.join(root, CONFIG_FILE);
    let text: string;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch {
        return {};
    }
    let cfg: any;
    try {
        cfg = JSON.parse(text);
    } catch (e) {
        fail(`${file} is not valid JSON: ${(e as Error).message}`);
    }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) fail(`${file} must hold an object`);
    for (const key of ['serverEnv', 'clientEnv']) checkEnvMap(cfg[key], `${file}: ${key}`);
    if (cfg.agentLogin !== undefined) checkEnvMap(cfg.agentLogin?.env, `${file}: agentLogin.env`);
    return cfg;
}

function checkEnvMap(env: unknown, where: string) {
    if (env === undefined) return;
    const ok =
        env &&
        typeof env === 'object' &&
        !Array.isArray(env) &&
        Object.values(env).every(v => typeof v === 'string');
    if (!ok) fail(`${where} must map variable names to string values`);
}

/**
 * The app's throwaway agent login, or null if it has none. The bootstrap admin variables come
 * from user and password, as hoist-core names them.
 */
export function agentLoginInfo(root: string, app: string): AgentLogin | null {
    const cfg = readAppConfig(root).agentLogin;
    if (!cfg?.user || !cfg?.password) return null;
    const pre = envPrefix(app);
    return {
        user: cfg.user,
        password: cfg.password,
        note: cfg.note ?? null,
        env: {
            ...cfg.env,
            [pre + 'BOOTSTRAP_ADMIN_USER']: cfg.user,
            [pre + 'BOOTSTRAP_ADMIN_PASSWORD']: cfg.password
        }
    };
}

export function checkAgentLogin(root: string, app: string): AgentLogin {
    return (
        agentLoginInfo(root, app) ??
        fail(
            `no agent login set up for ${app}. Add agentLogin {user, password, note, env} to ` +
                path.join(root, CONFIG_FILE)
        )
    );
}

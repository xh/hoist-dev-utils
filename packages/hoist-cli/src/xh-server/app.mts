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
    /**
     * A throwaway login for agents, for `--agent-login`. grailsEnv holds the Grails settings that
     * the login needs, such as a local database.
     */
    agentLogin?: {user: string; password: string; note?: string; grailsEnv?: Env};
}

export interface AgentLogin {
    user: string;
    password: string;
    note: string | null;
    /** Every variable the login sets for Grails, the bootstrap admin included. */
    grailsEnv: Env;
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
    if (!isObject(cfg)) fail(`${file} must hold an object`);
    checkKeys(cfg, ['agentLogin'], file);
    if (cfg.agentLogin !== undefined) {
        const login = cfg.agentLogin;
        if (!isObject(login)) fail(`${file}: agentLogin must hold an object`);
        checkKeys(login, ['user', 'password', 'note', 'grailsEnv'], `${file}: agentLogin`);
        checkEnvMap(login.grailsEnv, `${file}: agentLogin.grailsEnv`);
    }
    return cfg;
}

function isObject(v: unknown): v is Record<string, unknown> {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Fail on a key the file may not hold, so a misspelled or old setting is not silently ignored. */
function checkKeys(obj: Record<string, unknown>, allowed: string[], where: string) {
    const bad = Object.keys(obj).find(k => !allowed.includes(k));
    if (bad) fail(`${where} holds "${bad}". It may hold only ${allowed.join(', ')}.`);
}

function checkEnvMap(env: unknown, where: string) {
    if (env === undefined) return;
    const ok = isObject(env) && Object.values(env).every(v => typeof v === 'string');
    if (!ok) fail(`${where} must map variable names to string values`);
}

/** The package manager a folder's lockfile names. */
export function packageManager(dir: string): string {
    if (isFile(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (isFile(path.join(dir, 'package-lock.json'))) return 'npm';
    return 'pnpm';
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
        grailsEnv: {
            ...cfg.grailsEnv,
            [pre + 'BOOTSTRAP_ADMIN_USER']: cfg.user,
            [pre + 'BOOTSTRAP_ADMIN_PASSWORD']: cfg.password
        }
    };
}

export function checkAgentLogin(root: string, app: string): AgentLogin {
    return (
        agentLoginInfo(root, app) ??
        fail(
            `no agent login set up for ${app}. Add agentLogin {user, password, note, grailsEnv} to ` +
                path.join(root, CONFIG_FILE)
        )
    );
}

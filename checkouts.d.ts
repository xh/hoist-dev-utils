/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */

/** The record of local checkouts at a repo root: `xh-checkouts.local.json`. */
export declare const RECORD_FILE: string;
export declare const HOIST: '@xh/hoist';
export declare const HOIST_CORE: 'io.xh:hoist-core';

export interface Checkout {
    /** A package name such as `@xh/hoist`, or a Gradle id such as `io.xh:hoist-core`. */
    id: string;
    /** The checkout's real path. */
    path: string;
    /**
     * Where the path came from: 'record', 'project', an environment variable's name,
     * 'paired worktree' or 'sibling'.
     */
    source: string;
}

export interface CheckoutsOptions {
    /** The folder to look up from: an app's client-app, or a library root. Default: the cwd. */
    start?: string;
    /** True when project config requires inline Hoist. */
    inlineHoist?: boolean;
    /** Packages project config requires inline, each with an optional default path. */
    packages?: {name: string; path?: string | null}[];
    /** The environment. Default: process.env. */
    env?: Record<string, string | undefined>;
}

export interface Checkouts {
    /** The repo root. */
    repo: string;
    /** The record file, or null if there is none or it is switched off. */
    file: string | null;
    /** True when XH_CHECKOUTS=off switches the record off. */
    off: boolean;
    /** hoist-react, when Hoist runs inline. */
    hoist: Checkout | null;
    /** Other npm packages that run inline. */
    packages: Checkout[];
    /** Gradle builds for the app's settings.gradle to include, such as hoist-core. */
    gradle: Checkout[];
    /** Ids the record lists with a null path. */
    parked: string[];
    warnings: string[];
}

/** Resolve the local checkouts. Throws a string when a checkout is missing or wrong. */
export declare function resolveCheckouts(opts: CheckoutsOptions & {start: string}): Checkouts;

/** One checkout's path, or null when the package comes from its installed release. */
export declare function checkoutPath(id: string, opts?: CheckoutsOptions): string | null;

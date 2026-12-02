/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */

/** The checkouts file at a repo root: `xh-checkouts.local.json`. */
export declare const CHECKOUTS_FILE: string;
/** Set this environment variable to 'off' to ignore the checkouts file. */
export declare const CHECKOUTS_VAR: string;
export declare const HOIST: '@xh/hoist';
export declare const HOIST_CORE: 'io.xh:hoist-core';

export interface Checkout {
    /** An npm package name such as `@xh/hoist`, or a Gradle id such as `io.xh:hoist-core`. */
    id: string;
    /** The checkout's real, absolute path. */
    path: string;
}

export interface CheckoutsOptions {
    /** The folder to look up from, such as an app's client-app. Default: the cwd. */
    start?: string;
    /** The environment. Default: process.env. */
    env?: Record<string, string | undefined>;
}

export interface Checkouts {
    /** The repo root. */
    repo: string;
    /** The checkouts file, or null when there is none or it is ignored. */
    file: string | null;
    /** True when XH_CHECKOUTS=off ignores the file. */
    off: boolean;
    /** hoist-react, when the file lists it. */
    hoist: Checkout | null;
    /** The other npm packages the file lists. */
    packages: Checkout[];
    /** The Gradle builds the file lists, for the app's settings.gradle to include. */
    gradle: Checkout[];
}

export interface CheckoutsReport {
    repo: string;
    file: string | null;
    off: boolean;
    /** Why the file cannot be read, or null. */
    problem: string | null;
    /** Each entry, with why its path cannot serve, or null. */
    entries: (Checkout & {problem: string | null})[];
}

/** Read and check the checkouts file. Never throws. */
export declare function inspectCheckouts(opts: CheckoutsOptions & {start: string}): CheckoutsReport;

/** The checkouts. Throws a one-line message string for a bad file or entry. */
export declare function resolveCheckouts(opts: CheckoutsOptions & {start: string}): Checkouts;

/** One checkout's path, or null when the package comes from its installed release. */
export declare function checkoutPath(id: string, opts?: CheckoutsOptions): string | null;

/** Where a checkout usually is: a paired worktree if it exists, else the main checkout's sibling. */
export declare function defaultCheckout(repo: string, id: string): string;

/** Why a path cannot serve as a checkout of a package, or null if it can. */
export declare function checkoutProblem(id: string, path: string): string | null;

/** The id for a name as typed: hoist-react and hoist-core map to their ids. Throws if invalid. */
export declare function idOf(name: string): string;

/** The repo root at or above a folder. */
export declare function repoRoot(start: string): string;

export declare function libName(id: string): string;
export declare function isGradleId(id: string): boolean;
export declare function expandHome(p: string): string;

/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

/**
 * Builds the JSON that hoist-react's `ChangelogService` imports as `@xh/app-changelog.json`, from
 * an app's CHANGELOG.md:
 *
 *  {
 *      title: 'Changelog',
 *      versions: [{
 *          version: '2.1.0',
 *          title: 'v2.1.0 - 2026-10-01',
 *          date: '2026-10-01',
 *          sections: [{title: 'New Features', items: ['Added `Foo` ...']}]
 *      }]
 *  }
 *
 * `sections` lists only `###` sections with at least one entry, in source order. Entries above any
 * `###` heading go in a section with a null title. Each item is the markdown of a whole bullet
 * without its leading `* ` marker, with its other lines dedented to match. Sub-bullets stay a
 * nested markdown list.
 */

const {parseChangelog} = require('./parse');

const TITLE = /^# ?([^#].*)$/m,
    LIST_MARKER = /^\s*(?:[*+-]|\d+[.)])\s+/;

/**
 * Build the app changelog JSON from the text of a CHANGELOG.md.
 *
 * @param {string} changelogText
 * @returns {{title: ?string, versions: Object[]}}
 */
function buildAppChangelogJson(changelogText) {
    const {preamble, releases} = parseChangelog(changelogText);
    return {
        title: TITLE.exec(preamble)?.[1].trim() ?? null,
        versions: releases.map(toVersionJson)
    };
}

//------------------------
// Implementation
//------------------------
function toVersionJson({version, title, date, unreleased, sections: sourceSections}) {
    const sections = [];
    sourceSections.forEach(({heading, blocks}) => {
        const items = blocks.filter(b => b.type === 'entry').map(b => toMarkdownItem(b.text));
        if (!items.length) return;

        const existing = sections.find(s => s.title === heading);
        if (existing) {
            existing.items.push(...items);
        } else {
            sections.push({title: heading, items});
        }
    });

    // An unreleased heading such as `## v5.0 - SNAPSHOT` must not read as the 5.0 release, or
    // marking it read would hide the real 5.0 from users once it ships.
    if (unreleased && version && !/snapshot/i.test(version)) version = `${version}-SNAPSHOT`;

    return {version, title, date, sections};
}

// Drop the leading marker and dedent the following lines by the marker's width.
function toMarkdownItem(entryText) {
    const [first, ...rest] = entryText.split('\n'),
        width = LIST_MARKER.exec(first)[0].length,
        dedent = new RegExp(`^ {0,${width}}`);
    return [first.slice(width), ...rest.map(l => l.replace(dedent, ''))].join('\n');
}

module.exports = {buildAppChangelogJson};

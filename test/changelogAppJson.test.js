/*
 * This file belongs to Hoist, an application development toolkit
 * developed by Extremely Heavy Industries (www.xh.io | info@xh.io)
 *
 * Copyright © 2026 Extremely Heavy Industries Inc.
 */
'use strict';

const assert = require('node:assert/strict'),
    fs = require('node:fs'),
    path = require('node:path'),
    {describe, it} = require('node:test');

const {buildAppChangelogJson} = require('../lib/changelog/appJson');

const FIXTURES = path.join(__dirname, 'fixtures', 'changelogs');

// `app-patterns.md` reproduces, with neutral text, the layouts found in app changelogs: sub-bullets,
// lazy and indented wrapped lines, `-` markers, bullets with no `###` section, a `##` used as a
// section, and a footer.
describe('buildAppChangelogJson', () => {
    const json = buildAppChangelogJson(
            fs.readFileSync(path.join(FIXTURES, 'app-patterns.md'), 'utf8')
        ),
        byVersion = v => json.versions.find(it => it.version === v);

    it('reads a two-part unreleased version as a snapshot, so it cannot be marked read', () => {
        assert.equal(json.versions[0].version, '5.0-SNAPSHOT');
    });

    it('reads the version, title and date of each release', () => {
        const {version, title, date} = byVersion('4.1.0');
        assert.deepEqual(
            {version, title, date},
            {version: '4.1.0', title: 'v4.1.0 - 2026-10-27', date: '2026-10-27'}
        );
    });

    it('lists sections with entries, as markdown without the leading marker', () => {
        const {sections} = byVersion('4.1.0');
        assert.deepEqual(
            sections.map(s => s.title),
            ['New Features', 'Technical', 'Libraries']
        );
        assert.equal(
            sections[0].items[1],
            'Added **contact** fields to the company editor, as described in ' +
                '[the guide](https://xh.io/guide).'
        );
    });

    it('keeps sub-bullets as a nested markdown list', () => {
        assert.equal(
            byVersion('4.1.0').sections[1].items[2],
            [
                'Config changes:',
                '* Update `targetUpgradeVersion: 28`',
                '  * Adds the contact fields to the data dictionary.',
                '  * Migrates an enabled `checklistSpec` config to a `CHECKLIST` blob.'
            ].join('\n')
        );
    });

    it('keeps wrapped lines in their item, without the indent', () => {
        const {items} = byVersion('1.49.0').sections[0];
        assert.equal(items.length, 3);
        assert.equal(
            items[2],
            'Fixed a wrapped bullet whose second line is indented, as a library changelog writes ' +
                'it, and\nwhose third line is too.'
        );
    });

    it('puts entries above any ### heading in a null-titled section', () => {
        assert.deepEqual(byVersion('1.48.0').sections, [
            {title: null, items: ['Hoist Core v33.2 -> v36.1', 'Hoist React v78.1.4 -> v80.0.1']}
        ]);
    });
});

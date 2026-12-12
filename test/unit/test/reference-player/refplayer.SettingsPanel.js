/**
 * Tests for the Reference Player SettingsPanel.
 *
 * Renders the settings drawer into a test container and verifies that the generated controls
 * read from and write to a real dash.js MediaPlayer instance.
 */

import { describe, it, beforeEach, afterEach, expect, vi } from 'vite-plus/test';
import MediaPlayer from '../../../../src/streaming/MediaPlayer.js';
import Settings from '../../../../src/core/Settings.js';
import { SettingsController } from '../../../../samples/dash-if-reference-player/app/js/SettingsController.js';
import { SettingsPanel } from '../../../../samples/dash-if-reference-player/app/js/SettingsPanel.js';
import SETTINGS_OVERRIDES from '../../../../samples/dash-if-reference-player/app/data/settingsOverrides.js';

describe('Reference Player - SettingsPanel', () => {

    let context, player, settings, settingsController, settingsPanel, testContainer, confirmAnswer;

    const LAYOUT_STORAGE_KEY = 'rp-settings-layout';

    const DRAWER_MARKUP = `
        <button id="btn-options"><span id="settings-modified-badge" hidden>0</span></button>
        <div id="settings-classic-slot"></div>
        <div id="settings-backdrop"></div>
        <aside id="settings-drawer" hidden>
            <button id="settings-layout-toggle"></button>
            <span id="settings-modified-chip" hidden></span>
            <ul>
                <li><h6 id="settings-presets-header">Presets</h6></li>
                <li><button id="btn-copy-url"></button></li>
                <li><button id="settings-copy-code"></button></li>
                <li><button id="settings-export"></button></li>
                <li><button id="settings-import"></button></li>
                <li><button id="settings-reset-all"></button></li>
            </ul>
            <button id="settings-close"></button>
            <input type="file" id="settings-import-file">
            <input type="search" id="settings-search">
            <select id="settings-filter">
                <option value="common">Common</option>
                <option value="all">All</option>
                <option value="modified">Modified</option>
            </select>
            <div id="settings-status" hidden></div>
            <div id="settings-list">
                <section data-page-section="playback">
                    <button class="settings-category-header" data-action="toggle-category"
                            data-category="page-playback" aria-expanded="false">
                        <i class="bi"></i>
                        <span class="settings-category-label">Playback</span>
                        <span class="settings-category-count"></span>
                    </button>
                    <div class="settings-page-rows" hidden>
                        <div data-page-row><label for="opt-autoplay">Auto play</label><input id="opt-autoplay"></div>
                        <div data-page-row><label for="opt-muted">Muted</label><input id="opt-muted"></div>
                    </div>
                </section>
                <section data-page-section="drm">
                    <button class="settings-category-header" data-action="toggle-category"
                            data-category="page-drm" aria-expanded="false">
                        <i class="bi"></i>
                        <span class="settings-category-label">DRM</span>
                        <span class="settings-category-count"></span>
                    </button>
                    <div class="settings-page-rows" hidden>
                        <div data-page-row><label for="drm-wv-url">Widevine license URL</label>
                            <input id="drm-wv-url"></div>
                    </div>
                </section>
                <div id="settings-generated"></div>
            </div>
        </aside>`;

    function pageSection(key) {
        return testContainer.querySelector(`[data-page-section="${key}"]`);
    }

    function visiblePageRows(key) {
        return [...pageSection(key).querySelectorAll('[data-page-row]')]
            .filter((element) => !element.hidden)
            .map((element) => element.querySelector('label').textContent);
    }

    function row(path) {
        return testContainer.querySelector(`.setting-row[data-path="${path}"]`);
    }

    function input(path) {
        return testContainer.querySelector(`.setting-input[data-path="${path}"]`);
    }

    function categoryHeader(id) {
        return testContainer.querySelector(`.settings-category-header[data-category="${id}"]`);
    }

    function selectFilter(name) {
        const select = document.getElementById('settings-filter');
        select.value = name;
        select.dispatchEvent(new Event('change'));
    }

    function filterCount(name) {
        const option = testContainer.querySelector(`#settings-filter option[value="${name}"]`);
        return option.textContent.match(/\((\d+)\)/)[1];
    }

    function search(text) {
        const field = document.getElementById('settings-search');
        field.value = text;
        field.dispatchEvent(new Event('input'));
    }

    function change(path, value) {
        const field = input(path);
        if (field.type === 'checkbox') {
            field.checked = value;
        } else {
            field.value = value;
        }
        field.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function listedPaths() {
        return [...testContainer.querySelectorAll('.setting-row[data-path]')].map((element) => element.dataset.path);
    }

    function sorted(values) {
        return [...values].sort();
    }

    function createUnderTest() {
        const panel = new SettingsPanel(settingsController);
        panel.init();
        return panel;
    }

    beforeEach(() => {
        context = {};
        settings = Settings(context).getInstance();
        player = MediaPlayer().create();
        player.setConfig({ settings });

        localStorage.removeItem(LAYOUT_STORAGE_KEY);
        testContainer = document.createElement('div');
        testContainer.innerHTML = DRAWER_MARKUP;
        document.body.appendChild(testContainer);

        confirmAnswer = true;
        vi.spyOn(window, 'confirm').mockImplementation(() => confirmAnswer);

        settingsController = new SettingsController({ player, setInitialMediaSettings: vi.fn() });
        settingsController.init();
        settingsPanel = createUnderTest();
    });

    afterEach(() => {
        document.body.classList.remove('settings-open', 'settings-classic');
        localStorage.removeItem(LAYOUT_STORAGE_KEY);
        document.querySelector('.copy-notification')?.remove();
        testContainer.remove();
    });

    describe('drawer', () => {

        it('opens and closes from the Options button', () => {
            const drawer = document.getElementById('settings-drawer');
            const button = document.getElementById('btn-options');

            button.click();

            expect(drawer.hidden).toBe(false);
            expect(button.getAttribute('aria-expanded')).toBe('true');
            expect(document.body.classList.contains('settings-open')).toBe(true);

            button.click();

            expect(drawer.hidden).toBe(true);
            expect(button.getAttribute('aria-expanded')).toBe('false');
            expect(document.body.classList.contains('settings-open')).toBe(false);
        });

        describe('Escape where the drawer covers the page', () => {

            function pressEscape(target) {
                target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
            }

            beforeEach(() => {
                vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true });
                settingsPanel.open();
            });

            it('closes the drawer', () => {
                pressEscape(document.getElementById('settings-close'));

                expect(document.getElementById('settings-drawer').hidden).toBe(true);
            });

            it('leaves the drawer open while a menu inside it is open', () => {
                const menu = document.createElement('ul');
                menu.className = 'dropdown-menu show';
                const item = menu.appendChild(document.createElement('button'));
                document.getElementById('settings-drawer').append(menu);

                pressEscape(item);

                expect(document.getElementById('settings-drawer').hidden).toBe(false);
            });

            it('clears the search first and closes the drawer on the next press', () => {
                const field = document.getElementById('settings-search');
                search('jumpGaps');

                pressEscape(field);

                expect(document.getElementById('settings-drawer').hidden).toBe(false);
                expect(field.value).toBe('');
                expect(document.getElementById('settings-status').hidden).toBe(true);

                pressEscape(field);

                expect(document.getElementById('settings-drawer').hidden).toBe(true);
            });
        });
    });

    describe('layout', () => {

        it('starts as a drawer with collapsed categories', () => {
            const drawer = document.getElementById('settings-drawer');

            expect(settingsPanel.layout).toBe('drawer');
            expect(drawer.classList.contains('is-classic')).toBe(false);
            expect(drawer.parentNode.id).not.toBe('settings-classic-slot');
        });

        it('moves the panel under the URL bar and opens every section in the classic layout', () => {
            const drawer = document.getElementById('settings-drawer');
            const common = SETTINGS_OVERRIDES.common;

            document.getElementById('settings-layout-toggle').click();

            expect(settingsPanel.layout).toBe('classic');
            expect(drawer.parentNode.id).toBe('settings-classic-slot');
            expect(drawer.classList.contains('is-classic')).toBe(true);
            expect(document.body.classList.contains('settings-classic')).toBe(true);
            expect(sorted(listedPaths())).toEqual(sorted(common));
            expect(pageSection('drm').querySelector('.settings-page-rows').hidden).toBe(false);
        });

        it('returns to the drawer and collapses the categories again', () => {
            const toggle = document.getElementById('settings-layout-toggle');
            const drawer = document.getElementById('settings-drawer');

            toggle.click();
            toggle.click();

            expect(settingsPanel.layout).toBe('drawer');
            expect(drawer.parentNode).toBe(testContainer);
            expect(document.body.classList.contains('settings-classic')).toBe(false);
            expect(listedPaths()).toEqual([]);
        });

        it('keeps the value of a page option when the layout changes', () => {
            document.getElementById('opt-muted').value = 'kept';
            settingsPanel.setLayout('classic');

            expect(document.getElementById('opt-muted').value).toBe('kept');
        });

        it('applies settings in the classic layout', () => {
            settingsPanel.setLayout('classic');
            change('streaming.buffer.fastSwitchEnabled', 'false');

            expect(player.getSettings().streaming.buffer.fastSwitchEnabled).toBe(false);
            expect(row('streaming.buffer.fastSwitchEnabled').classList.contains('is-modified')).toBe(true);
        });

        it('remembers the layout', () => {
            settingsPanel.setLayout('classic');

            expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('classic');

            // A second panel on the same markup stands in for a page reload
            expect(createUnderTest().layout).toBe('classic');
        });
    });

    describe('categories and filters', () => {

        it('starts in the Common view with every dash.js category collapsed', () => {
            expect(testContainer.querySelectorAll('#settings-generated .settings-category').length).toBeGreaterThan(5);
            expect(listedPaths()).toEqual([]);
            expect(filterCount('common')).toBe(String(SETTINGS_OVERRIDES.common.length));
            expect(filterCount('all')).toBe(String(settingsController.schema.length));
            expect(filterCount('modified')).toBe('0');
        });

        it('lists only the common settings of a category in the Common view', () => {
            categoryHeader('buffer').click();

            expect(sorted(listedPaths())).toEqual(sorted([
                'streaming.buffer.fastSwitchEnabled',
                'streaming.buffer.reuseExistingSourceBuffers',
                'streaming.buffer.mediaSourceDurationInfinity',
                'streaming.buffer.resetSourceBuffersForTrackSwitch',
                'streaming.buffer.stallThreshold',
                'streaming.buffer.lowLatencyStallThreshold'
            ]));

            expect(categoryHeader('buffer').getAttribute('aria-expanded')).toBe('true');
        });

        it('lists every setting of a category in the All view', () => {
            selectFilter('all');
            categoryHeader('buffer').click();
            const expected = settingsController.schema
                .filter((descriptor) => descriptor.categoryId === 'buffer')
                .map((descriptor) => descriptor.path);

            expect(listedPaths()).toEqual(expected);
            expect(testContainer.querySelector('.settings-group').textContent).toBe('syntheticStallEvents');
        });

        it('collapses a category again', () => {
            categoryHeader('buffer').click();
            categoryHeader('buffer').click();

            expect(listedPaths()).toEqual([]);
        });

        it('shows the Modified view expanded, with only modified settings', () => {
            settingsController.setValue('streaming.buffer.stallThreshold', 0.5);
            settingsController.setValue('streaming.abr.rules.bolaRule.active', false);
            selectFilter('modified');

            expect(sorted(listedPaths())).toEqual(sorted([
                'streaming.buffer.stallThreshold', 'streaming.abr.rules.bolaRule.active'
            ]));
            expect(filterCount('modified')).toBe('2');
        });

        it('keeps the focused control when a row changes a setting in the Modified view', () => {
            settingsController.setValue('streaming.buffer.stallThreshold', 0.5);
            settingsController.setValue('streaming.gaps.jumpGaps', false);
            selectFilter('modified');
            settingsPanel.open();

            const field = input('streaming.buffer.stallThreshold');
            field.focus();

            expect(document.activeElement).toBe(field);

            change('streaming.buffer.stallThreshold', '0.7');

            expect(player.getSettings().streaming.buffer.stallThreshold).toBe(0.7);
            expect(input('streaming.buffer.stallThreshold')).toBe(field);
            expect(document.activeElement).toBe(field);
        });

        it('keeps a row set back to its default listed until the next render', () => {
            settingsController.setValue('streaming.gaps.jumpGaps', false);
            selectFilter('modified');

            change('streaming.gaps.jumpGaps', true);

            expect(listedPaths()).toEqual(['streaming.gaps.jumpGaps']);
            expect(row('streaming.gaps.jumpGaps').classList.contains('is-modified')).toBe(false);
            expect(filterCount('modified')).toBe('0');

            selectFilter('modified');

            expect(listedPaths()).toEqual([]);
        });

        it('lists settings changed outside the rows in the Modified view', () => {
            selectFilter('modified');
            settingsController.setValue('streaming.buffer.stallThreshold', 0.5);

            expect(listedPaths()).toEqual(['streaming.buffer.stallThreshold']);
        });

        it('says so when nothing is modified', () => {
            selectFilter('modified');

            expect(testContainer.querySelector('.settings-empty').textContent).toContain('No setting differs');
        });
    });

    describe('controls', () => {

        beforeEach(() => {
            selectFilter('all');
            for (const id of ['buffer', 'delay', 'cmcd', 'debug', 'capabilities']) {
                categoryHeader(id).click();
            }
        });

        it('shows the current value of each control type', () => {
            expect(input('streaming.buffer.reuseExistingSourceBuffers').checked).toBe(true);
            expect(input('streaming.buffer.fastSwitchEnabled').value).toBe('null');
            expect(input('streaming.buffer.bufferTimeDefault').value).toBe('18');
            expect(input('streaming.delay.liveDelay').value).toBe('');
            expect(input('streaming.cmcd.includeInRequests').value).toBe('segment, mpd, license');
            expect(input('streaming.cmcd.eventTargets').value).toBe('[]');
            expect(input('debug.logLevel').value).toBe('3');
            expect(input('streaming.capabilities.supportedEssentialProperties')).toBeNull();
        });

        it('applies a switch to the player', () => {
            change('streaming.buffer.reuseExistingSourceBuffers', false);

            expect(player.getSettings().streaming.buffer.reuseExistingSourceBuffers).toBe(false);
        });

        it('applies number, select, list and JSON controls to the player', () => {
            change('streaming.buffer.bufferTimeDefault', '25');
            change('streaming.buffer.fastSwitchEnabled', 'true');
            change('debug.logLevel', '5');
            change('streaming.cmcd.includeInRequests', 'segment, mpd');
            change('streaming.cmcd.eventTargets', '[{"url": "https://example.com/cmcd"}]');

            const s = player.getSettings();

            expect(s.streaming.buffer.bufferTimeDefault).toBe(25);
            expect(s.streaming.buffer.fastSwitchEnabled).toBe(true);
            expect(s.debug.logLevel).toBe(5);
            expect(s.streaming.cmcd.includeInRequests).toEqual(['segment', 'mpd']);
            expect(s.streaming.cmcd.eventTargets).toEqual([{ url: 'https://example.com/cmcd' }]);
        });

        it('treats an emptied number field as the default when the default is NaN', () => {
            change('streaming.delay.liveDelay', '4');

            expect(player.getSettings().streaming.delay.liveDelay).toBe(4);

            change('streaming.delay.liveDelay', '');

            expect(player.getSettings().streaming.delay.liveDelay).toBeNaN();
            expect(row('streaming.delay.liveDelay').classList.contains('is-modified')).toBe(false);
        });

        it('does not apply number text the browser cannot parse', () => {
            change('streaming.delay.liveDelay', '5');
            const field = input('streaming.delay.liveDelay');
            // An <input type="number"> reports unparseable text such as "3e" as '' with validity.badInput set
            field.value = '';
            Object.defineProperty(field, 'validity', { value: { badInput: true } });
            field.dispatchEvent(new Event('change', { bubbles: true }));

            expect(player.getSettings().streaming.delay.liveDelay).toBe(5);
            expect(row('streaming.delay.liveDelay').classList.contains('has-error')).toBe(true);
            expect(row('streaming.delay.liveDelay').querySelector('.setting-error').textContent)
                .toContain('Enter a number.');
        });

        it('marks a changed setting as modified and counts it', () => {
            change('streaming.buffer.bufferTimeDefault', '25');

            expect(row('streaming.buffer.bufferTimeDefault').classList.contains('is-modified')).toBe(true);
            expect(row('streaming.buffer.bufferToKeep').classList.contains('is-modified')).toBe(false);
            expect(filterCount('modified')).toBe('1');
            expect(categoryHeader('buffer').querySelector('.settings-category-badge').textContent)
                .toBe('1 modified');

            const badge = document.getElementById('settings-modified-badge');

            expect(badge.hidden).toBe(false);
            expect(badge.textContent).toBe('1');
            expect(document.getElementById('settings-modified-chip').textContent).toBe('1 modified');
        });

        it('resets a setting from its row', () => {
            change('streaming.buffer.bufferTimeDefault', '25');
            row('streaming.buffer.bufferTimeDefault').querySelector('.setting-reset').click();

            expect(player.getSettings().streaming.buffer.bufferTimeDefault).toBe(18);
            expect(input('streaming.buffer.bufferTimeDefault').value).toBe('18');
            expect(row('streaming.buffer.bufferTimeDefault').classList.contains('is-modified')).toBe(false);
            expect(document.getElementById('settings-modified-badge').hidden).toBe(true);
        });

        it('does not apply invalid JSON and says why', () => {
            change('streaming.cmcd.eventTargets', '[{"url": "x",}]');

            const targetRow = row('streaming.cmcd.eventTargets');

            expect(player.getSettings().streaming.cmcd.eventTargets).toEqual([]);
            expect(targetRow.classList.contains('has-error')).toBe(true);
            expect(targetRow.querySelector('.setting-error').textContent).toContain('Invalid JSON');
            expect(input('streaming.cmcd.eventTargets').getAttribute('aria-invalid')).toBe('true');

            change('streaming.cmcd.eventTargets', '[]');

            expect(targetRow.classList.contains('has-error')).toBe(false);
            expect(targetRow.querySelector('.setting-error').textContent).toBe('');
        });

        it('does not apply an emptied number that has a real default', () => {
            change('streaming.buffer.bufferTimeDefault', '');

            expect(player.getSettings().streaming.buffer.bufferTimeDefault).toBe(18);
            expect(row('streaming.buffer.bufferTimeDefault').classList.contains('has-error')).toBe(true);
        });

        it('follows settings that change on the player, without the controller', () => {
            player.updateSettings({ streaming: { buffer: { bufferTimeDefault: 30 } } });
            settingsController.syncWithPlayer();

            expect(input('streaming.buffer.bufferTimeDefault').value).toBe('30');
            expect(row('streaming.buffer.bufferTimeDefault').classList.contains('is-modified')).toBe(true);
            expect(document.getElementById('settings-modified-badge').textContent).toBe('1');
        });

        it('follows settings that change outside the panel', () => {
            settingsController.setValue('streaming.buffer.bufferTimeDefault', 30);

            expect(input('streaming.buffer.bufferTimeDefault').value).toBe('30');
            expect(row('streaming.buffer.bufferTimeDefault').classList.contains('is-modified')).toBe(true);
        });

        it('keeps each setting to one line until its name is clicked', () => {
            const targetRow = row('streaming.buffer.stallThreshold');
            const name = targetRow.querySelector('.setting-name');
            const details = targetRow.querySelector('.setting-details');

            expect(details.hidden).toBe(true);

            name.click();

            expect(details.hidden).toBe(false);
            expect(name.getAttribute('aria-expanded')).toBe('true');
            expect(details.textContent).toContain('Stall threshold used in BufferController');
            expect(details.textContent).toContain('Default 0.3');
            expect(details.textContent).toContain('streaming.buffer.stallThreshold');

            name.click();

            expect(details.hidden).toBe(true);
        });

        it('keeps the details of a setting open when the list is rendered again', () => {
            row('streaming.buffer.stallThreshold').querySelector('.setting-name').click();
            categoryHeader('gaps').click();

            expect(row('streaming.buffer.stallThreshold').querySelector('.setting-details').hidden).toBe(false);
        });
    });

    describe('search', () => {

        it('searches all settings, whichever filter is selected', () => {
            search('stall');

            expect(listedPaths()).toEqual(expect.arrayContaining([
                'streaming.buffer.stallThreshold',
                'streaming.buffer.setStallState',
                'streaming.buffer.syntheticStallEvents.enabled',
                'streaming.gaps.enableStallFix',
                'streaming.gaps.stallSeek'
            ]));

            expect(document.getElementById('settings-status').textContent).toMatch(/^\d+ results$/);
            expect(document.getElementById('settings-filter').disabled).toBe(true);
        });

        it('highlights the match in the setting name', () => {
            search('stall');
            const mark = row('streaming.gaps.enableStallFix').querySelector('.setting-name mark');

            expect(mark.textContent).toBe('Stall');
        });

        it('finds a setting by its full path', () => {
            search('streaming.delay.liveDelayFragmentCount');

            expect(listedPaths()).toEqual(['streaming.delay.liveDelayFragmentCount']);
        });

        it('says so when nothing matches, and returns to the filter when cleared', () => {
            search('no-such-setting');

            expect(testContainer.querySelector('.settings-empty').textContent).toContain('Nothing matches');

            search('');

            expect(testContainer.querySelector('.settings-empty')).toBeNull();
            expect(document.getElementById('settings-status').hidden).toBe(true);
            expect(document.getElementById('settings-filter').disabled).toBe(false);
        });
    });

    describe('page option sections', () => {

        it('shows the Playback section open and the others collapsed', () => {
            expect(pageSection('playback').querySelector('.settings-page-rows').hidden).toBe(false);
            expect(pageSection('drm').querySelector('.settings-page-rows').hidden).toBe(true);
            expect(pageSection('playback').querySelector('.settings-category-count').textContent).toBe('2');
        });

        it('expands and collapses a page section without rendering the dash.js settings again', () => {
            categoryHeader('buffer').click();
            const bufferRow = row('streaming.buffer.stallThreshold');

            pageSection('drm').querySelector('.settings-category-header').click();

            expect(pageSection('drm').querySelector('.settings-page-rows').hidden).toBe(false);
            expect(row('streaming.buffer.stallThreshold')).toBe(bufferRow);

            pageSection('drm').querySelector('.settings-category-header').click();

            expect(pageSection('drm').querySelector('.settings-page-rows').hidden).toBe(true);
        });

        it('includes page options in a search', () => {
            search('muted');

            expect(pageSection('playback').hidden).toBe(false);
            expect(visiblePageRows('playback')).toEqual(['Muted']);
            expect(pageSection('drm').hidden).toBe(true);
            expect(document.getElementById('settings-status').textContent).toBe('1 result');
        });

        it('finds every option of a section by the section name', () => {
            search('drm');

            expect(pageSection('drm').hidden).toBe(false);
            expect(pageSection('drm').querySelector('.settings-page-rows').hidden).toBe(false);
            expect(visiblePageRows('drm')).toEqual(['Widevine license URL']);
        });

        it('keeps the page option inputs in the document while they are filtered out', () => {
            search('no-such-setting');

            expect(document.getElementById('opt-muted')).not.toBeNull();
            expect(document.getElementById('drm-wv-url')).not.toBeNull();
        });

        it('leaves page options out of the Modified view', () => {
            selectFilter('modified');

            expect(pageSection('playback').hidden).toBe(true);
            expect(pageSection('drm').hidden).toBe(true);

            selectFilter('common');

            expect(pageSection('playback').hidden).toBe(false);
        });
    });

    describe('export', () => {

        let downloads;

        beforeEach(() => {
            downloads = [];
            vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
                downloads.push({ name: this.download, href: this.href });
            });
        });

        it('does not download a file while nothing is modified, and says why', () => {
            document.getElementById('settings-export').click();

            expect(downloads).toEqual([]);
            expect(document.querySelector('.copy-notification').textContent).toContain('Nothing to export');
        });

        it('downloads the modified settings as a JSON file', async () => {
            settingsController.setValue('streaming.buffer.stallThreshold', 0.5);
            document.getElementById('settings-export').click();

            expect(downloads.length).toBe(1);
            expect(downloads[0].name).toBe('dashjs-settings.json');
            // The URL has to outlive the click, or the browser saves an empty file
            const text = await (await fetch(downloads[0].href)).text();

            expect(JSON.parse(text)).toEqual({ streaming: { buffer: { stallThreshold: 0.5 } } });
        });
    });

    describe('presets and reset all', () => {

        function leaveInvalid(path) {
            selectFilter('all');
            categoryHeader('buffer').click();
            change(path, '25');
            change(path, '');

            expect(row(path).classList.contains('has-error')).toBe(true);
        }

        function fieldState(path) {
            return {
                value: input(path).value,
                hasError: row(path).classList.contains('has-error'),
                errorText: row(path).querySelector('.setting-error').textContent,
                ariaInvalid: input(path).hasAttribute('aria-invalid')
            };
        }

        function inSync(value) {
            return { value, hasError: false, errorText: '', ariaInvalid: false };
        }

        it('shows the default again in a field that held invalid text when all is reset', () => {
            const path = 'streaming.buffer.bufferTimeDefault';
            leaveInvalid(path);
            document.getElementById('settings-reset-all').click();

            expect(player.getSettings().streaming.buffer.bufferTimeDefault).toBe(18);
            expect(fieldState(path)).toEqual(inSync('18'));
            expect(row(path).classList.contains('is-modified')).toBe(false);
        });

        it('clears invalid text when a preset is applied', () => {
            const path = 'streaming.buffer.bufferTimeDefault';
            leaveInvalid(path);
            testContainer.querySelector('[data-preset="low-latency-live"]').click();

            expect(fieldState(path)).toEqual(inSync('18'));
        });

        it('keeps the settings and says so when a file holds nothing that can be applied', () => {
            settingsController.setValue('streaming.gaps.jumpGaps', false);
            settingsPanel._import('{"items":[{"name":"A stream"}],"note":"not settings"}');

            const status = document.getElementById('settings-status');

            expect(player.getSettings().streaming.gaps.jumpGaps).toBe(false);
            expect(status.textContent).toContain('Import failed');
            expect(status.textContent).toContain('note');
            expect(status.classList.contains('is-error')).toBe(true);
        });

        it('clears invalid text when a file is imported', () => {
            const path = 'streaming.buffer.bufferTimeDefault';
            leaveInvalid(path);
            settingsPanel._import('{"streaming":{"buffer":{"bufferTimeDefault":30}}}');

            expect(fieldState(path)).toEqual(inSync('30'));
        });

        it('lists the presets and applies one', () => {
            const item = testContainer.querySelector('[data-preset="low-latency-live"]');

            expect(item.textContent).toContain('Low latency live');

            item.click();

            expect(player.getSettings().streaming.delay.liveDelay).toBe(3);
            expect(Number(filterCount('modified'))).toBeGreaterThan(0);
        });

        it('keeps the current changes when the confirmation is declined', () => {
            settingsController.setValue('streaming.gaps.jumpGaps', false);
            confirmAnswer = false;

            testContainer.querySelector('[data-preset="low-latency-live"]').click();
            document.getElementById('settings-reset-all').click();

            expect(player.getSettings().streaming.gaps.jumpGaps).toBe(false);
            expect(player.getSettings().streaming.delay.liveDelay).toBeNaN();
        });

        it('resets all settings', () => {
            settingsController.setValue('streaming.gaps.jumpGaps', false);
            settingsController.setValue('streaming.delay.liveDelay', 4);
            document.getElementById('settings-reset-all').click();

            expect(settingsController.getModifiedPaths()).toEqual([]);
            expect(filterCount('modified')).toBe('0');
            expect(document.getElementById('settings-reset-all').disabled).toBe(true);
        });
    });
});

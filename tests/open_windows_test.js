// The open windows search provider, run from its real source.
import assert from './assert.js';
import test from 'node:test';

import {load} from './shell_mocks.js';

function setup() {
    const state = {open: [], activated: []};
    const app = {get_name: () => 'Editor', get_description: () => 'Edit text'};
    const Provider = load('searchProviders/openWindows.js', 'OpenWindowSearchProvider', {
        _: text => text,
        Meta: {TabList: {NORMAL_ALL: 1}},
        Shell: {WindowTracker: {get_default: () => ({get_window_app: () => app})}},
        global: {display: {get_tab_list: () => [...state.open]}},
        Main: {activateWindow: window => state.activated.push(window)},
    });
    state.provider = new Provider();
    return state;
}

function makeWindow(id, title, properties = {}) {
    return {
        title,
        skip_taskbar: false,
        get_id: () => id,
        is_attached_dialog: () => false,
        get_transient_for: () => null,
        ...properties,
    };
}

test('a result opens its window', async () => {
    const state = setup();
    const notes = makeWindow(1, 'Notes');
    const letter = makeWindow(2, 'Letter');
    state.open = [notes, letter];

    const results = await state.provider.getInitialResultSet(['letter']);
    assert.deepEqual([...results], ['2']);
    state.provider.activateResult(results[0]);
    assert.deepEqual(state.activated.map(window => window.get_id()), [2]);
});

test('a result whose window was closed since the search does nothing', async () => {
    const state = setup();
    const notes = makeWindow(1, 'Notes');
    const letter = makeWindow(2, 'Letter');
    state.open = [notes, letter];

    const results = await state.provider.getInitialResultSet(['letter']);
    state.open = [notes];
    state.provider.activateResult(results[0]);
    assert.equal(state.activated.length, 0);
});

test('a window found through its attached dialog opens', async () => {
    const state = setup();
    const letter = makeWindow(2, 'Letter');
    const dialog = makeWindow(3, 'Save', {is_attached_dialog: () => true, get_transient_for: () => letter});
    state.open = [dialog];

    const results = await state.provider.getInitialResultSet(['letter']);
    state.provider.activateResult(results[0]);
    assert.deepEqual(state.activated.map(window => window.get_id()), [2]);
});

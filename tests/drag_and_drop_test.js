// Run with: node --test tests/drag_and_drop_test.js
// Execute the real drop code of pinned apps with Shell mocked. Moving an app
// between the pinned apps and a folder takes two settings writes: when only
// the first one happens (the Shell stops, the write fails), the app must
// still be in one of the lists. Listeners run during the write and can
// destroy the dragged item.
import assert from './assert.js';
import {test} from 'node:test';

import {load} from './shell_mocks.js';

const app = id => ({id, name: '', icon: ''});
const folder = id => ({id, name: 'Folder', isFolder: 'true'});

class Variant {
    constructor(_type, value) {
        this.value = structuredClone(value);
    }
}

// Two settings objects, the main list and one folder, sharing a write budget:
// a write beyond it does not happen.
function setup({main, inFolder, writes = Infinity}) {
    const env = {lists: {main, inFolder}, onWrite: null};
    let left = writes;
    const makeSettings = name => ({
        schema_id: 'schema',
        path: '/path/',
        get_value(key) {
            assert.equal(key, 'pinned-apps');
            return {deepUnpack: () => structuredClone(env.lists[name])};
        },
        set_value(key, variant) {
            assert.equal(key, 'pinned-apps');
            if (left-- <= 0)
                throw new Error('interrupted');
            // The variant is made in the other context: compare plain data.
            env.lists[name] = JSON.parse(JSON.stringify(variant.value));
            env.onWrite?.(name);
            return true;
        },
    });
    env.folderSettings = makeSettings('inFolder');
    const ArcMenuManager = {settings: makeSettings('main')};
    const GLib = {Variant, uuid_string_random: () => 'new-folder'};
    env.MW = load('menuWidgets.js', '{DraggableMenuItem, PinnedAppsFolderMenuItem}', {ArcMenuManager, GLib});
    env.IconGrid = load('iconGrid.js', 'IconGrid', {ArcMenuManager, GLib, MW: env.MW});
    return env;
}

function makeSource(env, pinnedAppData, folderSettings = null) {
    const source = Object.create(env.MW.DraggableMenuItem.prototype);
    return Object.assign(source, {
        pinnedAppData, folderSettings,
        folderId: folderSettings ? 'folder-1' : undefined,
        cancelActions() {},
    });
}

function dropOnFolder(env, id) {
    const target = Object.create(env.MW.PinnedAppsFolderMenuItem.prototype);
    Object.assign(target, {
        folderSettings: env.folderSettings,
        _folderAppList: structuredClone(env.lists.inFolder),
        _setHoveringByDnd() {},
        _withinLeeways: () => false,
        pinnedAppData: folder('folder-1'),
    });
    return target.acceptDrop(makeSource(env, app(id)), {}, 10, 10);
}

function dropOnGrid(env, id, source = makeSource(env, app(id), env.folderSettings)) {
    const grid = Object.create(env.IconGrid.prototype);
    grid.contains = () => false;
    return grid.acceptDrop(source, {}, 10, 10);
}

const ids = list => list.map(entry => entry.id);

test('an app dropped on a folder moves into it', () => {
    const env = setup({main: [app('a'), folder('folder-1'), app('b')], inFolder: [app('x')]});
    assert.equal(dropOnFolder(env, 'a'), true);
    assert.deepEqual(ids(env.lists.main), ['folder-1', 'b']);
    assert.deepEqual(ids(env.lists.inFolder), ['x', 'a']);
});

test('an app dropped on a folder is not lost when only one write happens', () => {
    const env = setup({main: [app('a'), folder('folder-1')], inFolder: [app('x')], writes: 1});
    assert.throws(() => dropOnFolder(env, 'a'), /interrupted/);
    assert.ok([...ids(env.lists.main), ...ids(env.lists.inFolder)].includes('a'));
});

test('an app dropped out of a folder moves to the pinned apps', () => {
    const env = setup({main: [folder('folder-1'), app('b')], inFolder: [app('x'), app('hidden'), app('y')]});
    assert.equal(dropOnGrid(env, 'y'), true);
    assert.deepEqual(ids(env.lists.main), ['folder-1', 'b', 'y']);
    assert.deepEqual(ids(env.lists.inFolder), ['x', 'hidden']);
});

test('an app dropped out of a folder is not lost when only one write happens', () => {
    const env = setup({main: [folder('folder-1')], inFolder: [app('x'), app('y')], writes: 1});
    assert.throws(() => dropOnGrid(env, 'y'), /interrupted/);
    assert.ok([...ids(env.lists.main), ...ids(env.lists.inFolder)].includes('y'));
});

test('a drop completes when the first write destroys the dragged item', () => {
    const env = setup({main: [folder('folder-1')], inFolder: [app('x'), app('y')]});
    const source = makeSource(env, app('y'), env.folderSettings);
    env.onWrite = () => {
        source.folderSettings = null;
        source.pinnedAppData = null;
    };
    assert.equal(dropOnGrid(env, 'y', source), true);
    assert.deepEqual(ids(env.lists.main), ['folder-1', 'y']);
    assert.deepEqual(ids(env.lists.inFolder), ['x']);
});

test('the last app leaving a folder takes the folder with it', () => {
    const env = setup({main: [folder('folder-1'), app('b')], inFolder: [app('y')]});
    // The folder's item removes an empty folder from the pinned apps, from
    // the list as it is then.
    env.onWrite = name => {
        if (name === 'inFolder' && !env.lists.inFolder.length)
            env.lists.main = env.lists.main.filter(entry => entry.id !== 'folder-1');
    };
    dropOnGrid(env, 'y');
    assert.deepEqual(ids(env.lists.main), ['b', 'y']);
});

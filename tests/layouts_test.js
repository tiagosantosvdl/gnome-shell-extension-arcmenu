// Run with: node --test tests/layouts_test.js
// Execute the real code of single menu layouts with Shell mocked; the layout
// objects are made without their constructors.
// - Frequent apps: only the apps that are shown get a menu item.
// - Recent files: each item opens its own file.
// - Nothing a layout made stays alive after it is replaced.
// - Pop: folder changes keep the folders they do not concern, and a folder's
//   dialog closes with the folder.
import assert from './assert.js';
import {basename} from 'node:path';
import {test} from 'node:test';

import {load, makeFile, standIn} from './shell_mocks.js';

// A Clutter-like actor: destroying it destroys its children.
class Actor {
    constructor() {
        this.children = [];
        this.parent = null;
        this.destroyed = false;
        this.handlers = [];
    }
    connect(signal, callback) {
        this.handlers.push({signal, callback});
    }
    destroy() {
        // GJS logs a critical message for each use of a destroyed actor.
        assert.ok(!this.destroyed, 'the actor is destroyed already');
        this.destroyed = true;
        this.handlers.filter(h => h.signal === 'destroy').forEach(h => h.callback(this));
        // A destroy handler may have destroyed other children already.
        while (this.children.length)
            this.children[0].destroy();
        this.parent?.remove_child(this);
    }
    get_parent() {
        return this.parent;
    }
    get_children() {
        return [...this.children];
    }
    contains(actor) {
        for (; actor; actor = actor.parent) {
            if (actor === this)
                return true;
        }
        return false;
    }
    add_child(child) {
        this.insert_child_at_index(child, this.children.length);
    }
    insert_child_at_index(child, index) {
        assert.ok(child.parent === null, 'the actor already has a parent');
        assert.ok(!this.destroyed && !child.destroyed, 'the actor is destroyed');
        this.children.splice(index, 0, child);
        child.parent = this;
    }
    insert_child_below(child, sibling) {
        this.insert_child_at_index(child, this.children.indexOf(sibling));
    }
    set_child_above_sibling(child, sibling) {
        const index = this.children.indexOf(child);
        assert.notEqual(index, -1, 'not a child of this actor');
        this.children.splice(index, 1);
        this.children.splice(sibling ? this.children.indexOf(sibling) + 1 : this.children.length, 0, child);
    }
    remove_child(child) {
        const index = this.children.indexOf(child);
        assert.notEqual(index, -1, 'not a child of this actor');
        this.children.splice(index, 1);
        child.parent = null;
    }
    remove_all_transitions() {}
}

const variant = value => ({deepUnpack: () => value});

function setup(name, {mostUsed = 0, settings = {}} = {}) {
    // Every second app has no launcher to show.
    const apps = Array.from({length: mostUsed}, (_, i) => ({
        get_app_info: () => ({should_show: () => i % 2 === 0, get_id: () => `app-${i}`}),
    }));
    const env = {
        // Every menu item made, in order.
        items: [],
        apps,
        shownApps: apps.filter(app => app.get_app_info().should_show()),
        settings: {
            get_int: key => settings[key],
            get_boolean: key => settings[key],
            get_value: key => variant(settings[key]),
            disconnectObject() {},
        },
    };
    class ApplicationMenuItem extends Actor {
        constructor(_layout, app) {
            super();
            this.app = app;
            env.items.push(this);
        }
    }
    class PlaceMenuItem extends Actor {
        constructor(_layout, place) {
            super();
            this.place = place;
        }
        setAsRecentFile() {}
    }
    class PlaceInfo {
        constructor(kind, file, name) {
            Object.assign(this, {kind, file, name});
        }
    }
    const mocks = {
        ArcMenuManager: {settings: env.settings},
        MW: Object.assign(standIn('MW'), {ApplicationMenuItem, PlaceMenuItem, ArcMenuSeparator: Actor}),
        St: Object.assign(standIn('St'), {BoxLayout: Actor}),
        Shell: {AppUsage: {get_default: () => ({get_most_used: () => apps})}},
        Constants: standIn('Constants'),
        _: text => text,
        getOrientationProp: () => ({}),
    };
    const {BaseMenuLayout} = load('menulayouts/baseMenuLayout.js', '{BaseMenuLayout}', {
        ...mocks, ...load('fileNames.js', '{getFileName, getFilePath}', {GLib: {path_get_basename: basename}}),
        PlaceDisplay: {PlaceInfo},
        AppFavorites: {getAppFavorites: () => ({disconnectObject() {}})},
    });
    const {Layout} = load(`menulayouts/${name}.js`, '{Layout}', {...mocks, BaseMenuLayout});
    // The actor methods come from Clutter's side.
    for (const method of Object.getOwnPropertyNames(Actor.prototype)) {
        if (method !== 'constructor' && !(method in Layout.prototype && Object.hasOwn(Layout.prototype, method)))
            Layout.prototype[method] = Actor.prototype[method];
    }
    env.layout = Object.create(Layout.prototype);
    Object.assign(env.layout, {
        children: [], parent: null, destroyed: false, handlers: [],
        _transientItems: new Set(),
        applicationsBox: new Actor(),
        applicationsGrid: new Actor(),
        _pinnedAppsGrid: new Actor(),
        _destroyMenuItems() {},
        createLabelRow: () => new Actor(),
        _createLabelWithSeparator: () => new Actor(),
        _tree: {disconnectObject() {}},
    });
    env.layout.connect('destroy', () => env.layout._onDestroy());
    return env;
}

const alive = items => items.filter(item => !item.destroyed);
// Compared in place of the apps: a failing comparison of actors prints everything they refer to
const appIds = apps => apps.map(app => app.get_app_info().get_id());

for (const [name, method, limit, settings] of [
    ['runner', 'displayFrequentApps', 10, {}],
    ['windows', 'displayFrequentApps', 8, {}],
    ['az', 'loadFrequentApps', 6, {'az-layout-max-frequent-apps': 6}],
    ['eleven', 'loadFrequentApps', 8, {'eleven-show-frequent-apps': true, 'pinned-apps': []}],
]) {
    const shown = layout => method === 'loadFrequentApps' ? [...layout.frequentAppsList]
        : layout.applicationsBox.children.filter(child => child.app);

    test(`${name}: the ${limit} most used apps are shown, and no other item is made`, () => {
        const env = setup(name, {mostUsed: 60, settings});
        env.layout[method]();
        assert.deepEqual(appIds(shown(env.layout).map(item => item.app)), appIds(env.shownApps.slice(0, limit)));
        assert.equal(env.items.length, limit);
        assert.equal(alive(env.items).length, limit);
    });

    test(`${name}: fewer used apps than the limit are all shown`, () => {
        const env = setup(name, {mostUsed: 5, settings});
        env.layout[method]();
        assert.deepEqual(appIds(shown(env.layout).map(item => item.app)), appIds(env.shownApps));
        assert.equal(env.shownApps.length, 3);
    });

    test(`${name}: no used apps`, () => {
        const env = setup(name, {mostUsed: 0, settings});
        env.layout[method]();
        assert.equal(env.items.length, 0);
    });

    test(`${name}: showing them again leaves one set of items`, () => {
        const env = setup(name, {mostUsed: 60, settings});
        env.layout[method]();
        if (method === 'displayFrequentApps')
            env.layout._clearActorsFromBox();
        env.layout[method]();
        env.layout._destroyDetachedTransientItems();
        assert.equal(alive(env.items).length, limit);
        assert.equal(shown(env.layout).length, limit);
    });
}

test('runner and windows: keyboard navigation starts at the first frequent app', () => {
    for (const name of ['runner', 'windows']) {
        const env = setup(name, {mostUsed: 60});
        env.layout.displayFrequentApps();
        assert.ok(env.layout.activeMenuItem === env.items[0]);
    }
});

test('windows: with all apps shown, keyboard navigation starts at the first frequent app', () => {
    const env = setup('windows', {mostUsed: 60, settings: {'windows-show-frequent-apps': true}});
    const {layout} = env;
    let firstOfAll = null;
    layout.applicationsMap = new Map();
    layout._displayAppList = () => {
        firstOfAll = new Actor();
        layout.activeMenuItem = firstOfAll;
        if (!layout.applicationsBox.contains(layout.applicationsGrid))
            layout.applicationsBox.add_child(layout.applicationsGrid);
    };
    layout.displayAllApps();
    assert.ok(layout.activeMenuItem.app === env.shownApps[0]);

    // Without used apps it starts at the list of all apps.
    env.apps.length = 0;
    layout.displayAllApps();
    assert.ok(layout.activeMenuItem === firstOfAll);
});

test('recent files: each item opens its own file, also with a name that is not valid UTF-8', async () => {
    const uris = ['file:///home/u/caf%E9.txt', 'file:///home/u/report.odt', 'file:///home/u/%E9t%E9/a.txt'];
    const {layout} = setup('windows');
    layout.recentFilesManager = {
        getRecentFiles: async () => [...uris],
        queryInfoAsync: async uri => ({recentFile: makeFile(uri)}),
        cancelCurrentQueries() {},
    };
    layout.displayRecentFiles();
    await new Promise(resolve => setImmediate(resolve));
    const {children} = layout.applicationsBox;
    assert.deepEqual(children.map(item => item.place.file.get_uri()), uris);
    assert.deepEqual(children.map(item => item.place.name), ['caf%E9.txt', 'report.odt', 'a.txt']);
});

test('eleven: pinned apps are not repeated as frequent apps', () => {
    const env = setup('eleven', {mostUsed: 60, settings: {
        'eleven-show-frequent-apps': true, 'pinned-apps': [{id: 'app-0'}, {id: 'app-4'}],
    }});
    env.layout.loadFrequentApps();
    const expected = env.shownApps.filter(app => !['app-0', 'app-4'].includes(app.get_app_info().get_id())).slice(0, 8);
    assert.deepEqual(appIds([...env.layout.frequentAppsList].map(item => item.app)), appIds(expected));
});

test('az: a limit of zero shows no frequent apps', () => {
    const env = setup('az', {mostUsed: 60, settings: {'az-layout-max-frequent-apps': 0}});
    env.layout.loadFrequentApps();
    assert.equal(env.layout.frequentAppsList.length, 0);
    assert.equal(alive(env.items).length, 0);
});

function setupArcMenu(settings = {}) {
    const env = setup('arcmenu', {mostUsed: 60, settings: {'arcmenu-layout-max-frequent-apps': 5, ...settings}});
    env.layout.displayPinnedApps = () => env.layout.applicationsBox.add_child(new Actor());
    return env;
}

test('arcmenu: the frequent apps come after the pinned apps', () => {
    const env = setupArcMenu();
    env.layout._displayPinnedAndFrequentApps();
    const [, box] = env.layout.applicationsBox.children;
    assert.deepEqual(appIds(box.children.filter(child => child.app).map(item => item.app)), appIds(env.shownApps.slice(0, 5)));
});

test('arcmenu: a category view between two displays leaves one set of frequent apps', () => {
    const env = setupArcMenu();
    env.layout._displayPinnedAndFrequentApps();
    const first = [...env.items];
    env.layout._clearActorsFromBox();
    env.layout._destroyDetachedTransientItems();
    assert.equal(alive(first).length, 0);
    env.layout._displayPinnedAndFrequentApps();
    assert.equal(alive(env.items).length, 5);
});

test('arcmenu: the frequent apps go with the layout, also from another view', () => {
    for (const leaveView of [false, true]) {
        const env = setupArcMenu();
        env.layout._displayPinnedAndFrequentApps();
        const {children} = env.layout.applicationsBox;
        const box = children[1];
        if (leaveView)
            env.layout._clearActorsFromBox();
        env.layout.destroy();
        assert.ok(box.destroyed);
        assert.equal(alive(env.items).length, 0);
    }
});

function setupWindows(pinnedApps) {
    const env = setup('windows', {settings: {'pinned-apps': pinnedApps}});
    const {layout} = env;
    Object.assign(layout, {
        pinnedAppsBox: new Actor(),
        pinnedAppsScrollBox: new Actor(),
        pinnedAppsVerticalSeparator: new Actor(),
        _pinnedAppsGrid: Object.assign(new Actor(), {setColumns() {}, skipEasing() {}}),
        _dummyCursor: new Actor(),
        getIconWidthFromSetting: () => 1,
        getBestFitColumnsForGrid: () => 1,
    });
    layout.pinnedAppsScrollBox.add_child(layout.pinnedAppsBox);
    layout.add_child(layout.pinnedAppsVerticalSeparator);
    layout.add_child(layout.pinnedAppsScrollBox);
    return env;
}

test('windows: the pinned apps view goes with the layout, shown or not', () => {
    for (const pinnedApps of [[{id: 'a'}], []]) {
        const {layout} = setupWindows(pinnedApps);
        layout.displayPinnedApps();
        assert.equal(layout.contains(layout.pinnedAppsScrollBox), pinnedApps.length > 0);
        layout.destroy();
        assert.ok(layout.pinnedAppsScrollBox.destroyed);
        assert.ok(layout.pinnedAppsVerticalSeparator.destroyed);
    }
});

function setupPop({folders, shown = folders, onWrite = () => {}}) {
    const store = {'folder-children': folders};
    const settings = {
        get_strv: key => [...store[key]],
        set_strv(key, value) {
            store[key] = [...value];
            onWrite();
        },
    };
    const dialogs = [];
    class ModalDialog extends Actor {
        constructor() {
            super();
            this.state = 'closed';
            this.buttons = [];
            this.contentLayout = new Actor();
            dialogs.push(this);
        }
        addButton(button) {
            this.buttons.push(button);
        }
        setInitialKeyFocus() {}
        open() {
            this.state = 'opened';
        }
        close() {
            this.state = 'closed';
        }
    }
    class DraggableMenuItem {
        _onDragEnd() {}
        _onDestroy() {}
    }
    class MessageDialogContent extends Actor {}
    class Entry extends Actor {
        clutter_text = {set() {}, set_selection() {}, connect() {}};
    }
    const {GroupFolderItem} = load('menulayouts/pop.js', '{GroupFolderItem}', {
        MW: Object.assign(standIn('MW'), {DraggableMenuItem}),
        ModalDialog: {ModalDialog}, Dialog: {MessageDialogContent},
        Gio: {Settings: class {
            constructor() {
                return settings;
            }
        }},
        Clutter: standIn('Clutter'),
        St: Object.assign(standIn('St'), {Entry}),
        _: text => ({format: value => text.replace('%s', value)}),
    });
    const makeFolder = id => {
        const item = Object.create(GroupFolderItem.prototype);
        const define = (key, value) => Object.defineProperty(item, key, {value, writable: true, configurable: true});
        define('folder_id', id);
        define('folder_name', id);
        define('home_folder', false);
        define('new_folder', false);
        item._folder = {settings_schema: {list_keys: () => ['apps', 'name']}, reset() {}};
        item._menuItems = [];
        item._menuItemsMap = new Map();
        item._menuLayout = {_folderSettings: settings};
        item.contextMenu = {close() {}, destroy() {}};
        return item;
    };
    const items = shown.map(makeFolder);
    const home = Object.create(GroupFolderItem.prototype);
    Object.defineProperty(home, 'home_folder', {value: true});
    const drag = order => {
        const item = items[0];
        const children = [home, ...order.map(id => items.find(i => i.folder_id === id))];
        item.get_parent = () => ({layout_manager: {getChildren: () => children}});
        item._onDragEnd();
    };
    return {store, items, drag, dialogs, makeFolder};
}

test('pop: dragging a folder saves the new order', () => {
    const env = setupPop({folders: ['a', 'b', 'c']});
    env.drag(['c', 'a', 'b']);
    assert.deepEqual(env.store['folder-children'], ['c', 'a', 'b']);
});

test('pop: dragging a folder keeps the folders that are not shown', () => {
    const env = setupPop({folders: ['a', 'empty', 'b', 'c'], shown: ['a', 'b', 'c']});
    env.drag(['c', 'a', 'b']);
    const saved = env.store['folder-children'];
    assert.deepEqual(saved.filter(id => id !== 'empty'), ['c', 'a', 'b']);
    assert.ok(saved.includes('empty'));
});

test('pop: dragging a folder keeps each folder once when the saved list repeats one', () => {
    const env = setupPop({folders: ['a', 'b', 'a', 'c'], shown: ['a', 'b', 'c']});
    env.drag(['c', 'a', 'b']);
    assert.deepEqual(env.store['folder-children'], ['c', 'a', 'b']);
});

test('pop: a folder deleted elsewhere during the drag does not come back', () => {
    const env = setupPop({folders: ['a', 'b', 'c']});
    env.store['folder-children'] = ['a', 'c'];
    env.drag(['c', 'b', 'a']);
    assert.deepEqual(env.store['folder-children'], ['c', 'a']);
});

test('pop: deleting a folder removes that folder', () => {
    const env = setupPop({folders: ['a', 'b', 'c']});
    env.items[1]._removeFolder();
    assert.deepEqual(env.store['folder-children'], ['a', 'c']);
});

test('pop: deleting a folder that is already gone removes no other folder', () => {
    const env = setupPop({folders: ['a', 'b', 'c']});
    env.store['folder-children'] = ['a', 'c'];
    env.items[1]._removeFolder();
    assert.deepEqual(env.store['folder-children'], ['a', 'c']);
});

for (const [name, method] of [['delete', '_createDeleteDialog'], ['rename', '_createRenameDialog']]) {
    test(`pop: the ${name} dialog closes when its folder goes away`, () => {
        const env = setupPop({folders: ['a', 'b']});
        const [item] = env.items;
        item[method]();
        assert.equal(env.dialogs[0].state, 'opened');
        item._onDestroy();
        assert.equal(env.dialogs[0].state, 'closed');
    });
}

test('pop: confirming the deletion works when it destroys the folder at once', () => {
    let item = null;
    const env = setupPop({folders: ['a', 'b'], onWrite: () => item._onDestroy()});
    [item] = env.items;
    item._createDeleteDialog();
    env.dialogs[0].buttons.find(button => button.label.format('') === 'Yes').action();
    assert.deepEqual(env.store['folder-children'], ['b']);
    assert.equal(env.dialogs[0].state, 'closed');
});

test('pop: a folder without an open dialog is destroyed without touching an old one', () => {
    const env = setupPop({folders: ['a']});
    const [item] = env.items;
    item._createRenameDialog();
    const [dialog] = env.dialogs;
    dialog.close();
    dialog.destroy();
    dialog.close = () => assert.fail('the dialog is destroyed');
    item._onDestroy();
});

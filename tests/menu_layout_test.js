// Run with: node --test tests/menu_layout_test.js
// Execute the real menu layout, menu item and menu button code with GNOME
// Shell mocked; the objects are made without their constructors, so a test
// covers only the code it calls.
// - Application changes reach the menu when it next opens, with one rebuild.
// - "New" badges follow the recently-installed list without a rebuild.
// - A destroyed item is no longer the one keyboard navigation starts from.
// - Ending a drag with Esc removes the drop highlight at once.
import assert from './assert.js';
import {test} from 'node:test';

import {load} from './shell_mocks.js';

function setup(values = {}) {
    const settings = {'show-recently-installed-apps': true, 'recently-installed-apps': [], ...values};
    const Utils = {getSettingValue: key => settings[key]};
    const ArcMenuManager = {settings: {get_boolean: key => settings[key]}};
    const sources = new Map();
    let nextSource = 1;
    const GLib = {
        PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(priority, interval, callback) {
            sources.set(nextSource, callback);
            return nextSource++;
        },
        source_remove(id) {
            assert.ok(sources.delete(id), `source ${id} is not pending`);
        },
    };
    const monitors = new Set();
    const DND = {
        addDragMonitor: monitor => monitors.add(monitor),
        removeDragMonitor: monitor => monitors.delete(monitor),
    };
    const MW = load('menuWidgets.js', '{BaseMenuItem, ApplicationMenuItem, SubCategoryMenuItem, DraggableMenuItem}',
        {Utils, ArcMenuManager, GLib, DND});
    const {BaseMenuLayout} = load('menulayouts/baseMenuLayout.js', '{BaseMenuLayout}', {Utils, ArcMenuManager, MW});
    const {MenuButton} = load('menuButton.js', '{MenuButton}', {ArcMenuManager});
    return {settings, MW, BaseMenuLayout, MenuButton, sources, monitors};
}

// A layout whose rebuild steps count their calls; everything else is real.
function makeLayout(env) {
    const layout = Object.create(env.BaseMenuLayout.prototype);
    const calls = {loadCategories: 0, setDefaultMenuView: 0};
    Object.assign(layout, {
        applicationsMap: new Map(),
        categoryDirectories: new Map(),
        searchResults: {setTerms() {}},
        _destroyMenuItems() {},
        loadCategories() {
            calls.loadCategories++;
        },
        loadPinnedApps() {},
        setDefaultMenuView() {
            calls.setDefaultMenuView++;
        },
    });
    return {layout, calls};
}

function makeApp(id) {
    return {get_id: () => id};
}

// An application item as it was built: with a badge only if it was new then.
function makeAppItem(env, app, {built = false, shown = built} = {}) {
    const item = Object.create(env.MW.ApplicationMenuItem.prototype);
    item._app = app;
    item.isRecentlyInstalled = shown;
    if (built)
        item._indicator = {visible: shown, set_visible(visible) { this.visible = visible; }};
    return item;
}

function makeCategory(appList) {
    return {appList, indicator: null, setNewAppIndicator(show) { this.indicator = show; }};
}

function open(env, layout) {
    const button = Object.create(env.MenuButton.prototype);
    button._menuLayout = layout;
    button.setDefaultMenuView();
}

test('application changes while the menu is closed show when it opens, with one rebuild', () => {
    const env = setup();
    const {layout, calls} = makeLayout(env);
    // GMenu reports an installed and a removed application.
    layout._reloadApplications();
    layout._reloadApplications();
    assert.equal(calls.loadCategories, 0);

    open(env, layout);
    assert.equal(calls.loadCategories, 1);
    assert.equal(calls.setDefaultMenuView, 1);

    open(env, layout);
    assert.equal(calls.loadCategories, 1);
    assert.equal(calls.setDefaultMenuView, 2);
});

test('a badge dismissed in another layout goes away here without a rebuild', () => {
    const env = setup();
    const {layout, calls} = makeLayout(env);
    const app = makeApp('new.desktop');
    const other = makeApp('old.desktop');
    const item = makeAppItem(env, app, {built: true});
    layout.applicationsMap.set(app, item);
    layout.applicationsMap.set(other, makeAppItem(env, other));
    const category = makeCategory([app, other]);
    category.indicator = true;
    layout.categoryDirectories.set('Office', category);

    // Hovering the badge removed the app from the list.
    env.settings['recently-installed-apps'] = [];
    layout._syncNewAppIndicators();
    assert.equal(item._indicator.visible, false);
    assert.equal(item.isRecentlyInstalled, false);
    assert.equal(category.indicator, false);
    assert.ok(!layout.reloadQueued);

    open(env, layout);
    assert.equal(calls.loadCategories, 0);
});

test('a badge comes back for an app listed as new again', () => {
    const env = setup();
    const {layout} = makeLayout(env);
    const app = makeApp('new.desktop');
    const item = makeAppItem(env, app, {built: true, shown: false});
    layout.applicationsMap.set(app, item);
    const category = makeCategory([app]);
    layout.categoryDirectories.set('Office', category);

    env.settings['recently-installed-apps'] = ['new.desktop'];
    layout._syncNewAppIndicators();
    assert.equal(item._indicator.visible, true);
    assert.equal(category.indicator, true);
    assert.ok(!layout.reloadQueued);
});

test('an app that becomes new after its item was built gets its badge at the next open', () => {
    const env = setup();
    const {layout, calls} = makeLayout(env);
    const app = makeApp('new.desktop');
    layout.applicationsMap.set(app, makeAppItem(env, app));

    env.settings['recently-installed-apps'] = ['new.desktop'];
    layout._syncNewAppIndicators();
    open(env, layout);
    assert.equal(calls.loadCategories, 1);
});

test('badges of apps in sub-categories follow the list too', () => {
    const env = setup();
    const {layout} = makeLayout(env);
    const app = makeApp('new.desktop');
    const item = makeAppItem(env, app, {built: true});
    const subCategory = Object.create(env.MW.SubCategoryMenuItem.prototype);
    subCategory.appList = [item];
    layout.applicationsMap.set('Utilities', subCategory);

    env.settings['recently-installed-apps'] = [];
    layout._syncNewAppIndicators();
    assert.equal(item._indicator.visible, false);
});

test('turning off new-app badges hides them', () => {
    const env = setup({'recently-installed-apps': ['new.desktop']});
    const {layout} = makeLayout(env);
    const app = makeApp('new.desktop');
    const item = makeAppItem(env, app, {built: true});
    layout.applicationsMap.set(app, item);

    env.settings['show-recently-installed-apps'] = false;
    layout._syncNewAppIndicators();
    assert.equal(item._indicator.visible, false);
});

test('a destroyed item is no longer where keyboard navigation starts', () => {
    const env = setup();
    const {layout} = makeLayout(env);
    const item = Object.create(env.MW.BaseMenuItem.prototype);
    const other = Object.create(env.MW.BaseMenuItem.prototype);
    item._menuLayout = layout;
    other._menuLayout = layout;
    const cancelled = [];
    item._menuButton = {cancelTooltip: source => cancelled.push(source)};

    layout.activeMenuItem = item;
    item._onDestroy();
    assert.ok(layout.activeMenuItem === null);
    assert.equal(cancelled.length, 1);
    assert.ok(cancelled[0] === item);

    // Destroying another item leaves the active one.
    layout.activeMenuItem = other;
    item._menuLayout = layout;
    item._onDestroy();
    assert.ok(layout.activeMenuItem === other);
});

// A draggable that emits like the Shell's DND draggable.
function makeDraggable() {
    const handlers = [];
    return {
        handlers,
        connectObject(...args) {
            const owner = args.pop();
            for (let i = 0; i < args.length; i += 2)
                handlers.push({signal: args[i], callback: args[i + 1], owner});
        },
        disconnectObject(owner) {
            for (let i = handlers.length - 1; i >= 0; i--) {
                if (handlers[i].owner === owner)
                    handlers.splice(i, 1);
            }
        },
        emit(signal) {
            for (const {callback} of handlers.filter(h => h.signal === signal))
                callback();
        },
    };
}

test('Esc during a drag removes the drop highlight before the drag ends', () => {
    const env = setup();
    const target = Object.create(env.MW.DraggableMenuItem.prototype);
    const pseudoClasses = new Set();
    Object.assign(target, {
        _otherIconIsHovering: false, _folderPreviewId: 0,
        label: {}, _iconBin: {ease() {}},
        add_style_pseudo_class: name => pseudoClasses.add(name),
        remove_style_pseudo_class: name => pseudoClasses.delete(name),
    });
    const draggable = makeDraggable();
    target._setHoveringByDnd(true, {_draggable: draggable});
    // The folder preview shows after a while over the target.
    const [[previewId, showPreview]] = env.sources;
    env.sources.delete(previewId);
    showPreview();
    assert.ok(pseudoClasses.has('drop'));

    draggable.emit('drag-cancelled');
    assert.ok(!pseudoClasses.has('drop'));
    assert.equal(env.monitors.size, 0);
    assert.equal(draggable.handlers.length, 0);
});

test('a drag that ends over the target without a drop removes the highlight', () => {
    const env = setup();
    const target = Object.create(env.MW.DraggableMenuItem.prototype);
    Object.assign(target, {
        _otherIconIsHovering: false, _folderPreviewId: 0,
        label: {}, _iconBin: {ease() {}},
        add_style_pseudo_class() {}, remove_style_pseudo_class() {},
    });
    const draggable = makeDraggable();
    target._setHoveringByDnd(true, {_draggable: draggable});
    assert.equal(env.sources.size, 1);
    draggable.emit('drag-end');
    assert.equal(env.sources.size, 0);
    assert.equal(env.monitors.size, 0);
    assert.equal(draggable.handlers.length, 0);
});

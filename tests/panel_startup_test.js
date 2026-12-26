// Run with: node --test tests/panel_startup_test.js
// Execute the real extension/controller logic with Shell dependencies mocked.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

class Signals {
    handlers = [];
    connectObject(signal, callback, owner) {
        this.handlers.push({signal, callback, owner});
    }
    disconnectObject(owner) {
        this.handlers = this.handlers.filter(handler => handler.owner !== owner);
    }
    emit(signal, ...args) {
        for (const handler of [...this.handlers]) {
            if (handler.signal === signal)
                handler.callback(this, ...args);
        }
    }
}

const ActionMode = {
    NONE: 0, NORMAL: 1, OVERVIEW: 2, LOCK_SCREEN: 4, UNLOCK_SCREEN: 8,
    LOGIN_SCREEN: 16, SYSTEM_MODAL: 32, LOOKING_GLASS: 64, POPUP: 128,
};

function load(name, context, binding) {
    const source = readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '');
    return vm.runInContext(`${source}\n${binding};`, context);
}

function setup({active = true, multiMonitor = true, standalone = false,
    hideOverview = false, startingUp = false, hasOverview = true} = {}) {
    const settings = new Signals();
    settings.get_boolean = key => ({
        'multi-monitor': multiMonitor,
        'dash-to-panel-standalone': standalone,
        'show-activities-button': false,
        'hide-overview-on-startup': hideOverview,
    })[key] ?? false;
    const extensionManager = new Signals();
    extensionManager.lookup = uuid => ({uuid, state: active ? 1 : 0});
    const makePanel = () => Object.assign(new Signals(), {
        statusArea: {activities: {visible: true}},
        addToStatusArea(name, button) { this.statusArea[name] = button; },
    });
    const mainPanel = makePanel();
    const global = Object.assign(new Signals(), {dashToPanel: new Signals()});
    const dialogs = [];
    const layoutManager = Object.assign(new Signals(), {
        panelBox: {}, primaryMonitor: {index: 0}, _startingUp: startingUp,
        modalDialogGroup: {get_children: () => dialogs},
    });
    const sessionMode = {hasOverview};
    const overview = {hidden: 0, hide() { this.hidden++; }};
    const resources = {buttons: 0, keybinders: 0, services: 0};
    const counters = {builds: 0};
    class MenuButton {
        constructor() {
            resources.buttons++;
            counters.builds++;
            this.container = {parent: null, get_parent() { return this.parent; }};
        }
        setMenuPositionAlignment() {}
        initiate() { this.ready = true; }
        toggleMenu() {
            assert.equal(this.ready, true);
            this.toggles = (this.toggles ?? 0) + 1;
        }
        closeContextMenu() {}
        destroy() { resources.buttons--; }
    }
    class Keybinder extends Signals {
        constructor() { super(); resources.keybinders++; }
        destroy() { resources.keybinders--; }
    }
    const inputSourceProto = {_getCurrentWindow() {}};
    // GLib idle and timeout sources run when the test flushes them.
    const idles = new Map();
    let nextSource = 1;
    const GLib = {
        PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
        idle_add(priority, callback) {
            idles.set(nextSource, callback);
            return nextSource++;
        },
        timeout_add(priority, interval, callback) {
            idles.set(nextSource, callback);
            return nextSource++;
        },
        source_remove(id) {
            assert.ok(idles.delete(id), `source ${id} is not pending`);
        },
    };
    const flushIdles = () => {
        for (const [id, callback] of [...idles]) {
            idles.delete(id);
            callback();
        }
    };
    const Shell = {ActionMode, AppSystem: {get_default: () => new Signals()}};
    const Config = {PACKAGE_VERSION: '50'};
    const TOGGLE_MODES = load('keybinder',
        vm.createContext({Config, Shell, EventEmitter: class {}}), 'TOGGLE_MODES');
    const Main = {panel: mainPanel, layoutManager, extensionManager, sessionMode, overview,
        actionMode: ActionMode.NORMAL};
    const context = vm.createContext({
        console, global, MenuButton, Keybinder, GLib, Shell, Config, Main, TOGGLE_MODES,
        InputSourceManager: {prototype: inputSourceProto},
        Gio: {Resource: {load() {}}, resources_register() {}, resources_unregister() {}},
        Extension: class {getSettings() { return settings; }},
        Constants: {DASH_TO_PANEL_UUID: 'dtp', AZTASKBAR_UUID: 'az'},
        Utils: {
            ExtensionState: {ACTIVE: 1, INACTIVE: 2, ERROR: 3, DEACTIVATING: 7, ACTIVATING: 8},
            filterUnchangedSettings() {}, clearSettingValues() {}, releaseIconTheme() {},
            Debouncer: class {destroy() {}},
            DBusService: class {
                constructor() { resources.services++; }
                destroy() { resources.services--; }
            },
        },
        SearchProviderEmitter: class {destroy() {}},
        CustomStylesheet: class {destroy() {}},
    });
    const Manager = load('arcmenuManager', context, 'ArcMenuManager');
    context.ArcMenuManager = Manager;
    const Controller = load('menuController', context, 'MenuController');
    context.MenuController = Controller;
    // These methods depend on widget styling and desktop services, unrelated to
    // panel selection. Keep lifecycle, button insertion, and cleanup real.
    for (const method of ['_setButtonAppearance', '_setButtonText', '_setButtonIcon',
        '_setButtonIconSize', '_setButtonIconPadding', 'connectSettingsEvents',
        '_initRecentAppsTracker'])
        Controller.prototype[method] = () => {};
    Controller.prototype._getMenuPosition = () => [0, 'left'];
    Controller.prototype._inputSourceManagerOverride = function () {
        this._inputSourceManagerProto = inputSourceProto;
        this._origGetCurrentWindow = inputSourceProto._getCurrentWindow;
        inputSourceProto._getCurrentWindow = () => this;
    };
    const originalInputSource = inputSourceProto._getCurrentWindow;
    const ArcMenu = load('extension', context, 'ArcMenu');
    const extension = new ArcMenu();
    // Only Dash to Panel is active in these scenarios.
    extensionManager.lookup = uuid => ({uuid, state: uuid === 'dtp' && active ? 1 : 0});
    const wrapper = index => ({
        panel: makePanel(), panelBox: {}, monitor: {index},
        isPrimary: index === 0, isStandalone: standalone,
    });
    return {extension, global, resources, wrapper, mainPanel, extensionManager, layoutManager,
        Controller, inputSourceProto, originalInputSource, settings, sessionMode, overview, Manager,
        counters, idles, flushIdles, Main, dialogs};
}

for (const missingPanels of [undefined, [], [null, {}]]) {
    test(`delayed panels (${JSON.stringify(missingPanels)}) recover through panels-created`, () => {
        const s = setup();
        s.global.dashToPanel.panels = missingPanels;
        s.extension.enable();
        assert.equal(s.extension.menuControllers.length, 0);
        assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
        const panels = [s.wrapper(0), s.wrapper(1)];
        s.global.dashToPanel.panels = panels;
        s.global.dashToPanel.emit('panels-created');
        assert.equal(s.extension.menuControllers.length, 2);
        assert.ok(s.extension.menuControllers[1].panel === panels[1].panel);
        assert.equal(s.resources.keybinders, 1);
        s.layoutManager.currentMonitor = panels[1].monitor;
        s.extension.menuControllers[0]._keybinder.toggleArcMenu();
        assert.equal(s.extension.menuControllers[1].menuButton.toggles, 1);
        // Removing a secondary monitor must preserve the first panel's toggle.
        panels[1].panel.emit('destroy');
        assert.equal(typeof s.global.toggleArcMenu, 'function');
        s.extension.disable();
        assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
        assert.equal(s.global.toggleArcMenu, undefined);
        assert.ok(s.inputSourceProto._getCurrentWindow === s.originalInputSource);
    });
}

// The ways in which other programs and extensions open and close the menus
function externalToggles(s) {
    const [controller] = s.extension.menuControllers;
    const runner = {isOpen: false, toggles: 0, toggleMenu() { this.toggles++; }, updateLocation() {}, destroy() {}};
    controller._runnerMenu = runner;
    const {menuButton} = controller;
    return [
        ['ToggleArcMenu', () => controller._service.ToggleArcMenu(), () => menuButton.toggles ?? 0],
        ['global.toggleArcMenu', () => s.global.toggleArcMenu(), () => menuButton.toggles ?? 0],
        ['ToggleStandaloneRunner', () => controller._service.ToggleStandaloneRunner(), () => runner.toggles],
    ];
}

test('other programs open and close the menus over the desktop, the overview and open menus', () => {
    const s = setup({active: false});
    s.extension.enable();
    // Dialogs that are closed but not destroyed
    s.dialogs.push({visible: false});
    for (const [name, toggle, count] of externalToggles(s)) {
        for (const mode of ['NORMAL', 'OVERVIEW', 'POPUP']) {
            s.Main.actionMode = ActionMode[mode];
            const before = count();
            toggle();
            assert.equal(count() - before, 1, `${name} in ${mode}`);
        }
    }
    s.extension.disable();
});

test('other programs cannot open a menu over a dialog, where it would receive the password', () => {
    const s = setup({active: false});
    s.extension.enable();
    for (const [name, toggle, count] of externalToggles(s)) {
        const before = count();
        s.dialogs.length = 0;
        for (const mode of ['SYSTEM_MODAL', 'LOCK_SCREEN', 'UNLOCK_SCREEN', 'LOGIN_SCREEN', 'NONE']) {
            s.Main.actionMode = ActionMode[mode];
            toggle();
        }
        assert.equal(count() - before, 0, `${name} over a dialog`);
        // The context menu of its password entry
        s.dialogs.push({visible: false}, {visible: true});
        s.Main.actionMode = ActionMode.POPUP;
        toggle();
        assert.equal(count() - before, 0, `${name} over a menu of a dialog`);
    }
    s.extension.disable();
});

test('ArcMenu enabled first switches from stock panel when Dash to Panel activates', () => {
    const s = setup({active: false});
    s.extension.enable();
    assert.ok(s.extension.menuControllers[0].panel === s.mainPanel);
    s.extensionManager.emit('extension-state-changed', {uuid: 'dtp', state: 1});
    s.flushIdles();
    assert.equal(s.extension.menuControllers.length, 0);
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.global.dashToPanel.emit('panels-created');
    s.global.toggleArcMenu();
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

test('ready panels respect single-monitor and primary standalone settings', () => {
    const s = setup({multiMonitor: false, standalone: true});
    s.global.dashToPanel.panels = [s.wrapper(0), s.wrapper(1)];
    s.extension.enable();
    assert.equal(s.extension.menuControllers.length, 1);
    assert.ok(s.extension.menuControllers[0].panel === s.mainPanel);
    s.extension.disable();
});

test('disable before panels are created disconnects pending integration', () => {
    const s = setup();
    s.extension.enable();
    s.extension.disable();
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.global.dashToPanel.emit('panels-created');
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

for (const stage of ['_configureActivitiesButton', 'enableButton', 'connectSettingsEvents']) {
    for (const failFirst of [true, false]) {
        test(`initialization failure in ${stage} (first=${failFirst}) rolls back all controllers`, () => {
            const s = setup();
            s.global.dashToPanel.panels = [s.wrapper(0), s.wrapper(1)];
            const original = s.Controller.prototype[stage];
            s.Controller.prototype[stage] = function () {
                if (this.isFirstPanel === failFirst)
                    throw new Error('injected failure');
                return original.call(this);
            };
            assert.throws(() => s.extension.enable(), /injected failure/);
            // GNOME Shell does not call disable() after a failed enable().
            assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
            assert.equal(s.global.toggleArcMenu, undefined);
            assert.ok(s.inputSourceProto._getCurrentWindow === s.originalInputSource);
            for (const emitter of [s.settings, s.extensionManager, s.layoutManager,
                s.global, s.global.dashToPanel])
                assert.equal(emitter.handlers.length, 0);
            // Nothing left behind may build a menu later.
            s.global.dashToPanel.emit('panels-created');
            s.extensionManager.emit('extension-state-changed', {uuid: 'dtp', state: 0});
            assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
            // The extension can be enabled again.
            s.Controller.prototype[stage] = original;
            s.extension.enable();
            assert.equal(s.extension.menuControllers.length, 2);
            s.extension.disable();
            assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
        });
    }
}

test('a failed enable() leaves another ArcMenu instance registered', () => {
    const s = setup();
    const other = {};
    s.Manager._singleton = other;
    assert.throws(() => s.extension.enable(), /already initialized/);
    assert.ok(s.Manager.getDefault() === other);
    assert.equal(s.settings.handlers.length, 0);
});

test('hide-overview-on-startup restores the overview when disabled before startup completes', () => {
    const s = setup({hideOverview: true, startingUp: true});
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    assert.equal(s.sessionMode.hasOverview, false);
    s.extension.disable();
    assert.equal(s.sessionMode.hasOverview, true);
    s.layoutManager.emit('startup-complete');
    assert.equal(s.sessionMode.hasOverview, true);
});

test('hide-overview-on-startup restores the overview at startup-complete', () => {
    const s = setup({hideOverview: true, startingUp: true});
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    s.layoutManager.emit('startup-complete');
    assert.equal(s.sessionMode.hasOverview, true);
    assert.equal(s.overview.hidden, 1);
    s.extension.disable();
    assert.equal(s.sessionMode.hasOverview, true);
});

test('hide-overview-on-startup leaves an overview hidden by another extension alone', () => {
    // Dash to Panel enabled first has already hidden the overview and will
    // restore it at startup-complete, before or after ArcMenu's handler.
    const s = setup({hideOverview: true, startingUp: true, hasOverview: false});
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    s.sessionMode.hasOverview = true; // the other extension's handler
    s.layoutManager.emit('startup-complete');
    assert.equal(s.sessionMode.hasOverview, true);
    s.extension.disable();
    assert.equal(s.sessionMode.hasOverview, true);
});

test('re-enabled before Dash to Panel by a rebase, ArcMenu returns to its new panels', () => {
    const s = setup();
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    assert.equal(s.extension.menuControllers.length, 1);
    // Another extension earlier in the order is disabled. GNOME Shell disables
    // Dash to Panel, then ArcMenu, and enables them again in order, reporting
    // no state change for either.
    const oldDashToPanel = s.global.dashToPanel;
    for (const wrapper of oldDashToPanel.panels)
        wrapper.panel.emit('destroy');
    delete s.global.dashToPanel;
    s.extension.disable();
    assert.equal(oldDashToPanel.handlers.length, 0);
    s.extension.enable();
    assert.equal(s.extension.menuControllers.length, 0);
    const dashToPanel = new Signals();
    s.global.dashToPanel = dashToPanel;
    dashToPanel.panels = [s.wrapper(0), s.wrapper(1)];
    dashToPanel.emit('panels-created');
    // The disabled extension's own report ends the rebase.
    s.extensionManager.emit('extension-state-changed', {uuid: 'other', state: 2});
    s.flushIdles();
    assert.equal(s.extension.menuControllers.length, 2);
    assert.ok(s.extension.menuControllers[0].panel === dashToPanel.panels[0].panel);
    assert.equal(s.resources.keybinders, 1);
    assert.equal(s.resources.services, 1);
    // Later panel changes reach ArcMenu.
    dashToPanel.panels = [s.wrapper(0)];
    dashToPanel.emit('panels-created');
    assert.equal(s.extension.menuControllers.length, 1);
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
    assert.equal(dashToPanel.handlers.length, 0);
});

test('re-enabled before Dash to Panel by a rebase whose disabled extension failed, ArcMenu finds its new panels', () => {
    const s = setup();
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    // As above, but the disabled extension's disable() throws: GNOME Shell
    // reports it as failed while ArcMenu is disabled, and reports nothing after.
    for (const wrapper of s.global.dashToPanel.panels)
        wrapper.panel.emit('destroy');
    delete s.global.dashToPanel;
    s.extension.disable();
    s.extension.enable();
    // Dash to Panel's enable() sets its object, then waits for Mutter.
    const dashToPanel = new Signals();
    s.global.dashToPanel = dashToPanel;
    s.flushIdles();
    dashToPanel.panels = [s.wrapper(0)];
    dashToPanel.emit('panels-created');
    assert.equal(s.extension.menuControllers.length, 1);
    assert.ok(s.extension.menuControllers[0].panel === dashToPanel.panels[0].panel);
    assert.equal(s.idles.size, 0);
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
    assert.equal(dashToPanel.handlers.length, 0);
});

test('ArcMenu enabled before the disabled extension follows Dash to Panel\'s new panels', () => {
    const s = setup();
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    // Order ArcMenu, other, Dash to Panel: disabling the other extension
    // disables and re-enables only Dash to Panel; ArcMenu stays enabled.
    const oldDashToPanel = s.global.dashToPanel;
    for (const wrapper of oldDashToPanel.panels)
        wrapper.panel.emit('destroy');
    delete s.global.dashToPanel;
    const dashToPanel = new Signals();
    s.global.dashToPanel = dashToPanel;
    dashToPanel.panels = [s.wrapper(0)];
    dashToPanel.emit('panels-created');
    s.extensionManager.emit('extension-state-changed', {uuid: 'other', state: 2});
    s.flushIdles();
    assert.equal(s.extension.menuControllers.length, 1);
    assert.ok(s.extension.menuControllers[0].panel === dashToPanel.panels[0].panel);
    assert.equal(oldDashToPanel.handlers.length, 0);
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

test('a panel extension that stays without its object is looked for a limited number of times', () => {
    const s = setup();
    delete s.global.dashToPanel;
    s.extension.enable();
    for (let i = 0; i < 50 && s.idles.size > 0; i++)
        s.flushIdles();
    assert.equal(s.idles.size, 0);
    assert.equal(s.extension.menuControllers.length, 0);
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

// A panel box as St.BoxLayout keeps its children.
class Box {
    children = [];
    insert_child_at_index(child, index) {
        child.parent = this;
        this.children.splice(index, 0, child);
    }
    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
    }
}

test('changing the button position moves it within the panel and keeps its status area entry', () => {
    const s = setup({active: false});
    const boxes = {left: new Box(), center: new Box(), right: new Box()};
    Object.assign(s.mainPanel, {_leftBox: boxes.left, _centerBox: boxes.center, _rightBox: boxes.right});
    let added = 0;
    const addToStatusArea = s.mainPanel.addToStatusArea;
    s.mainPanel.addToStatusArea = function (...args) {
        added++;
        boxes.left.insert_child_at_index(args[1].container, 0);
        return addToStatusArea.apply(this, args);
    };
    s.extension.enable();
    const [controller] = s.extension.menuControllers;
    const button = controller.menuButton;
    const indicators = [{}, {}];
    indicators.forEach((indicator, i) => boxes.right.insert_child_at_index(indicator, i));

    controller._getMenuPosition = () => [1, 'right'];
    controller._setButtonPosition();
    assert.equal(boxes.left.children.length, 0);
    assert.equal(boxes.right.children.length, 3);
    [indicators[0], button.container, indicators[1]]
        .forEach((child, i) => assert.ok(boxes.right.children[i] === child, `position ${i}`));
    // addToStatusArea() connects handlers to the button each time it runs.
    assert.equal(added, 1);
    assert.ok(s.mainPanel.statusArea.ArcMenu === button);
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

test('locking the session builds nothing on the stock panel', () => {
    const s = setup();
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    const builds = s.counters.builds;
    // The lock screen disables Dash to Panel, then ArcMenu, one after the other.
    s.extensionManager.emit('extension-state-changed', {uuid: 'dtp', state: 7});
    for (const wrapper of s.global.dashToPanel.panels)
        wrapper.panel.emit('destroy');
    delete s.global.dashToPanel;
    s.extensionManager.emit('extension-state-changed', {uuid: 'dtp', state: 2});
    s.extension.disable();
    s.flushIdles();
    assert.equal(s.counters.builds, builds);
    assert.equal(s.idles.size, 0);
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

test('Dash to Panel switched off at runtime moves the button to the stock panel', () => {
    const s = setup();
    s.global.dashToPanel.panels = [s.wrapper(0)];
    s.extension.enable();
    s.extensionManager.emit('extension-state-changed', {uuid: 'dtp', state: 7});
    for (const wrapper of s.global.dashToPanel.panels)
        wrapper.panel.emit('destroy');
    delete s.global.dashToPanel;
    s.extensionManager.emit('extension-state-changed', {uuid: 'dtp', state: 2});
    s.flushIdles();
    assert.equal(s.extension.menuControllers.length, 1);
    assert.ok(s.extension.menuControllers[0].panel === s.mainPanel);
    s.extension.disable();
    assert.deepEqual(s.resources, {buttons: 0, keybinders: 0, services: 0});
});

test('the hotkey finds the panel of the current monitor after the monitors change', () => {
    const s = setup();
    const panels = [s.wrapper(0), s.wrapper(1)];
    s.global.dashToPanel.panels = panels;
    s.extension.enable();
    // GNOME Shell creates new monitor objects; the panels still hold old ones.
    s.layoutManager.currentMonitor = {index: 1};
    s.global.toggleArcMenu();
    assert.equal(s.extension.menuControllers[1].menuButton.toggles, 1);
    assert.equal(s.extension.menuControllers[0].menuButton.toggles, undefined);
    s.extension.disable();
});

// Run with: node --test tests/menu_button_test.js
// Execute the real MenuButton teardown with Shell dependencies mocked. An open
// menu holds the panel visible (Dash to Panel intellihide, or a panel shown
// over a fullscreen window); the panel outlives the button, so destroying the
// button must give that back and leave no pointer watch behind.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

import {load, standIn} from './shell_mocks.js';

const source = readFileSync(new URL('../src/menuButton.js', import.meta.url), 'utf8');
const classSource = source.slice(source.indexOf('export const MenuButton'), source.indexOf('export const ArcMenu'))
    .replace(/^export /, '');

function setup({pointerOnPanel = true, intellihide = true, fullscreen = false} = {}) {
    const state = {watches: new Map(), nextWatch: 1, released: [], pointerOnPanel, timeouts: new Map()};
    const layoutManager = {disconnectObject() {}, primaryMonitor: {index: 0, inFullscreen: fullscreen}};
    const context = vm.createContext({
        ShellVersion: 50,
        GLib: {
            PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
            timeout_add(priority, interval, callback) {
                const id = state.nextWatch++;
                state.timeouts.set(id, callback);
                return id;
            },
            source_remove(id) {
                assert.ok(state.timeouts.delete(id), `source ${id} is not pending`);
            },
        },
        PointerWatcher: {
            getPointerWatcher: () => ({
                addWatch(interval, callback) {
                    const id = state.nextWatch++;
                    state.watches.set(id, callback);
                    return id;
                },
                _removeWatch(id) {
                    state.watches.delete(id);
                },
            }),
        },
        GObject: {registerClass: klass => klass},
        PanelMenu: {
            Button: class {
                remove_style_pseudo_class() {}
                _onDestroy() {}
            },
        },
        Graphene: {Point: class {
            constructor({x, y}) {
                Object.assign(this, {x, y});
            }
        }},
        Main: {layoutManager},
        global: {
            get_pointer: () => state.pointerOnPanel ? [10, 10] : [500, 500],
            stage: {get_grab_actor: () => null},
            window_group: {visible: true},
        },
    });
    const MenuButton = vm.runInContext(`${classSource}\nMenuButton;`, context);

    const button = Object.create(MenuButton.prototype);
    const panel = {statusArea: {}};
    panel.statusArea.ArcMenu = button;
    const panelBox = {
        visible: true,
        get_transformed_extents: () => ({
            contains_point: point => point.x < 100 && point.y < 100,
        }),
    };
    const panelParent = {
        contains: () => false,
        intellihide: intellihide ? {enabled: true, release: bit => state.released.push(bit)} : null,
    };
    const menu = isOpen => ({
        isOpen,
        // PopupMenu.destroy() closes an open menu, which emits open-state-changed.
        destroy() {
            if (this.isOpen) {
                this.isOpen = false;
                button._onOpenStateChanged(this, false);
            }
        },
    });
    Object.assign(button, {
        _panel: panel, _panelBox: panelBox, _panelParent: panelParent,
        // The stock panel has no monitor property; releases before 83 kept
        // the monitor object of the time the button was made.
        _monitor: layoutManager.primaryMonitor,
        _intellihideRelease: intellihide,
        _panelNeedsHiding: !intellihide,
        arcMenu: menu(false), arcMenuContextMenu: menu(false),
        menuButtonWidget: {removeStylePseudoClass() {}, destroy() {}},
        _dummyWidget: {destroy() {}},
        _tooltip: {hide() {}, destroy() {}},
    });
    return {button, state, panel, panelBox, layoutManager};
}

function runTimeouts(state) {
    for (const [id, callback] of [...state.timeouts]) {
        state.timeouts.delete(id);
        callback();
    }
}

function moveWatchedPointer(state, x, y) {
    for (const callback of [...state.watches.values()])
        callback(x, y);
}

test('destroying the button with its menu open releases the intellihide hold', () => {
    const {button, state} = setup();
    button.arcMenu.isOpen = true;
    button._onDestroy();
    assert.deepEqual(state.released, [1]);
    assert.equal(state.watches.size, 0);
});

test('destroying the button while waiting for the pointer to leave the panel releases the hold', () => {
    const {button, state} = setup();
    // The menu closed with the pointer on the panel: the panel stays until it leaves.
    button._onOpenStateChanged(button.arcMenu, false);
    assert.deepEqual(state.released, []);
    assert.equal(state.watches.size, 1);
    button._onDestroy();
    assert.deepEqual(state.released, [1]);
    assert.equal(state.watches.size, 0);
});

test('destroying the button hides a panel it showed over a fullscreen window', () => {
    const {button, state, panelBox} = setup({intellihide: false, fullscreen: true});
    button.arcMenu.isOpen = true;
    button._onDestroy();
    assert.equal(panelBox.visible, false);
    assert.equal(state.watches.size, 0);
});

test('the panel is released once when the pointer leaves it', () => {
    const {button, state} = setup();
    button._onOpenStateChanged(button.arcMenu, false);
    moveWatchedPointer(state, 10, 10);
    assert.deepEqual(state.released, []);
    moveWatchedPointer(state, 500, 500);
    assert.deepEqual(state.released, [1]);
    assert.equal(state.watches.size, 0);
    button._onDestroy();
    assert.deepEqual(state.released, [1]);
});

test('the context menu closing after the main menu is gone does not fail', () => {
    const {button, state} = setup();
    button.arcMenuContextMenu.isOpen = true;
    button._onDestroy();
    assert.deepEqual(state.released, [1]);
    assert.equal(state.watches.size, 0);
});

test('a button that is not the panel entry leaves the entry alone', () => {
    const {button, panel} = setup();
    const other = {};
    panel.statusArea.ArcMenu = other;
    button._onDestroy();
    assert.ok(panel.statusArea.ArcMenu === other);
});

test('the panel entry of this button is cleared', () => {
    const {button, panel} = setup();
    button._onDestroy();
    assert.ok(panel.statusArea.ArcMenu === null);
});

test('after the monitors change, the fullscreen check uses the current monitor', () => {
    const {button, panelBox, layoutManager} = setup({intellihide: false});
    button.arcMenu.isOpen = true;
    // GNOME Shell replaces its monitor objects; the window is now fullscreen.
    layoutManager.primaryMonitor = {index: 0, inFullscreen: true};
    button._onDestroy();
    assert.equal(panelBox.visible, false);
});

test('application changes that arrived while the menu was closed show when it opens', () => {
    const {button} = setup();
    const calls = [];
    button._menuLayout = {
        reloadQueued: true,
        reloadApplications() {
            calls.push('reload');
            this.reloadQueued = false;
        },
        setDefaultMenuView: () => calls.push('default view'),
    };
    button.setDefaultMenuView();
    assert.deepEqual(calls, ['reload']);
    button.setDefaultMenuView();
    assert.deepEqual(calls, ['reload', 'default view']);
});

test('with tooltips turned off, hovering starts no tooltip timer', () => {
    const {button, state} = setup();
    button._tooltip = {enabled: false, setTooltipData: () => assert.fail('no tooltip')};
    button.showTooltip({}, 0, 'label');
    assert.equal(state.timeouts.size, 0);
});

test('an item destroyed before its tooltip shows gets none', () => {
    const {button, state} = setup();
    const shown = [];
    button._tooltip = {enabled: true, setTooltipData: item => shown.push(item), show() {}};
    const item = {};
    button.showTooltip(item, 0, 'label');
    button.cancelTooltip({});
    assert.equal(state.timeouts.size, 1);
    button.cancelTooltip(item);
    runTimeouts(state);
    assert.equal(shown.length, 0);
    // A later hover shows it.
    const other = {};
    button.showTooltip(other, 0, 'label');
    runTimeouts(state);
    assert.equal(shown.length, 1);
    assert.ok(shown[0] === other);
});

const {MenuLocation, MenuPosition} = load('constants.js', '{MenuLocation, MenuPosition}');
const Side = {TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3};

// A button on Dash to Panel's bottom panel whose menu can be forced to a place
// on the monitor.
function setupLocation(values = {}) {
    const settings = {
        'menu-layout': 'arcmenu', 'menu-position-alignment': 50, 'menu-height': 550,
        'position-in-panel': MenuPosition.LEFT, 'force-menu-location': MenuLocation.OFF, ...values,
    };
    const get = key => settings[key];
    const makeMenu = () => ({
        isOpen: false,
        box: {add_child() {}},
        actor: {add_style_class_name() {}, remove_style_class_name() {}},
        _boxPointer: {
            setPosition(source) {
                this.source = source;
            },
            setSourceAlignment(alignment) {
                this.sourceAlignment = alignment;
            },
            _border: {queue_repaint() {}},
        },
    });
    const MenuButton = load('menuButton.js', 'MenuButton', {
        St: Object.assign(standIn('St'), {Side}),
        ArcMenuManager: {settings: {get_string: get, get_int: get, get_enum: get}},
        Constants: {MenuLocation, MenuPosition},
        LayoutHandler: {createMenuLayout: () => ({})},
        Main: {
            layoutManager: {getWorkAreaForMonitor: () => ({x: 0, y: 0, width: 1920, height: 1040})},
        },
    });
    const button = Object.create(MenuButton.prototype);
    const placed = [];
    Object.assign(button, {
        arcMenu: makeMenu(), arcMenuContextMenu: makeMenu(),
        _dtpActive: true,
        _panelParent: {
            getPosition: () => Side.BOTTOM,
            monitor: {index: 0, x: 0, y: 0, width: 1920, height: 1080},
        },
        _dummyWidget: {set_position: (x, y) => placed.push([x, y])},
        _createLoadingPlaceholder: () => ({destroy() {}}),
        _destroyMenuLayout() {},
        clearTooltipShowingId() {}, hideTooltip() {}, updateHeight() {},
    });
    return {button, settings, placed};
}

function shownAt(menu) {
    return {
        side: menu._arrowSide, pointerSide: menu._boxPointer._arrowSide,
        alignment: menu._arrowAlignment, sourceAlignment: menu._boxPointer.sourceAlignment,
    };
}

const atSide = side => ({
    side, pointerSide: side,
    alignment: side === Side.TOP || side === Side.BOTTOM ? 0.5 : 1,
    sourceAlignment: side === Side.TOP || side === Side.BOTTOM ? 0.5 : 1,
});

test('a forced menu location stays when the menu is built again', () => {
    for (const [location, side, position] of [
        [MenuLocation.TOP_LEFT, Side.LEFT, [0, 0]],
        [MenuLocation.BOTTOM_RIGHT, Side.RIGHT, [1919, 1039]],
        [MenuLocation.BOTTOM_CENTERED, Side.TOP, [960, 1039]],
    ]) {
        const {button, placed} = setupLocation({'force-menu-location': location});
        for (let builds = 0; builds < 3; builds++) {
            button.createMenuLayout();
            assert.deepEqual(shownAt(button.arcMenu), atSide(side));
            // Opening the menu.
            button.forceMenuLocation();
            assert.deepEqual(shownAt(button.arcMenu), atSide(side));
        }
        assert.ok(button.arcMenu.sourceActor === button._dummyWidget);
        assert.ok(placed.every(([x, y]) => x === position[0] && y === position[1]));
    }
});

test('a forced menu location is used again after an alignment or panel change', () => {
    const {button, settings} = setupLocation({'force-menu-location': MenuLocation.TOP_LEFT});
    button.createMenuLayout();

    settings['menu-position-alignment'] = 20;
    settings['position-in-panel'] = MenuPosition.CENTER;
    button.setMenuPositionAlignment();
    button.forceMenuLocation();
    assert.deepEqual(shownAt(button.arcMenu), atSide(Side.LEFT));

    // The panel moved to the top.
    button._panelParent.getPosition = () => Side.TOP;
    button.updateArrowSide(Side.TOP);
    button.forceMenuLocation();
    assert.deepEqual(shownAt(button.arcMenu), atSide(Side.LEFT));
});

test('a menu without a forced location opens from the panel', () => {
    const {button, settings, placed} = setupLocation();
    for (let builds = 0; builds < 2; builds++) {
        button.createMenuLayout();
        button.forceMenuLocation();
        assert.deepEqual(shownAt(button.arcMenu), atSide(Side.BOTTOM));
        assert.ok(button.arcMenu.sourceActor === button);
    }
    assert.deepEqual(placed, []);

    // The configured alignment applies to a button in the centre of the panel.
    settings['position-in-panel'] = MenuPosition.CENTER;
    settings['menu-position-alignment'] = 20;
    button.setMenuPositionAlignment();
    button.forceMenuLocation();
    assert.equal(button.arcMenu._arrowAlignment, 0.8);
});

test('turning a forced menu location off returns the menu to the panel', () => {
    const {button, settings} = setupLocation({'force-menu-location': MenuLocation.TOP_RIGHT});
    button.createMenuLayout();
    settings['force-menu-location'] = MenuLocation.OFF;
    button.forceMenuLocation();
    assert.ok(button.arcMenu.sourceActor === button);
    assert.deepEqual(shownAt(button.arcMenu), atSide(Side.BOTTOM));
    // And back on.
    settings['force-menu-location'] = MenuLocation.TOP_RIGHT;
    button.forceMenuLocation();
    assert.deepEqual(shownAt(button.arcMenu), atSide(Side.RIGHT));
});

test('opening a menu with a forced location again does not repaint its arrow', () => {
    const {button} = setupLocation({'force-menu-location': MenuLocation.TOP_LEFT});
    button.createMenuLayout();
    let repaints = 0;
    button.arcMenu._boxPointer._border.queue_repaint = () => repaints++;
    button.forceMenuLocation();
    button.forceMenuLocation();
    assert.equal(repaints, 0);
});

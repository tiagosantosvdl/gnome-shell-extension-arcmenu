// Run with: node --test tests/menu_controller_test.js
// Settings that rebuild the menus, and the list of recently installed apps.
// Each panel has its own MenuController; the first one also has the menu of
// the standalone runner.
import assert from './assert.js';
import {test} from 'node:test';

import {load} from './shell_mocks.js';

function mainLoop() {
    const sources = new Map();
    let next = 1;
    const add = callback => {
        sources.set(next, callback);
        return next++;
    };
    return {
        sources,
        GLib: {
            PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
            timeout_add: (priority, interval, callback) => add(callback),
            idle_add: (priority, callback) => add(callback),
            source_remove: id => assert.ok(sources.delete(id), `source ${id} is not pending`),
        },
        // Runs what is pending now; what that adds waits for the next turn.
        turn() {
            for (const [id, callback] of [...sources]) {
                if (sources.has(id) && callback() === false)
                    sources.delete(id);
            }
        },
        settle() {
            while (sources.size)
                this.turn();
        },
    };
}

function setup({panels = 2, options = {}, installed = []} = {}) {
    const loop = mainLoop();
    const handlers = [];
    const values = {'show-recently-installed-apps': true, 'recently-installed-apps': [], ...options};
    const settings = {
        connectObject(...args) {
            const owner = args.pop();
            for (let i = 0; i < args.length; i += 2)
                handlers.push({signal: args[i], callback: args[i + 1], owner});
        },
        get_boolean: key => values[key],
        disconnectObject(owner) {
            for (const handler of handlers.filter(h => h.owner === owner))
                handlers.splice(handlers.indexOf(handler), 1);
        },
        get_strv: key => values[key],
        set_strv: (key, value) => (values[key] = value),
    };
    const ArcMenuManager = {settings, menuControllers: []};
    const {Debouncer, connectSettings} = load('utils.js', '{Debouncer, connectSettings}', {GLib: loop.GLib, ArcMenuManager});
    const {MenuController} = load('menuController.js', '{MenuController}', {
        ArcMenuManager,
        Utils: {Debouncer, connectSettings},
        MenuButton: class {},
    });

    const change = (key, value) => {
        values[key] = value;
        for (const handler of [...handlers]) {
            if (handler.signal === `changed::${key}`)
                handler.callback();
        }
    };
    // Each build keeps the settings it was made with.
    const makeMenu = () => ({
        builds: [],
        createMenuLayout() {
            this.builds.push({...values});
        },
        destroy() {},
    });
    const apps = {installed: [...installed]};
    const appSystem = {
        get_installed: () => apps.installed.map(id => ({get_id: () => id, should_show: () => true})),
        connectObject: (signal, callback) => (apps.emitChanged = callback),
        disconnectObject: () => delete apps.emitChanged,
    };

    for (let i = 0; i < panels; i++) {
        const controller = new MenuController({panel: {statusArea: {}}, panelParent: {}, isFirstPanel: i === 0});
        controller._menuButton = makeMenu();
        if (i === 0) {
            controller._runnerMenu = makeMenu();
            controller._appSystem = appSystem;
            controller._initRecentAppsTracker();
        }
        controller.connectSettingsEvents();
        ArcMenuManager.menuControllers.push(controller);
    }
    const [first] = ArcMenuManager.menuControllers;
    const menus = [...ArcMenuManager.menuControllers.map(controller => controller.menuButton), first._runnerMenu];
    return {loop, change, values, menus, apps, runner: first._runnerMenu, controllers: ArcMenuManager.menuControllers};
}

test('a new layout is built on every panel', () => {
    const {loop, change, menus, runner} = setup({panels: 3});
    change('menu-layout', 'eleven');
    loop.settle();
    for (const menu of menus.filter(m => m !== runner))
        assert.deepEqual(menu.builds.map(build => build['menu-layout']), ['eleven']);
    // The standalone runner does not have a layout to choose.
    assert.equal(runner.builds.length, 0);
});

test('another setting rebuilds every menu once', () => {
    const {loop, change, menus} = setup({panels: 3});
    change('show-bookmarks', true);
    loop.settle();
    for (const menu of menus)
        assert.deepEqual(menu.builds.map(build => build['show-bookmarks']), [true]);
});

test('a layout and another setting changed together both reach every menu', () => {
    const layout = change => change('menu-layout', 'eleven');
    const option = change => change('show-bookmarks', true);
    for (const steps of [[layout, option], [option, layout], [option, layout, option], [layout, option, layout]]) {
        for (const panels of [1, 2, 3]) {
            const {loop, change, menus} = setup({panels});
            for (const step of steps)
                step(change);
            loop.settle();
            for (const menu of menus) {
                const last = menu.builds.at(-1);
                assert.ok(last, 'the menu was not built again');
                assert.equal(last['menu-layout'], 'eleven');
                assert.equal(last['show-bookmarks'], true);
                assert.equal(menu.builds.length, 1, 'the menu was built more than once');
            }
        }
    }
});

test('a change that arrives while the rebuild waits for the main loop is not lost', () => {
    const {loop, change, menus} = setup();
    change('show-bookmarks', true);
    loop.turn();
    change('menu-layout', 'eleven');
    loop.settle();
    for (const menu of menus) {
        assert.equal(menu.builds.at(-1)['menu-layout'], 'eleven');
        assert.equal(menu.builds.at(-1)['show-bookmarks'], true);
    }
});

test('a rebuild of all menus does not turn later layout changes into one', () => {
    const {loop, change, runner} = setup();
    change('show-bookmarks', true);
    loop.settle();
    assert.equal(runner.builds.length, 1);
    change('menu-layout', 'eleven');
    loop.settle();
    assert.equal(runner.builds.length, 1);
});

test('a queued rebuild does not run after the extension is turned off', () => {
    for (const turns of [0, 1]) {
        const {loop, change, controllers, menus} = setup();
        change('show-bookmarks', true);
        for (let i = 0; i < turns; i++)
            loop.turn();
        assert.equal(loop.sources.size, 1, 'no rebuild is queued');
        controllers.forEach(controller => controller.destroy());
        assert.equal(loop.sources.size, 0, 'a source is left');
        for (const menu of menus)
            assert.equal(menu.builds.length, 0);
    }
});

test('an application installed during the session is new', () => {
    const {apps, values} = setup({installed: ['old.desktop']});
    apps.installed.push('new.desktop');
    apps.emitChanged();
    assert.deepEqual([...values['recently-installed-apps']], ['new.desktop']);
    // An update of the application list without a new application adds nothing.
    values['recently-installed-apps'] = [];
    apps.emitChanged();
    assert.deepEqual([...values['recently-installed-apps']], []);
});

test('applications installed while the option is off are not new when it is turned on', () => {
    const {apps, values, change} = setup({installed: ['old.desktop'], options: {'show-recently-installed-apps': false}});
    apps.installed.push('meanwhile.desktop');
    apps.emitChanged();
    change('show-recently-installed-apps', true);
    apps.installed.push('new.desktop');
    apps.emitChanged();
    assert.deepEqual([...values['recently-installed-apps']], ['new.desktop']);
});

test('an application that is removed and installed again is new', () => {
    const {apps, values} = setup({installed: ['app.desktop']});
    apps.installed = [];
    apps.emitChanged();
    apps.installed = ['app.desktop'];
    apps.emitChanged();
    assert.deepEqual([...values['recently-installed-apps']], ['app.desktop']);
});

test('changes in quick succession run the callback once, with the last one', () => {
    const loop = mainLoop();
    const {Debouncer} = load('utils.js', '{Debouncer}', {GLib: loop.GLib});
    const debouncer = new Debouncer();
    const calls = [];
    debouncer.debounce('a', () => calls.push('first'));
    debouncer.debounce('a', () => calls.push('last'));
    debouncer.debounce('b', () => calls.push('other'));
    loop.settle();
    assert.deepEqual(calls, ['last', 'other']);
});

test('a debounced callback can schedule itself again or destroy the debouncer', () => {
    const loop = mainLoop();
    const {Debouncer} = load('utils.js', '{Debouncer}', {GLib: loop.GLib});
    const debouncer = new Debouncer();
    const calls = [];
    debouncer.debounce('a', () => {
        calls.push('first');
        debouncer.debounce('a', () => {
            calls.push('second');
            debouncer.destroy();
        });
    });
    loop.settle();
    assert.deepEqual(calls, ['first', 'second']);
});

test('nothing runs after the debouncer is destroyed', () => {
    for (const turns of [0, 1]) {
        const loop = mainLoop();
        const {Debouncer} = load('utils.js', '{Debouncer}', {GLib: loop.GLib});
        const debouncer = new Debouncer();
        debouncer.debounce('a', () => assert.fail('the callback ran'));
        for (let i = 0; i < turns; i++)
            loop.turn();
        debouncer.destroy();
        assert.equal(loop.sources.size, 0);
    }
});

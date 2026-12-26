// Run with: node --test tests/custom_stylesheet_test.js
// Execute the real custom stylesheet logic with Shell dependencies mocked.
// The temporary stylesheet file must not outlive the extension, and nothing may
// change the Shell theme once GNOME Shell is shutting down: its actors are
// destroyed by then, and a theme change makes other extensions touch them.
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

function source(name) {
    return readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '');
}

async function setup({buttonColor = 'red', deferWrites = false} = {}) {
    const state = {exists: false, pendingDeletes: 0, themeChanges: 0, loaded: false, logs: [],
        pendingWrites: [], doubleLoads: 0};
    const file = {
        query_exists: () => state.exists,
        // The asynchronous delete only happens when the main loop runs again.
        delete_async: () => new Promise(resolve => {
            state.pendingDeletes++;
            state.resolveDelete = () => {
                state.exists = false;
                resolve(true);
            };
        }),
        delete() {
            if (!state.exists) {
                const error = new Error('No such file');
                error.matches = (domain, code) => code === NOT_FOUND;
                throw error;
            }
            state.exists = false;
        },
        // The write lands (re-creating the file) when the test resolves it.
        replace_contents_bytes_async: bytes => {
            if (!deferWrites) {
                state.exists = true;
                state.content = bytes.css;
                return Promise.resolve([true, null]);
            }
            return new Promise(resolve => state.pendingWrites.push(() => {
                state.exists = true;
                state.content = bytes.css;
                resolve([true, null]);
            }));
        },
    };
    const theme = {
        // St keeps one copy per load: loading a loaded file adds a second
        // copy that one unload does not remove.
        load_stylesheet() {
            if (state.loaded)
                state.doubleLoads++;
            state.loaded = true;
            state.loadedContent = state.content;
            state.themeChanges++;
        },
        unload_stylesheet() {
            if (!state.loaded)
                return;
            state.loaded = false;
            state.themeChanges++;
        },
    };
    const settings = new Signals();
    settings.buttonColor = buttonColor;
    settings.buttonOverride = true;
    settings.get_boolean = () => false;
    settings.get_value = key => ({
        // One enabled override, so the stylesheet has content and is loaded.
        deep_unpack: () => [key === 'menu-button-fg-color' && settings.buttonOverride, settings.buttonColor],
    });
    settings.get_default_value = () => ({deep_unpack: () => [false, 'rgb(242,242,242)']});
    const context = vm.createContext({
        console: {log: message => state.logs.push(message)},
        global: {stage: {}},
        Gio: {
            _promisify() {},
            File: {
                prototype: {},
                new_tmp() {
                    state.exists = true;
                    return [file];
                },
            },
            FileCreateFlags: {REPLACE_DESTINATION: 2},
            IOErrorEnum: {NOT_FOUND},
        },
        GLib: {
            PRIORITY_DEFAULT: 0,
            Bytes: class {
                constructor(css) {
                    state.css = css;
                    this.css = css;
                }
            },
        },
        St: {ThemeContext: {get_for_stage: () => ({get_theme: () => theme})}},
        connectSettings: (keys, callback, owner) =>
            keys.forEach(key => settings.connectObject(`changed::${key}`, callback, owner)),
        Debouncer: class {
            debounce(id, callback) { callback(); }
            destroy() {}
        },
    });
    const CustomStylesheet = vm.runInContext(`${source('theming')}\nCustomStylesheet;`, context);
    const stylesheet = new CustomStylesheet(settings);
    if (deferWrites)
        state.pendingWrites.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.loaded, true);
    state.themeChanges = 0;
    return {stylesheet, state, settings};
}

const NOT_FOUND = 1;
const tick = () => new Promise(resolve => setImmediate(resolve));

test('disabling the extension unloads the stylesheet and deletes its file', async () => {
    const {stylesheet, state, settings} = await setup();
    stylesheet.destroy();
    assert.equal(state.loaded, false);
    assert.equal(state.pendingDeletes, 1);
    state.resolveDelete();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.exists, false);
    assert.equal(settings.handlers.length, 0);
});

test('at shutdown the file is gone at once and the theme is left alone', async () => {
    const {stylesheet, state, settings} = await setup();
    stylesheet.destroy(true);
    // No main loop iteration follows at shutdown.
    assert.equal(state.exists, false);
    assert.equal(state.pendingDeletes, 0);
    assert.equal(state.themeChanges, 0);
    assert.equal(settings.handlers.length, 0);
});

test('a shutdown without a stylesheet file does nothing', async () => {
    const {stylesheet, state} = await setup();
    state.exists = false;
    stylesheet.destroy(true);
    assert.equal(state.themeChanges, 0);
    assert.deepEqual(state.logs, []);
});

test('disabling during a stylesheet write leaves no file and nothing loaded', async () => {
    const {stylesheet, state, settings} = await setup({deferWrites: true});
    // A setting change starts a new write; the extension is disabled before it lands.
    settings.buttonColor = 'blue';
    settings.emit('changed::menu-button-fg-color');
    assert.equal(state.pendingWrites.length, 1);
    stylesheet.destroy();
    await tick();
    // The file must not be deleted before the write that would re-create it.
    assert.equal(state.pendingDeletes, 0);
    state.pendingWrites.shift()();
    await tick();
    assert.equal(state.loaded, false);
    assert.equal(state.pendingDeletes, 1);
    state.resolveDelete();
    await tick();
    assert.equal(state.exists, false);
    assert.equal(state.loaded, false);
});

// Writes may finish in any order; finish the newest first, the order that
// would let an older write overwrite a newer one or the delete.
async function finishNewestFirst(state) {
    for (let i = 0; i < 5; i++) {
        state.pendingWrites.pop()?.();
        await tick();
        const resolveDelete = state.resolveDelete;
        state.resolveDelete = null;
        resolveDelete?.();
        await tick();
    }
}

test('the last color change is the one the Shell shows', async () => {
    const {state, settings} = await setup({deferWrites: true});
    settings.buttonColor = 'blue';
    settings.emit('changed::menu-button-fg-color');
    settings.buttonColor = 'green';
    settings.emit('changed::menu-button-fg-color');
    await finishNewestFirst(state);
    assert.match(state.content, /green/);
    assert.match(state.loadedContent, /green/);
    assert.equal(state.loaded, true);
    assert.equal(state.doubleLoads, 0);
});

test('turning the last override off during a write leaves nothing loaded', async () => {
    const {state, settings} = await setup({deferWrites: true});
    settings.buttonColor = 'blue';
    settings.emit('changed::menu-button-fg-color');
    settings.buttonOverride = false;
    settings.emit('changed::menu-button-fg-color');
    await finishNewestFirst(state);
    assert.equal(state.loaded, false);
});

test('disabling during two stylesheet writes leaves no file and nothing loaded', async () => {
    const {stylesheet, state, settings} = await setup({deferWrites: true});
    settings.buttonColor = 'blue';
    settings.emit('changed::menu-button-fg-color');
    settings.buttonColor = 'green';
    settings.emit('changed::menu-button-fg-color');
    stylesheet.destroy();
    await finishNewestFirst(state);
    assert.equal(state.exists, false);
    assert.equal(state.loaded, false);
});

test('a change that leaves the rules as they are does not restyle the Shell', async () => {
    const {stylesheet, state, settings} = await setup({deferWrites: true});
    // For example a color whose override is off, or a notification for every key.
    settings.emit('changed::menu-button-fg-color');
    await tick();
    assert.equal(state.pendingWrites.length, 0);
    assert.equal(state.themeChanges, 0);
    assert.equal(state.loaded, true);
    stylesheet.destroy();
});

test('changing a color and back during a write ends with that color loaded', async () => {
    const {state, settings} = await setup({deferWrites: true});
    settings.buttonColor = 'blue';
    settings.emit('changed::menu-button-fg-color');
    settings.buttonColor = 'red';
    settings.emit('changed::menu-button-fg-color');
    await finishNewestFirst(state);
    assert.equal(state.loaded, true);
    assert.match(state.loadedContent, /red/);
    assert.equal(state.doubleLoads, 0);
    // Now loaded, the same rules need nothing more.
    state.themeChanges = 0;
    settings.emit('changed::menu-button-fg-color');
    assert.equal(state.pendingWrites.length, 0);
    assert.equal(state.themeChanges, 0);
});

test('a color that is not color syntax cannot add rules to the stylesheet', async () => {
    const {stylesheet, state} = await setup({buttonColor: 'red; } stage { color: red'});
    assert.equal(state.css, '.arcmenu-menu-button{ color: rgb(242,242,242); }');
    stylesheet.destroy();
});

test('a valid color is written unchanged', async () => {
    // Forms the preferences write: Gdk.RGBA.to_string() gives rgb()/rgba() and
    // an exponent for a tiny alpha.
    for (const color of ['rgba(48,48,49,0.98)', 'rgb(242,242,242)', 'rgba(1,2,3,1e-05)', '#3584e4', 'transparent']) {
        const {stylesheet, state} = await setup({buttonColor: color});
        assert.equal(state.css, `.arcmenu-menu-button{ color: ${color}; }`);
        stylesheet.destroy();
    }
});

test('the shutdown handler of the extension asks for the shutdown cleanup', () => {
    const calls = [];
    const global = new Signals();
    const settings = new Signals();
    settings.get_boolean = () => false;
    const idle = Object.assign(new Signals(), {lookup: () => null});
    const context = vm.createContext({
        console, global,
        Gio: {Resource: {load() {}}, resources_register() {}},
        Extension: class {getSettings() { return settings; }},
        Main: {panel: new Signals(), layoutManager: idle, extensionManager: idle},
        Constants: {},
        Utils: {
            ExtensionState: {ACTIVE: 1},
            filterUnchangedSettings() {}, clearSettingValues() {}, releaseIconTheme() {},
        },
        ArcMenuManager: class {},
        SearchProviderEmitter: class {},
        CustomStylesheet: class {
            destroy(...args) { calls.push(args); }
        },
        MenuController: class {}, GLib: {}, Config: {PACKAGE_VERSION: '50'},
    });
    const ArcMenu = vm.runInContext(`${source('extension')}\nArcMenu;`, context);
    const extension = new ArcMenu();
    extension.path = '';
    extension._enableButtons = () => {};
    extension.enable();
    global.emit('shutdown');
    assert.deepEqual(calls, [[true]]);
});

// Run with: node --test tests/keybinder_test.js
// Execute the real overlay-key logic with Shell dependencies mocked. ArcMenu
// writes its hotkey into org.gnome.mutter overlay-key; the user's own value
// must come back when ArcMenu stops, including at the end of the session, and
// a key the user never set must follow its default again.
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

class Variant {
    constructor(value) {
        this.value = value;
    }
    equal(other) {
        return other instanceof Variant && other.value === this.value;
    }
}

const ActionMode = {ALL: ~0, NORMAL: 2, OVERVIEW: 4, POPUP: 8, SYSTEM_MODAL: 16};

// org.gnome.mutter overlay-key as dconf keeps it: a value in the user's
// database, if any, over the default (schema or system database).
function setup({startingUp = false, userValue = null, defaultValue = 'Super'} = {}) {
    const state = {syncs: 0, blocks: 0, modes: []};
    const mutter = new Signals();
    mutter.user = userValue === null ? null : new Variant(userValue);
    mutter.default = new Variant(defaultValue);
    Object.defineProperty(mutter, 'value', {get: () => (mutter.user ?? mutter.default).value});
    mutter.get_value = () => mutter.user ?? mutter.default;
    mutter.get_string = () => mutter.value;
    mutter.get_user_value = () => mutter.user;
    mutter.get_default_value = () => mutter.default;
    mutter.set_value = (key, value) => {
        mutter.user = value;
        mutter.emit(`changed::${key}`);
    };
    mutter.set_string = (key, value) => mutter.set_value(key, new Variant(value));
    mutter.reset = key => {
        mutter.user = null;
        mutter.emit(`changed::${key}`);
    };
    // Another program changes the key, or dconf notifies the whole path.
    mutter.external = value => {
        if (value !== undefined)
            mutter.user = new Variant(value);
        mutter.emit('changed::overlay-key');
    };
    const display = new Signals();
    const global = Object.assign(new Signals(), {display});
    const layoutManager = Object.assign(new Signals(), {_startingUp: startingUp});
    const Settings = function () {
        return mutter;
    };
    Settings.sync = () => state.syncs++;
    const context = vm.createContext({
        console, global,
        Gio: {Settings},
        GObject: {
            // The Shell's own overlay-key handler, connected before ArcMenu's.
            signal_handler_find: () => 'shell-handler',
            signal_handler_block: () => state.blocks++,
            signal_handler_unblock: () => state.blocks--,
        },
        Meta: {}, Shell: {ActionMode},
        Config: {PACKAGE_VERSION: '50'},
        EventEmitter: class {},
        Main: {wm: {allowKeybinding: (name, modes) => state.modes.push(modes)}, layoutManager},
        Constants: {}, connectSettings() {}, Debouncer: class {},
    });
    const source = readFileSync(new URL('../src/keybinder.js', import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '');
    const OverlayKeybinder = vm.runInContext(`${source}\nOverlayKeybinder;`, context);
    return {OverlayKeybinder, mutter, display, global, layoutManager, state};
}

test('the user overlay key is back in dconf when the session ends', () => {
    const s = setup({userValue: 'Super_R'});
    const keybinder = new s.OverlayKeybinder();
    keybinder.enable('Super_L', () => {});
    assert.equal(s.mutter.value, 'Super_L');
    s.global.emit('shutdown');
    assert.equal(s.mutter.value, 'Super_R');
    // The Shell exits right after; the write must not wait for the main loop.
    assert.equal(s.state.syncs, 1);
});

test('disabling restores the overlay key and drops the shutdown handler', () => {
    const s = setup({userValue: 'Super_R'});
    const keybinder = new s.OverlayKeybinder();
    keybinder.enable('Super_L', () => {});
    keybinder.disable();
    assert.equal(s.mutter.value, 'Super_R');
    assert.equal(s.global.handlers.length, 0);
    assert.equal(s.state.blocks, 0);
});

for (const end of ['disable', 'shutdown']) {
    test(`a key the user never set follows its default after ${end}`, () => {
        const s = setup({defaultValue: 'Super_L'});
        const keybinder = new s.OverlayKeybinder();
        keybinder.enable('Super', () => {});
        if (end === 'disable')
            keybinder.disable();
        else
            s.global.emit('shutdown');
        assert.equal(s.mutter.user, null);
        // An administrator changes the default for everyone.
        s.mutter.default = new Variant('Super_R');
        assert.equal(s.mutter.value, 'Super_R');
    });
}

test('a user value equal to the default, left by older versions, is reset', () => {
    const s = setup({userValue: 'Super_L', defaultValue: 'Super_L'});
    const keybinder = new s.OverlayKeybinder();
    keybinder.enable('Super', () => {});
    keybinder.disable();
    assert.equal(s.mutter.user, null);
    assert.equal(s.mutter.value, 'Super_L');
});

test('a notification that changed nothing keeps the user value', () => {
    const s = setup({userValue: 'Super_R'});
    const keybinder = new s.OverlayKeybinder();
    keybinder.enable('Super_L', () => {});
    // dconf notifies every key under the path, overlay-key still ArcMenu's.
    s.mutter.external();
    keybinder.disable();
    assert.equal(s.mutter.value, 'Super_R');
});

test('a value set by the user while the hotkey is active is kept', () => {
    const s = setup({userValue: 'Super_R'});
    const keybinder = new s.OverlayKeybinder();
    keybinder.enable('Super_L', () => {});
    s.mutter.external('Alt_L');
    keybinder.disable();
    assert.equal(s.mutter.value, 'Alt_L');
});

test('Super does not reach system-modal dialogs or the lock screen', () => {
    const s = setup();
    const keybinder = new s.OverlayKeybinder();
    keybinder.enable('Super_L', () => {});
    s.display.emit('overlay-key');
    keybinder.disable();
    const allowed = ActionMode.NORMAL | ActionMode.OVERVIEW | ActionMode.POPUP;
    assert.ok(s.state.modes.length > 0);
    for (const modes of s.state.modes) {
        assert.equal(modes & ActionMode.SYSTEM_MODAL, 0);
        assert.equal(modes & ~allowed, 0);
    }
});

test('re-enabling during startup overrides the Super key only once', () => {
    const s = setup({startingUp: true});
    const keybinder = new s.OverlayKeybinder();
    let toggles = 0;
    keybinder.enable('Super_L', () => toggles++);
    keybinder.disable();
    keybinder.enable('Super_L', () => toggles++);
    s.layoutManager.emit('startup-complete');
    assert.equal(s.state.blocks, 1);
    s.display.emit('overlay-key');
    assert.equal(toggles, 1);
    keybinder.disable();
    // The Shell's own Super handler works again.
    assert.equal(s.state.blocks, 0);
    assert.equal(s.display.handlers.length, 0);
    assert.equal(s.mutter.value, 'Super');
});

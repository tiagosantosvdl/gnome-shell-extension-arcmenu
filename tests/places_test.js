// Run with: node --test tests/places_test.js
// Execute the real place launching with Shell dependencies mocked. Mounting a
// place adds a mount, and the menu then rebuilds its places and destroys the
// one being opened: the place must still open once the mount is done.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const IOErrorEnum = {NOT_MOUNTED: 16, FAILED_HANDLED: 30};

class IOError extends Error {
    constructor(code) {
        super(`error ${code}`);
        this.code = code;
    }
    matches(domain, code) {
        return domain === IOErrorEnum && code === this.code;
    }
}

class EventEmitter {
    emit() {}
}

// A call whose answer the test gives later.
function deferred() {
    let resolve, reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return {promise, resolve, reject};
}

function load() {
    const state = {launches: [], launchAnswers: [], errors: [], mountOps: 0};
    const context = vm.createContext({
        console,
        Gio: {
            _promisify() {},
            File: {prototype: {}},
            Volume: {prototype: {}},
            IOErrorEnum,
            ThemedIcon: class {
                constructor({name}) {
                    this.name = name;
                }
            },
            DBusProxy: {makeProxyWrapper: () => class {}},
            AppInfo: {
                launch_default_for_uri_async(uri) {
                    state.launches.push(uri);
                    return state.launchAnswers.shift()?.() ?? Promise.resolve();
                },
            },
        },
        GLib: {get_home_dir: () => '/home/u', UserDirectory: {}},
        EventEmitter,
        Main: {notifyError: (title, message) => state.errors.push(`${title}: ${message}`)},
        ShellMountOperation: {
            ShellMountOperation: class {
                constructor(source) {
                    state.mountOps++;
                    this.source = source;
                    this.mountOp = {};
                }
                close() {}
            },
        },
        global: {create_app_launch_context: () => ({})},
        _: text => text,
    });
    const source = readFileSync(new URL('../src/placeDisplay.js', import.meta.url), 'utf8')
        .replace(/^import [^;]*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '');
    // GJS gives strings a format method.
    vm.runInContext("String.prototype.format = function (...args) { return this.replace(/%s/g, () => args.shift()); };", context);
    const classes = vm.runInContext(`${source}\n({PlaceInfo, PlaceVolumeInfo});`, context);
    return {...classes, state};
}

const tick = async () => {
    for (let i = 0; i < 5; i++)
        await new Promise(resolve => setImmediate(resolve));
};

function makeFile(uri) {
    return {
        mount: deferred(),
        get_uri: () => uri,
        get_path: () => null,
        get_basename: () => uri.split('/').pop(),
        is_native: () => false,
        mount_enclosing_volume() {
            return this.mount.promise;
        },
    };
}

test('a network place opens after its mount even when the places were rebuilt meanwhile', async () => {
    const {PlaceInfo, state} = load();
    const file = makeFile('smb://server/share');
    const place = new PlaceInfo('network', file, 'Share', 'folder-remote-symbolic');
    state.launchAnswers.push(() => Promise.reject(new IOError(IOErrorEnum.NOT_MOUNTED)));

    place.launch(0);
    await tick();
    // The new mount rebuilds the places, which destroys this one.
    place.destroy();
    file.mount.resolve();
    await tick();

    assert.deepEqual(state.launches, ['smb://server/share', 'smb://server/share']);
    assert.deepEqual(state.errors, []);
});

test('a failed mount names the place even when the places were rebuilt meanwhile', async () => {
    const {PlaceInfo, state} = load();
    const file = makeFile('smb://server/share');
    const place = new PlaceInfo('network', file, 'Share', 'folder-remote-symbolic');
    state.launchAnswers.push(() => Promise.reject(new IOError(IOErrorEnum.NOT_MOUNTED)));

    place.launch(0);
    await tick();
    place.destroy();
    file.mount.reject(new IOError(99));
    await tick();

    assert.deepEqual(state.errors, ['Failed to mount volume for “Share”: error 99']);
});

test('a volume mounted from the menu opens even when the places were rebuilt meanwhile', async () => {
    const {PlaceVolumeInfo, state} = load();
    const root = makeFile('file:///media/u/USB');
    const mount = deferred();
    const volume = {
        get_activation_root: () => null,
        get_name: () => 'USB',
        get_symbolic_icon: () => ({name: 'drive-removable-media-symbolic'}),
        mount: () => mount.promise,
        get_mount: () => ({get_root: () => root}),
    };
    const place = new PlaceVolumeInfo('devices', volume);

    place.launch(0);
    await tick();
    place.destroy();
    mount.resolve();
    await tick();

    assert.deepEqual(state.launches, ['file:///media/u/USB']);
    assert.deepEqual(state.errors, []);
});

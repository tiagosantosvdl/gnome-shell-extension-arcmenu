// Run with: node --test tests/bookmarks_test.js
// Execute the real places manager with Shell dependencies mocked. The file
// manager creates the bookmarks file with the first bookmark and can remove it
// again: the menu follows both without a restart, and a missing file is no
// error. A bookmark whose name is not valid UTF-8 does not hide the others.
import assert from './assert.js';
import {test} from 'node:test';

import {load, moduleSource} from './shell_mocks.js';

const IOErrorEnum = {CANCELLED: 19, NOT_FOUND: 1, PERMISSION_DENIED: 14};
const BOOKMARKS = '/home/u/.config/gtk-3.0/bookmarks';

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
    signals = [];
    emit(name) {
        this.signals.push(name);
    }
}

function setup(files = {}) {
    const state = {files, monitors: [], timeouts: new Map(), logged: []};
    let nextId = 1;

    // As in GJS, a name or path that is not valid UTF-8 throws; so does
    // decodeURIComponent(). Its parse name is the URI.
    const makeFile = uri => {
        const encoded = uri.replace(/^file:\/\//, '');
        return {
            get_uri: () => uri,
            get_path: () => decodeURIComponent(encoded),
            get_basename: () => decodeURIComponent(encoded.split('/').pop()),
            get_parse_name: () => uri,
            is_native: () => true,
            equal: other => other.get_uri() === uri,
            monitor_file() {
                const monitor = {
                    path: encoded, cancelled: false,
                    connect(signal, callback) {
                        this.callback = callback;
                    },
                    cancel() {
                        this.cancelled = true;
                    },
                };
                state.monitors.push(monitor);
                return monitor;
            },
            // The display name of a file is always text. The promisified call
            // takes a callback too.
            query_info_async(attributes, flags, priority, cancellable, callback) {
                if (!callback)
                    return Promise.resolve(this.query_info_finish());
                queueMicrotask(() => callback(this, null));
                return undefined;
            },
            query_info_finish: () => ({
                get_symbolic_icon: () => null,
                get_display_name: () => encoded.split('/').pop().replace(/%E9/g, '\ufffd'),
            }),
            async load_contents_async(cancellable) {
                await null;
                if (cancellable.is_cancelled())
                    throw new IOError(IOErrorEnum.CANCELLED);
                const content = state.files[encoded];
                if (typeof content === 'number')
                    throw new IOError(content);
                if (content === undefined)
                    throw new IOError(IOErrorEnum.NOT_FOUND);
                return [new TextEncoder().encode(content)];
            },
        };
    };
    const connectable = extra => ({connectObject() {}, disconnectObject() {}, ...extra});
    const {PlacesManager} = load('placeDisplay.js', '{PlacesManager}', {
        console: {log: message => state.logged.push(message)},
        TextDecoder,
        EventEmitter,
        _: text => text,
        GLib: {
            PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
            FileTest: {EXISTS: 1}, UserDirectory: {},
            get_home_dir: () => '/home/u',
            get_user_config_dir: () => '/home/u/.config',
            get_user_special_dir: () => null,
            build_filenamev: parts => parts.join('/'),
            path_get_basename: path => path.split('/').pop(),
            file_test: path => state.files[path] !== undefined,
            timeout_add(priority, interval, callback) {
                state.timeouts.set(nextId, callback);
                return nextId++;
            },
            source_remove(id) {
                assert.ok(state.timeouts.delete(id), `source ${id} is not pending`);
            },
        },
        Gio: {
            _promisify() {},
            IOErrorEnum,
            FileMonitorFlags: {NONE: 0}, FileQueryInfoFlags: {NONE: 0},
            ThemedIcon: class {},
            AppInfo: {}, Volume: {prototype: {}},
            DBusProxy: {makeProxyWrapper: () => class {}},
            File: {
                prototype: {},
                new_for_path: path => makeFile(`file://${path}`),
                new_for_uri: makeFile,
            },
            Cancellable: class {
                cancelled = false;
                cancel() {
                    this.cancelled = true;
                }
                is_cancelled() {
                    return this.cancelled;
                }
                connect() {
                    return 1;
                }
                disconnect() {}
            },
            Settings: class {
                constructor() {
                    Object.assign(this, connectable({get_boolean: () => false}));
                }
            },
            VolumeMonitor: {get: () => connectable({
                get_connected_drives: () => [], get_volumes: () => [], get_mounts: () => [],
            })},
        },
    }, {prefix: moduleSource('fileNames.js')});
    const manager = new PlacesManager();
    return {manager, state};
}

const settle = async () => {
    for (let i = 0; i < 5; i++)
        await new Promise(resolve => setImmediate(resolve));
};

const names = manager => Array.from(manager._places.bookmarks, place => place.name);

// The file manager changed the file: the monitor reports it.
async function change(state, content) {
    if (content === null)
        delete state.files[BOOKMARKS];
    else
        state.files[BOOKMARKS] = content;
    for (const monitor of state.monitors.filter(m => m.path === BOOKMARKS && !m.cancelled))
        monitor.callback();
    for (const [id, callback] of [...state.timeouts]) {
        state.timeouts.delete(id);
        callback();
    }
    await settle();
}

test('the first bookmark appears without a restart when there was no bookmarks file', async () => {
    const {manager, state} = setup();
    await settle();
    assert.deepEqual(names(manager), []);
    assert.deepEqual(state.logged, []);

    await change(state, 'file:///srv/projects Projects\n');
    assert.deepEqual(names(manager), ['Projects']);
});

test('removing the bookmarks file removes the bookmarks without a message', async () => {
    const {manager, state} = setup({[BOOKMARKS]: 'file:///srv/projects Projects\n'});
    await settle();
    assert.deepEqual(names(manager), ['Projects']);

    await change(state, null);
    assert.deepEqual(names(manager), []);
    assert.deepEqual(state.logged, []);
});

test('a bookmarks file that cannot be read keeps the bookmarks and says why', async () => {
    const {manager, state} = setup({[BOOKMARKS]: 'file:///srv/projects Projects\n'});
    await settle();
    await change(state, IOErrorEnum.PERMISSION_DENIED);
    assert.deepEqual(names(manager), ['Projects']);
    assert.equal(state.logged.length, 1);
});

test('the older bookmarks file is used when it is the only one', async () => {
    const {manager} = setup({'/home/u/.gtk-bookmarks': 'file:///srv/old Old\n'});
    await settle();
    assert.deepEqual(names(manager), ['Old']);
});

test('a bookmark whose name is not valid UTF-8 does not hide the others', async () => {
    const {manager} = setup({[BOOKMARKS]:
        'file:///srv/projects Projects\nfile:///srv/caf%E9 Cafe\nfile:///srv/th%E9\n'});
    await settle();
    assert.deepEqual(names(manager), ['Projects', 'Cafe', 'th\ufffd']);
});

test('disabling the extension stops watching the file and drops a waiting reload', async () => {
    const {manager, state} = setup();
    await settle();
    for (const monitor of state.monitors)
        monitor.callback();
    assert.equal(state.timeouts.size, 1);
    manager.destroy();
    assert.equal(state.timeouts.size, 0);
    assert.ok(state.monitors.every(monitor => monitor.cancelled));
});

// Run with: node --test tests/recent_files_manager_test.js
// The history of recent files (recently-used.xbel), which every application
// changes. The home folder can be on a slow disk or a network, so the Shell
// never waits for it.
// - The list has the most recent file first, is read again only after a change,
//   and typing during a slow read starts no pile of reads.
// - Removing a file keeps what other applications add meanwhile, and a list
//   asked for afterwards no longer has the file.
// The last test runs tests/gjs/recent_files.js with the real GIO and is skipped
// where gjs is missing.
import assert from './assert.js';
import {spawnSync} from 'node:child_process';
import {cpSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {load} from './shell_mocks.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const IOErrorEnum = {NOT_FOUND: 1, WRONG_ETAG: 23, FAILED: 0};

class IOError extends Error {
    constructor(code) {
        super(`error ${code}`);
        this.code = code;
    }
    matches(domain, code) {
        return domain === IOErrorEnum && code === this.code;
    }
}

const settle = async () => {
    for (let i = 0; i < 5; i++)
        await new Promise(resolve => setImmediate(resolve));
};

// The file holds {uri: time} as JSON. `disk.hold` makes calls wait until
// `disk.release()`. There are no calls that block.
function setup(entries) {
    const disk = {
        entries, version: 1, calls: [], waiting: [], hold: false, beforeWrite: null, writeErrors: [], logged: [],
        release() {
            this.hold = false;
            for (const resolve of this.waiting.splice(0))
                resolve();
        },
        change(change) {
            change(this.entries);
            this.version++;
        },
    };
    const answer = async name => {
        disk.calls.push(name);
        if (disk.hold)
            await new Promise(resolve => disk.waiting.push(resolve));
    };
    const file = {
        async query_info_async() {
            await answer('query');
            if (!disk.entries)
                throw new IOError(IOErrorEnum.NOT_FOUND);
            return {
                get_attribute_uint64: () => disk.version, get_attribute_uint32: () => 0,
                get_size: () => JSON.stringify(disk.entries).length,
            };
        },
        async load_contents_async() {
            await answer('load');
            if (!disk.entries)
                throw new IOError(IOErrorEnum.NOT_FOUND);
            return [JSON.stringify(disk.entries), `etag ${disk.version}`];
        },
        async replace_contents_bytes_async(bytes, etag, _backup, _flags, cancellable) {
            await answer('write');
            assert.equal(cancellable, null, 'a cancelled write would leave an incomplete file');
            disk.beforeWrite?.();
            if (disk.writeErrors.length)
                throw new IOError(disk.writeErrors.shift());
            if (etag !== `etag ${disk.version}`)
                throw new IOError(IOErrorEnum.WRONG_ETAG);
            disk.entries = JSON.parse(bytes.data);
            disk.version++;
        },
    };
    const {RecentFilesManager} = load('recentFilesManager.js', '{RecentFilesManager}', {
        console: {log: message => disk.logged.push(message)},
        GLib: {
            PRIORITY_DEFAULT: 0,
            build_filenamev: parts => parts.join('/'),
            get_user_data_dir: () => '/home/u/.local/share',
            Bytes: class {
                constructor(data) {
                    this.data = data;
                }
            },
            BookmarkFile: class {
                entries = {};
                load_from_data(data) {
                    this.entries = JSON.parse(data);
                }
                get_uris() {
                    return Object.keys(this.entries);
                }
                get_modified(uri) {
                    return this.entries[uri];
                }
                get_mime_type(uri) {
                    if (!(uri in this.entries))
                        throw new Error('not in the history');
                    return 'text/plain';
                }
                remove_item(uri) {
                    if (!(uri in this.entries))
                        throw new Error('not in the history');
                    delete this.entries[uri];
                }
                to_data() {
                    return JSON.stringify(this.entries);
                }
            },
        },
        Gio: {
            _promisify() {},
            IOErrorEnum, FileQueryInfoFlags: {NONE: 0}, FileCreateFlags: {NONE: 0},
            File: {prototype: {}, new_for_path: () => file},
            Cancellable: class {
                cancelled = false;
                cancel() {
                    this.cancelled = true;
                }
                is_cancelled() {
                    return this.cancelled;
                }
            },
        },
    });
    return {manager: new RecentFilesManager(), disk};
}

const plain = value => JSON.parse(JSON.stringify(value));

test('the list has the most recent file first and is read again only after a change', async () => {
    const {manager, disk} = setup({'file:///old': 1, 'file:///new': 3, 'file:///middle': 2});
    assert.deepEqual(plain(await manager.getRecentFiles()), ['file:///new', 'file:///middle', 'file:///old']);
    assert.equal(manager.getMimeType('file:///old'), 'text/plain');
    // The caller may change the list it got.
    (await manager.getRecentFiles()).splice(0);
    assert.equal((await manager.getRecentFiles()).length, 3);
    assert.deepEqual(disk.calls.filter(call => call === 'load').length, 1);

    disk.change(entries => {
        entries['file:///newest'] = 4;
    });
    assert.equal((await manager.getRecentFiles())[0], 'file:///newest');
    assert.equal(disk.calls.filter(call => call === 'load').length, 2);
});

test('typing during a slow read starts one more read at most, and every search gets its answer', async () => {
    const {manager, disk} = setup({'file:///a': 1});
    disk.hold = true;
    const lists = [];
    for (let i = 0; i < 10; i++) {
        lists.push(manager.getRecentFiles());
        await settle();
    }
    assert.deepEqual(disk.calls, ['query']);
    disk.release();
    assert.deepEqual(plain(await Promise.all(lists)), lists.map(() => ['file:///a']));
    assert.equal(disk.calls.filter(call => call === 'query').length, 2);
});

test('a request that was cancelled gets no list, and a later one does', async () => {
    const {manager, disk} = setup({'file:///a': 1});
    disk.hold = true;
    const cancelled = manager.getRecentFiles();
    await settle();
    manager.cancelCurrentQueries();
    const later = manager.getRecentFiles();
    disk.release();
    assert.equal(await cancelled, null);
    assert.deepEqual(plain(await later), ['file:///a']);
});

test('a menu that is destroyed during a slow read gets no list and no error', async () => {
    const {manager, disk} = setup({'file:///a': 1});
    disk.hold = true;
    const list = manager.getRecentFiles();
    await settle();
    manager.destroy();
    disk.release();
    assert.equal(await list, null);
    assert.deepEqual(disk.logged, []);
});

test('a cleared history gives an empty list, and a new one is read', async () => {
    const {manager, disk} = setup({'file:///a': 1});
    await manager.getRecentFiles();
    const {entries} = disk;
    disk.entries = null;
    assert.deepEqual(plain(await manager.getRecentFiles()), []);
    assert.equal(manager.getMimeType('file:///a'), null);
    disk.entries = entries;
    assert.deepEqual(plain(await manager.getRecentFiles()), ['file:///a']);
    assert.deepEqual(disk.logged, []);
});

test('a list asked for after a removal no longer has the removed file', async () => {
    const {manager, disk} = setup({'file:///a': 1, 'file:///b': 2, 'file:///c': 3});
    await manager.getRecentFiles();
    disk.hold = true;
    const removals = [manager.removeItem('file:///b'), manager.removeItem('file:///c')];
    const list = manager.getRecentFiles();
    await settle();
    disk.release();
    assert.deepEqual(plain(await list), ['file:///a']);
    await Promise.all(removals);
    assert.deepEqual(disk.entries, {'file:///a': 1});
});

test('a removal keeps what another application adds while it is saved', async () => {
    const {manager, disk} = setup({'file:///a': 1, 'file:///b': 2});
    let additions = 2;
    disk.beforeWrite = () => {
        if (additions > 0)
            disk.change(entries => {
                entries[`file:///added-${additions--}`] = 9;
            });
    };
    await manager.removeItem('file:///a');
    assert.deepEqual(Object.keys(disk.entries).sort(), ['file:///added-1', 'file:///added-2', 'file:///b']);
    assert.deepEqual(disk.logged, []);
});

test('a removal that cannot be saved is logged, leaves the file as it was, and the next one works', async () => {
    const {manager, disk} = setup({'file:///a': 1, 'file:///b': 2});
    disk.writeErrors = [IOErrorEnum.FAILED];
    await manager.removeItem('file:///a');
    assert.deepEqual(disk.entries, {'file:///a': 1, 'file:///b': 2});
    assert.equal(disk.logged.length, 1);
    await manager.removeItem('file:///a');
    assert.deepEqual(disk.entries, {'file:///b': 2});

    // A file that changes all the time does not keep the removal going.
    disk.writeErrors = Array(20).fill(IOErrorEnum.WRONG_ETAG);
    await manager.removeItem('file:///b');
    assert.equal(disk.logged.length, 2);
    assert.ok(disk.writeErrors.length >= 10);
});

const hasGjs = spawnSync('gjs', ['--version']).status === 0;

test('the real history file', {skip: hasGjs ? false : 'gjs is needed'}, () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcmenu-recent-files-'));
    try {
        for (const name of ['recentFilesManager.js', 'fileNames.js'])
            cpSync(join(root, 'src', name), join(dir, name));
        cpSync(join(root, 'tests/gjs/recent_files.js'), join(dir, 'run.js'));
        writeFileSync(join(dir, 'arcmenuManager.js'),
            'export const ArcMenuManager = {settings: {get_boolean: () => false}};\n');
        const {stdout, stderr, status} = spawnSync('gjs', ['-m', join(dir, 'run.js')], {
            encoding: 'utf8', timeout: 30000, env: {...process.env, XDG_DATA_HOME: dir, LC_ALL: 'C.UTF-8'},
        });
        assert.equal(status, 0, `${stdout}\n${stderr}`);
        assert.equal(stdout.trim().split('\n').at(-1), 'completed', stderr);
    } finally {
        rmSync(dir, {recursive: true, force: true});
    }
});

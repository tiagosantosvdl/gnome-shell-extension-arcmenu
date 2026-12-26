// Run with: node --test tests/recent_files_test.js
// Execute the real recent-files search provider with Shell dependencies mocked.
// A search looks up only the recent files whose names match, lists them most
// recent first, and a search overtaken by newer text leaves the newer results
// able to open their files. File names that are not valid UTF-8 are found and
// shown too.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

import {makeFile} from './shell_mocks.js';

class Cancellable {
    cancelled = false;
    cancel() {
        this.cancelled = true;
    }
    is_cancelled() {
        return this.cancelled;
    }
}

// A manager whose lookups the test answers one by one.
function makeManager(uris) {
    const manager = {lookups: [], cancelled: 0};
    manager.getRecentFiles = async () => [...uris];
    manager.getMimeType = () => 'text/plain';
    manager.queryInfoAsync = uri => new Promise(resolve => manager.lookups.push({uri, resolve}));
    manager.cancelCurrentQueries = () => {
        // A cancelled lookup answers with an error, as Gio does.
        for (const lookup of manager.lookups.splice(0))
            lookup.resolve({error: 'cancelled'});
        manager.cancelled++;
    };
    return manager;
}

function load() {
    const launched = [];
    const context = vm.createContext({
        console: {warn() {}, log() {}},
        Gio: {
            File: {new_for_uri: makeFile},
            AppInfo: {
                launch_default_for_uri_async(uri) {
                    launched.push(uri);
                },
            },
            content_type_get_symbolic_icon: () => null,
        },
        GLib: {path_get_basename: path => path.split('/').pop()},
        St: {Icon: class {}},
        Main: {notifyError() {}},
        global: {create_app_launch_context: () => ({})},
        _: text => text,
    });
    const source = ['fileNames.js', 'searchProviders/recentFiles.js']
        .map(file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
            .replace(/^import [^;]*;\n/gm, '')
            .replace(/^export (?:default )?/gm, ''))
        .join('\n');
    const {RecentFilesSearchProvider} = vm.runInContext(`${source}\n({RecentFilesSearchProvider});`, context);
    return {RecentFilesSearchProvider, launched};
}

const tick = () => new Promise(resolve => setImmediate(resolve));
// Copy a result out of the vm's realm, whose Array is another class.
const plain = value => JSON.parse(JSON.stringify(value));

test('only the recent files whose names contain the text are looked up', async () => {
    const {RecentFilesSearchProvider} = load();
    const manager = makeManager([
        'file:///home/u/report.odt',
        'smb://server/share/budget.ods',
        'file:///home/u/Quarterly%20Report.txt',
    ]);
    const provider = new RecentFilesSearchProvider(manager);
    const search = provider.getInitialResultSet(['report'], new Cancellable());
    await tick();
    assert.deepEqual(manager.lookups.map(l => l.uri),
        ['file:///home/u/report.odt', 'file:///home/u/Quarterly%20Report.txt']);
    for (const lookup of manager.lookups)
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    assert.deepEqual(plain(await search), ['file:///home/u/report.odt', 'file:///home/u/Quarterly%20Report.txt']);
});

test('results keep the recent-files order whatever order the lookups finish in', async () => {
    const {RecentFilesSearchProvider} = load();
    const manager = makeManager(['file:///newest.txt', 'file:///older.txt', 'file:///oldest.txt']);
    const provider = new RecentFilesSearchProvider(manager);
    const search = provider.getInitialResultSet(['.txt'], new Cancellable());
    await tick();
    const [newest, older, oldest] = manager.lookups;
    oldest.resolve({recentFile: makeFile(oldest.uri)});
    await tick();
    older.resolve({error: 'hidden'});
    await tick();
    newest.resolve({recentFile: makeFile(newest.uri)});
    assert.deepEqual(plain(await search), ['file:///newest.txt', 'file:///oldest.txt']);
});

test('a search overtaken by newer text leaves the newer results able to open their files', async () => {
    const {RecentFilesSearchProvider, launched} = load();
    const manager = makeManager(['file:///report.odt', 'file:///reply.txt']);
    const provider = new RecentFilesSearchProvider(manager);

    const older = new Cancellable();
    const olderSearch = provider.getInitialResultSet(['rep'], older);
    await tick();
    // New text cancels the older search, as the search results do.
    older.cancel();
    const newerSearch = provider.getInitialResultSet(['report'], new Cancellable());
    await tick();
    for (const lookup of manager.lookups)
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    assert.deepEqual(plain(await newerSearch), ['file:///report.odt']);
    // The older search finishes last; its lookups were cancelled.
    assert.deepEqual(plain(await olderSearch), []);

    const metas = await provider.getResultMetas(['file:///report.odt']);
    assert.deepEqual(metas.map(meta => meta.name), ['report.odt']);
    provider.activateResult('file:///report.odt', ['report']);
    assert.deepEqual(launched, ['file:///report.odt']);
});

test('a result of an earlier search is not opened once a later search has dropped it', async () => {
    const {RecentFilesSearchProvider, launched} = load();
    const manager = makeManager(['file:///report.odt', 'file:///reply.txt']);
    const provider = new RecentFilesSearchProvider(manager);

    let search = provider.getInitialResultSet(['rep'], new Cancellable());
    await tick();
    for (const lookup of manager.lookups.splice(0))
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    assert.deepEqual(plain(await search), ['file:///report.odt', 'file:///reply.txt']);

    search = provider.getInitialResultSet(['report'], new Cancellable());
    await tick();
    for (const lookup of manager.lookups.splice(0))
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    assert.deepEqual(plain(await search), ['file:///report.odt']);

    assert.equal((await provider.getResultMetas(['file:///reply.txt'])).length, 0);
    provider.activateResult('file:///reply.txt', ['report']);
    assert.deepEqual(launched, []);
});

test('a search whose list of recent files arrives after newer text was typed looks nothing up', async () => {
    const {RecentFilesSearchProvider} = load();
    const manager = makeManager(['file:///report.odt', 'file:///reply.txt']);
    // As the manager does for a request that was cancelled.
    const lists = [];
    manager.getRecentFiles = () => new Promise(resolve => lists.push(resolve));
    const provider = new RecentFilesSearchProvider(manager);

    const older = provider.getInitialResultSet(['rep'], new Cancellable());
    const newer = provider.getInitialResultSet(['report'], new Cancellable());
    lists[0](null);
    assert.deepEqual(plain(await older), []);
    assert.equal(manager.lookups.length, 0);

    lists[1](['file:///report.odt', 'file:///reply.txt']);
    await tick();
    assert.deepEqual(manager.lookups.map(l => l.uri), ['file:///report.odt']);
    manager.lookups[0].resolve({recentFile: makeFile('file:///report.odt')});
    assert.deepEqual(plain(await newer), ['file:///report.odt']);
});

test('a recent file whose name is not valid UTF-8 does not keep the others from being found', async () => {
    const {RecentFilesSearchProvider} = load();
    const manager = makeManager(['file:///home/u/caf%E9.txt', 'file:///home/u/report.odt']);
    const provider = new RecentFilesSearchProvider(manager);
    const search = provider.getInitialResultSet(['report'], new Cancellable());
    await tick();
    for (const lookup of manager.lookups)
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    assert.deepEqual(plain(await search), ['file:///home/u/report.odt']);
});

test('a recent file whose name is not valid UTF-8 is found by the readable part, listed and opened', async () => {
    const {RecentFilesSearchProvider, launched} = load();
    const uri = 'file:///home/u/caf%E9.txt';
    const manager = makeManager([uri]);
    const provider = new RecentFilesSearchProvider(manager);
    const search = provider.getInitialResultSet(['caf'], new Cancellable());
    await tick();
    for (const lookup of manager.lookups)
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    assert.deepEqual(plain(await search), [uri]);

    const metas = await provider.getResultMetas([uri]);
    assert.equal(metas.length, 1);
    assert.match(metas[0].name, /^caf.*\.txt$/);
    assert.equal(metas[0].description, '/home/u');
    provider.activateResult(uri, ['caf']);
    assert.deepEqual(launched, [uri]);
});

test('a recent file in a folder whose name is not valid UTF-8 is listed with that folder', async () => {
    const {RecentFilesSearchProvider} = load();
    const uri = 'file:///home/u/%E9t%E9/report.odt';
    const manager = makeManager([uri]);
    const provider = new RecentFilesSearchProvider(manager);
    const search = provider.getInitialResultSet(['report'], new Cancellable());
    await tick();
    for (const lookup of manager.lookups)
        lookup.resolve({recentFile: makeFile(lookup.uri)});
    await search;
    const metas = await provider.getResultMetas([uri]);
    assert.deepEqual(metas.map(meta => meta.name), ['report.odt']);
    assert.ok(metas[0].description.endsWith('/%E9t%E9'), metas[0].description);
});

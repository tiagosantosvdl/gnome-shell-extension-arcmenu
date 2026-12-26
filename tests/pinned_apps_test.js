// Run with: node --test tests/pinned_apps_test.js
// The pinned-apps grid leaves out apps that are not installed. Rearranging the
// grid must save the new order without losing the entries the grid does not show.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

function loadUtils() {
    const source = readFileSync(new URL('../src/utils.js', import.meta.url), 'utf8')
        .replace(/^import [^;]*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '');
    const context = vm.createContext({Config: {PACKAGE_VERSION: '50.1'}});
    return vm.runInContext(`${source}\n({mergePinnedApps});`, context);
}

const utils = loadUtils();
// Copy the result out of the vm's realm, whose Array is another class.
const mergePinnedApps = (saved, shown) => JSON.parse(JSON.stringify(utils.mergePinnedApps(saved, shown)));
const entry = id => ({id, name: '', icon: ''});
const ids = list => list.map(e => e.id);

test('a reordered grid keeps the entries of apps that are not installed', () => {
    // firefox and Terminal are pinned but not installed, so not shown.
    const saved = [entry('firefox'), entry('files'), entry('terminal'), entry('settings')];
    const shown = [entry('settings'), entry('files')];
    assert.deepEqual(ids(mergePinnedApps(saved, shown)), ['firefox', 'settings', 'terminal', 'files']);
});

test('the shown entries are saved as the grid has them', () => {
    const saved = [entry('a'), entry('b')];
    const shown = [{id: 'b', name: 'Renamed', icon: 'x'}, entry('a')];
    assert.deepEqual(mergePinnedApps(saved, shown), [{id: 'b', name: 'Renamed', icon: 'x'}, entry('a')]);
});

test('an entry the saved list does not have yet is added at the end', () => {
    assert.deepEqual(ids(mergePinnedApps([entry('a'), entry('hidden')], [entry('a'), entry('new')])),
        ['a', 'hidden', 'new']);
});

test('an entry pinned twice is saved once', () => {
    assert.deepEqual(ids(mergePinnedApps([entry('a'), entry('a'), entry('b')], [entry('b'), entry('a')])),
        ['b', 'a']);
});

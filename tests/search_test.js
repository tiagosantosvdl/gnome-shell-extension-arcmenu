// Run with: node --test tests/search_test.js
// Execute the real search result logic with Shell dependencies mocked.
// Providers answer in any order and may answer late: Enter must open the top
// result for the text in the entry, and a late answer must not replace the
// results of newer text or reach a destroyed menu.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

class Cancellable {
    cancelled = false;
    cancel() {
        this.cancelled = true;
    }
    is_cancelled() {
        return this.cancelled;
    }
}

class Actor {
    visible = true;
    handlers = [];
    add_child() {}
    connect(signal, callback) {
        this.handlers.push({signal, callback});
    }
    emit(signal, ...args) {
        for (const handler of this.handlers.filter(h => h.signal === signal))
            handler.callback(this, ...args);
    }
    hide() {
        this.visible = false;
    }
    show() {
        this.visible = true;
    }
}

function load() {
    const logs = [];
    const timeouts = new Map();
    let nextSource = 1;
    const context = vm.createContext({
        console: {log: message => logs.push(message), warn: message => logs.push(message)},
        Gio: {Cancellable},
        GLib: {
            PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
            timeout_add(priority, interval, callback) {
                timeouts.set(nextSource, callback);
                return nextSource++;
            },
            source_remove(id) {
                assert.ok(timeouts.delete(id), `source ${id} is not pending`);
            },
        },
        GObject: {registerClass: klass => klass, signals: Symbol('signals')},
        St: {BoxLayout: Actor, Bin: Actor, Clipboard: {get_default: () => ({})}},
        Clutter: {}, Shell: {},
        Config: {PACKAGE_VERSION: '50'},
        Highlighter: class {},
        ApplicationMenuItem: Actor, BaseMenuItem: Actor,
        getOrientationProp: () => ({}),
        _: text => text,
    });
    const source = readFileSync(new URL('../src/search.js', import.meta.url), 'utf8')
        .replace(/^import [^;]*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '');
    const classes = vm.runInContext(`${source}\n({SearchResultsBase, SearchResults});`, context);
    return {...classes, logs, timeouts};
}

// A provider whose answers the test releases one by one.
function makeProvider(id) {
    const provider = {id, searches: [], metaRequests: []};
    provider.getInitialResultSet = (terms, cancellable) => new Promise(resolve =>
        provider.searches.push({terms, cancellable, resolve}));
    provider.getSubsearchResultSet = (previous, terms, cancellable) =>
        provider.getInitialResultSet(terms, cancellable);
    provider.getResultMetas = (ids, cancellable) => new Promise(resolve =>
        provider.metaRequests.push({ids, cancellable, resolve}));
    provider.filterResults = results => results;
    return provider;
}

const tick = () => new Promise(resolve => setImmediate(resolve));

function makeDisplay(env) {
    const provider = makeProvider('files');
    class Display extends env.SearchResultsBase {
        shown = [];
        _getMaxDisplayedResults() {
            return -1;
        }
        _clearResultDisplay() {
            this.shown = [];
        }
        _createResultDisplay(meta) {
            return {id: meta.id, destroy() {}};
        }
        _addItem(display) {
            this.shown.push(display.id);
        }
    }
    const display = new Display(provider, {_menuLayout: {}});
    return {display, provider};
}

const metas = ids => ids.map(id => ({id, name: id}));

test('a late answer for older text does not replace newer results', async () => {
    const env = load();
    const {display, provider} = makeDisplay(env);
    display.updateSearch(['ab1', 'ab2'], ['ab']);
    display.updateSearch(['a1'], ['a']);
    provider.metaRequests[1].resolve(metas(['a1']));
    await tick();
    assert.deepEqual(display.shown, ['a1']);
    provider.metaRequests[0].resolve(metas(['ab1', 'ab2']));
    await tick();
    assert.deepEqual(display.shown, ['a1']);
    assert.deepEqual(env.logs, []);
});

test('newer results that need no new metas are not replaced by an older answer', async () => {
    const env = load();
    const {display, provider} = makeDisplay(env);
    display.updateSearch(['x'], ['x']);
    provider.metaRequests[0].resolve(metas(['x']));
    await tick();
    display.updateSearch(['x', 'y'], ['xy']);
    display.updateSearch(['x'], ['x']);
    await tick();
    assert.deepEqual(display.shown, ['x']);
    provider.metaRequests[1].resolve(metas(['y']));
    await tick();
    assert.deepEqual(display.shown, ['x']);
});

test('an answer after the menu was rebuilt is dropped without errors', async () => {
    const env = load();
    const {display, provider} = makeDisplay(env);
    display.updateSearch(['a1'], ['a']);
    display.emit('destroy');
    // Providers may ignore the cancellation and answer anyway.
    provider.metaRequests[0].resolve(metas(['a1']));
    await tick();
    assert.deepEqual(env.logs, []);
});

// SearchResults without its widgets: the providers, their displays and the
// search state are real; the status area is not part of these tests.
function makeResults(env, providerIds) {
    const results = Object.create(env.SearchResults.prototype);
    const activated = [];
    const providers = providerIds.map(id => {
        const provider = makeProvider(id);
        provider.display = {
            visible: false, first: null,
            updateSearch(ids) {
                this.first = ids.length ? {
                    id: ids[0],
                    activate: () => activated.push(ids[0]),
                    has_style_pseudo_class: () => false,
                    add_style_pseudo_class() {}, remove_style_pseudo_class() {},
                } : null;
                this.visible = ids.length > 0;
                return Promise.resolve();
            },
            getFirstResult() {
                return this.first;
            },
        };
        provider.display_test = provider.display;
        return provider;
    });
    Object.assign(results, {
        _displayId: 'display_test', _providers: providers, _terms: [], _results: {},
        _searchTimeoutId: null, _cancellable: new Cancellable(), _searchingProviders: new Set(),
        _activateTimeoutId: 0,
        // Shown in the open menu.
        mapped: true,
        recentFilesManager: {cancelCurrentQueries() {}},
        _updateSearchProgress() {},
        emit() {},
    });
    return {results, providers, activated};
}

async function answer(provider, ids) {
    provider.searches.at(-1).resolve(ids);
    await tick();
}

function fire(env, id) {
    const callback = env.timeouts.get(id);
    assert.ok(callback, `source ${id} is not pending`);
    env.timeouts.delete(id);
    callback();
}

test('Enter before the search for the new text ran opens that text\'s top result', async () => {
    const env = load();
    const {results, providers: [apps], activated} = makeResults(env, ['apps']);
    results.setTerms(['fi']);
    env.timeouts.get(results._searchTimeoutId)();
    await answer(apps, ['firefox']);
    // One more letter, then Enter before the 150 ms search delay is over.
    results.setTerms(['fil']);
    assert.equal(results.activateDefault(), true);
    assert.deepEqual(activated, []);
    await answer(apps, ['files']);
    assert.deepEqual(activated, ['files']);
});

test('Enter waits for a provider listed above the one that answered first', async () => {
    const env = load();
    const {results, providers: [apps, files], activated} = makeResults(env, ['apps', 'files']);
    results.setTerms(['doc']);
    results.activateDefault();
    await answer(files, ['document.odt']);
    assert.deepEqual(activated, []);
    await answer(apps, ['documents-app']);
    assert.deepEqual(activated, ['documents-app']);
});

test('Enter opens the next provider\'s result when the first has none', async () => {
    const env = load();
    const {results, providers: [apps, files], activated} = makeResults(env, ['apps', 'files']);
    results.setTerms(['doc']);
    results.activateDefault();
    await answer(apps, []);
    await answer(files, ['document.odt']);
    assert.deepEqual(activated, ['document.odt']);
});

test('typing after Enter or closing the menu cancels the pending activation', async () => {
    const env = load();
    const {results, providers: [apps], activated} = makeResults(env, ['apps']);
    results.setTerms(['te']);
    results.activateDefault();
    results.setTerms(['ter']);
    env.timeouts.get(results._searchTimeoutId)();
    await answer(apps, ['terminal']);
    assert.deepEqual(activated, []);

    results.activateDefault();
    assert.deepEqual(activated, ['terminal']);
    results.setTerms(['term']);
    results.activateDefault();
    // Closing the menu unmaps the results.
    results.mapped = false;
    await answer(apps, ['terminal']);
    assert.deepEqual(activated, ['terminal']);
});

test('Enter is dropped when a category click replaces the results', async () => {
    const env = load();
    const {results, providers: [apps, files], activated} = makeResults(env, ['apps', 'files']);
    results.setTerms(['doc']);
    results.activateDefault();
    await answer(apps, []);
    // The category view takes the results' place; the search text stays.
    results.mapped = false;
    await answer(files, ['document.odt']);
    assert.deepEqual(activated, []);
    assert.equal(env.timeouts.size, 0);
});

test('Enter waits only briefly for a slow provider listed above the results shown', async () => {
    const env = load();
    const {results, providers: [apps, files], activated} = makeResults(env, ['apps', 'files']);
    results.setTerms(['doc']);
    results.activateDefault();
    await answer(files, ['document.odt']);
    assert.deepEqual(activated, []);
    fire(env, results._activateTimeoutId);
    assert.deepEqual(activated, ['document.odt']);
    // The slow provider's answer opens nothing more.
    await answer(apps, ['documents-app']);
    assert.deepEqual(activated, ['document.odt']);
});

test('when the wait ends, results still shown for earlier text are not opened', async () => {
    const env = load();
    const {results, providers: [apps, files], activated} = makeResults(env, ['apps', 'files']);
    results.setTerms(['do']);
    fire(env, results._searchTimeoutId);
    await answer(apps, ['docker']);
    await answer(files, []);

    results.setTerms(['doc']);
    results.activateDefault();
    await answer(files, []);
    // apps still shows its result for "do".
    fire(env, results._activateTimeoutId);
    assert.deepEqual(activated, []);
    await answer(apps, ['documents-app']);
    assert.deepEqual(activated, []);
});

test('Enter with no results lets the key through', async () => {
    const env = load();
    const {results, providers: [apps]} = makeResults(env, ['apps']);
    results.setTerms(['zzz']);
    env.timeouts.get(results._searchTimeoutId)();
    await answer(apps, []);
    assert.equal(results.activateDefault(), false);
});

test('removing a provider that is not registered keeps the others', () => {
    const env = load();
    const {results} = makeResults(env, ['apps', 'files']);
    results._unregisterProvider({id: 'unknown'});
    assert.deepEqual(results._providers.map(provider => provider.id), ['apps', 'files']);
});

// Loads the extension's modules in a node context for the tests.
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

// An object that accepts any use: property reads, calls, `new` and `extends`.
export function standIn(name) {
    const target = function () {};
    return new Proxy(target, {
        get(t, property) {
            if (property === 'prototype')
                return t.prototype;
            if (typeof property === 'symbol' || property === 'then')
                return undefined;
            if (!(property in t))
                t[property] = standIn(`${name}.${property}`);
            return t[property];
        },
        apply: () => standIn(`${name}()`),
        construct: () => standIn(`new ${name}`),
    });
}

// A Gio.File. As in GJS, names and paths that are not valid UTF-8 (%E9) throw: so does
// decodeURIComponent(). The parse name of such a file is its URI.
export function makeFile(uri) {
    const path = uri.replace(/^file:\/\//, '').replace(/\/$/, '');
    return {
        get_uri: () => uri,
        get_basename: () => decodeURIComponent(path.split('/').pop()),
        get_path: () => decodeURIComponent(path),
        get_parse_name() {
            try {
                return decodeURIComponent(path);
            } catch {
                return uri;
            }
        },
        get_parent: () => makeFile(uri.replace(/\/[^/]*$/, '')),
    };
}

// The source of a module as a script: without its imports and exports.
export function moduleSource(file) {
    return readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
        .replace(/^import [^;]*;\n/gm, '')
        .replace(/^export (?:default )?/gm, '')
        // A script cannot await at top level (menuButton.js loads a module).
        .replace(/^const (\w+) = await [^;]*;$/gm, 'const $1 = null;');
}

// Globals that every module can rely on.
export const defaultGlobals = {
    GObject: {
        registerClass: (info, klass) => klass ?? info,
        properties: Symbol('properties'), signals: Symbol('signals'),
        ParamSpec: standIn('ParamSpec'), ParamFlags: {READWRITE: 3}, BindingFlags: {SYNC_CREATE: 2},
    },
    Config: {PACKAGE_VERSION: '50.1'},
};

// Every global the module reads while loading and does not get from `mocks`
// is a stand-in. Code the tests call gets its globals from `mocks`, or from
// `prefix`: the source of modules it imports.
export function load(file, binding, mocks = {}, {prefix = ''} = {}) {
    const source = `${prefix}\n${moduleSource(file)}`;
    const globals = {
        console,
        ...defaultGlobals,
        ...mocks,
    };
    for (;;) {
        try {
            return vm.runInContext(`${source}\n(${binding});`, vm.createContext({...globals}), {filename: file});
        } catch (error) {
            const missing = /^(\w+) is not defined$/.exec(error.message)?.[1];
            if (error.name !== 'ReferenceError' || !missing || missing in globals)
                throw error;
            globals[missing] = standIn(missing);
        }
    }
}

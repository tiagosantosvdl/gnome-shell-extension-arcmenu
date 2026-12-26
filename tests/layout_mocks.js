// Makes whole menu layouts for the tests: the real layouts, menu items and icon grids, with their
// constructors, on actors that behave like Clutter's as far as the menu's views go.
import assert from './assert.js';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import vm from 'node:vm';

import {defaultGlobals, load, makeFile, moduleSource, standIn} from './shell_mocks.js';

const noop = () => {};

// Methods the views do not depend on do nothing; any other unknown name is undefined.
const fallback = new Proxy({}, {
    get(_target, name) {
        if (typeof name === 'string' && /^(set|get|add|remove|queue|ease|save|restore|grab|sync|ensure|apply|track)_/.test(name))
            return noop;
        return undefined;
    },
});

let work = null;

/**
 * The actors that are removed from a parent and added to one while `run` runs. Each costs the actor
 * and all it holds their style and their allocation. Nothing is recorded at other times: the record
 * would keep every menu a test file makes in memory.
 *
 * @param {() => void} run
 * @returns {{added: Actor[], removed: Actor[]}}
 */
export function recordMoves(run) {
    const moves = work = {added: [], removed: []};
    try {
        run();
    } finally {
        work = null;
    }
    return moves;
}

let nextId = 1;

/**
 * @param {Actor} actor
 * @returns {string[]} the actor and what it contains, a line each, in display order
 */
export function outline(actor, indent = '') {
    const text = actor.label?.text ?? actor.text ?? '';
    const lines = [`${indent}${actor.constructor.name}${text && ` ${text}`}${actor.visible ? '' : ' (hidden)'}`];
    const order = actor.manager?._children;
    const shown = Array.isArray(order) ? order : actor.childList;
    if (shown.length !== actor.childList.length || shown.some((child, i) => child !== actor.childList[i]))
        lines.push(`${indent}  (the order of the actors differs)`);
    for (const child of shown)
        lines.push(...outline(child, `${indent}  `));
    return lines;
}

export class Actor {
    constructor(...args) {
        this.handlers = new Map();
        this.childList = [];
        this.parent = null;
        this.destroyed = false;
        this.shown = true;
        this._init(...args);
    }

    _init(params) {
        Object.assign(this, params);
    }

    set(params) {
        Object.assign(this, params);
    }

    get visible() {
        return this.shown;
    }

    set visible(visible) {
        if (this.shown === !!visible)
            return;
        this.shown = !!visible;
        this.emit('notify::visible');
    }

    get mapped() {
        for (let actor = this; actor; actor = actor.parent) {
            if (!actor.shown)
                return false;
        }
        return true;
    }

    show() {
        this.visible = true;
    }

    hide() {
        this.visible = false;
    }

    toString() {
        return `[${this.constructor.name}]`;
    }

    get layout_manager() {
        return this.manager;
    }

    set layout_manager(manager) {
        this.manager = manager;
        manager?.vfunc_set_container?.(this);
    }

    get layoutManager() {
        return this.layout_manager;
    }

    set layoutManager(manager) {
        this.layout_manager = manager;
    }

    // As in St: a scroll view and a bin hold their child as a child actor.
    get child() {
        return this.childList[0] ?? null;
    }

    set child(child) {
        if (this.childList.length)
            this.remove_child(this.childList[0]);
        if (child)
            this.add_child(child);
    }

    set_child(child) {
        this.child = child;
    }

    connect(signal, callback) {
        const id = nextId++;
        this.handlers.set(id, {signal, callback});
        return id;
    }

    disconnect(id) {
        assert.ok(this.handlers.delete(id), 'no such signal handler');
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            if (typeof args[i + 1] !== 'function')
                args.splice(i + 1, 1);
            this.handlers.set(nextId++, {signal: args[i], callback: args[i + 1], owner});
        }
    }

    disconnectObject(owner) {
        for (const [id, handler] of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(id);
        }
    }

    emit(signal, ...args) {
        for (const [id, handler] of [...this.handlers]) {
            if (handler.signal === signal && this.handlers.has(id))
                handler.callback(this, ...args);
        }
    }

    bind_property() {
        return {unbind: noop};
    }

    destroy() {
        // GJS logs a critical message for each use of a destroyed actor.
        assert.ok(!this.destroyed, 'the actor is destroyed already');
        this.destroyed = true;
        this.emit('destroy');
        while (this.childList.length)
            this.childList[0].destroy();
        this.parent?.remove_child(this);
    }

    destroy_all_children() {
        while (this.childList.length)
            this.childList[0].destroy();
    }

    // Animations end at once.
    ease({onComplete}) {
        onComplete?.();
    }

    get_theme_node() {
        return {get_length: () => 0, get_border_radius: () => 0, get_padding: () => 0};
    }

    get_parent() {
        return this.parent;
    }

    get_children() {
        return [...this.childList];
    }

    get_n_children() {
        return this.childList.length;
    }

    get_child_at_index(index) {
        return this.childList[index] ?? null;
    }

    get_first_child() {
        return this.childList[0] ?? null;
    }

    get_last_child() {
        return this.childList.at(-1) ?? null;
    }

    get_next_sibling() {
        const siblings = this.parent?.childList;
        return siblings?.[siblings.indexOf(this) + 1] ?? null;
    }

    contains(actor) {
        assert.ok(actor instanceof Actor, 'contains: no actor');
        for (; actor; actor = actor.parent) {
            if (actor === this)
                return true;
        }
        return false;
    }

    add_child(child) {
        this.insert_child_at_index(child, this.childList.length);
    }

    insert_child_at_index(child, index) {
        assert.ok(child.parent === null, 'the actor already has a parent');
        assert.ok(!this.destroyed && !child.destroyed, 'the actor is destroyed');
        // An index past the end appends, as does a negative one.
        if (index < 0 || index > this.childList.length)
            index = this.childList.length;
        this.childList.splice(index, 0, child);
        child.parent = this;
        work?.added.push(child);
    }

    // Without a sibling: below means first, above means last.
    insert_child_below(child, sibling) {
        this.insert_child_at_index(child, sibling ? this.#indexOf(sibling) : 0);
    }

    insert_child_above(child, sibling) {
        this.insert_child_at_index(child, sibling ? this.#indexOf(sibling) + 1 : this.childList.length);
    }

    set_child_below_sibling(child, sibling) {
        this.childList.splice(this.#indexOf(child), 1);
        this.childList.splice(sibling ? this.#indexOf(sibling) : 0, 0, child);
    }

    set_child_above_sibling(child, sibling) {
        this.childList.splice(this.#indexOf(child), 1);
        this.childList.splice(sibling ? this.#indexOf(sibling) + 1 : this.childList.length, 0, child);
    }

    #indexOf(child) {
        const index = this.childList.indexOf(child);
        assert.notEqual(index, -1, 'not a child of this actor');
        return index;
    }

    remove_child(child) {
        this.childList.splice(this.#indexOf(child), 1);
        child.parent = null;
        work?.removed.push(child);
    }

    remove_all_children() {
        while (this.childList.length)
            this.remove_child(this.childList[0]);
    }
}
Object.setPrototypeOf(Actor.prototype, fallback);

class LayoutManager {
    constructor(params) {
        this._init(params);
    }

    // As in GJS, a property has a name with underscores and one in camel case.
    _init(params) {
        for (const [name, value] of Object.entries(params)) {
            this[name] = value;
            const camelCase = name.replace(/_(\w)/g, (_match, letter) => letter.toUpperCase());
            if (camelCase !== name) {
                Object.defineProperty(this, camelCase, {
                    get: () => this[name],
                    set: newValue => {
                        this[name] = newValue;
                    },
                });
            }
        }
    }

    set(params) {
        Object.assign(this, params);
    }

    layout_changed() {}
}

// A namespace whose classes in `names` are actors; the rest are stand-ins, each with its identity.
function namespace(name, names, members = {}) {
    const actors = Object.fromEntries(names.map(className => [className, class extends Actor {}]));
    return Object.assign(standIn(name), actors, members);
}

// The default values of the settings, from the schema.
function readDefaults() {
    const xml = readFileSync(new URL('../schemas/org.gnome.shell.extensions.arcmenu.gschema.xml', import.meta.url), 'utf8');
    const enums = new Map();
    for (const [, id, body] of xml.matchAll(/<enum id=["']([^"']+)["']>(.*?)<\/enum>/gs)) {
        enums.set(id, Object.fromEntries([...body.matchAll(/<value\s+([^>]*?)\/>/g)].map(([, attributes]) =>
            [/nick=["']([^"']*)/.exec(attributes)[1], Number(/value=["'](\d+)/.exec(attributes)[1])])));
    }
    const values = {};
    for (const [, attributes, text] of xml.matchAll(/<key ([^>]*)>\s*<default[^>]*>(.*?)<\/default>/gs)) {
        const key = /name="([^"]*)"/.exec(attributes)[1];
        const enumId = /enum="([^"]*)"/.exec(attributes)?.[1];
        const json = text.trim().replaceAll("'", '"').replaceAll('(', '[').replaceAll(')', ']').replace(/^@\S+ /, '');
        values[key] = enumId ? enums.get(enumId)[JSON.parse(json)] : text.includes('rgb') ? text : JSON.parse(json);
    }
    return values;
}
const defaults = readDefaults();

function makeSettings(values) {
    const settings = new Actor();
    const get = key => {
        assert.ok(key in values, `no such setting: ${key}`);
        return structuredClone(values[key]);
    };
    for (const type of ['boolean', 'int', 'uint', 'double', 'enum', 'string', 'strv'])
        settings[`get_${type}`] = get;
    settings.get_value = key => ({deepUnpack: () => get(key), deep_unpack: () => get(key)});
    settings.bind = noop;
    settings.set_value = noop;
    settings.schema_id = 'org.gnome.shell.extensions.arcmenu';
    settings.path = '/org/gnome/shell/extensions/arcmenu/';
    return settings;
}

// The names a module exports, as an object expression.
function exportsOf(file) {
    const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    return `{${[...source.matchAll(/^export (?:const|let|function|class) (\w+)/gm)].map(m => m[1]).join(', ')}}`;
}

// Runs a module like load(), but compiles it once: a layout takes four modules, and a test makes
// many layouts. `mocks` must have the same names each time.
const compiled = new Map();
function instantiate(file, binding, mocks) {
    let {run, missing} = compiled.get(file) ?? {run: null, missing: {}};
    for (;;) {
        const globals = {...defaultGlobals, ...missing, ...mocks};
        run ??= vm.compileFunction(`'use strict';\n${moduleSource(file)}\nreturn (${binding});`, Object.keys(globals),
            {filename: file});
        try {
            const result = run(...Object.values(globals));
            compiled.set(file, {run, missing});
            return result;
        } catch (error) {
            const name = /^(\w+) is not defined$/.exec(error.message)?.[1];
            if (error.name !== 'ReferenceError' || !name || name in globals)
                throw error;
            missing = {...missing, [name]: standIn(name)};
            run = null;
        }
    }
}

const Constants = load('constants.js', exportsOf('constants.js'));
const fileNames = load('fileNames.js', '{getFileName, getFilePath}', {GLib: {path_get_basename: basename}});

export const layoutNames = ['arcmenu', 'az', 'brisk', 'budgie', 'chromebook', 'elementary', 'eleven', 'enterprise',
    'gnomemenu', 'insider', 'mint', 'plasma', 'pop', 'raven', 'redmond', 'runner', 'sleek', 'tognee', 'unity',
    'whisker', 'windows', 'zest'];

/**
 * @param {string} name file name of the layout
 * @param {object} [options]
 * @param {Record<string, string[]>} [options.categories] the names of the applications in each category
 * @param {string[]} [options.mostUsed] names of the most used applications, in order
 * @param {Record<string, string[]>} [options.folders] the names of the applications in each folder of pop
 * @param {object} [options.settings] settings that differ from the schema's defaults
 */
export function makeEnvironment(name, {categories = {}, mostUsed = [], folders = {}, settings: changed = {}} = {}) {
    const values = {...structuredClone(defaults), 'pinned-apps': [], 'directory-shortcuts': [],
        'application-shortcuts': [], 'enable-clock-widget-raven': false, 'enable-clock-widget-unity': false,
        'enable-weather-widget-raven': false, 'enable-weather-widget-unity': false, ...changed};
    for (const key of Object.keys(values)) {
        if (key.endsWith('-extra-shortcuts'))
            values[key] = [];
    }
    const settings = makeSettings(values);
    const apps = new Map();
    const getApp = appName => {
        if (!apps.has(appName)) {
            const id = `${appName}.desktop`;
            const info = {should_show: () => true, get_id: () => id, get_name: () => appName, get_filename: () => id};
            apps.set(appName, Object.assign(new Actor(), {
                id, get_id: () => id, get_name: () => appName, get_app_info: () => info, get_description: () => '',
                create_icon_texture: () => new Actor(), get_state: () => 0, get_windows: () => [],
            }));
        }
        return apps.get(appName);
    };
    const env = {
        values, settings, categories, mostUsed, folders, getApp, Constants, recentFiles: [],
        change(key, value) {
            values[key] = value;
            settings.emit(`changed::${key}`);
        },
        uninstall(appName) {
            apps.delete(appName);
        },
    };

    const TreeItemType = {INVALID: 0, DIRECTORY: 1, ENTRY: 2};
    const makeIter = entries => {
        let index = -1;
        return {
            next: () => ++index < entries.length ? entries[index].type : TreeItemType.INVALID,
            get_directory: () => entries[index].directory,
            get_entry: () => entries[index].entry,
        };
    };
    // The entries of a menu directory: names of applications, and
    // {name: [application, ...]} for a nested directory.
    const makeDirectory = (name, entries) => ({
        get_is_nodisplay: () => false, get_menu_id: () => name, get_name: () => name, get_icon: () => null,
        iter: () => makeIter(entries.flatMap(entry => typeof entry === 'string'
            ? {
                type: TreeItemType.ENTRY,
                entry: {get_desktop_file_id: () => `${entry}.desktop`, get_app_info: () => getApp(entry).get_app_info()},
            }
            : Object.entries(entry).map(([subName, subEntries]) => ({
                type: TreeItemType.DIRECTORY, directory: makeDirectory(subName, subEntries),
            })))),
    });
    class Tree extends Actor {
        load_sync() {}
        get_root_directory() {
            return makeDirectory('Applications', [env.categories]);
        }
    }

    const appSystem = Object.assign(new Actor(), {
        get_installed: () => [...apps.values()].map(app => app.get_app_info()),
        lookup_app: id => apps.get(id.replace(/\.desktop$/, '')) ?? null,
    });

    const Clutter = namespace('Clutter', ['Actor', 'Text', 'Clone'], {LayoutManager, get_current_event: () => null,
        get_default_text_direction: () => 0});
    const St = namespace('St', ['BoxLayout', 'Widget', 'Bin', 'Label', 'Button', 'Icon', 'ScrollView', 'Entry',
        'DrawingArea', 'Viewport', 'ScrollBar']);
    // An entry, a label and a button contain their text; it is not among the children here.
    for (const className of ['Entry', 'Label', 'Button']) {
        St[className].prototype.get_clutter_text = function () {
            return this.clutter_text;
        };
        Object.defineProperty(St[className].prototype, 'clutter_text', {get() {
            return this.clutterText ??= Object.assign(new Actor(), {text: ''});
        }});
    }
    Object.assign(St.Entry.prototype, {
        get_text() {
            return this.clutter_text.text;
        },
        set_text(text) {
            if (text === this.clutter_text.text)
                return;
            this.clutter_text.text = text;
            this.clutter_text.emit('text-changed');
        },
    });
    St.ThemeContext = {get_for_stage: () => ({scale_factor: 1, connectObject: noop, disconnectObject: noop})};
    const Shell = namespace('Shell', ['App'], {
        AppSystem: {get_default: () => appSystem},
        AppUsage: {get_default: () => ({get_most_used: () => env.mostUsed.map(getApp)})},
    });
    class PopupMenu extends Actor {
        constructor() {
            super();
            this.actor = this._boxPointer = Object.assign(new Actor(), {setSourceAlignment: noop, setPosition: noop});
            this.box = new Actor();
            this.isOpen = false;
        }
        setDimmed() {}
        addMenuItem() {}
        close() {
            this.isOpen = false;
        }
        toggle() {
            this.isOpen = !this.isOpen;
        }
    }
    class PopupBaseMenuItem extends Actor {
        _init() {
            this.label_actor = null;
        }
    }
    const sortByName = list => list.sort((a, b) => a.get_name().localeCompare(b.get_name()));
    const Utils = Object.assign(standIn('Utils'), {
        getSettingValue: key => structuredClone(values[key]),
        getOrientationProp: () => ({}),
        getAppDisplayName: app => app.get_name(),
        sortByAppDisplayName: sortByName,
        getIconSize: () => 16,
        createPanActionScrollView: (_menuButton, params) => new St.ScrollView(params),
        getCategoryDetails: (_iconTheme, category) => [category.get_name?.() ?? `Category ${category}`, null],
        // Each scroll view keeps its own position.
        getScrollViewAdjustments: scrollView => ({vadjustment: scrollView.verticalAdjustment ??= {
            value: 0,
            set_value(value) {
                this.value = value;
            },
        }}),
        addChildToParent: (parent, child) => {
            child.get_parent()?.remove_child(child);
            parent.add_child(child);
        },
    });
    class RecentFilesManager {
        async getRecentFiles() {
            return [...env.recentFiles];
        }
        async queryInfoAsync(uri) {
            return {recentFile: makeFile(uri)};
        }
        cancelCurrentQueries() {}
        destroy() {}
    }
    class PlaceInfo extends Actor {
        constructor(_kind, file, name) {
            super({file, name: name ?? file.get_basename(), icon: null});
        }

        isRemovable() {
            return false;
        }
    }
    class SearchResults extends Actor {
        constructor() {
            super();
        }

        setTerms(terms) {
            this.terms = terms;
        }
        setStyle() {}
        setMaxDisplayedResults() {}
        highlightDefault() {}
        getTopResult() {
            return null;
        }
    }
    const uiGroup = new Actor();
    const mocks = {
        Clutter, St, Shell, Constants, Utils, ...fileNames, console,
        GMenu: {Tree, TreeItemType},
        GLib: Object.assign(standIn('GLib'), {timeout_add: () => 1, source_remove: noop,
            Variant: class {
                constructor(_type, value) {
                    this.value = value;
                }
            }, get_user_name: () => 'user', get_real_name: () => 'User', getenv: () => '', file_test: () => false}),
        ArcMenuManager: {settings, extension: {path: '/extension', getSettings: () => makeSettings({'pinned-apps': []})}},
        AppFavorites: {getAppFavorites: () => ({connectObject: noop, disconnectObject: noop, getFavorites: () => []})},
        PopupMenu: {PopupMenu, PopupBaseMenuItem, PopupMenuManager: class {
            addMenu() {}
        }, Ornament: {}, PopupMenuSection: PopupMenu, PopupSeparatorMenuItem: PopupBaseMenuItem},
        BoxPointer: {PopupAnimation: {}},
        Main: Object.assign(standIn('Main'), {uiGroup, layoutManager: {uiGroup, primaryMonitor: {index: 0},
            currentMonitor: {index: 0}, dummyCursor: new Actor(), findIndexForActor: () => 0,
            getWorkAreaForMonitor: () => ({x: 0, y: 0, width: 1000, height: 1000}), setDummyCursorGeometry: noop},
            panel: {statusArea: {dateMenu: {_weatherItem: new (class extends Actor {})(), _clocksItem: new (class extends Actor {})()}}}}),
        RecentFilesManager, SearchResults,
        PlaceDisplay: Object.assign(standIn('PlaceDisplay'), {PlacesManager: class extends Actor {
            get() {
                return [];
            }
        }, PlaceInfo, PathInfo: class extends PlaceInfo {
            constructor(text, title) {
                super('special', makeFile(text), title);
            }
        }}),
        DND: Object.assign(standIn('DND'), {makeDraggable: () => new Actor()}),
        _: text => text,
        getOrientationProp: Utils.getOrientationProp,
        getScrollViewAdjustments: Utils.getScrollViewAdjustments,
        getAppDisplayName: Utils.getAppDisplayName,
        global: Object.assign(standIn('global'), {stage: Object.assign(new Actor(), {get_key_focus: () => null})}),
        AppContextMenu: PopupMenu,
        Gio: Object.assign(standIn('Gio'), {File: {new_for_uri: makeFile, new_for_path: makeFile}, Settings: function ({schema_id: schema, path}) {
            const id = path?.split('/').at(-2);
            return Object.assign(makeSettings({
                'folder-children': Object.keys(folders), name: id, translate: false, categories: [],
                'excluded-apps': [],
                get apps() {
                    return folders[id]?.map(appName => `${appName}.desktop`) ?? [];
                },
            }), {schema_id: schema, path});
        }}),
        ParentalControlsManager: {getDefault: () => Object.assign(new Actor(), {shouldShowApp: () => true})},
        ModalDialog: {ModalDialog: Actor},
        Params: {parse: (params, wanted) => ({...wanted, ...params})},
    };
    for (const name of ['AccountsService', 'Atk', 'Dialog', 'DragMotionResult', 'Graphene', 'Pango', 'ShellEntry', 'SystemActions', 'Util', 'showScreenshotUI'])
        mocks[name] = standIn(name);
    const MW = {};
    Object.assign(mocks, instantiate('iconGrid.js', exportsOf('iconGrid.js'), {...mocks, MW}));
    Object.assign(MW, instantiate('menuWidgets.js', exportsOf('menuWidgets.js'), mocks));
    const {BaseMenuLayout} = instantiate('menulayouts/baseMenuLayout.js', '{BaseMenuLayout}', {...mocks, MW});
    const {Layout} = instantiate(`menulayouts/${name}.js`, '{Layout}', {...mocks, MW, BaseMenuLayout});

    // Applications exist before a layout looks them up.
    const installApps = entries => entries.forEach(entry =>
        typeof entry === 'string' ? getApp(entry) : Object.values(entry).forEach(installApps));
    installApps([categories]);
    mostUsed.forEach(getApp);
    values['pinned-apps'].forEach(({id}) => getApp(id.replace(/\.desktop$/, '')));

    const arcMenu = Object.assign(new PopupMenu(), {dimEffect: {enabled: false}});
    const menuButton = Object.assign(new Actor(), {
        arcMenu, contextMenuManager: new Actor(), subMenuManager: Object.assign(new Actor(), {addMenu: noop}),
        cancelTooltip: noop, tooltipShowingID: null,
    });
    env.MW = MW;
    env.layout = new Layout(menuButton, name === 'runner');
    return env;
}

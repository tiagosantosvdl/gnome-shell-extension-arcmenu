// Run with: node --test tests/app_menu_test.js
// The context menu of an app, a folder or a pinned shortcut. It extends the
// Shell's AppMenu, whose destroy() calls the overridden setApp(null) first.
import assert from './assert.js';
import {test} from 'node:test';

import {load, moduleSource, standIn} from './shell_mocks.js';

class Emitter {
    constructor() {
        this.handlers = [];
    }

    connect(signal, callback) {
        this.handlers.push({signal, callback});
        return this.handlers.length;
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.push({signal: args[i], callback: args[i + 1], owner});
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

// The Shell adds this to every string.
const stringFormat = `String.prototype.format = function (...args) {
    return this.replaceAll('%s', () => args.shift());
};`;

// The Shell logs a critical message for each use of a destroyed actor. An actor
// here refuses any change from the moment its destruction starts.
class Actor extends Emitter {
    constructor() {
        super();
        this.isDisposed = false;
        this.styles = new Set();
        this._visible = true;
    }

    _use() {
        assert.equal(this.isDisposed, false, 'a destroyed actor is used');
    }

    set visible(value) {
        this._use();
        this._visible = !!value;
    }

    get visible() {
        return this._visible;
    }

    show() {
        this.visible = true;
    }

    hide() {
        this.visible = false;
    }

    add_style_class_name() {}

    add_style_pseudo_class(name) {
        this._use();
        this.styles.add(name);
    }

    remove_style_pseudo_class(name) {
        this._use();
        this.styles.delete(name);
    }

    sync_hover() {
        this._use();
    }

    destroy() {
        this.isDisposed = true;
        this.emit('destroy');
    }
}

class MenuItem extends Actor {
    constructor(text = '') {
        super();
        this.label = {text};
        this._delegate = this;
    }
}

class PopupMenu extends Emitter {
    constructor(sourceActor) {
        super();
        this.sourceActor = sourceActor;
        this.actor = new Actor();
        this.items = [];
        this.isOpen = false;
        this.box = {get_children: () => this.items};
    }

    addMenuItem(item) {
        this.items.push(item);
    }

    addAction(title, callback) {
        const item = new MenuItem(title);
        item.connect('activate', callback);
        this.addMenuItem(item);
        return item;
    }

    isEmpty() {
        return this.items.length === 0;
    }

    open() {
        this.isOpen = !this.isEmpty();
    }

    close() {
        this.isOpen = false;
    }

    removeAll() {
        for (const item of this.items)
            item.destroy();
        this.items = [];
    }

    destroy() {
        this.close();
        this.removeAll();
        this.actor.destroy();
        this.emit('destroy');
    }
}

class Section extends PopupMenu {
    constructor() {
        super(null);
        this._delegate = this;
        this.visible = true;
    }
}

const FileError = {NOT_FOUND: 1};

// `desktop`: the files on the disk by path, for a system that shows icons on the desktop.
function setup({installed = [], folderErrors = false, desktop = null} = {}) {
    const appSystem = new Emitter();
    appSystem.lookup_app = id => installed.includes(id) ? {id} : null;
    const settings = new Emitter();
    settings.get_value = () => ({deepUnpack: () => []});
    const global = Object.assign(new Emitter(), {
        settings: new Emitter(),
        create_app_launch_context: () => null,
        compositor: {get_laters: () => ({add: () => 1, remove() {}})},
    });
    const extensionManager = new Emitter();
    extensionManager.lookup = uuid => desktop && uuid === 'ding@rastersoft.com' ? {state: 1} : null;
    const favorites = new Emitter();
    const parental = new Emitter();

    // The parts of the Shell's AppMenu (50.1) the extension relies on.
    class AppMenu extends PopupMenu {
        constructor(sourceActor) {
            super(sourceActor);
            this._app = null;
            this._appSystem = appSystem;
            this._parentalControlsManager = parental;
            this._appFavorites = favorites;
            this._windowsChangedId = 0;
            this._updateWindowsLaterId = 0;
            this._openWindowsHeader = new MenuItem('Open Windows');
            this.addMenuItem(this._openWindowsHeader);
            this._windowSection = new Section();
            this.addMenuItem(this._windowSection);
            this._newWindowItem = this.addAction('New Window', () => {});
            this._actionSection = new Section();
            this.addMenuItem(this._actionSection);
            this._onGpuMenuItem = this.addAction('', () => {});
            this._toggleFavoriteItem = this.addAction('', () => {});
            this._detailsItem = this.addAction('App Details', () => {});
            this._quitItem = this.addAction('Quit', () => {});
            appSystem.connectObject('installed-changed', () => this._updateDetailsVisibility(), this.actor);
            parental.connectObject('app-filter-changed', () => this._updateFavoriteItem(), this.actor);
            favorites.connectObject('changed', () => this._updateFavoriteItem(), this.actor);
            global.settings.connectObject('writable-changed::favorite-apps', () => this._updateFavoriteItem(), this.actor);
            global.connectObject('notify::switcheroo-control', () => this._updateGpuItem(), this.actor);
            this._updateDetailsVisibility();
        }

        _updateQuitItem() {
            this._quitItem.visible = false;
        }

        _updateNewWindowItem() {
            this._newWindowItem.visible = !!this._app;
        }

        _updateFavoriteItem() {
            this._toggleFavoriteItem.visible = !!this._app;
        }

        _updateGpuItem() {
            this._onGpuMenuItem.visible = false;
        }

        _updateDetailsVisibility() {
            if (this._app?.appInfo?.get_string('X-SnapInstanceName'))
                this._detailsItem.visible = !!appSystem.lookup_app('snap-store_snap-store.desktop');
            else
                this._detailsItem.visible = appSystem.lookup_app('org.gnome.Software.desktop') !== null;
        }

        destroy() {
            this.setApp(null);
            super.destroy();
        }

        isEmpty() {
            return !this._app || super.isEmpty();
        }
    }

    const launched = [];
    const errors = [];
    // The disk answers a call once `disk.answer()` is called. There are no calls that wait.
    const disk = {
        files: desktop, waiting: [],
        async answer() {
            while (this.waiting.length) {
                this.waiting.shift()();
                await new Promise(resolve => setImmediate(resolve));
            }
        },
    };
    const onDisk = async (path, mustExist = true) => {
        await new Promise(resolve => disk.waiting.push(resolve));
        if (mustExist && !(path in disk.files))
            throw Object.assign(new Error('no such file'), {matches: (domain, code) => domain === FileError && code === FileError.NOT_FOUND});
    };
    const file = (uri, path) => ({
        get_uri: () => uri,
        // Throws for a name that is not UTF-8, as in GJS.
        get_basename: () => decodeURIComponent(uri.split('/').pop()),
        get_parse_name: () => uri,
        async query_info_async() {
            await onDisk(path);
            return {get_attribute_uint32: () => 0o644, set_attribute_uint32() {}, set_attribute_string() {}};
        },
        async load_contents_async() {
            await onDisk(path);
            return [disk.files[path], 'etag'];
        },
        async replace_contents_bytes_async(bytes) {
            await onDisk(path, false);
            disk.files[path] = bytes.data;
        },
        async delete_async() {
            await onDisk(path);
            delete disk.files[path];
        },
        set_attributes_async: () => onDisk(path),
    });
    const module = load('appMenu.js', '{AppContextMenu, DesktopTarget}', {
        _: text => text,
        AppMenu,
        EventEmitter: Emitter,
        ArcMenuManager: {settings},
        PopupMenu: {
            PopupMenuItem: MenuItem, PopupSeparatorMenuItem: class extends MenuItem {}, PopupMenuSection: Section,
        },
        Main: {
            extensionManager,
            uiGroup: {add_child() {}, remove_child() {}},
            notifyError: message => errors.push(message),
            activateWindow() {},
        },
        Gio: {
            _promisify() {}, IOErrorEnum: FileError, FileQueryInfoFlags: {}, FileCreateFlags: {},
            FileInfo: class {
                set_attribute_uint64() {}
            },
            File: {
                prototype: {},
                // As GLib does: an absolute path is taken as it is, a URI as a URI.
                new_for_path: path => file(`file://${encodeURI(path)}`, path),
                parse_name: name => file(name.startsWith('/') ? `file://${encodeURI(name)}` : name),
            },
            AppInfo: {
                launch_default_for_uri_async(uri, context, cancellable, callback) {
                    launched.push(uri);
                    callback(null, null);
                },
                launch_default_for_uri_finish() {
                    if (folderErrors)
                        throw new Error('no application');
                },
            },
        },
        GLib: {
            path_get_basename: path => path.split('/').pop(),
            get_user_special_dir: () => desktop && '/home/u/Desktop', UserDirectory: {DIRECTORY_DESKTOP: 0},
            build_filenamev: parts => parts.join('/'), get_real_time: () => 0,
            Bytes: class {
                constructor(data) {
                    this.data = data;
                }
            },
        },
        Clutter: {get_current_event: () => ({get_time: () => 0}), EVENT_PROPAGATE: false},
        St: standIn('St'),
        Utils: {ExtensionState: {ACTIVE: 1}},
        global,
    }, {prefix: `${moduleSource('fileNames.js')}\n${stringFormat}`});

    const managed = new Set();
    const layout = {
        menuButton: {clearTooltipShowingId() {}, hideTooltip() {}}, hasPinnedApps: true, closed: 0,
        contextMenuManager: {
            // PopupMenuManager forgets a menu when it is destroyed.
            addMenu(menu) {
                managed.add(menu);
                menu.connect('destroy', () => managed.delete(menu));
            },
        },
        closeArcMenu() {
            this.closed++;
        },
    };
    const source = new Actor();
    // ArcMenu's items set this in their own destroy handler, the first one.
    source.connect('destroy', () => (source.isDestroyed = true));
    const menu = new module.AppContextMenu(source, layout);
    const listeners = () => [appSystem, settings, extensionManager, favorites, parental, global, global.settings]
        .reduce((count, emitter) => count + emitter.handlers.length, 0);
    const desktopItem = () => menu._desktopShortcutItem;
    return {menu, source, layout, managed, launched, errors, listeners, appSystem, installed, disk, desktopItem};
}

function makeApp({snap = null, filename = null} = {}) {
    const app = new Emitter();
    return Object.assign(app, {
        appInfo: {get_string: key => key === 'X-SnapInstanceName' ? snap : null},
        app_info: {list_actions: () => ['new-window'], get_action_name: name => name},
        get_app_info: () => ({get_filename: () => filename}),
        get_id: () => 'app.desktop',
        get_name: () => 'App',
        get_windows: () => [],
    });
}

for (const isOpen of [false, true]) {
    test(`an item going away takes its ${isOpen ? 'open' : 'closed'} app menu with it`, () => {
        const {menu, source, managed, listeners} = setup();
        const app = makeApp();
        menu.setApp(app);
        menu.open();
        if (!isOpen)
            menu.close();

        source.destroy();

        assert.equal(menu.isOpen, false);
        assert.equal(menu.actor.isDisposed, true);
        assert.equal(managed.size, 0);
        assert.equal(listeners(), 0);
        assert.equal(app.handlers.length, 0);
    });
}

test('an item going away takes its unpin or folder menu with it', () => {
    for (const fill of [menu => menu.addUnpinItem('id'), menu => menu.setFolderPath('/home/user/Documents')]) {
        const {menu, source, managed, listeners} = setup();
        fill(menu);
        menu.open();
        assert.equal(menu.isOpen, true);

        source.destroy();

        assert.equal(menu.isOpen, false);
        assert.equal(menu.actor.isDisposed, true);
        assert.equal(managed.size, 0);
        assert.equal(listeners(), 0);
    }
});

test('the item is highlighted while its menu is open', () => {
    const {menu, source} = setup();
    menu.setApp(makeApp());
    menu.open();
    assert.equal(source.styles.has('active'), true);
    menu.close();
    assert.equal(source.styles.has('active'), false);
});

test('App Details is offered only when a program can show them', () => {
    const software = 'org.gnome.Software.desktop';
    const snapStore = 'snap-store_snap-store.desktop';
    for (const [snap, installed, expected] of [
        [null, [software], true],
        [null, [snapStore], false],
        ['firefox', [software], false],
        ['firefox', [snapStore], true],
    ]) {
        const {menu} = setup({installed});
        menu.setApp(makeApp({snap}));
        assert.equal(menu._detailsItem.visible, expected, `snap ${snap}, installed ${installed}`);
    }
});

test('App Details follows a later installation', () => {
    const {menu, installed, appSystem} = setup();
    menu.setApp(makeApp());
    assert.equal(menu._detailsItem.visible, false);
    installed.push('org.gnome.Software.desktop');
    appSystem.emit('installed-changed');
    assert.equal(menu._detailsItem.visible, true);
});

test('Open Folder Location opens the folder and closes ArcMenu', () => {
    for (const [path, uri] of [
        ['/home/user/Documents', 'file:///home/user/Documents'],
        // The parse name of a folder whose name is not UTF-8.
        ['file:///home/user/caf%E9', 'file:///home/user/caf%E9'],
    ]) {
        const {menu, layout, launched, errors} = setup();
        menu.setFolderPath(path);
        menu.items[0].emit('activate');
        assert.deepEqual(launched, [uri]);
        assert.deepEqual(errors, []);
        assert.equal(layout.closed, 1);
    }
});

test('a folder that cannot be opened is reported by its name', () => {
    for (const [path, name] of [
        ['/home/user/Documents', 'Documents'],
        ['file:///home/user/caf%E9', 'caf%E9'],
    ]) {
        const {menu, errors} = setup({folderErrors: true});
        menu.setFolderPath(path);
        menu.items[0].emit('activate');
        assert.deepEqual(errors, [`Failed to open “${name}”`]);
    }
});

const APP_FILE = '/usr/share/applications/app.desktop';
const ON_DESKTOP = '/home/u/Desktop/app.desktop';

test('the menu opens before the desktop folder answers, and then offers to delete a shortcut that is there', async () => {
    const {menu, disk, desktopItem} = setup({desktop: {[APP_FILE]: 'app', [ON_DESKTOP]: 'app'}});
    menu.setApp(makeApp({filename: APP_FILE}));
    menu.open();
    assert.ok(menu.isOpen);
    assert.ok(desktopItem().visible);

    await disk.answer();
    assert.equal(desktopItem().label.text, 'Delete Desktop Shortcut');
    desktopItem().emit('activate');
    assert.equal(menu.isOpen, false);
    await disk.answer();
    assert.deepEqual(Object.keys(disk.files), [APP_FILE]);
    assert.equal(desktopItem().label.text, 'Create Desktop Shortcut');

    desktopItem().emit('activate');
    await disk.answer();
    assert.equal(disk.files[ON_DESKTOP], 'app');
    assert.equal(desktopItem().label.text, 'Delete Desktop Shortcut');
});

test('Create Desktop Shortcut leaves a file alone that has come meanwhile', async () => {
    const {menu, disk, desktopItem} = setup({desktop: {[APP_FILE]: 'app'}});
    menu.setApp(makeApp({filename: APP_FILE}));
    await disk.answer();
    assert.equal(desktopItem().label.text, 'Create Desktop Shortcut');
    disk.files[ON_DESKTOP] = 'changed by the user';
    desktopItem().emit('activate');
    await disk.answer();
    assert.equal(disk.files[ON_DESKTOP], 'changed by the user');
    assert.equal(desktopItem().label.text, 'Delete Desktop Shortcut');
});

test('a menu that is destroyed before the desktop folder answers stays untouched', async () => {
    for (const activate of [false, true]) {
        const {menu, source, disk, desktopItem} = setup({desktop: {[APP_FILE]: 'app'}});
        menu.setApp(makeApp({filename: APP_FILE}));
        if (activate)
            desktopItem().emit('activate');
        source.destroy();
        await disk.answer();
        assert.equal(ON_DESKTOP in disk.files, activate);
    }
});

test('without icons on the desktop the menu asks nothing of the desktop folder', () => {
    const {menu, disk, desktopItem} = setup();
    menu.setApp(makeApp({filename: APP_FILE}));
    assert.equal(desktopItem().visible, false);
    assert.equal(disk.waiting.length, 0);
});

// Run with: node --test tests/menu_items_test.js
// Build real menu items with their constructors on a mocked St.
// - A shortcut or pinned app without a title shows its application's name, or
//   else its command. gettext('') returns the header of the translation file,
//   which must never appear in the menu.
// - A shortcut to a folder without a title shows the folder's name.
// - A shortcut with a typed text opens the file or folder of that name, or
//   else runs it as a command. The menu never waits for the disk: a file on an
//   unresponsive network mount may never answer.
// - Recent files whose names are not valid UTF-8 are listed.
import assert from './assert.js';
import {test} from 'node:test';

import {load, moduleSource, standIn} from './shell_mocks.js';

const HEADER = 'Project-Id-Version: ArcMenu\nLanguage: nl\n';
const TRANSLATIONS = {'': HEADER, Terminal: 'Terminalvenster', Projects: 'Projecten'};

class Actor {
    constructor(properties = {}) {
        this.children = [];
        Object.assign(this, properties);
    }

    add_child(child) {
        this.children.push(child);
        child.parent = this;
    }

    insert_child_below(child, sibling) {
        this.children.splice(this.children.indexOf(sibling), 0, child);
        child.parent = this;
    }

    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
    }

    get_parent() {
        return this.parent ?? null;
    }

    set_child(child) {
        this.children = [child];
    }

    set(properties) {
        Object.assign(this, properties);
    }

    connect() {}
    emit() {}
    bind_property() {}
    add_style_class_name() {}
    remove_style_class_name() {}
    queue_relayout() {}
}

// As in GJS, names and paths that are not valid UTF-8 (%E9) throw: so does
// decodeURIComponent(). The parse name of such a file is its URI.
// `disk` has what the files answer: {icon, name, isFolder}, a promise of it,
// or nothing for a file that does not exist. There are no calls that wait.
function makeFile(path, disk) {
    const uri = path.includes('://') ? path : `file://${path}`;
    return {
        get_uri: () => uri,
        get_uri_scheme: () => uri.split(':')[0],
        get_basename: () => decodeURIComponent(path.split('/').pop()),
        get_path: () => decodeURIComponent(path),
        get_parse_name() {
            try {
                return decodeURIComponent(path);
            } catch {
                return uri;
            }
        },
        get_parent: () => makeFile(path.replace(/\/[^/]*$/, ''), disk),
        async query_info_async() {
            const answer = await disk?.[path];
            if (!answer)
                throw new Error('No such file or directory');
            return {
                get_symbolic_icon: () => answer.icon ?? null,
                get_display_name: () => answer.name ?? decodeURIComponent(path.split('/').pop()),
                get_file_type: () => answer.isFolder === false ? 'REGULAR' : 'DIRECTORY',
            };
        },
        is_native: () => uri.startsWith('file:'),
    };
}

function setup({apps = {}, disk = {}} = {}) {
    const opened = [], commands = [], timeouts = [];
    const newFile = path => makeFile(path, disk);
    const settings = {
        get_boolean: () => false,
        get_string: () => 'enterprise',
        get_int: () => 0,
        get_enum: () => 0,
        get_value: () => ({deepUnpack: () => ({}), deep_unpack: () => ({})}),
        connectObject() {},
        disconnectObject() {},
    };
    const Constants = load('constants.js',
        '{ShortcutCommands, DisplayType, IconStyle, ArcMenuLogoSymbolic, RESOURCE_PATH}', {_: text => text});
    const grids = new Set();
    const mocks = {
        _(text) {
            assert.equal(typeof text, 'string', 'gettext() accepts only text');
            return TRANSLATIONS[text] ?? text;
        },
        ArcMenuManager: {settings},
        Constants: Object.assign(standIn('Constants'), Constants),
        Utils: Object.assign(standIn('Utils'), {
            getAppDisplayName: app => app.name,
            getIconSize: () => 24,
            convertToGridLayout: item => grids.add(item),
        }),
        Util: {spawnCommandLine: command => commands.push(command)},
        Params: {parse: (params, defaults) => ({...defaults, ...params})},
        Graphene: standIn('Graphene'),
        Atk: standIn('Atk'),
        Clutter: standIn('Clutter'),
        DND: standIn('DND'),
        EventEmitter: class {
            connect(signal, callback) {
                this.callback = callback;
            }
            disconnect() {
                this.callback = null;
            }
            connectObject() {}
            emit() {
                this.callback?.(this);
            }
        },
        global: {create_app_launch_context: () => ({})},
        Main: standIn('Main'),
        Shell: {AppSystem: {get_default: () => ({lookup_app: id => apps[id] ?? null})}},
        GLib: Object.assign(standIn('GLib'), {
            get_home_dir: () => '/home/user',
            get_user_special_dir: () => null,
            path_get_basename: path => path.split('/').pop(),
            timeout_add(_priority, interval, callback) {
                timeouts.push({interval, callback});
                return timeouts.length;
            },
            source_remove: id => delete timeouts[id - 1],
        }),
        Gio: Object.assign(standIn('Gio'), {
            File: {
                prototype: {}, new_for_path: newFile,
                new_for_uri: uri => newFile(uri.replace(/^file:\/\//, '')),
            },
            FileType: {DIRECTORY: 'DIRECTORY'},
            Icon: {new_for_string: name => ({name})},
            ThemedIcon: function ({name}) {
                this.name = name;
            },
            AppInfo: {
                launch_default_for_uri_async: async uri => opened.push(uri),
            },
            Cancellable: class {
                connect() {
                    return 1;
                }
                disconnect() {}
            },
        }),
        St: Object.assign(standIn('St'), {BoxLayout: Actor, Label: Actor, Bin: Actor, Icon: Actor}),
    };
    const prefix = moduleSource('fileNames.js');
    const MW = load('menuWidgets.js', '{ShortcutMenuItem, PinnedAppsMenuItem, PlaceMenuItem}', mocks, {prefix});
    const PlaceDisplay = load('placeDisplay.js', '{PlaceInfo, PathInfo, RootInfo}', mocks, {prefix});
    const {BaseMenuLayout} = load('menulayouts/baseMenuLayout.js', '{BaseMenuLayout}',
        {...mocks, MW, PlaceDisplay}, {prefix});

    const layout = Object.create(BaseMenuLayout.prototype);
    Object.assign(layout, {
        appSys: {lookup_app: id => apps[id] ?? null}, _transientItems: new Set(), closeArcMenu() {},
        iconSizeGrid: {size: 40},
    });
    const iconOf = item => item._iconBin.children[0].gicon;
    const click = async item => {
        item.activate({get_time: () => 0});
        await settle();
    };
    return {MW, layout, DisplayType: Constants.DisplayType, opened, commands, timeouts, grids, iconOf, click};
}

const settle = () => new Promise(resolve => setImmediate(resolve));
const never = new Promise(() => {});

const terminal = {
    name: 'Terminal',
    get_icon: () => null,
    get_description: () => null,
};

for (const [description, data, expected] of [
    ['a title is translated', {name: 'Terminal', icon: '', id: 'xterm -e top'}, 'Terminalvenster'],
    ['without a title a command is shown', {name: '', icon: '', id: 'xterm -e top'}, 'xterm -e top'],
    ['with the title missing a command is shown', {id: 'xterm -e top'}, 'xterm -e top'],
    ['without a title an application\'s name is shown', {name: '', icon: '', id: 'terminal.desktop'}, 'Terminalvenster'],
]) {
    test(`shortcut: ${description}`, () => {
        const {MW, layout, DisplayType} = setup({apps: {'terminal.desktop': terminal}});
        const item = new MW.ShortcutMenuItem(layout, data, DisplayType.LIST, false);
        assert.equal(item.label.text, expected);
    });

    test(`pinned app: ${description}`, () => {
        const {MW, layout, DisplayType} = setup({apps: {'terminal.desktop': terminal}});
        const item = new MW.PinnedAppsMenuItem(layout, data, DisplayType.LIST, false);
        assert.equal(item.label.text, expected);
    });
}

test('a pinned app whose title is removed shows its command', () => {
    const {MW, layout, DisplayType} = setup();
    const item = new MW.PinnedAppsMenuItem(layout, {name: 'Terminal', icon: '', id: 'xterm'}, DisplayType.LIST, false);
    item.updateData({name: '', icon: '', id: 'xterm'});
    assert.equal(item.label.text, 'xterm');
});

for (const [description, data, expected] of [
    ['with a title shows it translated', {name: 'Projects', icon: '', id: '/srv/work'}, 'Projecten'],
    ['without a title shows the folder\'s name', {name: '', icon: '', id: '/srv/work'}, 'work'],
    ['with the title missing shows the folder\'s name', {id: '/srv/work'}, 'work'],
]) {
    test(`a shortcut to a folder ${description}`, async () => {
        const {layout, DisplayType} = setup({disk: {'/srv/work': {}}});
        const item = layout.createMenuItem(data, DisplayType.LIST, false);
        assert.equal(item.label.text, expected);
        await settle();
        assert.equal(item.label.text, expected);
    });
}

const LIST = ['LIST', 'BUTTON', 'GRID'];

test('a shortcut to a folder shows the icon of the folder and opens it', async () => {
    const {layout, DisplayType, iconOf, click, opened, commands} = setup({disk: {'/srv/work': {icon: 'folder-music'}}});
    for (const type of LIST) {
        const item = layout.createMenuItem({name: 'Projects', icon: 'chosen', id: '/srv/work'}, DisplayType[type], false);
        await settle();
        assert.equal(iconOf(item), 'folder-music');
        await click(item);
    }
    assert.deepEqual(opened, LIST.map(() => 'file:///srv/work'));
    assert.deepEqual(commands, []);
});

for (const [description, id] of [
    ['a name', 'xterm'],
    ['a name with options', 'xterm -e top'],
    ['a path with options', '/usr/bin/xterm -e /bin/top'],
]) {
    test(`a shortcut to a command given as ${description} shows its title and icon and runs it`, async () => {
        const {layout, DisplayType, iconOf, click, opened, commands} = setup();
        for (const type of LIST) {
            let item = layout.createMenuItem({name: 'Terminal', icon: 'chosen', id}, DisplayType[type], false);
            await settle();
            assert.equal(item.label.text, 'Terminalvenster');
            assert.equal(iconOf(item).name, 'chosen');
            await click(item);

            item = layout.createMenuItem({id}, DisplayType[type], false);
            await settle();
            assert.equal(item.label.text, id);
        }
        assert.deepEqual(commands, LIST.map(() => id));
        assert.deepEqual(opened, []);
    });
}

test('a shortcut to the path of a document or program shows its icon and opens it', async () => {
    const {layout, DisplayType, iconOf, click, opened, commands} = setup({disk: {
        '/srv/manual.pdf': {isFolder: false, icon: 'x-office-document-symbolic'},
        '/opt/app/run': {isFolder: false, icon: 'application-x-executable-symbolic'},
    }});
    const items = ['/srv/manual.pdf', '/opt/app/run'].map(id =>
        layout.createMenuItem({name: 'App', icon: 'chosen', id}, DisplayType.LIST, false));
    await settle();
    assert.equal(iconOf(items[0]), 'x-office-document-symbolic');
    for (const item of items)
        await click(item);
    assert.deepEqual(opened, ['file:///srv/manual.pdf', 'file:///opt/app/run']);
    assert.deepEqual(commands, []);
});

test('a desktop file given by its path is never run, also when it comes after the menu was built', async () => {
    const disk = {};
    const {layout, DisplayType, click, commands} = setup({disk});
    const item = layout.createMenuItem({id: '/srv/share/tool.desktop'}, DisplayType.LIST, false);
    await settle();
    await click(item);
    disk['/srv/share/tool.desktop'] = {isFolder: false};
    await click(item);
    assert.deepEqual(commands, []);
});

test('a program that was not there when the menu was built runs, as it is still a command', async () => {
    const disk = {};
    const {layout, DisplayType, click, opened, commands} = setup({disk});
    const item = layout.createMenuItem({id: '/media/usb/run'}, DisplayType.LIST, false);
    await settle();
    disk['/media/usb/run'] = {isFolder: false};
    await click(item);
    assert.deepEqual(commands, ['/media/usb/run']);
    assert.deepEqual(opened, []);
});

test('a folder that does not answer is shown, and a click asks the file manager for it after 2 seconds', async () => {
    const {layout, DisplayType, click, opened, commands, timeouts} = setup({disk: {'/net/share': never}});
    const titled = layout.createMenuItem({name: 'Projects', id: '/net/share'}, DisplayType.LIST, false);
    const untitled = layout.createMenuItem({id: '/net/share'}, DisplayType.LIST, false);
    assert.equal(titled.label.text, 'Projecten');
    assert.equal(untitled.label.text, 'share');

    await click(titled);
    assert.deepEqual([opened, commands], [[], []]);
    assert.deepEqual(timeouts.map(({interval}) => interval), [2000]);
    timeouts[0].callback();
    await settle();
    assert.deepEqual(opened, ['file:///net/share']);
    assert.deepEqual(commands, []);
});

test('a shortcut follows its folder that comes or goes after the menu was built', async () => {
    const disk = {'/media/usb': undefined};
    const {layout, DisplayType, click, opened, commands} = setup({disk});
    const item = layout.createMenuItem({name: 'Projects', id: '/media/usb'}, DisplayType.LIST, false);
    await settle();
    disk['/media/usb'] = {};
    await click(item);
    assert.deepEqual(opened, ['file:///media/usb']);
    assert.deepEqual(commands, []);
});

test('nothing runs in place of a folder that was replaced or removed, before or after the menu is built', async () => {
    const program = {isFolder: false};
    const disk = {'/srv/our team': {}};
    const {layout, DisplayType, click, opened, commands} = setup({disk});
    const build = () => layout.createMenuItem({name: 'Projects', id: '/srv/our team'}, DisplayType.LIST, false);
    const item = build();
    await settle();
    disk['/srv/our team'] = program;
    await click(item);
    disk['/srv/our team'] = undefined;
    await click(item);

    disk['/srv/our team'] = program;
    const rebuilt = build();
    await settle();
    await click(rebuilt);

    // clicked while the disk has not answered yet what it shows
    let answer;
    disk['/srv/our team'] = new Promise(resolve => {
        answer = resolve;
    });
    const waiting = build();
    await click(waiting);
    answer(program);
    await settle();
    assert.deepEqual(opened, Array(4).fill('file:///srv/our team'));
    assert.deepEqual(commands, []);
});

test('a shortcut in a grid looks like the others in it, whatever it opens', async () => {
    const {layout, DisplayType, grids} = setup({disk: {'/srv/work': {}}});
    for (const id of ['/srv/work', 'xterm -e top', 'ArcMenu_Home'])
        assert.ok(grids.has(layout.createMenuItem({id}, DisplayType.GRID, false)), id);
    for (const id of ['/srv/work', 'xterm -e top'])
        assert.ok(!grids.has(layout.createMenuItem({id}, DisplayType.LIST, false)), id);
});

test('a shortcut to an application that is not installed is not listed', () => {
    const {layout, DisplayType} = setup();
    assert.equal(layout.createMenuItem({name: 'App', id: 'org.example.App.desktop'}, DisplayType.LIST, false).shouldShow, false);
    assert.equal(layout.createMenuItem({name: 'App', id: 'xterm'}, DisplayType.LIST, false).shouldShow, true);
});

test('the places of the system have a name before they answer, and take the one they give', async () => {
    const disk = {'network:///': never, 'recent:///': Promise.resolve({name: 'Zuletzt', icon: 'recent'})};
    const {layout, DisplayType, iconOf} = setup({disk});
    const [network, recent, home] = ['ArcMenu_Network', 'ArcMenu_Recent', 'ArcMenu_Home'].map(id =>
        layout.createMenuItem({id}, DisplayType.LIST, false));
    assert.deepEqual([network, recent, home].map(item => item.label.text), ['Network', 'Recent', 'Home']);
    await settle();
    assert.deepEqual([network, recent, home].map(item => item.label.text), ['Network', 'Zuletzt', 'Home']);
    assert.equal(iconOf(recent), 'recent');
});

test('a list of recent files that arrives after another view was opened is not shown', async () => {
    const {layout} = setup();
    let answer;
    layout.recentFilesManager = {
        getRecentFiles: () => new Promise(resolve => {
            answer = resolve;
        }),
        queryInfoAsync: async uri => ({recentFile: makeFile(uri)}),
    };
    layout._clearActorsFromBox = box => {
        box.children = [];
    };
    const box = new Actor();
    layout.displayRecentFiles(box);
    // The manager answers a cancelled request without a list.
    box.children = ['another view'];
    answer(null);
    await settle();
    assert.deepEqual(box.children, ['another view']);
});

test('the list of recent files shows every file, also with a name that is not valid UTF-8', async () => {
    const {layout} = setup();
    layout._clearActorsFromBox = box => {
        box.children = [];
    };
    const files = ['/home/user/report.txt', '/home/user/caf%E9.txt', '/home/user/m%E9mo/list.txt'];
    layout.recentFilesManager = {
        getRecentFiles: async () => files.map(path => `file://${path}`),
        queryInfoAsync: async uri => ({recentFile: makeFile(uri.replace(/^file:\/\//, ''))}),
    };
    const box = new Actor();
    layout.displayRecentFiles(box);
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(box.children.map(item => item.fileUri), files.map(path => `file://${path}`));
    assert.equal(box.children[0].label.text, 'report.txt');
    assert.equal(box.children[0].folderPath, '/home/user');
    assert.equal(box.children[1].label.text, 'caf%E9.txt');
    assert.equal(box.children[2].label.text, 'list.txt');
});

// Run with: node --test tests/display_update_test.js
// Execute the real layouts, menu items and icon grids with Clutter mocked (see layout_mocks.js).
// Removing an item and adding it again costs its style and its size, and most items are the same
// when the menu opens again or a category is selected again.
// - Items that stay displayed stay where they are.
// - After any change the menu displays what a new menu displays.
// - Items do not slide when a view changes.
import assert from './assert.js';
import {test} from 'node:test';

import {Actor, layoutNames, makeEnvironment, outline, recordMoves} from './layout_mocks.js';

const pins = (...names) => names.map(name => ({id: `${name}.desktop`}));

const makeMenu = (name, options = {}) => makeEnvironment(name, {
    categories: {Office: ['Writer', 'Calc', 'Base'], Tools: ['Files', 'Archiver', 'Editor']},
    mostUsed: ['Files', 'Writer'],
    folders: {Media: ['Calc', 'Files']},
    ...options,
    settings: {'pinned-apps': pins('Files', 'Calc'), ...options.settings},
});

const category = (env, name) => [...env.layout.categoryDirectories.values()].find(item => item.label.text === name);

// What the box displays, without the actors that only hold others.
const texts = actor => outline(actor).map(line => /^\s*\w+ (.+)$/.exec(line)?.[1]).filter(Boolean);

const has = (list, items) => items.filter(item => list.includes(item)).map(item => item.label?.text ?? `${item}`);

const names = items => items.map(item => item.label?.text);

// Allocates a shown grid, and lists the items that would slide to their place.
function sliding(grid) {
    const slides = [];
    for (const item of grid.getItems()) {
        Object.assign(item, {
            opacity: 255, allocation: {equal: () => false}, has_allocation: () => true, allocate() {},
            get_preferred_size: () => [10, 10, 10, 10], get_preferred_width: () => [10, 10], get_preferred_height: () => [10, 10],
            save_easing_state: () => slides.push(item.label?.text), set_easing_mode() {}, set_easing_delay() {},
            restore_easing_state() {},
        });
    }
    grid.layout_manager.vfunc_allocate(grid);
    return slides;
}

const views = env => outline(env.layout.applicationsBox).join('\n');

// An actor and all it holds.
const everything = actor => [actor, ...actor.get_children().flatMap(everything)];

// The grids keep three lists of their items: these are the same, in the same order. Whatever is
// displayed is alive.
function checkGrids(env) {
    const {layout} = env;
    for (const grid of [layout.applicationsGrid, layout._pinnedAppsGrid, layout.shortcutsGrid].filter(Boolean)) {
        const items = grid.getItems();
        const children = grid.get_children();
        assert.equal(names(children).join(), names(items).join());
        assert.ok(items.every((item, index) => item === children[index]), 'the items are the actors, in order');
        assert.equal(new Set(items).size, items.length, 'each item is there once');
        assert.ok(items.every(item => !item.destroyed), 'no item is destroyed');
    }
    assert.ok(everything(layout.applicationsBox).every(actor => !actor.destroyed));
}

for (const name of layoutNames) {
    test(`${name}: opening the menu again leaves the items where they are`, () => {
        const env = makeMenu(name, {settings: {'application-shortcuts': pins('Writer', 'Editor')}});
        const {layout} = env;
        layout.setDefaultMenuView();
        layout.setDefaultMenuView();
        const before = views(env);
        const items = [...layout.applicationsGrid.getItems(), ...layout._pinnedAppsGrid.getItems(),
            ...layout.categoryDirectories?.values() ?? []];
        const shown = everything(layout);

        const {added, removed} = recordMoves(() => layout.setDefaultMenuView());

        assert.deepEqual(has(removed, items), []);
        assert.deepEqual(has(added, items), []);
        assert.equal(has(removed, [layout.applicationsGrid, layout._pinnedAppsGrid]).length, 0, 'the grids stay');
        // Some layouts make labels or the items of the frequent apps again. All else stays in place.
        const stillShown = new Set(everything(layout));
        const kept = shown.filter(actor => stillShown.has(actor));
        assert.deepEqual(has(removed, kept), []);
        assert.deepEqual(has(added, kept), []);
        if (['raven', 'unity', 'eleven'].includes(name))
            assert.ok(kept.includes(layout.shortcutsBox), 'the shortcuts stay');
        if (['raven', 'unity'].includes(name))
            assert.deepEqual(has(kept, layout.shortcutsGrid.getItems()), ['Writer', 'Editor']);
        assert.equal(views(env), before);
        checkGrids(env);
    });

    if (name === 'pop')
        continue;

    test(`${name}: selecting the same category again leaves its items where they are`, () => {
        const env = makeMenu(name);
        const {layout} = env;
        layout.setDefaultMenuView();
        category(env, 'Office').displayAppList();
        const items = layout.applicationsGrid.getItems().slice();
        assert.deepEqual(items.map(item => item.label.text), ['Base', 'Calc', 'Writer']);

        const {added, removed} = recordMoves(() => category(env, 'Office').displayAppList());

        assert.deepEqual(has(removed, [...items, layout.applicationsGrid]), []);
        assert.deepEqual(has(added, [...items, layout.applicationsGrid]), []);
        assert.deepEqual(layout.applicationsGrid.getItems().map(item => item.label.text), ['Base', 'Calc', 'Writer']);
    });

    test(`${name}: another category displays its own items, in order`, () => {
        const env = makeMenu(name);
        const {layout} = env;
        layout.setDefaultMenuView();
        category(env, 'Office').displayAppList();
        category(env, 'Tools').displayAppList();

        assert.deepEqual(layout.applicationsGrid.getItems().map(item => item.label.text), ['Archiver', 'Editor', 'Files']);
        // The keyboard navigation follows the actors.
        assert.deepEqual(layout.applicationsGrid.get_children().map(item => item.label.text), ['Archiver', 'Editor', 'Files']);
        assert.ok(layout.applicationsBox.contains(layout.applicationsGrid));
    });
}

// Pop has folders instead of the categories, and updates them on its own when applications change.
const reload = layout => layout._redisplay ? layout._redisplay() : layout.reloadApplications();

// Each change is made while the menu is closed, after the menu has displayed something else.
const changes = {
    'an application was installed': {
        make(env) {
            env.getApp('Browser');
            env.categories.Tools.push('Browser');
            reload(env.layout);
        },
        options: {categories: {Office: ['Writer', 'Calc', 'Base'], Tools: ['Files', 'Archiver', 'Editor', 'Browser']}},
    },
    'an application was removed': {
        make(env) {
            env.categories.Office.splice(1, 1);
            reload(env.layout);
        },
        options: {categories: {Office: ['Writer', 'Base'], Tools: ['Files', 'Archiver', 'Editor']}},
    },
    'the pinned applications changed': {
        make(env) {
            env.values['pinned-apps'] = pins('Editor', 'Calc', 'Files');
            env.layout.loadPinnedApps();
        },
        options: {settings: {'pinned-apps': pins('Editor', 'Calc', 'Files')}},
    },
    'no application is pinned any more': {
        make(env) {
            env.values['pinned-apps'] = [];
            env.layout.loadPinnedApps();
        },
        options: {settings: {'pinned-apps': []}},
    },
    'other applications are used most': {
        make(env) {
            env.mostUsed = ['Editor', 'Base', 'Calc'];
        },
        options: {mostUsed: ['Editor', 'Base', 'Calc']},
    },
    'applications are grouped by letter': {
        make(env) {
            env.values['group-apps-alphabetically-list-layouts'] = true;
            env.values['group-apps-alphabetically-grid-layouts'] = true;
        },
        options: {settings: {'group-apps-alphabetically-list-layouts': true, 'group-apps-alphabetically-grid-layouts': true}},
    },
    'nothing changed': {make() {}, options: {}},
};

const letters = {'group-apps-alphabetically-list-layouts': true, 'group-apps-alphabetically-grid-layouts': true};

// The settings that choose what a layout displays when it opens, with all their values.
const shortcuts = {'application-shortcuts': pins('Editor', 'Base')};
const homeScreens = [true, false].map(value => ({'enable-unity-homescreen': value, ...shortcuts}));
const startViews = {
    arcmenu: [0, 1, 2, 3, 4].map(value => ({'default-menu-view': value})),
    az: [0, 1].map(value => ({'default-menu-view-az': value})),
    eleven: [false, true].map(value => ({'eleven-show-frequent-apps': value})),
    raven: homeScreens,
    redmond: [0, 1].map(value => ({'default-menu-view-redmond': value})),
    runner: [0, 1, 2].map(value => ({'default-menu-view-runner': value})),
    tognee: [0, 1].map(value => ({'default-menu-view-tognee': value})),
    unity: homeScreens,
    windows: [[false, false], [false, true], [true, false], [true, true]].map(([pinned, frequent]) =>
        ({'windows-show-pinned-apps': pinned, 'windows-show-frequent-apps': frequent})),
};

for (const name of layoutNames) {
    for (const [change, {make, options}] of Object.entries(changes)) {
        test(`${name}: after ${change}, the menu displays what a new menu displays`, () => {
            for (const settings of [{}, letters, ...startViews[name] ?? []]) {
                const env = makeMenu(name, {settings});
                env.layout.setDefaultMenuView();
                if (name !== 'pop')
                    category(env, 'Tools').displayAppList();
                env.layout.searchEntry.set_text('a');
                env.layout.searchEntry.clearWithoutSearchChangeEvent();
                env.layout.setDefaultMenuView();
                make(env);
                env.layout.setDefaultMenuView();

                const other = makeMenu(name, {...options, settings: {...settings, ...options.settings}});
                other.layout.setDefaultMenuView();

                assert.equal(views(env), views(other));
                assert.ok(!views(env).includes('order of the actors differs'));
                checkGrids(env);
                assert.deepEqual(texts(env.layout.categoriesBox ?? new Actor()), texts(other.layout.categoriesBox ?? new Actor()));
                if (name === 'pop')
                    continue;

                category(env, 'Tools').displayAppList();
                category(other, 'Tools').displayAppList();
                assert.equal(views(env), views(other));
            }
        });
    }
}

/**
 * @param {object} env the menu
 * @returns {boolean} whether the menu holds the item where the arrow keys start, if there is one
 */
function startIsDisplayed({layout}) {
    return !layout.activeMenuItem || layout.contains(layout.activeMenuItem);
}

// These layouts follow the setting while they exist. The menu is made again for the other settings.
for (const name of ['az', 'eleven', 'raven', 'runner', 'unity']) {
    test(`${name}: with another start view, the menu displays what a new menu displays`, () => {
        for (const from of startViews[name]) {
            for (const to of startViews[name]) {
                const env = makeMenu(name, {settings: from});
                env.layout.setDefaultMenuView();
                Object.entries(to).forEach(([key, value]) => env.change(key, value));
                env.layout.setDefaultMenuView();
                const other = makeMenu(name, {settings: to});
                other.layout.setDefaultMenuView();
                assert.equal(views(env), views(other));
                checkGrids(env);
            }
        }
    });
}

for (const name of layoutNames.filter(item => item !== 'pop')) {
    test(`${name}: whatever the menu displayed before, a view displays the same`, async () => {
        const open = env => env.layout.setDefaultMenuView();
        const office = env => category(env, 'Office').displayAppList();
        const tools = env => category(env, 'Tools').displayAppList();
        // Selecting something ends the search first.
        const select = display => env => {
            env.layout.searchEntry.clearWithoutSearchChangeEvent();
            return display(env);
        };
        const pinned = select(env => env.layout.displayPinnedApps());
        const all = select(env => {
            env.layout.activeCategoryName = 'All Programs';
            env.layout.displayAllApps();
        });
        const search = env => env.layout.searchEntry.set_text('a');
        const endSearch = env => env.layout.searchEntry.set_text('');
        const recent = select(async env => {
            env.layout._loadRecentFiles();
            env.layout.displayRecentFiles();
            await new Promise(setImmediate);
        });
        // During a search the arrow keys start at the top result.
        const start = env => env.layout.searchEntry.isEmpty() ? env.layout.activeMenuItem?.label?.text : 'top result';
        const shown = env => `${views(env)}\narrow keys: ${start(env)}`;
        const steps = [pinned, office, all, pinned, recent, pinned, office, recent, tools, recent, all, search, office,
            search, pinned, search, all, search, recent, search, endSearch, tools, search, open, all, open, recent, open]
            // The pinned applications of these two have a place of their own.
            .filter(step => step !== pinned || !['insider', 'windows'].includes(name));
        for (const settings of [{}, letters, ...startViews[name] ?? []]) {
            const env = makeMenu(name, {settings});
            env.recentFiles = ['/home/a.txt', '/home/b.txt'];
            open(env);
            const expected = new Map();
            for (const [index, step] of steps.entries()) {
                await step(env);

                if (!expected.has(step)) {
                    const other = makeMenu(name, {settings});
                    other.recentFiles = [...env.recentFiles];
                    open(other);
                    await step(other);
                    expected.set(step, shown(other));
                }
                assert.equal(shown(env), expected.get(step), `step ${index}`);
                assert.ok(startIsDisplayed(env), `step ${index}: the arrow keys start at a displayed item`);
                checkGrids(env);
            }
        }
    });
}

for (const name of layoutNames) {
    test(`${name}: the menu opens scrolled to the top, with its first item active`, () => {
        const env = makeMenu(name);
        const {layout} = env;
        layout.setDefaultMenuView();
        const first = layout.activeMenuItem;
        if (name !== 'pop')
            category(env, 'Office').displayAppList();
        const {verticalAdjustment} = layout.applicationsBox.parent;
        verticalAdjustment.set_value(120);
        layout.activeMenuItem = null;

        layout.setDefaultMenuView();
        assert.equal(verticalAdjustment.value, 0);
        // Runner lists nothing until there is a search text.
        assert.equal(!first, name === 'runner');
        // Windows makes the items of the frequent apps for each display.
        assert.ok(layout.activeMenuItem === first || name === 'windows');
        assert.equal(layout.activeMenuItem?.label?.text, first?.label?.text);
    });

    test(`${name}: the items do not slide when the menu opens or a category is selected`, () => {
        const env = makeMenu(name);
        const {layout} = env;
        const grids = [layout.applicationsGrid, layout._pinnedAppsGrid];
        layout.setDefaultMenuView();
        grids.forEach(sliding);

        // The pinned applications change while the menu is closed.
        env.values['pinned-apps'] = pins('Editor', 'Calc', 'Files');
        layout.loadPinnedApps();
        layout.setDefaultMenuView();
        for (const grid of grids.filter(item => layout.applicationsBox.contains(item)))
            assert.deepEqual(sliding(grid), []);

        if (name === 'pop')
            return;
        for (const next of ['Office', 'Tools', 'Office']) {
            category(env, next).displayAppList();
            assert.deepEqual(sliding(layout.applicationsGrid), []);
        }
    });
}

for (const name of ['eleven', 'raven', 'unity']) {
    test(`${name}: the arrow keys start at the first application, above the shortcuts`, () => {
        for (const settings of startViews[name]) {
            const {layout} = makeMenu(name, {settings});
            const firstApp = settings['enable-unity-homescreen'] === false ? 'Archiver' : 'Files';
            layout.setDefaultMenuView();
            assert.equal(layout.activeMenuItem?.label.text, firstApp);
            category({layout}, 'Office').displayAppList();
            assert.equal(layout.activeMenuItem?.label.text, 'Base');
            layout.setDefaultMenuView();
            assert.equal(layout.activeMenuItem?.label.text, firstApp);
        }
    });
}

for (const name of layoutNames) {
    test(`${name}: a search leaves no undisplayed item where the arrow keys start`, () => {
        for (const settings of startViews[name] ?? [{}]) {
            const env = makeMenu(name, {settings});
            const {layout} = env;
            const search = () => {
                layout.searchEntry.set_text('a');
                assert.ok(layout.applicationsBox.contains(layout.searchResults));
                assert.ok(startIsDisplayed(env));
                layout.searchEntry.set_text('ab');
                assert.ok(startIsDisplayed(env));
            };
            layout.setDefaultMenuView();
            const first = layout.activeMenuItem?.label?.text;
            search();
            layout.searchEntry.set_text('');
            assert.equal(layout.activeMenuItem?.label?.text, first, 'the end of the search');

            if (name === 'pop')
                continue;
            category(env, 'Office').displayAppList();
            search();
        }
    });
}

test('a search keeps the category beside it where the arrow keys start', () => {
    const env = makeMenu('enterprise');
    const {layout} = env;
    layout.setDefaultMenuView();
    const office = category(env, 'Office');
    assert.ok(layout.contains(office) && !layout.applicationsBox.contains(office));
    layout.activeMenuItem = office;
    layout.searchEntry.set_text('a');
    assert.ok(layout.activeMenuItem === office);
});

test('a pinned application that is dragged to another place slides there', () => {
    const env = makeMenu('enterprise');
    const grid = env.layout._pinnedAppsGrid;
    env.layout.displayPinnedApps();
    sliding(grid);

    grid.moveItem(grid.getItemAt(0), 1);
    assert.deepEqual(sliding(grid), ['Calc', 'Files']);
    assert.deepEqual(names(grid.get_children()), ['Calc', 'Files'], 'the keyboard navigation follows');
    grid.moveItem(grid.getItemAt(1), 0);
    assert.deepEqual(names(grid.getItems()), ['Files', 'Calc']);
    assert.deepEqual(names(grid.get_children()), ['Files', 'Calc']);
});

for (const name of layoutNames.filter(item => item !== 'pop')) {
    test(`${name}: an application that is in a category twice is displayed once`, () => {
        const env = makeMenu(name, {categories: {Office: ['Writer', 'Calc', {Drawing: ['Calc', 'Base']}], Tools: ['Files']}});
        env.layout.setDefaultMenuView();
        for (let i = 0; i < 2; i++) {
            category(env, 'Office').displayAppList();
            assert.deepEqual(names(env.layout.applicationsGrid.getItems()), ['Base', 'Calc', 'Writer']);
            checkGrids(env);
            category(env, 'Tools').displayAppList();
            assert.deepEqual(names(env.layout.applicationsGrid.getItems()), ['Files']);
        }
    });
}

// Media holds Calc and Files, the Library Home all other applications.
for (const [title, settings, expected] of [
    ['with letters', letters, {
        first: 'A Archiver B Base E Editor W Writer',
        installed: 'A Archiver B Base Browser E Editor W Writer',
        uninstalled: 'A Archiver B Base Browser W Writer',
        moved: 'A Archiver B Base Browser C Calc W Writer',
    }],
    ['without letters', {}, {
        first: 'Archiver Base Editor Writer',
        installed: 'Archiver Base Browser Editor Writer',
        uninstalled: 'Archiver Base Browser Writer',
        moved: 'Archiver Base Browser Calc Writer',
    }],
]) {
    test(`pop: applications change while the Library Home is shown ${title}`, () => {
        const env = makeMenu('pop', {settings});
        const {layout} = env;
        const grid = layout.applicationsGrid;
        layout.setDefaultMenuView();
        const check = text => {
            assert.equal(grid.getItems().map(item => item.headerCharacter ?? item.label.text).join(' '), text);
            checkGrids(env);
        };
        check(expected.first);
        const [archiver, writer] = ['Archiver', 'Writer'].map(text => grid.getItems().find(item => item.label?.text === text));

        env.getApp('Browser');
        const {added, removed} = recordMoves(() => layout._redisplay());
        check(expected.installed);
        assert.deepEqual(has([...removed, ...added], [archiver, writer]), []);

        env.uninstall('Editor');
        layout._redisplay();
        check(expected.uninstalled);

        env.folders.Media = ['Files'];
        layout._redisplay();
        check(expected.moved);

        env.folders.Media = ['Files', 'Calc'];
        layout._redisplay();
        check(expected.uninstalled);
        assert.equal(layout.activeCategoryItem.folder_name, 'Library Home');
    });
}

// Only the Library Home has letters.
for (const [title, settings] of [['with letters', letters], ['without letters', {}]]) {
    test(`pop: applications change while another folder is shown ${title}`, () => {
        const env = makeMenu('pop', {settings});
        const {layout} = env;
        const grid = layout.applicationsGrid;
        layout.setDefaultMenuView();
        layout._folders.get('Media').activate();
        const check = (...expected) => {
            assert.equal(layout.activeCategoryItem.folder_name, 'Media');
            assert.deepEqual(grid.getItems().map(item => item.headerCharacter ?? item.label.text), expected);
            checkGrids(env);
        };
        check('Calc', 'Files');

        env.getApp('Browser');
        const {added, removed} = recordMoves(() => layout._redisplay());
        assert.deepEqual(has([...added, ...removed], grid.getItems()), []);
        check('Calc', 'Files');

        // A folder keeps the order the user gave it.
        env.folders.Media = ['Files', 'Calc', 'Browser'];
        layout._redisplay();
        check('Files', 'Calc', 'Browser');

        env.uninstall('Calc');
        layout._redisplay();
        check('Files', 'Browser');
    });
}

test('letters: they stay with an unchanged list, and the jump list follows a changed one', () => {
    const env = makeMenu('enterprise', {settings: {'group-apps-alphabetically-grid-layouts': true}});
    const {layout} = env;
    const added = [];
    const jumpList = layout._bucketJumpListDialog;
    jumpList.clearAll = () => added.splice(0);
    jumpList.addBucketChar = (character, header) => added.push({character, header});
    const letters = () => layout.applicationsGrid.getItems().filter(item => item.headerCharacter);
    const check = expected => {
        assert.equal(letters().map(item => item.headerCharacter).join(''), expected);
        assert.equal(added.map(({character}) => character).join(''), expected);
        assert.ok(added.every(({header}, index) => header === letters()[index] && !header.destroyed));
    };

    layout.displayAllApps();
    check('ABCEFW');
    const before = letters();
    layout.displayAllApps();
    check('ABCEFW');
    assert.ok(letters().every((item, index) => item === before[index]));

    // A category has no letters, and those of the list before it do not stay alive.
    category(env, 'Office').displayAppList();
    assert.equal(letters().length, 0);
    assert.ok(before.every(item => item.destroyed));

    layout.displayAllApps();
    check('ABCEFW');

    env.values['group-apps-alphabetically-grid-layouts'] = false;
    layout.displayAllApps();
    assert.equal(letters().length, 0);
    assert.deepEqual(names(layout.applicationsGrid.getItems()), ['Archiver', 'Base', 'Calc', 'Editor', 'Files', 'Writer']);
});

test('recent files do not stay alive when another view replaces them', async () => {
    const env = makeMenu('enterprise');
    env.recentFiles = ['/home/a.txt', '/home/b.txt'];
    const {layout} = env;
    layout.setDefaultMenuView();
    layout._loadRecentFiles();
    layout.displayRecentFiles();
    await new Promise(setImmediate);
    const files = [...layout.applicationsBox.get_children()];
    assert.deepEqual(names(files), ['a.txt', 'b.txt']);
    assert.ok(!layout.applicationsBox.contains(layout.applicationsGrid));

    category(env, 'Office').displayAppList();
    assert.ok(files.every(item => item.destroyed));
    assert.deepEqual(names(layout.applicationsGrid.getItems()), ['Base', 'Calc', 'Writer']);
    assert.ok(layout.applicationsBox.contains(layout.applicationsGrid));
});

test('the dialog of a pinned folder shows its applications in order, and keeps the ones it has', () => {
    const env = makeMenu('enterprise');
    const {FolderDialog, ApplicationMenuItem} = env.MW;
    const dialog = new FolderDialog(new Actor(), env.layout);
    const [a, b, c] = ['Files', 'Calc', 'Writer'].map(name => new ApplicationMenuItem(env.layout, env.getApp(name)));
    dialog.populateMenu([a, b]);
    const {added, removed} = recordMoves(() => dialog.populateMenu([c, b]));
    assert.deepEqual(names(dialog._grid.getItems()), ['Writer', 'Calc']);
    assert.deepEqual(names(dialog._grid.get_children()), ['Writer', 'Calc']);
    assert.deepEqual(names(removed), ['Files']);
    assert.deepEqual(names(added), ['Writer']);
    dialog.populateMenu([]);
    assert.equal(dialog._grid.get_n_children(), 0);
});

test('a grid shows the items it is given, once each and in order', () => {
    const {layout} = makeMenu('enterprise');
    const IconGrid = layout.applicationsGrid.constructor;
    const [grid, other] = [new IconGrid({}), new IconGrid({})];
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(text => Object.assign(new Actor(), {label: {text}, visible: true}));
    const check = (expected, shownIn = grid) => {
        assert.equal(names(shownIn.getItems()).join(''), expected);
        assert.equal(names(shownIn.get_children()).join(''), expected);
        assert.equal(names(shownIn.layout_manager._getVisibleChildren()).join(''), expected.replace('d', ''));
    };
    d.visible = false;

    for (const items of [[a, b, c], [c, b, a], [b], [], [a, d, c], [d, a, c, b], [b, b, a, b]]) {
        grid.setItems(items);
        check(names([...new Set(items)]).join(''));
    }

    // An item is in one grid at a time.
    other.setItems([a, c]);
    check('b');
    check('ac', other);
    // Destroyed items leave the grid, and the ones that left it do not come back.
    a.destroy();
    check('c', other);
    other.setItems([c, b]);
    check('');
    check('cb', other);
    b.destroy();
    check('c', other);
    // Items added one by one take their place among the others.
    grid.addItem(d);
    other.addItem(Object.assign(new Actor(), {label: {text: 'e'}, visible: true}), 0);
    check('ec', other);
});

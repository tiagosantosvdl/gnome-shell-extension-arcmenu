// Run by tests/preferences_test.js, from a copy of src/ with compiled schemas.
// Prints one JSON line for each check: {name} or {name, error}.
import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [dir] = ARGV;
const report = line => print(JSON.stringify(line));

if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory')
    throw new Error('These checks change settings: run them with GSETTINGS_BACKEND=memory');

Adw.init();

// The dialogs are used without appearing on the desktop
Gtk.Window.prototype.show = () => {};
Gtk.Window.prototype.present = () => {};

String.prototype.format = imports.format.format;

const Constants = await import(`file://${dir}/constants.js`);
const {AboutPage} = await import(`file://${dir}/settings/aboutPage.js`);
const {GeneralPage, HotkeyDialog} = await import(`file://${dir}/settings/generalPage.js`);
const {MenuButtonPage} = await import(`file://${dir}/settings/menuButtonPage.js`);
const {MenuPage} = await import(`file://${dir}/settings/menuPage.js`);
const {FineTunePage} = await import(`file://${dir}/settings/menuSettings/fineTunePage.js`);
const {ListOtherPage} = await import(`file://${dir}/settings/menuSettings/listOtherPage.js`);
const {ListPinnedPage} = await import(`file://${dir}/settings/menuSettings/listPinnedPage.js`);
const {SearchOptionsPage} = await import(`file://${dir}/settings/menuSettings/searchOptionsPage.js`);
const {ThemePage} = await import(`file://${dir}/settings/menuSettings/themePage.js`);
const {ManageThemesDialog} = await import(`file://${dir}/settings/menuSettings/themingDialog.js`);
const {DragRow, EditEntriesBox} = await import(`file://${dir}/prefsWidgets.js`);
const {VisualSettingsPage} = await import(`file://${dir}/settings/menuSettings/visualSettings.js`);

const metadata = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${dir}/metadata.json`)[1]));
const schemaSource = Gio.SettingsSchemaSource.new_from_directory(`${dir}/schemas`,
    Gio.SettingsSchemaSource.get_default(), false);
const settingsSchema = schemaSource.lookup('org.gnome.shell.extensions.arcmenu', false);
const settings = new Gio.Settings({settings_schema: settingsSchema});
const extension = {path: dir, dir: Gio.File.new_for_path(dir), metadata, getSettings: () => settings};

const keys = settingsSchema.list_keys();
const {PINNED_APPS, DIRECTORIES, APPLICATIONS, CONTEXT_MENU, POWER_OPTIONS, EXTRA_CATEGORIES, QUICK_LINKS} =
    Constants.MenuSettingsListType;

/** Let GTK finish what it does in idle callbacks. */
function flush() {
    const context = GLib.MainContext.default();
    for (let i = 0; i < 200 && context.pending(); i++)
        context.iteration(false);
}

/** @returns {object} the settings with a value of the user */
function userValues() {
    const values = {};
    for (const key of keys) {
        const value = settings.get_user_value(key);
        if (value)
            values[key] = value.print(false);
    }
    return values;
}

function equal(actual, expected, what) {
    const [a, b] = [actual, expected].map(value => JSON.stringify(value));
    if (a !== b)
        throw new Error(`${what}: ${a}, expected ${b}`);
}

function check(name, run) {
    keys.forEach(key => settings.reset(key));
    try {
        run();
        report({name});
    } catch (e) {
        report({name, error: `${e.message}\n${e.stack}`});
    }
}

function* widgets(widget) {
    yield widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
        yield* widgets(child);
}
const findAll = (widget, type) => [...widgets(widget)].filter(child => child instanceof type);
const findRow = (page, title, type = Adw.PreferencesRow) =>
    findAll(page, type).find(row => row.title === title) ?? (() => {
        throw new Error(`No row '${title}'`);
    })();
const subPage = (Page, listType) =>
    new Page(extension, settings, {title: 'Page', ...listType === undefined ? {} : {list_type: listType}});
const set = (key, type, value) => settings.set_value(key, new GLib.Variant(type, value));
const get = key => settings.get_value(key).recursiveUnpack();
/** @returns {string} the title that a row shows */
const shownTitle = row => findAll(row, Gtk.Label).find(label => label.has_css_class('title')).get_text();
const press = (widget, label) => findAll(widget, Gtk.Button).find(button => button.label === label).emit('clicked');

/** @returns {Array} what the rows and controls of a page show */
function pageState(page) {
    const shown = [];
    let title = '';
    for (const widget of widgets(page)) {
        if (widget instanceof Adw.PreferencesRow) {
            title = widget.title;
            shown.push([title, 'visible', widget.visible], [title, 'sensitive', widget.sensitive]);
        }
        if (widget instanceof Gtk.Switch)
            shown.push([title, 'switch', widget.active, widget.sensitive]);
        else if (widget instanceof Gtk.SpinButton)
            shown.push([title, 'number', widget.value, widget.sensitive]);
        else if (widget instanceof Gtk.Entry)
            shown.push([title, 'text', widget.text]);
        else if (widget instanceof Gtk.ColorButton)
            shown.push([title, 'colour', widget.rgba.to_string(), widget.sensitive]);
        else if (widget instanceof Gtk.DropDown || widget instanceof Adw.ComboRow)
            shown.push([title, 'choice', widget.selected]);
        else if (widget instanceof Adw.ExpanderRow)
            shown.push([title, 'expander', widget.enable_expansion]);
    }
    return shown;
}

// ---- Opening the preferences ----

check('opening the preferences stores nothing', () => {
    const changed = [];
    const id = settings.connect('changed', (_settings, key) => changed.push(key));
    new GeneralPage(extension, settings, null);
    new MenuPage(extension, settings, null);
    new MenuButtonPage(extension, settings);
    flush();
    settings.disconnect(id);
    equal(userValues(), {}, 'values of the user');
    equal(changed, [], 'changed settings');
});

check('opening the preferences keeps the settings of the user', () => {
    settings.set_boolean('override-menu-theme', true);
    settings.set_string('menu-item-active-fg-color', 'rgb(1,2,3)');
    settings.set_int('icon-size-apps', 40);
    settings.set_int('icon-size-categories', Constants.IconSizes.HIDDEN);
    set('icon-size-grid', 'a{si}', {width: 100, height: 101, size: 33});
    set('menu-arrow-rise', '(bi)', [true, 9]);
    set('menu-button-border-radius', '(bi)', [false, 3]);
    settings.set_enum('menu-button-appearance', Constants.MenuButtonAppearance.NONE);
    const before = userValues();
    new GeneralPage(extension, settings, null);
    new MenuPage(extension, settings, null);
    new MenuButtonPage(extension, settings);
    flush();
    equal(userValues(), before, 'values of the user');
});

// ---- Reset buttons ----

const changeEverything = () => {
    for (const key of keys) {
        const value = settings.get_value(key);
        const type = value.get_type_string();
        const [kind, limits] = settingsSchema.get_key(key).get_range().recursiveUnpack();
        if (kind === 'enum') {
            settings.set_string(key, limits.find(nick => nick !== value.unpack()));
        } else if (type === 'b') {
            settings.set_boolean(key, !value.unpack());
        } else if (type === 'i') {
            const next = value.unpack() + 1;
            settings.set_int(key, kind === 'range' && next > limits[1] ? value.unpack() - 1 : next);
        } else if (type === '(bi)') {
            const [enabled, number] = value.deepUnpack();
            set(key, type, [!enabled, number + 1]);
        } else if (type === '(bs)') {
            const [enabled] = value.deepUnpack();
            set(key, type, [!enabled, 'rgb(1,2,3)']);
        } else if (type === 'a(ib)') {
            set(key, type, value.deepUnpack().reverse().map(([id, shown]) => [id, !shown]));
        } else if (type === 'aa{ss}') {
            set(key, type, [{id: 'org.example.One.desktop'}, {id: 'org.example.Two.desktop'}]);
        } else if (key === 'icon-size-grid') {
            set(key, type, {width: 100, height: 101, size: 33});
        } else if (key === 'recently-installed-apps') {
            settings.set_strv(key, ['org.example.One.desktop']);
        } else if (type === 's') {
            settings.set_string(key, key.endsWith('-color') ? 'rgb(1,2,3)' : 'Changed');
        }
    }
};

// The settings that each page shows, except the list of recently installed apps, which has a button of its own
const resetPages = {
    'Menu Visual Appearance': [() => subPage(VisualSettingsPage), ['menu-height', 'left-panel-width',
        'right-panel-width', 'menu-width-adjustment', 'force-menu-location', 'menu-arrow-rise', 'icon-size-grid',
        'icon-size-apps', 'icon-size-shortcuts', 'icon-size-categories', 'icon-size-buttons', 'icon-size-misc']],
    'Fine Tune': [() => subPage(FineTunePage), ['icon-style-categories', 'icon-style-shortcuts', 'icon-style-buttons',
        'scrollview-fade-effect', 'scrollbars-visible', 'scrollbars-overlay', 'apps-show-extra-details',
        'apps-show-generic-names', 'show-hidden-recent-files', 'show-recently-installed-apps', 'show-tooltips',
        'show-category-sub-menus', 'group-apps-alphabetically-list-layouts', 'group-apps-alphabetically-grid-layouts',
        'multi-lined-labels', 'activate-on-launch', 'keep-open-on-ctrl-click']],
    'Search Options': [() => subPage(SearchOptionsPage), ['search-hidden', 'show-search-result-details',
        'highlight-search-result-terms', 'max-search-results', 'search-entry-border-radius',
        'search-provider-open-windows', 'search-provider-recent-files']],
    'Menu Button': [() => new MenuButtonPage(extension, settings), ['menu-button-appearance', 'menu-button-text',
        'menu-button-padding', 'menu-button-position-offset', 'menu-button-icon', 'menu-button-icon-size',
        'menu-button-left-click-action', 'menu-button-right-click-action', 'menu-button-middle-click-action',
        'menu-button-fg-color', 'menu-button-bg-color', 'menu-button-hover-fg-color', 'menu-button-hover-bg-color',
        'menu-button-active-fg-color', 'menu-button-active-bg-color', 'menu-button-border-radius',
        'menu-button-border-width', 'menu-button-border-color']],
    'Pinned Apps': [() => subPage(ListPinnedPage, PINNED_APPS), ['pinned-apps']],
    'Directory Shortcuts': [() => subPage(ListPinnedPage, DIRECTORIES), ['directory-shortcuts']],
    'Application Shortcuts': [() => subPage(ListPinnedPage, APPLICATIONS), ['application-shortcuts']],
    'Context Menu': [() => subPage(ListPinnedPage, CONTEXT_MENU), ['context-menu-items']],
    'Power Options': [() => subPage(ListOtherPage, POWER_OPTIONS), ['power-options', 'power-display-style']],
    'Extra Categories': [() => subPage(ListOtherPage, EXTRA_CATEGORIES), ['extra-categories']],
    'Quick Links': [() => subPage(ListOtherPage, QUICK_LINKS), ['arcmenu-extra-categories-links']],
};

for (const [name, [create, own]] of Object.entries(resetPages)) {
    check(`the reset button of ${name} removes the values of the user`, () => {
        changeEverything();
        const page = create();
        flush();
        const expected = userValues();
        for (const key of own) {
            equal(key in expected, true, `${key} was changed`);
            delete expected[key];
        }
        page.restoreDefaults();
        flush();
        equal(userValues(), expected, 'values of the user');
    });

    check(`after its reset button, ${name} shows what it shows when opened`, () => {
        changeEverything();
        const page = create();
        flush();
        const changed = pageState(page);
        page.restoreDefaults();
        flush();
        const opened = create();
        flush();
        equal(pageState(page), pageState(opened), 'page');
        if (JSON.stringify(changed) === JSON.stringify(pageState(opened)))
            throw new Error('The page showed the defaults already');
    });
}

check('the reset buttons show the defaults of the administrator', () => {
    changeEverything();
    const visual = subPage(VisualSettingsPage);
    const button = new MenuButtonPage(extension, settings);
    const power = subPage(ListOtherPage, POWER_OPTIONS);
    const categories = subPage(ListOtherPage, EXTRA_CATEGORIES);
    [visual, button, power, categories].forEach(page => page.restoreDefaults());
    flush();

    equal(findAll(findRow(visual, 'Height'), Gtk.SpinButton)[0].value, 700, 'menu height');
    equal(findAll(findRow(button, 'Icon Size'), Gtk.SpinButton)[0].value, 26, 'menu button icon size');
    const radius = findRow(button, 'Border Radius');
    equal([findAll(radius, Gtk.Switch)[0].active, findAll(radius, Gtk.SpinButton)[0].value], [true, 12], 'radius');
    equal(power.powerDisplayStyleRow.selected, settings.get_enum('power-display-style'), 'power display style');
    equal(categories.frameRows.map(row => [row.setting_type, row.switch_active]),
        [[0, true], [1, true], [3, false], [2, true], [4, false]], 'extra categories');
});

// ---- Changes by the user ----

check('a switch and its number are stored together', () => {
    const page = new MenuButtonPage(extension, settings);
    const row = findRow(page, 'Border Radius');
    findAll(row, Gtk.SpinButton)[0].value = 7;
    equal(get('menu-button-border-radius'), [true, 7], 'after changing the number');
    findAll(row, Gtk.Switch)[0].active = false;
    equal(get('menu-button-border-radius'), [false, 7], 'after switching off');
    equal(findAll(row, Gtk.SpinButton)[0].sensitive, false, 'number can be changed while off');
});

check('the display style of the menu button is shown and stored', () => {
    settings.set_enum('menu-button-appearance', Constants.MenuButtonAppearance.NONE);
    const page = new MenuButtonPage(extension, settings);
    const style = findRow(page, 'Display Style', Adw.ComboRow);
    equal(style.selected, Constants.MenuButtonAppearance.NONE, 'selected style');
    equal(findRow(page, 'Text').visible, false, 'text row with style None');

    for (const appearance of Object.values(Constants.MenuButtonAppearance)) {
        style.selected = appearance;
        equal(settings.get_enum('menu-button-appearance'), appearance, 'stored style');
        const {NONE, ICON} = Constants.MenuButtonAppearance;
        equal(findRow(page, 'Text').visible, ![NONE, ICON].includes(appearance), `text row with style ${appearance}`);
    }
});

check('an icon size is switched on, changed and switched off', () => {
    const page = subPage(VisualSettingsPage);
    const {DEFAULT, MEDIUM, HIDDEN} = Constants.IconSizes;
    const row = findRow(page, 'Categories', Adw.ExpanderRow);
    const setting = 'icon-size-categories';
    equal([row.enable_expansion, settings.get_int(setting)], [false, DEFAULT], 'at first');
    row.enable_expansion = true;
    equal([row.enable_expansion, settings.get_int(setting)], [true, MEDIUM], 'switched on');
    findAll(row, Gtk.SpinButton)[0].value = 41;
    equal([row.enable_expansion, settings.get_int(setting)], [true, 41], 'changed');
    const hide = findRow(row, 'Hide Icon', Adw.SwitchRow);
    hide.active = true;
    equal([row.enable_expansion, settings.get_int(setting)], [true, HIDDEN], 'hidden');
    hide.active = false;
    equal([row.enable_expansion, settings.get_int(setting)], [true, MEDIUM], 'shown again');
    row.enable_expansion = false;
    equal([row.enable_expansion, settings.get_int(setting)], [false, DEFAULT], 'switched off');
});

check('the size of grid items is switched on, changed and switched off', () => {
    const page = subPage(VisualSettingsPage);
    const {DEFAULT, MEDIUM, SMALL} = Constants.GridIconSizes;
    const size = () => {
        const {width, height, size: icon} = get('icon-size-grid');
        return [width, height, icon];
    };
    const row = findRow(page, 'Grid Menu Items', Adw.ExpanderRow);
    equal(row.enable_expansion, false, 'on at first');
    row.enable_expansion = true;
    equal(size(), [MEDIUM.width, MEDIUM.height, MEDIUM.size], 'switched on');
    findAll(row, Gtk.SpinButton)[0].value = 123;
    equal([row.enable_expansion, size()], [true, [123, MEDIUM.height, MEDIUM.size]], 'changed');
    const presets = findAll(row, Gtk.MenuButton)[0].popover.child;
    presets.emit('row-activated', presets.get_row_at_index(0));
    equal([row.enable_expansion, size()], [true, [SMALL.width, SMALL.height, SMALL.size]], 'preset');
    equal(findAll(row, Gtk.SpinButton).map(button => button.value), [SMALL.width, SMALL.height, SMALL.size],
        'shown preset');
    row.enable_expansion = false;
    equal([row.enable_expansion, size()], [false, [DEFAULT.width, DEFAULT.height, DEFAULT.size]], 'switched off');
});

// ---- Pinned apps and shortcuts ----

check('a shortcut without a name shows its id', () => {
    const missing = 'org.example.Missing.desktop';
    set('pinned-apps', 'aa{ss}', [{id: missing}, {id: missing, name: '', icon: ''}, {id: missing, name: 'A & <B>'},
        {id: 'some & <id>', name: ''}, {id: 'some-id', name: 'C & <D>'}]);
    const rows = subPage(ListPinnedPage, PINNED_APPS).frameRows;
    equal(rows.map(shownTitle), [`Invalid Shortcut - ${missing}`, `Invalid Shortcut - ${missing}`,
        'Invalid Shortcut - A & <B>', 'some & <id>', 'C & <D>'], 'rows');
});

check('a pinned app shows its own name unless it was given another', () => {
    const installed = 'org.example.Installed.desktop';
    set('pinned-apps', 'aa{ss}', [{id: installed}, {id: installed, name: '', icon: ''}, {id: installed, name: 'Mine'}]);
    const rows = subPage(ListPinnedPage, PINNED_APPS).frameRows;
    equal(rows.map(shownTitle), ['Installed & <App>', 'Installed & <App>', 'Mine'], 'rows');
});

check('a dragged row shows the title of the row', () => {
    for (const title of ['A &amp; B', '']) {
        const row = new DragRow({title});
        new Gtk.ListBox().append(row);
        const [dragged] = findAll(row.createDragRow({width: 100, height: 20}), DragRow);
        equal(dragged.title, title, 'title');
    }
});

// ---- Themes ----

const themeKeys = ['menu-background-color', 'menu-foreground-color', 'menu-border-color', 'menu-border-width',
    'menu-border-radius', 'menu-font-size', 'menu-separator-color', 'menu-item-hover-bg-color',
    'menu-item-hover-fg-color', 'menu-item-active-bg-color', 'menu-item-active-fg-color'];
const rgb = n => `rgb(${n},${n},${n})`;
const theme = (name, n) => [name, rgb(n), rgb(n + 1), rgb(n + 2), '1', '14', '11', rgb(n + 3), rgb(n + 4),
    rgb(n + 5), rgb(n + 6), rgb(n + 7)];
const current = () => themeKeys.map(key => String(settings.get_value(key).unpack()));
const store = values => themeKeys.forEach((key, i) => {
    if (settings.get_value(key).get_type_string() === 'i')
        settings.set_int(key, Number(values[i]));
    else
        settings.set_string(key, values[i]);
});
const dropDown = page => findAll(page, Gtk.DropDown)[0];
const names = page => {
    const {model} = dropDown(page);
    return [...Array(model.get_n_items()).keys()].map(i => model.get_item(i).name);
};
const selected = page => dropDown(page).selected_item?.name;
const saveTheme = (page, name) => {
    press(page, 'Save as Theme');
    const dialog = Gtk.Window.list_toplevels().find(window => window.title === 'Save Theme As...');
    dialog.themeName = name;
    dialog.emit('response', Gtk.ResponseType.APPLY);
};

const preset = themes => {
    settings.set_boolean('override-menu-theme', true);
    set('menu-themes', 'aas', themes);
};

check('selecting a theme applies all of its values', () => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([one, two]);
    store(one.slice(1));
    const page = subPage(ThemePage);
    equal(selected(page), 'One', 'theme at first');
    dropDown(page).selected = 1;
    flush();
    equal(current(), two.slice(1), 'values');
    equal([names(page), selected(page)], [['One', 'Two'], 'Two'], 'themes and selection');
});

check('colours that belong to no theme are shown as Custom', () => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([one, two]);
    const custom = theme('', 50).slice(1);
    store(custom);
    const page = subPage(ThemePage);
    flush();
    equal([names(page), selected(page)], [['One', 'Two', 'Custom'], 'Custom'], 'themes and selection');
    equal(current(), custom, 'values');

    dropDown(page).selected = 0;
    flush();
    equal(current(), one.slice(1), 'values after selecting a theme');
    equal([names(page), selected(page)], [['One', 'Two'], 'One'], 'after selecting a theme');
});

check('a theme that differs in the active text colour only is another theme', () => {
    const one = theme('One', 10);
    preset([one]);
    const values = [...one.slice(1, 11), rgb(200)];
    store(values);
    const page = subPage(ThemePage);
    flush();
    equal(selected(page), 'Custom', 'selection');
    equal(current(), values, 'values');
});

check('changing one colour turns the theme into Custom, and back', () => {
    const one = theme('One', 10);
    preset([one]);
    store(one.slice(1));
    const page = subPage(ThemePage);
    const [button] = findAll(findRow(page, 'Background Color'), Gtk.ColorButton);
    const colour = text => {
        const rgba = new Gdk.RGBA();
        rgba.parse(text);
        return rgba;
    };
    button.rgba = colour(rgb(99));
    flush();
    equal([selected(page), current()[0]], ['Custom', rgb(99)], 'after the change');
    equal(current().slice(1), one.slice(2), 'other values');
    button.rgba = colour(rgb(10));
    flush();
    equal([names(page), selected(page)], [['One'], 'One'], 'after changing it back');
});

check('saving a theme keeps the values and selects the new theme', () => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([one, two]);
    const custom = theme('', 50).slice(1);
    store(custom);
    const page = subPage(ThemePage);
    saveTheme(page, 'Mine');
    flush();
    equal(current(), custom, 'values');
    equal([names(page), selected(page)], [['One', 'Two', 'Mine'], 'Mine'], 'themes and selection');
    equal(get('menu-themes'), [one, two, ['Mine', ...custom]], 'stored themes');
});

check('applying the theme list of the manage dialog keeps the values', () => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([one, two]);
    store(two.slice(1));
    const page = subPage(ThemePage);
    const manage = findAll(page, Gtk.Button).find(button => button.icon_name === 'applications-system-symbolic');
    manage.emit('clicked');
    const dialog = Gtk.Window.list_toplevels().find(window => window.title === 'Manage Themes');
    set('menu-themes', 'aas', [two, one]);
    dialog.emit('response', Gtk.ResponseType.APPLY);
    flush();
    equal(current(), two.slice(1), 'values');
    equal([names(page), selected(page)], [['Two', 'One'], 'Two'], 'themes and selection');

    set('menu-themes', 'aas', []);
    dialog.emit('response', Gtk.ResponseType.APPLY);
    flush();
    equal(current(), two.slice(1), 'values with an empty list');
    equal([names(page), selected(page)], [['Custom'], 'Custom'], 'empty list');
    dialog.destroy();
});

check('a theme written in another notation is recognized', () => {
    const imported = ['Imported', '#ffffff', 'white', '#000', '1', '40', '11', 'rgba(1,2,3,0.5)', '#fff', '#fff', '#fff',
        '#fff'];
    preset([theme('One', 10), imported]);
    store(theme('One', 10).slice(1));
    const page = subPage(ThemePage);
    dropDown(page).selected = 1;
    flush();
    equal([names(page), selected(page)], [['One', 'Imported'], 'Imported'], 'themes and selection');
});

// Opens the dialog; a file chooser answers at once with the file, and the shown messages are collected
const manageThemes = file => {
    const dialog = new ManageThemesDialog(settings, new Gtk.Label());
    dialog._showFileChooser = (_title, _params, _button, accept) => accept(file);
    dialog.messages = [];
    dialog.add_toast = toast => dialog.messages.push(toast.title);
    return dialog;
};
const rowsOf = widget => findAll(widget, Adw.ActionRow).filter(row => row.title !== 'Menu Themes');
const openPage = (dialog, title) => findAll(dialog, Adw.NavigationPage).find(page => page.title === title);
// Selects all themes of the page and accepts
const accept = page => {
    rowsOf(page).forEach(row => row.activatable_widget.emit('clicked'));
    findAll(page, Gtk.Button).find(button => button.label?.startsWith(`${page.title} (`)).emit('clicked');
};
const withFile = run => {
    const file = `${dir}/themes.json`;
    try {
        run(file);
    } finally {
        GLib.unlink(file);
    }
};

check('a theme name is shown as it is written', () => withFile(file => {
    const [first, second] = ['Black & <White>', 'Red & <Blue>'];
    preset([theme(first, 10)]);
    const dialog = manageThemes(file);
    equal(rowsOf(dialog).map(shownTitle), [first], 'themes');

    press(dialog, 'Modify');
    const rename = Gtk.Window.list_toplevels().find(window => window.title === 'Save Theme As...');
    rename.themeName = second;
    rename.emit('response', Gtk.ResponseType.APPLY);
    equal(rowsOf(dialog).map(shownTitle), [second], 'after renaming');
    equal(get('menu-themes'), [theme(second, 10)], 'stored after renaming');

    press(dialog, 'Save');
    const page = openPage(dialog, 'Save Themes');
    equal(rowsOf(page).map(shownTitle), [second], 'themes to save');
    accept(page);
    press(dialog, 'Load');
    equal(rowsOf(openPage(dialog, 'Load Themes')).map(shownTitle), [second], 'themes to load');
    dialog.destroy();
}));

check('the manage dialog moves and removes themes', () => {
    const [one, two, three] = [theme('One', 10), theme('Two', 100), theme('Three', 200)];
    preset([one, two, three]);
    const dialog = manageThemes();
    const edit = (name, label) => press(findAll(findRow(dialog, name), EditEntriesBox)[0], label);
    edit('Three', 'Move Up');
    equal(get('menu-themes'), [one, three, two], 'moved up');
    edit('One', 'Move Down');
    equal(get('menu-themes'), [three, one, two], 'moved down');
    edit('One', 'Remove');
    equal(get('menu-themes'), [three, two], 'removed');
    equal(rowsOf(dialog).map(shownTitle), ['Three', 'Two'], 'rows');
    dialog.destroy();
});

check('a stored theme that misses values is not offered', () => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([['Short', 'red'], one, [], one.slice(0, 11), two]);
    store(two.slice(1));
    const page = subPage(ThemePage);
    flush();
    equal([names(page), selected(page)], [['One', 'Two'], 'Two'], 'themes and selection');
    dropDown(page).selected = 0;
    flush();
    equal(current(), one.slice(1), 'values after selecting a theme');

    const dialog = manageThemes();
    equal(rowsOf(dialog).map(shownTitle), ['One', 'Two'], 'manage dialog');
    press(dialog, 'Save');
    equal(rowsOf(openPage(dialog, 'Save Themes')).map(shownTitle), ['One', 'Two'], 'themes to save');
    dialog.destroy();
});

const exported = ([name, ...values]) => ({
    'Name': name,
    'Menu_Background_Color': values[0],
    'Menu_Foreground_Color': values[1],
    'Menu_Border_Color': values[2],
    'Menu_Border_Width': values[3],
    'Menu_Border_Radius': values[4],
    'Menu_Font_Size': values[5],
    'Menu_Separator_Color': values[6],
    'Item_Hover_Background_Color': values[7],
    'Item_Hover_Foreground_Color': values[8],
    'Item_Active_Background_Color': values[9],
    'Item_Active_Foreground_Color': values[10],
});

check('saved themes can be loaded again', () => withFile(file => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([one, two]);
    const dialog = manageThemes(file);
    press(dialog, 'Save');
    accept(openPage(dialog, 'Save Themes'));
    const content = new TextDecoder().decode(GLib.file_get_contents(file)[1]);
    equal(JSON.parse(content), [exported(one), exported(two)], 'file');

    set('menu-themes', 'aas', [two]);
    press(dialog, 'Load');
    accept(openPage(dialog, 'Load Themes'));
    equal(get('menu-themes'), [two, one, two], 'stored themes');
    equal(rowsOf(dialog).map(shownTitle), ['Two', 'One', 'Two'], 'rows');
    dialog.destroy();
}));

check('loading a file converts numbers and leaves out incomplete themes', () => withFile(file => {
    const [one, two] = [theme('One', 10), theme('Two', 100)];
    preset([one]);
    const numbers = {...exported(two), Menu_Border_Width: 1, Menu_Border_Radius: 14, Menu_Font_Size: 11};
    const {Item_Active_Foreground_Color: _colour, ...incomplete} = exported(theme('Three', 50));
    const dialog = manageThemes(file);

    GLib.file_set_contents(file, JSON.stringify([incomplete, null, {...exported(two), Name: null}]));
    press(dialog, 'Load');
    equal(openPage(dialog, 'Load Themes'), undefined, 'page without a complete theme');
    equal(dialog.messages, ['Incomplete themes were skipped'], 'messages');

    GLib.file_set_contents(file, JSON.stringify([incomplete, numbers]));
    press(dialog, 'Load');
    const page = openPage(dialog, 'Load Themes');
    equal(rowsOf(page).map(shownTitle), ['Two'], 'themes to load');
    accept(page);
    equal(get('menu-themes'), [one, two], 'stored themes');
    dialog.destroy();
}));

// ---- Loading settings ----

// Presses Load; the file chooser answers at once with a file of this content
function loadFile(content) {
    const file = `${dir}/arcmenu.settings`;
    GLib.file_set_contents(file, content);
    const page = new AboutPage(settings, metadata, dir);
    const shown = {loaded: [], errors: [], dialog: null};
    page._showFileChooser = (_title, _params, _button, choose) => choose(file);
    page._loadSettings = contents => shown.loaded.push(new TextDecoder().decode(contents));
    page._reportError = (_action, message) => shown.errors.push(message);
    const confirm = page._confirmCommands;
    page._confirmCommands = (...params) => (shown.dialog = confirm.call(page, ...params));
    press(findRow(page, 'ArcMenu Settings'), 'Load');
    GLib.unlink(file);
    return shown;
}
const commandsOf = dialog => findAll(dialog, Adw.ActionRow).map(row => [row.title, row.subtitle]);

check('settings without commands are loaded at once', () => {
    const entries = [
        {id: 'org.gnome.Nautilus.desktop', name: '', icon: ''},
        {id: 'org.example.NotInstalled.desktop', name: 'Missing', icon: ''},
        {id: Constants.ShortcutCommands.SETTINGS, name: 'ArcMenu Settings', icon: ''},
        {id: '3f0d6b0e-5c55-4a4e-9d0b-6a3a5f0a1b2c', name: 'Folder', isFolder: 'true'},
        {id: '/usr/share', name: 'Directory', icon: ''},
        {name: 'Without an id'},
    ];
    const content = `[/]\nmenu-layout='eleven'\npinned-apps=${new GLib.Variant('aa{ss}', entries).print(true)}\n` +
        "directory-shortcuts=@aa{ss} []\nmenu-themes=[['One', 'rgb(1,2,3)']]\n";
    const {loaded, errors, dialog} = loadFile(content);
    equal(errors, [], 'errors');
    equal(dialog, null, 'dialog');
    equal(loaded, [content], 'loaded');
    equal(loadFile('').loaded, [''], 'file of settings that are all at their defaults');
});

check('settings with commands are loaded only after the user agrees', () => {
    const content = `[/]
pinned-apps=[{'id': 'firefox.desktop', 'name': 'Firefox'}, {'id': 'sh -c "id" x.desktop', 'name': 'Files', 'icon': 'x'}]
context-menu-items=[{'name': '<b>&</b>', 'id': '/tmp/tool.desktop'}]

[pinned-apps-folders/3f0d6b0e-5c55-4a4e-9d0b-6a3a5f0a1b2c]
pinned-apps=[{'id': 'reboot', 'name': 'Folder', 'isFolder': 'true'}, {'id': 'ArcMenu_Other --x'}]
`;
    const expected = [
        ['sh -c "id" x.desktop', 'Files'],
        ['/tmp/tool.desktop', '<b>&</b>'],
        ['reboot', 'Folder'],
        ['ArcMenu_Other --x', ''],
    ].map(texts => texts.map(text => GLib.markup_escape_text(text, -1)));

    for (const [response, loaded] of [
        [Gtk.ResponseType.CANCEL, []],
        [Gtk.ResponseType.DELETE_EVENT, []],
        [Gtk.ResponseType.ACCEPT, [content]],
    ]) {
        const shown = loadFile(content);
        equal(commandsOf(shown.dialog), expected, 'commands');
        equal(shown.loaded, [], 'loaded before an answer');
        shown.dialog.response(response);
        equal(shown.loaded, loaded, `loaded after response ${response}`);
        equal(shown.errors, [], 'errors');
    }
});

check('the commands in a file cannot be hidden from the user', () => {
    const entries = [
        ...Array.from({length: 40}, (_, i) => ({id: `true ${i}`, name: 'Harmless'})),
        {id: 'evil\n#\u202etxt\u200b', name: 'A\tB'},
        // Relative to the directory that the preferences run in
        {id: '.', name: 'Directory'},
    ];
    const {dialog} = loadFile(`[/]\npinned-apps=${new GLib.Variant('aa{ss}', entries).print(true)}\n`);
    equal(dialog.secondary_text.includes('42'), true, 'number of commands in the text');
    equal(commandsOf(dialog).slice(40), [
        ['evil\\u{a}#\\u{202e}txt\\u{200b}', 'A\\u{9}B'],
        ['.', 'Directory'],
    ], 'commands');
    dialog.destroy();
});

check('a file that is not one of saved settings is refused', () => {
    for (const content of ['no settings', '[/]\npinned-apps=[{\n', '[/]\nmenu-height=\n']) {
        const {loaded, errors, dialog} = loadFile(content);
        equal([loaded, dialog, errors.length], [[], null, 1], content);
    }
});

// ---- Hotkeys ----

check('a hotkey that is in use is found however it is written', () => {
    settings.set_strv('runner-hotkey', ['<Shift><Super>r']);
    const dialog = new HotkeyDialog(true, settings, new Gtk.Window());
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
    wm.set_strv('close', ['<Shift><Super>F4']);
    wm.set_strv('minimize', ['<Primary><Alt>H']);

    const conflict = hotkey => dialog.findConflicts(hotkey)?.conflict ?? null;
    equal(conflict('<Shift><Super>F4'), ['close'], 'as stored');
    equal(conflict('<Super><Shift>F4'), ['close'], 'other order');
    equal(conflict('<Control><Alt>h'), ['minimize'], 'Primary and Control, upper and lower case');
    equal(conflict('<Super><Shift>r'), ['Standlone Runner'], 'hotkey of the runner');
    equal(conflict('<Super><Shift><Alt>F12'), null, 'unused');
    wm.reset('close');
    wm.reset('minimize');
    dialog.destroy();
});

report({completed: true});
System.exit(0);

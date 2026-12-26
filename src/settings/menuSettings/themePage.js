// Modified by Tiago Santos since 2026-12-22 (see NOTICE).
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import * as SettingsUtils from '../settingsUtils.js';
import {SubPage} from './subPage.js';
import {SaveThemeDialog, ManageThemesDialog} from './themingDialog.js';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export const ThemePage = GObject.registerClass(
class ArcMenuThemePage extends SubPage {
    _init(extension, settings, params) {
        super._init(extension, settings, params);
        this.restoreDefaultsButton.visible = false;

        const overrideThemeGroup = new Adw.PreferencesGroup();
        this.add(overrideThemeGroup);

        const overrideMenuTheme = this._settings.get_boolean('override-menu-theme');
        const overrideThemeSwitch = new Gtk.Switch({
            valign: Gtk.Align.CENTER,
            active: overrideMenuTheme,
        });
        overrideThemeSwitch.connect('notify::active', widget => {
            const active = widget.get_active();
            menuThemesGroup.visible = active;
            menuGroup.visible = active;
            menuItemsGroup.visible = active;
            this._settings.set_boolean('override-menu-theme', active);
        });
        const overrideThemeRow = new Adw.ActionRow({
            title: _('Override Theme'),
            subtitle: _('Results may vary with third party themes'),
            activatable_widget: overrideThemeSwitch,
        });
        overrideThemeRow.add_suffix(overrideThemeSwitch);
        overrideThemeGroup.add(overrideThemeRow);

        const menuThemesGroup = new Adw.PreferencesGroup({
            title: _('Menu Themes'),
            visible: overrideMenuTheme,
        });
        this.add(menuThemesGroup);

        // Theme Drop Down Section----------
        const themeList = new Gio.ListStore();
        this.createIconList(themeList);

        const factory = new Gtk.SignalListItemFactory();
        factory.connect('setup', (factory_, listItem) => {
            const box = new Gtk.Grid({
                column_spacing: 8,
                valign: Gtk.Align.CENTER,
            });

            const image = new Gtk.Picture({
                content_fit: Gtk.ContentFit.SCALE_DOWN,
                valign: Gtk.Align.CENTER,
            });
            image.set_size_request(42, 14);
            const label = new Gtk.Label({
                valign: Gtk.Align.CENTER,
            });
            box.attach(image, 0, 0, 1, 1);
            box.attach(label, 1, 0, 1, 1);

            listItem.set_child(box);
        });

        factory.connect('bind', (factory_, listItem) => {
            const item = listItem.get_item();
            const box = listItem.get_child();
            const image = box.get_child_at(0, 0);
            const label = box.get_child_at(1, 0);

            label.set_label(item.name);
            image.set_paintable(item.pixbuf ? Gdk.Texture.new_for_pixbuf(item.pixbuf) : null);
        });

        const themeDropDown = new Gtk.DropDown({
            factory,
            model: themeList,
            valign: Gtk.Align.CENTER,
        });

        // Shown and selected while the current values belong to no theme
        const customItem = new ThemeListItem({name: _('Custom')});

        // Selecting an entry applies its theme. Refilling the list and showing
        // the matching entry also change the selection: they apply nothing.
        let updatingList = false;
        themeDropDown.connect('notify::selected-item', widget => {
            const theme = widget.get_selected_item()?.theme;
            if (updatingList || !theme)
                return;

            this._applyingTheme = true;
            try {
                themeRows.forEach((row, i) => row.setThemeValue(theme[i + 1]));
            } finally {
                this._applyingTheme = false;
            }

            this.checkIfThemeMatch();
        });

        const reloadThemes = () => {
            updatingList = true;
            themeList.remove_all();
            this.createIconList(themeList);
            updatingList = false;

            this.checkIfThemeMatch();
        };
        const menuThemesRow = new Adw.ActionRow({
            title: _('Current Theme'),
            activatable_widget: themeDropDown,
        });
        menuThemesGroup.add(menuThemesRow);
        // ---------------------------------

        // Manage Themes Section------------
        const manageThemesButton = new Gtk.Button({
            icon_name: 'applications-system-symbolic',
            valign: Gtk.Align.CENTER,
        });
        manageThemesButton.connect('clicked', () => {
            const manageThemesDialog = new ManageThemesDialog(this._settings, this);
            manageThemesDialog.show();
            manageThemesDialog.connect('response', (_w, response) => {
                if (response === Gtk.ResponseType.APPLY)
                    reloadThemes();
            });
        });
        menuThemesRow.add_suffix(manageThemesButton);
        menuThemesRow.add_suffix(themeDropDown);
        // ---------------------------------

        // Save Theme Section---------------
        const menuThemeSaveButton = new Gtk.Button({
            label: _('Save as Theme'),
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        menuThemeSaveButton.connect('clicked', () => {
            const saveThemeDialog = new SaveThemeDialog(this._settings, this);
            saveThemeDialog.show();
            saveThemeDialog.connect('response', (_w, response) => {
                if (response === Gtk.ResponseType.APPLY) {
                    const menuThemes = SettingsUtils.getMenuThemes(this._settings);
                    menuThemes.push([saveThemeDialog.themeName, ...themeRows.map(row => row.getThemeValue())]);
                    this._settings.set_value('menu-themes', new GLib.Variant('aas', menuThemes));

                    reloadThemes();

                    saveThemeDialog.destroy();
                }
            });
        });
        // ---------------------------------

        const menuGroup = new Adw.PreferencesGroup({
            title: _('Menu Styling'),
            header_suffix: menuThemeSaveButton,
            visible: overrideMenuTheme,
        });
        this.add(menuGroup);

        const menuBGColorRow = this._createColorRow(_('Background Color'), 'menu-background-color');
        menuGroup.add(menuBGColorRow);

        const menuFGColorRow = this._createColorRow(_('Foreground Color'), 'menu-foreground-color');
        menuGroup.add(menuFGColorRow);

        const menuBorderColorRow = this._createColorRow(_('Border Color'), 'menu-border-color');
        menuGroup.add(menuBorderColorRow);

        const menuBorderWidthRow = this._createSpinButtonRow(_('Border Width'), 'menu-border-width', 0, 5);
        menuGroup.add(menuBorderWidthRow);

        const menuBorderRadiusRow = this._createSpinButtonRow(_('Border Radius'), 'menu-border-radius', 0, 25);
        menuGroup.add(menuBorderRadiusRow);

        const menuFontSizeRow = this._createSpinButtonRow(_('Font Size'), 'menu-font-size', 8, 18);
        menuGroup.add(menuFontSizeRow);

        const menuSeparatorColorRow = this._createColorRow(_('Separator Color'), 'menu-separator-color');
        menuGroup.add(menuSeparatorColorRow);

        const menuItemsGroup = new Adw.PreferencesGroup({
            title: _('Menu Items Styling'),
            visible: overrideMenuTheme,
        });
        this.add(menuItemsGroup);

        const itemHoverBGColorRow = this._createColorRow(`${_('Hover')} ${_('Background Color')}`, 'menu-item-hover-bg-color');
        menuItemsGroup.add(itemHoverBGColorRow);

        const itemHoverFGColorRow = this._createColorRow(`${_('Hover')} ${_('Foreground Color')}`, 'menu-item-hover-fg-color');
        menuItemsGroup.add(itemHoverFGColorRow);

        const itemActiveBGColorRow = this._createColorRow(`${_('Active')} ${_('Background Color')}`, 'menu-item-active-bg-color');
        menuItemsGroup.add(itemActiveBGColorRow);

        const itemActiveFGColorRow = this._createColorRow(`${_('Active')} ${_('Foreground Color')}`, 'menu-item-active-fg-color');
        menuItemsGroup.add(itemActiveFGColorRow);

        // In the order of the values of a stored theme, after its name
        const themeRows = [
            menuBGColorRow, menuFGColorRow, menuBorderColorRow, menuBorderWidthRow, menuBorderRadiusRow,
            menuFontSizeRow, menuSeparatorColorRow, itemHoverBGColorRow, itemHoverFGColorRow,
            itemActiveBGColorRow, itemActiveFGColorRow,
        ];

        this.checkIfThemeMatch = () => {
            if (this._applyingTheme)
                return;

            const items = [...Array(themeList.get_n_items()).keys()].map(i => themeList.get_item(i));
            const customIndex = items.indexOf(customItem);
            const themeIndex = items.findIndex(({theme}) => theme && themeRows.every((row, i) => {
                return row.toThemeValue(theme[i + 1]) === row.getThemeValue();
            }));
            const matchFound = themeIndex >= 0;

            updatingList = true;
            if (!matchFound && customIndex < 0)
                themeList.append(customItem);
            themeDropDown.set_selected(matchFound ? themeIndex : themeList.get_n_items() - 1);
            if (matchFound && customIndex >= 0)
                themeList.remove(customIndex);
            updatingList = false;

            menuThemeSaveButton.set_sensitive(!matchFound);
        };

        this.checkIfThemeMatch();
    }

    createIconList(store) {
        const menuThemes = SettingsUtils.getMenuThemes(this._settings);
        for (const theme of menuThemes) {
            const pixbuf = SettingsUtils.createThemePreviewPixbuf(theme[1], theme[2], theme[3], theme[8]);

            const themeListItem = new ThemeListItem({
                name: theme[0],
            });
            themeListItem.pixbuf = pixbuf;
            themeListItem.theme = theme;

            store.append(themeListItem);
        }
    }

    _createColorRow(title, setting) {
        const colorButton = new Gtk.ColorButton({
            use_alpha: true,
            valign: Gtk.Align.CENTER,
            rgba: SettingsUtils.parseRGBA(this._settings.get_string(setting)),
        });
        colorButton.connect('notify::rgba', widget => {
            const colorString = widget.get_rgba().to_string();
            this._settings.set_string(setting, colorString);
            this.checkIfThemeMatch();
        });
        const colorRow = new Adw.ActionRow({
            title: _(title),
            activatable_widget: colorButton,
        });
        colorRow.add_suffix(colorButton);
        colorRow.setThemeValue = color => colorButton.set_rgba(SettingsUtils.parseRGBA(color));
        colorRow.getThemeValue = () => colorButton.get_rgba().to_string();
        colorRow.toThemeValue = color => SettingsUtils.parseRGBA(color).to_string();
        return colorRow;
    }

    _createSpinButtonRow(title, setting, lower, upper) {
        const spinButton = new Gtk.SpinButton({
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: 1,
            }),
            climb_rate: 1,
            digits: 0,
            numeric: true,
            valign: Gtk.Align.CENTER,
            value: this._settings.get_int(setting),
        });
        spinButton.connect('notify::value', widget => {
            this.checkIfThemeMatch();
            this._settings.set_int(setting, widget.get_value());
        });

        const spinRow = new Adw.ActionRow({
            title: _(title),
            activatable_widget: spinButton,
        });
        spinRow.add_suffix(spinButton);
        spinRow.setThemeValue = value => spinButton.set_value(value);
        spinRow.getThemeValue = () => spinButton.get_value().toString();
        // An imported theme can hold a number outside the range of the row
        spinRow.toThemeValue = value => Math.min(Math.max(value, lower), upper).toString();
        return spinRow;
    }
});

const ThemeListItem = GObject.registerClass({
    Properties: {
        'name': GObject.ParamSpec.string('name', 'Name', 'Name of the item', GObject.ParamFlags.READWRITE, ''),
    },
}, class Item extends GObject.Object {});

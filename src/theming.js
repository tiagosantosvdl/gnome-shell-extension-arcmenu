// Modified by Tiago Santos since 2026-12-16 (see NOTICE).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {connectSettings, Debouncer} from './utils.js';

Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'delete_async');

// The stylesheet applies to the whole Shell and its colors come from settings
// that a settings import can fill with anything. Accept color syntax only, so
// a value cannot close the rule it is in and style other parts of the Shell.
const CSS_COLOR = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]+|(?:rgba?|hsla?)\([0-9.,%\seE+-]*\))$/;

export class CustomStylesheet {
    constructor(settings) {
        this._fileName = 'XXXXXX-arcmenu-stylesheet.css';
        this._settings = settings;
        this._stylesheet = null;
        this._pendingWrite = null;
        this._generation = 0;
        // The rules the theme has loaded: '' when none, null while an update
        // is in progress or after one failed.
        this._appliedCss = null;
        this._destroyed = false;
        this._debouncer = new Debouncer();

        this._create();

        connectSettings(
            ['override-menu-theme', 'menu-background-color', 'menu-foreground-color', 'search-entry-border-radius',
                'menu-border-color', 'menu-border-width', 'menu-border-radius', 'menu-font-size', 'menu-separator-color',
                'menu-item-hover-bg-color', 'menu-item-hover-fg-color', 'menu-item-active-bg-color', 'menu-button-border-color',
                'menu-item-active-fg-color', 'menu-button-fg-color', 'menu-button-bg-color', 'menu-arrow-rise',
                'menu-button-hover-bg-color', 'menu-button-hover-fg-color', 'menu-button-active-bg-color',
                'menu-button-active-fg-color', 'menu-button-border-radius', 'menu-button-border-width'],
            this._onSettingsChanged.bind(this),
            this
        );
    }

    _onSettingsChanged() {
        this._debouncer.debounce('settingsChanged', () => this._update());
    }

    async _create() {
        try {
            const [file] = Gio.File.new_tmp(this._fileName);
            this._stylesheet = file;
            await this._update();
        } catch (e) {
            this._stylesheet = null;
            console.log(`ArcMenu - Error creating custom stylesheet: ${e}`);
        }
    }

    async _delete() {
        if (!this._stylesheet)
            return;

        this._unload();

        try {
            // A write still in progress would re-create the file after the delete.
            if (this._pendingWrite)
                await this._pendingWrite.catch(() => {});
            if (this._stylesheet.query_exists(null))
                await this._stylesheet.delete_async(GLib.PRIORITY_DEFAULT, null);
        } catch (e) {
            console.log(`ArcMenu - Error deleting custom stylesheet: ${e}`);
        } finally {
            this._stylesheet = null;
        }
    }

    // GNOME Shell is exiting and has destroyed its actors. Unloading the
    // stylesheet would restyle the stage, and nothing waits for an asynchronous
    // delete, so only remove the file.
    _deleteOnShutdown() {
        if (!this._stylesheet)
            return;

        try {
            this._stylesheet.delete(null);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.log(`ArcMenu - Error deleting custom stylesheet: ${e}`);
        } finally {
            this._stylesheet = null;
        }
    }

    destroy(shellShutdown = false) {
        this._destroyed = true;
        if (shellShutdown)
            this._deleteOnShutdown();
        else
            this._delete();
        this._debouncer.destroy();
        this._settings.disconnectObject(this);
        this._fileName = null;
        this._settings = null;
        this._debouncer = null;
    }

    _unload() {
        this._appliedCss = null;
        if (!this._stylesheet)
            return;

        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        theme.unload_stylesheet(this._stylesheet);
    }

    async _update() {
        if (!this._stylesheet) {
            console.log('ArcMenu - Warning: Custom stylesheet not found! Unable to set contents of custom stylesheet.');
            return;
        }

        const customThemeEnabled = this._settings.get_boolean('override-menu-theme');
        const [menuRise, menuRiseValue] = this._settings.get_value('menu-arrow-rise').deep_unpack();
        const [buttonFG, buttonFGColorValue] = this._settings.get_value('menu-button-fg-color').deep_unpack();
        const buttonFGColor = this._color('menu-button-fg-color', buttonFGColorValue);
        const [buttonBG, buttonBGColorValue] = this._settings.get_value('menu-button-bg-color').deep_unpack();
        const buttonBGColor = this._color('menu-button-bg-color', buttonBGColorValue);
        const [buttonHoverBG, buttonHoverBGColorValue] = this._settings.get_value('menu-button-hover-bg-color').deep_unpack();
        const buttonHoverBGColor = this._color('menu-button-hover-bg-color', buttonHoverBGColorValue);
        const [buttonHoverFG, buttonHoverFGColorValue] = this._settings.get_value('menu-button-hover-fg-color').deep_unpack();
        const buttonHoverFGColor = this._color('menu-button-hover-fg-color', buttonHoverFGColorValue);
        const [buttonActiveBG, buttonActiveBGColorValue] = this._settings.get_value('menu-button-active-bg-color').deep_unpack();
        const buttonActiveBGColor = this._color('menu-button-active-bg-color', buttonActiveBGColorValue);
        const [buttonActiveFG, buttonActiveFGColorValue] = this._settings.get_value('menu-button-active-fg-color').deep_unpack();
        const buttonActiveFGColor = this._color('menu-button-active-fg-color', buttonActiveFGColorValue);
        const [buttonRadius, buttonRadiusValue] = this._settings.get_value('menu-button-border-radius').deep_unpack();
        const [buttonWidth, buttonWidthValue] = this._settings.get_value('menu-button-border-width').deep_unpack();
        const [buttonBorder, buttonBorderColorValue] = this._settings.get_value('menu-button-border-color').deep_unpack();
        const buttonBorderColor = this._color('menu-button-border-color', buttonBorderColorValue);
        const [searchBorder, searchBorderValue] = this._settings.get_value('search-entry-border-radius').deep_unpack();

        let css = '';

        if (buttonFG)
            css += `.arcmenu-menu-button{ color: ${buttonFGColor}; }`;
        if (buttonBG)
            css += `.arcmenu-panel-menu{ box-shadow: inset 0 0 0 100px transparent; background-color: ${buttonBGColor}; }`;
        if (buttonHoverBG)
            css += `.arcmenu-panel-menu:hover{ box-shadow: inset 0 0 0 100px transparent; background-color: ${buttonHoverBGColor}; }`;
        if (buttonHoverFG)
            css += `.arcmenu-panel-menu:hover .arcmenu-menu-button{ color: ${buttonHoverFGColor}; }`;
        if (buttonActiveFG)
            css += `.arcmenu-menu-button:active{ color: ${buttonActiveFGColor}; }`;
        if (buttonActiveBG)
            css += `.arcmenu-panel-menu:active{ box-shadow: inset 0 0 0 100px transparent; background-color: ${buttonActiveBGColor}; }`;
        if (buttonRadius)
            css += `.arcmenu-panel-menu{ border-radius: ${buttonRadiusValue}px; }`;
        if (buttonWidth)
            css += `.arcmenu-panel-menu{ border-width: ${buttonWidthValue}px; }`;
        if (buttonBorder)
            css += `.arcmenu-panel-menu{ border-color: ${buttonBorderColor}; }`;
        if (menuRise)
            css += `.arcmenu-menu{ -arrow-rise: ${menuRiseValue}px; }`;
        if (searchBorder)
            css += `#ArcMenuSearchEntry{ border-radius: ${searchBorderValue}px; }`;

        if (customThemeEnabled)
            css += this._buildCustomCSS();

        // Unloading and loading the stylesheet restyles the whole Shell; a
        // settings change that leaves the rules as they are needs neither.
        if (css === this._appliedCss)
            return;

        // Only the newest update loads the stylesheet, also when it has
        // nothing to write.
        const generation = ++this._generation;
        this._unload();

        if (css.length === 0) {
            this._appliedCss = '';
            return;
        }

        let write;
        try {
            const bytes = new GLib.Bytes(css);

            // Writes run one after another, so an older write cannot land
            // after a newer one or after the delete, which waits for the last.
            const stylesheet = this._stylesheet;
            const start = () => this._destroyed ? Promise.resolve([false])
                : stylesheet.replace_contents_bytes_async(bytes, null, false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            write = this._pendingWrite ? this._pendingWrite.catch(() => {}).then(start) : start();
            this._pendingWrite = write;
            // A failed write rejects; the promisified result holds only the etag.
            await write;

            // Disabled while writing: the stylesheet must not be loaded again.
            if (this._destroyed || generation !== this._generation)
                return;

            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            theme.load_stylesheet(this._stylesheet);
            this._appliedCss = css;
        } catch (e) {
            console.log(`ArcMenu - Error replacing contents of custom stylesheet: ${e}`);
        } finally {
            if (this._pendingWrite === write)
                this._pendingWrite = null;
        }
    }

    _buildCustomCSS() {
        const menuBGColor = this._color('menu-background-color', this._settings.get_string('menu-background-color'));
        const menuFGColor = this._color('menu-foreground-color', this._settings.get_string('menu-foreground-color'));
        const menuBorderColor = this._color('menu-border-color', this._settings.get_string('menu-border-color'));
        const menuBorderWidth = this._settings.get_int('menu-border-width');
        const menuBorderRadius = this._settings.get_int('menu-border-radius');
        const menuFontSize = this._settings.get_int('menu-font-size');
        const menuSeparatorColor = this._color('menu-separator-color', this._settings.get_string('menu-separator-color'));
        const itemHoverBGColor = this._color('menu-item-hover-bg-color', this._settings.get_string('menu-item-hover-bg-color'));
        const itemHoverFGColor = this._color('menu-item-hover-fg-color', this._settings.get_string('menu-item-hover-fg-color'));
        const itemActiveBGColor = this._color('menu-item-active-bg-color', this._settings.get_string('menu-item-active-bg-color'));
        const itemActiveFGColor = this._color('menu-item-active-fg-color', this._settings.get_string('menu-item-active-fg-color'));

        return `.arcmenu-menu{
            font-size: ${menuFontSize}pt;
            color: ${menuFGColor};
        }
        .arcmenu-menu .popup-menu-content {
            background-color: ${menuBGColor};
            border-color: ${menuBorderColor};
            border-width: ${menuBorderWidth}px;
            border-radius: ${menuBorderRadius}px;
        }
        .arcmenu-menu StButton {
            color: ${menuFGColor};
            background-color: ${menuBGColor};
            border-width: 0px;
            box-shadow: none;
            border-radius: 8px;
        }
        .arcmenu-menu StScrollBar StButton#vhandle, .arcmenu-menu StScrollBar StButton#hhandle {
            background-color: ${this._adjustLuminance(menuBGColor, 0.15)};
        }
        .arcmenu-menu StScrollBar StButton#vhandle:hover, .arcmenu-menu StScrollBar StButton#hhandle:hover {
            background-color: ${this._adjustLuminance(menuBGColor, 0.20)};
        }
        .arcmenu-menu StScrollBar StButton#vhandle:active, .arcmenu-menu StScrollBar StButton#hhandle:active {
            background-color: ${this._adjustLuminance(menuBGColor, 0.25)};
        }
        .arcmenu-menu .popup-menu-item {
            color: ${menuFGColor};
        }
        .arcmenu-menu .popup-menu-item:focus, .arcmenu-menu .popup-menu-item:hover,
        .arcmenu-menu .popup-menu-item:checked, .arcmenu-menu .popup-menu-item.selected, .arcmenu-menu .popup-menu-item:selected,
        .arcmenu-menu StButton:focus, .arcmenu-menu StButton:hover, .arcmenu-menu StButton:checked {
            color: ${itemHoverFGColor};
            background-color: ${itemHoverBGColor};
        }
        .arcmenu-menu .popup-menu-item:active, .arcmenu-menu StButton:active {
            color: ${itemActiveFGColor};
            background-color: ${itemActiveBGColor};
        }
        .arcmenu-menu .popup-menu-item:insensitive{
            color: ${this._adjustLuminance(menuFGColor, 0, 0.6)};
            font-size: ${menuFontSize - 2}pt;
        }
        .arcmenu-menu .world-clocks-header, .arcmenu-menu .world-clocks-timezone,
        .arcmenu-menu .weather-header{
            color: ${this._adjustLuminance(menuFGColor, 0, 0.6)};
        }
        .arcmenu-menu .world-clocks-time, .arcmenu-menu .world-clocks-city{
            color: ${menuFGColor};
        }
        .arcmenu-menu .weather-forecast-time{
            color: ${this._adjustLuminance(menuFGColor, 0.1)};
        }
        .arcmenu-menu .popup-separator-menu-item .popup-separator-menu-item-separator{
            background-color: ${menuSeparatorColor};
        }
        .arcmenu-menu .popup-separator-menu-item StLabel{
            color: ${menuFGColor};
        }
        .separator-color-style{
            background-color: ${menuSeparatorColor};
        }
        .arcmenu-menu StEntry{
            font-size: ${menuFontSize}pt;
            color: ${menuFGColor};
            background-color: ${this._adjustLuminance(menuBGColor, 0.1, .4)};
        }
        .arcmenu-menu StEntry:hover{
            background-color: ${this._adjustLuminance(menuBGColor, 0.15, .4)};
        }
        .arcmenu-menu StEntry:focus{
            background-color: ${this._adjustLuminance(menuBGColor, 0.2, .4)};
            box-shadow: inset 0 0 0 2px ${itemActiveBGColor};
        }
        .arcmenu-menu StLabel.hint-text{
            color: ${this._adjustLuminance(menuFGColor, 0, 0.6)};
        }
        #ArcMenu_Tooltip{
            font-size: ${menuFontSize}pt;
            color: ${menuFGColor};
            background-color: ${this._adjustLuminance(menuBGColor, -0.125, 1)};
            border: 1px solid ${this._adjustLuminance(menuBorderColor, 0.025)};
        }
        .arcmenu-menu .user-icon{
            border-color: ${this._adjustLuminance(menuFGColor, 0, .7)};
        }`;
    }

    _color(key, value) {
        if (CSS_COLOR.test(value))
            return value;

        console.log(`ArcMenu - Ignoring invalid color in setting '${key}'.`);
        const defaultValue = this._settings.get_default_value(key).deep_unpack();
        return Array.isArray(defaultValue) ? defaultValue[1] : defaultValue;
    }

    _adjustLuminance(colorString, luminanceAdjustment, overrideAlpha = null) {
        let color, hue, saturation, luminance;
        if (Clutter.Color) {
            color = Clutter.color_from_string(colorString)[1];
            [hue, luminance, saturation] = color.to_hls();
        } else {
            color = Cogl.color_from_string(colorString)[1];
            [hue, saturation, luminance] = color.to_hsl();
        }
        const modifiedLuminance =
        (luminance >= .85 && luminanceAdjustment > 0) ||
        (luminance <= .15 && luminanceAdjustment < 0)
            ? Math.max(Math.min(luminance - luminanceAdjustment, 1), 0)
            : Math.max(Math.min(luminance + luminanceAdjustment, 1), 0);

        let alpha = (color.alpha / 255).toPrecision(3);
        if (overrideAlpha)
            alpha = overrideAlpha;

        const modifiedColor = Clutter.Color
            ? Clutter.color_from_hls(hue, modifiedLuminance, saturation)
            : Cogl.color_init_from_hsl(hue, saturation, modifiedLuminance);

        return `rgba(${modifiedColor.red}, ${modifiedColor.green}, ${modifiedColor.blue}, ${alpha})`;
    }
}


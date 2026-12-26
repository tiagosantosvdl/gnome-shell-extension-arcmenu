// Modified by Tiago Santos since 2026-10-10 (see NOTICE).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ArcMenuManager} from './arcmenuManager.js';
import * as Constants from './constants.js';
import {MenuController} from './menuController.js';
import {SearchProviderEmitter} from './searchProviders/searchProviderEmitter.js';
import {CustomStylesheet} from './theming.js';

import * as Utils from './utils.js';

export const [ShellVersion] = Config.PACKAGE_VERSION.split('.').map(s => Number(s));

// How often, and how far apart (ms), to look again for the object of a panel
// extension that is active without one.
const PANEL_EMITTER_CHECKS = 10;
const PANEL_EMITTER_CHECK_INTERVAL = 500;

export default class ArcMenu extends Extension {
    enable() {
        // GNOME Shell does not call disable() after enable() throws, so undo
        // whatever was set up before the failure here.
        try {
            this._enable();
        } catch (error) {
            this._cleanUp();
            throw error;
        }
    }

    _enable() {
        this.settings = this.getSettings();
        // Connected first, so that it runs before every other settings handler.
        Utils.filterUnchangedSettings(this.settings, this);

        this._resource = Gio.Resource.load(`${this.path}/data/resources.gresource`);
        Gio.resources_register(this._resource);

        this._arcmenuManager = new ArcMenuManager(this);
        this.searchProviderEmitter = new SearchProviderEmitter();
        this.menuControllers = [];
        this._azTaskbarActive = false;
        this._dtpActive = false;
        this._panelEmitterChecks = 0;
        this._customStylesheet = new CustomStylesheet(this.settings);

        // Leave the overview alone when another extension has already hidden
        // it; restoring a value captured from that extension would keep it off.
        const hideOverviewOnStartup = this.settings.get_boolean('hide-overview-on-startup');
        if (hideOverviewOnStartup && Main.layoutManager._startingUp && Main.sessionMode.hasOverview) {
            Main.sessionMode.hasOverview = false;
            this._overviewHiddenOnStartup = true;
            Main.layoutManager.connectObject('startup-complete', () => {
                this._restoreOverview();

                if (ShellVersion >= 50)
                    Main.overview.hide();
            }, this);
        }

        this._getPanelExtensionStates();

        this.settings.connectObject('changed::multi-monitor', () => this._reload(), this);
        this.settings.connectObject('changed::dash-to-panel-standalone', () => this._reload(), this);

        Main.extensionManager.connectObject('extension-state-changed',
            (data, extension) => this._onExtensionStateChanged(extension), this);

        this._connectExtensionSignals();
        this._enableButtons();

        global.connectObject('shutdown', () => this._customStylesheet.destroy(true), this);
    }

    disable() {
        this._cleanUp();
    }

    // Also runs after a failed enable(), so it must accept partial state.
    _cleanUp() {
        if (this._reloadId) {
            GLib.source_remove(this._reloadId);
            this._reloadId = 0;
        }
        if (this._panelEmitterCheckId) {
            GLib.source_remove(this._panelEmitterCheckId);
            this._panelEmitterCheckId = 0;
        }
        this._disconnectExtensionSignals();
        this._restoreOverview();
        Main.layoutManager.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        global.disconnectObject(this);
        this.settings?.disconnectObject(this);

        this._customStylesheet?.destroy();
        this._customStylesheet = null;

        if (this.menuControllers)
            this._disableButtons();
        this.menuControllers = null;

        this.searchProviderEmitter?.destroy();
        this.searchProviderEmitter = null;

        this._arcmenuManager?.destroy();
        this._arcmenuManager = null;

        if (this._resource)
            Gio.resources_unregister(this._resource);
        this._resource = null;
        this.settings = null;
        Utils.clearSettingValues();
        Utils.releaseIconTheme();
    }

    _restoreOverview() {
        if (!this._overviewHiddenOnStartup)
            return;

        this._overviewHiddenOnStartup = false;
        Main.sessionMode.hasOverview = true;
    }

    _getPanelExtensionStates() {
        this._azTaskbarActive = this._isExtensionActive(Constants.AZTASKBAR_UUID);
        this._dtpActive = this._isExtensionActive(Constants.DASH_TO_PANEL_UUID);
    }

    _isExtensionActive(uuid) {
        const extension = Main.extensionManager.lookup(uuid);
        if (extension?.state === Utils.ExtensionState.ACTIVE)
            return true;

        return false;
    }

    /**
     *
     * @param {*} panel Dash to Panel's 'panel'
     * @param {boolean} panelExtensionEnabled is Dash to Panel enabled
     * @returns {boolean}
     * @description Returns true if `panel` isPrimary and isStandalone\
     *              and ArcMenu setting 'dash-to-panel-standalone' is enabled.
     */
    _isPrimaryStandalonePanel(panel, panelExtensionEnabled) {
        const standalone = this.settings.get_boolean('dash-to-panel-standalone');
        if (!standalone)
            return false;

        const dtpEnabled = global.dashToPanel && panelExtensionEnabled;
        if (!dtpEnabled)
            return false;

        const isPrimaryStandalone = panel.isPrimary && panel.isStandalone;
        return isPrimaryStandalone;
    }

    _onExtensionStateChanged(extension) {
        // An extension being switched on or off reports again when it is done.
        const {ACTIVE, ACTIVATING, DEACTIVATING} = Utils.ExtensionState;
        if (extension.state === ACTIVATING || extension.state === DEACTIVATING)
            return;

        const isActive = extension.state === ACTIVE;
        let changed = false;
        if (extension.uuid === Constants.DASH_TO_PANEL_UUID && isActive !== this._dtpActive) {
            this._dtpActive = isActive;
            changed = true;
        }
        if (extension.uuid === Constants.AZTASKBAR_UUID && isActive !== this._azTaskbarActive) {
            this._azTaskbarActive = isActive;
            changed = true;
        }

        // Disabling any extension makes GNOME Shell disable and re-enable every
        // extension enabled after it, without reporting their states. A panel
        // extension re-enabled that way has a new global object, and an ArcMenu
        // re-enabled before it found none, so look again at every report.
        if (!changed && !this._panelEmittersChanged())
            return;

        this._disconnectExtensionSignals();
        this._connectExtensionSignals();
        this._queueReload();
    }

    _getPanelEmitters() {
        return {
            dashToPanel: this._dtpActive ? global.dashToPanel ?? null : null,
            azTaskbar: this._azTaskbarActive ? global.azTaskbar ?? null : null,
        };
    }

    _panelEmittersChanged() {
        const {dashToPanel, azTaskbar} = this._getPanelEmitters();
        return dashToPanel !== (this._dashToPanel ?? null) || azTaskbar !== (this._azTaskbar ?? null);
    }

    _connectExtensionSignals() {
        const {dashToPanel, azTaskbar} = this._getPanelEmitters();
        this._dashToPanel = dashToPanel;
        this._azTaskbar = azTaskbar;
        dashToPanel?.connectObject('panels-created', () => this._reload(), this);
        azTaskbar?.connectObject('panels-created', () => this._reload(), this);
    }

    // The objects connected to, which a disabled extension removes from global.
    _disconnectExtensionSignals() {
        this._dashToPanel?.disconnectObject(this);
        this._azTaskbar?.disconnectObject(this);
        this._dashToPanel = null;
        this._azTaskbar = null;
    }

    // A panel extension switched off while the session locks is followed by
    // ArcMenu itself; building on the stock panel in between would be wasted.
    _queueReload() {
        if (this._reloadId)
            return;

        this._reloadId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._reloadId = 0;
            this._reload();
            return GLib.SOURCE_REMOVE;
        });
    }

    _reload() {
        if (this._reloadId) {
            GLib.source_remove(this._reloadId);
            this._reloadId = 0;
        }
        this._disableButtons();
        this._enableButtons();
    }

    // GNOME Shell reports an active panel extension without its object while
    // it re-enables extensions in order after disabling one, before it gets
    // to the panel extension. If the disabled extension's disable() fails, no
    // report follows, so look again for the object until it is there.
    _checkMissingPanelEmitters() {
        const missing = (this._dtpActive && !global.dashToPanel) ||
            (this._azTaskbarActive && !global.azTaskbar);
        if (!missing) {
            this._panelEmitterChecks = 0;
            return;
        }
        if (this._panelEmitterCheckId || this._panelEmitterChecks >= PANEL_EMITTER_CHECKS)
            return;

        const check = () => {
            this._panelEmitterCheckId = 0;
            if (this._panelEmittersChanged())
                this._reload();
            else
                this._checkMissingPanelEmitters();
            return GLib.SOURCE_REMOVE;
        };
        // The panel extension is usually enabled right after ArcMenu.
        this._panelEmitterCheckId = this._panelEmitterChecks++ === 0
            ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, check)
            : GLib.timeout_add(GLib.PRIORITY_DEFAULT, PANEL_EMITTER_CHECK_INTERVAL, check);
    }

    _enableButtons() {
        if (this._panelEmittersChanged()) {
            this._disconnectExtensionSignals();
            this._connectExtensionSignals();
        }
        this._checkMissingPanelEmitters();

        const multiMonitor = this.settings.get_boolean('multi-monitor');
        const panelExtensionEnabled = this._dtpActive || this._azTaskbarActive;

        // An active panel extension may still be creating its panels. Wait for
        // panels-created instead of treating Main.panel as an extension wrapper.

        const getExtensionPanels = () => {
            if (this._dtpActive)
                return global.dashToPanel?.panels;
            if (this._azTaskbarActive)
                return global.azTaskbar?.panels;
            return null;
        };
        const panels = panelExtensionEnabled
            ? getExtensionPanels()?.filter(p => p?.panel?.statusArea) ?? []
            : [Main.panel];

        // Register hotkeys, DBus methods, and certain settings changed events only once,
        // on the first panel processed in the loop (independent of primary monitor status).
        let isFirstPanel = true;

        const panelsCount = multiMonitor ? panels.length : Math.min(panels.length, 1);
        for (let i = 0; i < panelsCount; i++) {
            if (!panels[i]) {
                console.log(`ArcMenu Error: panel ${i} not found. Skipping...`);
                continue;
            }

            const isPrimaryStandalone = this._isPrimaryStandalonePanel(panels[i], panelExtensionEnabled);

            let panel, panelBox, panelParent;
            if (panelExtensionEnabled && !isPrimaryStandalone) {
                panel = panels[i].panel;
                panelBox = this._dtpActive ? panels[i].panelBox : panels[i];
                panelParent = panels[i];
            } else {
                panel = Main.panel;
                panelBox = Main.layoutManager.panelBox;
                panelParent = Main.panel;
            }

            const panelInfo = {panel, panelBox, panelParent, isFirstPanel, isPrimaryStandalone, index: i};

            if (isFirstPanel)
                isFirstPanel = false;

            const menuController = new MenuController(panelInfo);
            this.menuControllers.push(menuController);
            try {
                menuController.initialize();
                panel.connectObject('destroy', () => this._disableButton(menuController, panel), this);
                menuController.connectSettingsEvents();
            } catch (error) {
                this._disableButtons();
                throw error;
            }
        }
    }

    _disableButtons() {
        for (let i = this.menuControllers.length - 1; i >= 0; --i) {
            const mc = this.menuControllers[i];
            this._disableButton(mc, mc.panel);
        }
    }

    _disableButton(controller, panel) {
        panel.disconnectObject(this);

        const index = this.menuControllers.indexOf(controller);
        if (index !== -1)
            this.menuControllers.splice(index, 1);

        controller.destroy();
    }

    openPreferences() {
        // Find if an extension preferences window is already open
        const prefsWindow = global.get_window_actors().map(wa => wa.meta_window).find(w => w.wm_class === 'org.gnome.Shell.Extensions');

        if (!prefsWindow) {
            super.openPreferences();
            return;
        }

        // The current prefsWindow belongs to this extension, activate it
        if (prefsWindow.title === this.metadata.name) {
            Main.activateWindow(prefsWindow);
            return;
        }

        // If another extension's preferences are open, close it and open this extension's preferences
        prefsWindow.connectObject('unmanaged', () => {
            super.openPreferences();
            prefsWindow.disconnectObject(this);
        }, this);
        prefsWindow.delete(global.get_current_time());
    }
}

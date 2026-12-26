// Modified by Tiago Santos since 2026-12-21 (see NOTICE).
/*
 * Credits: this file is a copy of GNOME's 'placeDisplay.js' file from the 'Places Status Indicator' extension.
 * https://gitlab.gnome.org/GNOME/gnome-shell-extensions/-/blob/main/extensions/places-menu/placeDisplay.js
 */

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ShellMountOperation from 'resource:///org/gnome/shell/ui/shellMountOperation.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';

import {getFileName, getFilePath} from './fileNames.js';

Gio._promisify(Gio.AppInfo, 'launch_default_for_uri_async');
Gio._promisify(Gio.File.prototype, 'mount_enclosing_volume');
Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.Volume.prototype, 'mount');

const BACKGROUND_SCHEMA = 'org.gnome.desktop.background';
const QUERY_TIMEOUT = 2000;

const Hostname1Iface = '<node> \
<interface name="org.freedesktop.hostname1"> \
<property name="PrettyHostname" type="s" access="read" /> \
</interface> \
</node>';
const Hostname1 = Gio.DBusProxy.makeProxyWrapper(Hostname1Iface);

/**
 * Queries a file for something that cannot wait for it: a file on an unresponsive network mount
 * may never answer.
 *
 * @param {Gio.File} file
 * @param {string} attributes
 * @param {Gio.Cancellable} cancellable
 * @returns {Promise<Gio.FileInfo|null>} null when the file does not answer within QUERY_TIMEOUT or
 * the query is cancelled; rejects when the query fails
 */
function queryInfoInTime(file, attributes, cancellable) {
    return new Promise((resolve, reject) => {
        let timeoutId = 0;
        let cancelledId = 0;
        const settle = () => {
            if (timeoutId)
                GLib.source_remove(timeoutId);
            timeoutId = 0;
            if (cancelledId)
                cancellable.disconnect(cancelledId);
            cancelledId = 0;
        };
        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, QUERY_TIMEOUT, () => {
            timeoutId = 0;
            settle();
            resolve(null);
            return GLib.SOURCE_REMOVE;
        });
        // Gio.Cancellable.connect() runs the callback at once if already
        // cancelled. Disconnecting from inside the callback deadlocks.
        cancelledId = cancellable.connect(() => {
            cancelledId = 0;
            settle();
            resolve(null);
        });
        file.query_info_async(attributes, Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable).then(info => {
            settle();
            resolve(info);
        }, error => {
            settle();
            reject(error);
        });
    });
}

export class PlaceInfo extends EventEmitter {
    constructor(...params) {
        super();

        this._init(...params);
    }

    _init(kind, file, name, icon) {
        this.kind = kind;
        this.file = file;
        if (!name && getFilePath(file) === GLib.get_home_dir())
            name = _('Home');
        this._isNamed = !!name;
        this.name = name || this._getFileName();
        this.icon = icon ? new Gio.ThemedIcon({name: icon}) : this.getIcon();
    }

    destroy() {
        this.file = null;
        this.icon = null;
    }

    isRemovable() {
        return false;
    }

    // Mounting adds a mount, and the places are then rebuilt: this place is
    // destroyed while it waits, so it keeps what it needs from the start.
    async _ensureMountAndLaunch(place, context, tryMount) {
        const {file, name, icon} = place;
        try {
            await Gio.AppInfo.launch_default_for_uri_async(file.get_uri(), context, null);
        } catch (err) {
            if (!err.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_MOUNTED)) {
                Main.notifyError(_('Failed to launch “%s”').format(name), err.message);
                return;
            }

            // ShellMountOperation asks its source for an icon and a drive.
            const source = {
                get_icon: () => icon,
                get_drive: () => null,
            };
            const op = new ShellMountOperation.ShellMountOperation(source);
            try {
                await file.mount_enclosing_volume(0, op.mountOp, null);

                if (tryMount)
                    this._ensureMountAndLaunch(place, context, false);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED))
                    Main.notifyError(_('Failed to mount volume for “%s”').format(name), e.message);
            } finally {
                op.close();
            }
        }
    }

    launch(timestamp) {
        const launchContext = global.create_app_launch_context(timestamp, -1);
        const {file, name, icon} = this;
        this._ensureMountAndLaunch({file, name, icon}, launchContext, true);
    }

    getIcon() {
        this._queryInfo();

        // return a generic icon for this kind for now, until the query above
        // answers
        switch (this.kind) {
        case 'network':
            return new Gio.ThemedIcon({name: 'folder-remote-symbolic'});
        case 'devices':
            return new Gio.ThemedIcon({name: 'drive-harddisk-symbolic'});
        case 'special':
        case 'bookmarks':
        default:
            if (!this.file.is_native())
                return new Gio.ThemedIcon({name: 'folder-remote-symbolic'});
            else
                return new Gio.ThemedIcon({name: 'folder-symbolic'});
        }
    }

    // The icon and the name on the disk follow when the file answers: the menu
    // is built meanwhile, and one on an unresponsive network mount may never.
    async _queryInfo() {
        const {file} = this;
        let info;
        try {
            info = await file.query_info_async(this._queryAttributes, Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, null);
        } catch {
            info = null;
        }

        // Without a file this place was destroyed meanwhile.
        if (this.file)
            this._setInfo(info);
    }

    get _queryAttributes() {
        return 'standard::symbolic-icon,standard::display-name';
    }

    /**
     * @param {Gio.FileInfo|null} info null when the file cannot be queried, for example because it does not exist
     */
    _setInfo(info) {
        if (!info)
            return;

        this.icon = info.get_symbolic_icon() ?? this.icon;
        if (!this._isNamed)
            this.name = info.get_display_name();
        this.emit('changed');
    }

    // The name until the file answers.
    _getFileName() {
        switch (this.file.get_uri_scheme()) {
        case 'network':
            return _('Network');
        case 'recent':
            return _('Recent');
        default:
            return getFileName(this.file);
        }
    }
}

/**
 * A shortcut with a text the user typed: a file or folder when there is one by that name, else a
 * command. The shortcut starts as what the text looks like and changes when the disk has answered.
 */
export class PathInfo extends PlaceInfo {
    /**
     * @param {string} text
     * @param {string|null} title
     * @param {string} [iconName] the icon of a command; a file shows its own
     */
    _init(text, title, iconName = '') {
        this._text = text;
        this._title = title;
        this._iconName = iconName;
        this._isCommand = !text.startsWith('/');
        this._hasAnswered = false;
        super._init('special', Gio.File.new_for_path(text), title);
        if (this._isCommand)
            this._showCommand();
    }

    get _queryAttributes() {
        return `${super._queryAttributes},standard::type`;
    }

    _showCommand() {
        this.name = this._title || this._text;
        this.icon = Gio.Icon.new_for_string(this._iconName);
    }

    _setInfo(info) {
        const wasCommand = this._isCommand;
        this._isCommand = !info;
        this._hasAnswered = true;
        if (info) {
            super._setInfo(info);
        } else if (!wasCommand) {
            this._showCommand();
            this.emit('changed');
        }
    }

    launch(timestamp) {
        const context = global.create_app_launch_context(timestamp, -1);
        const {file, name, icon} = this;
        this._launchText({file, name, icon}, context);
    }

    async _launchText(place, context) {
        let {_isCommand: isCommand, _hasAnswered: hasAnswered} = this;

        // What the shortcut shows as a file or folder is only opened, also when a program has taken
        // its place: others may be able to replace a folder that is shared. A command can have
        // become a folder since the menu was built, for example one on a disk connected later.
        if (isCommand || !hasAnswered) {
            try {
                const info = await queryInfoInTime(place.file, this._queryAttributes, new Gio.Cancellable());
                if (info)
                    isCommand = hasAnswered && info.get_file_type() !== Gio.FileType.DIRECTORY;
            } catch {
                isCommand = true;
            }
        }

        // A desktop file is no command: the menu starts installed applications by their name.
        if (isCommand && !this._text.endsWith('.desktop'))
            Util.spawnCommandLine(this._text);
        else
            this._ensureMountAndLaunch(place, context, true);
    }
}

export class RootInfo extends PlaceInfo {
    _init() {
        super._init('devices', Gio.File.new_for_path('/'), _('Computer'));

        const busName = 'org.freedesktop.hostname1';
        const objPath = '/org/freedesktop/hostname1';
        new Hostname1(Gio.DBus.system, busName, objPath, (obj, error) => {
            if (error)
                return;

            this._proxy = obj;
            this._proxy.connectObject('g-properties-changed',
                this._propertiesChanged.bind(this), this);
            this._propertiesChanged(obj);
        });
    }

    getIcon() {
        return new Gio.ThemedIcon({name: 'drive-harddisk-symbolic'});
    }

    _propertiesChanged(proxy) {
        // GDBusProxy will emit a g-properties-changed when hostname1 goes down
        // ignore it
        if (proxy.g_name_owner) {
            this.name = proxy.PrettyHostname || _('Computer');
            this.emit('changed');
        }
    }

    destroy() {
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        super.destroy();
    }
}

const PlaceDeviceInfo = class ArcMenuPlaceDeviceInfo extends PlaceInfo {
    _init(kind, mount) {
        this._mount = mount;
        super._init(kind, mount.get_root(), mount.get_name());
    }

    getIcon() {
        return this._mount.get_symbolic_icon();
    }

    isRemovable() {
        return this._mount.can_eject() || this._mount.can_unmount();
    }

    canUnmount() {
        return this._mount.can_unmount();
    }

    canEject() {
        return this._mount.can_eject();
    }

    eject() {
        const unmountArgs = [
            Gio.MountUnmountFlags.NONE,
            new ShellMountOperation.ShellMountOperation(this._mount).mountOp,
            null, // Gio.Cancellable
        ];

        if (this._mount.can_eject()) {
            this._mount.eject_with_operation(...unmountArgs,
                this._ejectFinish.bind(this));
        } else {
            this._mount.unmount_with_operation(...unmountArgs,
                this._unmountFinish.bind(this));
        }
    }

    _ejectFinish(mount, result) {
        try {
            mount.eject_with_operation_finish(result);
        } catch (e) {
            this._reportFailure(e);
        }
    }

    _unmountFinish(mount, result) {
        try {
            mount.unmount_with_operation_finish(result);
        } catch (e) {
            this._reportFailure(e);
        }
    }

    _reportFailure(exception) {
        const msg = _('Ejecting drive “%s” failed:').format(this._mount.get_name());
        Main.notifyError(msg, exception.message);
    }
};

const PlaceVolumeInfo = class ArcMenuPlaceVolumeInfo extends PlaceInfo {
    _init(kind, volume) {
        this._volume = volume;
        super._init(kind, volume.get_activation_root(), volume.get_name());
    }

    launch(timestamp) {
        if (this.file) {
            super.launch(timestamp);
            return;
        }

        this._mountAndLaunch(timestamp);
    }

    async _mountAndLaunch(timestamp) {
        // The new mount rebuilds the places and destroys this one meanwhile.
        const volume = this._volume;
        const {name, icon} = this;
        // A mount operation lets the Shell ask for credentials.
        const op = new ShellMountOperation.ShellMountOperation(volume);
        try {
            await volume.mount(0, op.mountOp, null);

            const mount = volume.get_mount();
            if (!mount)
                throw new Error(_('The volume has no mount.'));

            // A later launch of this place, if it is still shown, opens the mount.
            this.file = mount.get_root();
            const launchContext = global.create_app_launch_context(timestamp, -1);
            this._ensureMountAndLaunch({file: this.file, name, icon}, launchContext, true);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED))
                Main.notifyError(_('Failed to mount volume for “%s”').format(name), e.message);
        } finally {
            op.close();
        }
    }

    getIcon() {
        return this._volume.get_symbolic_icon();
    }
};

const DEFAULT_DIRECTORIES = [
    GLib.UserDirectory.DIRECTORY_DOCUMENTS,
    GLib.UserDirectory.DIRECTORY_PICTURES,
    GLib.UserDirectory.DIRECTORY_MUSIC,
    GLib.UserDirectory.DIRECTORY_DOWNLOAD,
    GLib.UserDirectory.DIRECTORY_VIDEOS,
];

export const PlacesManager = class ArcMenuPlacesManager extends EventEmitter {
    constructor() {
        super();

        this._places = {
            special: [],
            devices: [],
            bookmarks: [],
            network: [],
        };

        this._settings = new Gio.Settings({schema_id: BACKGROUND_SCHEMA});
        this._settings.connectObject('changed::show-desktop-icons',
            () => this._updateSpecials(), this);
        this._updateSpecials();

        /*
        * Show devices, code more or less ported from nautilus-places-sidebar.c
        */
        this._volumeMonitor = Gio.VolumeMonitor.get();
        this._volumeMonitor.connectObject(
            'volume-added', () => this._updateMounts(),
            'volume-removed', () => this._updateMounts(),
            'volume-changed', () => this._updateMounts(),
            'mount-added', () => this._updateMounts(),
            'mount-removed', () => this._updateMounts(),
            'mount-changed', () => this._updateMounts(),
            'drive-connected', () => this._updateMounts(),
            'drive-disconnected', () => this._updateMounts(),
            'drive-changed', () => this._updateMounts(),
            this);
        this._updateMounts();

        this._bookmarksFile = this._findBookmarksFile();
        this._bookmarkTimeoutId = 0;

        this._monitor = this._bookmarksFile.monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._monitor.connect('changed', () => {
            if (this._bookmarkTimeoutId > 0)
                return;
            /* Defensive event compression */
            this._bookmarkTimeoutId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT, 100, () => {
                    this._bookmarkTimeoutId = 0;
                    this._reloadBookmarks();
                    return false;
                });
        });

        this._reloadBookmarks();
    }

    destroy() {
        this._bookmarksCancellable?.cancel();
        this._bookmarksCancellable = null;
        this._places.special.forEach(p => p.destroy());
        this._settings?.disconnectObject(this);
        this._settings = null;

        this._volumeMonitor.disconnectObject(this);

        if (this._monitor)
            this._monitor.cancel();
        this._monitor = null;
        if (this._bookmarkTimeoutId)
            GLib.source_remove(this._bookmarkTimeoutId);
    }

    _updateSpecials() {
        this._places.special.forEach(p => p.destroy());
        this._places.special = [];

        const homePath = GLib.get_home_dir();

        this._places.special.push(new PlaceInfo(
            'special',
            Gio.File.new_for_path(homePath),
            _('Home')));

        const specials = [];
        const dirs = DEFAULT_DIRECTORIES.slice();

        if (this._settings.get_boolean('show-desktop-icons'))
            dirs.push(GLib.UserDirectory.DIRECTORY_DESKTOP);

        for (let i = 0; i < dirs.length; i++) {
            const specialPath = GLib.get_user_special_dir(dirs[i]);
            if (!specialPath || specialPath === homePath)
                continue;

            specials.push(new PlaceInfo('special', Gio.File.new_for_path(specialPath)));
        }

        specials.sort((a, b) => GLib.utf8_collate(a.name, b.name));
        this._places.special = this._places.special.concat(specials);

        this.emit('special-updated');
    }

    _updateMounts() {
        const networkMounts = [];
        const networkVolumes = [];

        this._places.devices.forEach(p => p.destroy());
        this._places.devices = [];
        this._places.network.forEach(p => p.destroy());
        this._places.network = [];

        /* first go through all connected drives */
        const drives = this._volumeMonitor.get_connected_drives();
        for (let i = 0; i < drives.length; i++) {
            const volumes = drives[i].get_volumes();

            for (let j = 0; j < volumes.length; j++) {
                const identifier = volumes[j].get_identifier('class');
                if (identifier && identifier.includes('network')) {
                    networkVolumes.push(volumes[j]);
                } else {
                    const mount = volumes[j].get_mount();
                    if (mount)
                        this._addMount('devices', mount);
                }
            }
        }

        /* add all volumes that is not associated with a drive */
        const volumes = this._volumeMonitor.get_volumes();
        for (let i = 0; i < volumes.length; i++) {
            if (volumes[i].get_drive())
                continue;

            const identifier = volumes[i].get_identifier('class');
            if (identifier && identifier.includes('network')) {
                networkVolumes.push(volumes[i]);
            } else {
                const mount = volumes[i].get_mount();
                if (mount)
                    this._addMount('devices', mount);
            }
        }

        /* add mounts that have no volume (/etc/mtab mounts, ftp, sftp,...) */
        const mounts = this._volumeMonitor.get_mounts();
        for (let i = 0; i < mounts.length; i++) {
            if (mounts[i].is_shadowed())
                continue;

            if (mounts[i].get_volume())
                continue;

            const root = mounts[i].get_default_location();
            if (!root.is_native()) {
                networkMounts.push(mounts[i]);
                continue;
            }
            this._addMount('devices', mounts[i]);
        }

        for (let i = 0; i < networkVolumes.length; i++) {
            const mount = networkVolumes[i].get_mount();
            if (mount) {
                networkMounts.push(mount);
                continue;
            }
            this._addVolume('network', networkVolumes[i]);
        }

        for (let i = 0; i < networkMounts.length; i++)
            this._addMount('network', networkMounts[i]);

        this.emit('devices-updated');
        this.emit('network-updated');
    }

    _findBookmarksFile() {
        const paths = [
            GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-3.0', 'bookmarks']),
            GLib.build_filenamev([GLib.get_home_dir(), '.gtk-bookmarks']),
        ];

        for (let i = 0; i < paths.length; i++) {
            if (GLib.file_test(paths[i], GLib.FileTest.EXISTS))
                return Gio.File.new_for_path(paths[i]);
        }

        // The file manager creates this file with the first bookmark.
        return Gio.File.new_for_path(paths[0]);
    }

    // Reads the bookmarks without blocking the Shell: a bookmark on an
    // unresponsive network mount would otherwise freeze it.
    async _reloadBookmarks() {
        this._bookmarksCancellable?.cancel();
        const cancellable = new Gio.Cancellable();
        this._bookmarksCancellable = cancellable;

        let content;
        try {
            // The promisified call drops the leading success flag.
            const [bytes] = await this._bookmarksFile.load_contents_async(cancellable);
            content = new TextDecoder().decode(bytes);
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                console.log(`ArcMenu - Could not read bookmarks: ${e.message}`);
                return;
            }
            // Without the file there are no bookmarks.
            content = '';
        }

        const entries = [];
        for (const line of content.split('\n')) {
            const components = line.split(' ');
            const [bookmark] = components;

            if (!bookmark)
                continue;

            const file = Gio.File.new_for_uri(bookmark);
            const label = components.slice(1).join(' ') || null;
            entries.push({file, label});
        }

        // Native bookmarks that no longer exist are left out; the query also
        // gives the display name the bookmark is shown with when it has no label.
        // A location that does not answer in time keeps its bookmark, named
        // after the file, so one unresponsive mount does not hide the others.
        const results = await Promise.all(entries.map(async ({file, label}) => {
            const fallback = {file, name: label ?? (getFileName(file) || file.get_uri())};
            let info;
            try {
                info = await queryInfoInTime(file, 'standard::display-name', cancellable);
            } catch {
                return file.is_native() ? null : fallback;
            }
            if (!info)
                return fallback;
            const name = getFilePath(file) === GLib.get_home_dir() ? _('Home') : info.get_display_name();
            return {file, name: label ?? name};
        }));

        if (cancellable.is_cancelled())
            return;

        const bookmarks = [];
        for (const result of results) {
            if (!result)
                continue;

            const {file, name} = result;
            const isDuplicate = place => file.equal(place.file);
            if (this._places.special.some(isDuplicate) || bookmarks.some(isDuplicate))
                continue;

            bookmarks.push(new PlaceInfo('bookmarks', file, name));
        }

        const hadBookmarks = this._places.bookmarks.length > 0;
        this._places.bookmarks = bookmarks;

        this.emit('bookmarks-updated');
        // The device and network sections show a separator when there are
        // bookmarks, and bookmarks arrive after those sections are shown.
        // Redisplaying a section destroys its places, so rebuild them.
        if (hadBookmarks !== bookmarks.length > 0)
            this._updateMounts();
    }

    _addMount(kind, mount) {
        let devItem;

        try {
            devItem = new PlaceDeviceInfo(kind, mount);
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return;
            throw e;
        }

        this._places[kind].push(devItem);
    }

    _addVolume(kind, volume) {
        let volItem;

        try {
            volItem = new PlaceVolumeInfo(kind, volume);
        } catch (e) {
            if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                return;
            throw e;
        }

        this._places[kind].push(volItem);
    }

    get(kind) {
        return this._places[kind];
    }
};

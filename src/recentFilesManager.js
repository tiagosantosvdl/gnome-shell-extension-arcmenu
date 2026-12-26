// Modified by Tiago Santos since 2026-12-21 (see NOTICE).
import {ArcMenuManager} from './arcmenuManager.js';
import {getFileName} from './fileNames.js';

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');

const MAX_WRITE_ATTEMPTS = 5;

// The home folder can be on a slow disk or a network, so the file is never read
// or written while the Shell waits.
export const RecentFilesManager = class ArcMenuRecentFilesManager {
    constructor() {
        this._bookmarksFile = new GLib.BookmarkFile();
        this._recentFile = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']));
        this._queryCancellables = [];
        // The file's modification time and size when it was last parsed.
        this._fileStamp = null;
        this._recentFilesUris = [];
        // Reads and changes of the file run one after another, so a list asked
        // for after a removal no longer has the removed file.
        this._lastOperation = Promise.resolve();
        this._nextRead = null;
    }

    /**
     * Finds the recent files' URIs, most recent first. The file is parsed again
     * only when it has changed: a search asks on every key press.
     *
     * @returns {Promise<string[]|null>} the URIs, a new array the caller may change; null when
     * cancelCurrentQueries() was called meanwhile
     */
    async getRecentFiles() {
        const cancellable = new Gio.Cancellable();
        this._queryCancellables.push(cancellable);

        // Requests made before a read has begun share it.
        this._nextRead ??= this._enqueue(() => {
            this._nextRead = null;
            return this._read();
        });
        const uris = await this._nextRead;

        this.removeCancellableFromList(cancellable);
        return cancellable.is_cancelled() ? null : [...uris];
    }

    _enqueue(operation) {
        const result = this._lastOperation.then(operation);
        this._lastOperation = result.catch(() => {});
        return result;
    }

    async _read() {
        try {
            const info = await this._recentFile.query_info_async(
                'time::modified,time::modified-usec,standard::size', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, null);
            const stamp = [info.get_attribute_uint64('time::modified'),
                info.get_attribute_uint32('time::modified-usec'), info.get_size()].join(':');

            if (stamp !== this._fileStamp) {
                const [contents] = await this._recentFile.load_contents_async(null);
                const bookmarksFile = new GLib.BookmarkFile();
                bookmarksFile.load_from_data(contents);

                const modified = new Map(bookmarksFile.get_uris().map(uri => [uri, bookmarksFile.get_modified(uri)]));
                this._recentFilesUris = [...modified.keys()].sort((a, b) => modified.get(b) - modified.get(a));
                this._bookmarksFile = bookmarksFile;
                this._fileStamp = stamp;
            }

            return this._recentFilesUris;
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                console.log(`Could not open recent files: ${e.message}`);
                return [];
            }
            // The history was cleared.
            this._bookmarksFile = new GLib.BookmarkFile();
            this._fileStamp = null;
            this._recentFilesUris = [];
            return [];
        }
    }

    /**
     * Removes a file from the history. A failure is logged.
     *
     * @param {string} uri
     * @returns {Promise<void>} resolves when the history is saved
     */
    removeItem(uri) {
        return this._enqueue(() => this._remove(uri, MAX_WRITE_ATTEMPTS));
    }

    async _remove(uri, attempts) {
        try {
            // Other applications may have added entries since the list was read,
            // and may do so until the new content is in place.
            const [contents, etag] = await this._recentFile.load_contents_async(null);
            const bookmarksFile = new GLib.BookmarkFile();
            bookmarksFile.load_from_data(contents);
            bookmarksFile.remove_item(uri);
            // Cancelling the write would leave an incomplete file.
            await this._recentFile.replace_contents_bytes_async(new GLib.Bytes(bookmarksFile.to_data()),
                etag, false, Gio.FileCreateFlags.NONE, null);
        } catch (e) {
            if (attempts > 1 && e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG)) {
                await this._remove(uri, attempts - 1);
                return;
            }
            console.log(`Could not save recent file ${uri}: ${e.message}`);
        }
    }

    getMimeType(uri) {
        try {
            return this._bookmarksFile.get_mime_type(uri);
        } catch {
            // Removed from the history since it was listed.
            return null;
        }
    }

    async queryInfoAsync(recentFileUri) {
        const file = Gio.File.new_for_uri(recentFileUri);
        const cancellable = new Gio.Cancellable();

        if (file === null)
            return {error: 'Recent file is null.'};

        // Any application can add entries. A web address is not a file, and
        // querying one makes gvfs fetch it from that server.
        const scheme = file.get_uri_scheme();
        if (scheme === 'http' || scheme === 'https')
            return {error: `${recentFileUri} is not a file.`};

        this._queryCancellables.push(cancellable);

        try {
            const fileInfo = await file.query_info_async('standard::type,standard::is-hidden',
                0, 0, cancellable);

            this.removeCancellableFromList(cancellable);

            if (fileInfo) {
                const isHidden = fileInfo.get_attribute_boolean('standard::is-hidden');
                const showHidden = ArcMenuManager.settings.get_boolean('show-hidden-recent-files');

                if (isHidden && !showHidden)
                    return {error: `${getFileName(file)} is hidden.`};

                return {recentFile: file};
            }
            return {error: 'No File Info Found.'};
        } catch (err) {
            this.removeCancellableFromList(cancellable);

            return {error: err};
        }
    }

    removeCancellableFromList(cancellable) {
        const index = this._queryCancellables.indexOf(cancellable);
        if (index !== -1)
            this._queryCancellables.splice(index, 1);
    }

    cancelCurrentQueries() {
        if (this._queryCancellables.length === 0)
            return;

        for (let cancellable of this._queryCancellables) {
            cancellable.cancel();
            cancellable = null;
        }

        this._queryCancellables = null;
        this._queryCancellables = [];
    }

    destroy() {
        this.cancelCurrentQueries();
        this._bookmarksFile = null;
    }
};

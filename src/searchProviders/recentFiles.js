// Modified by Tiago Santos since 2026-12-21 (see NOTICE).
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {getFileName, getFilePath} from '../fileNames.js';

/**
 * @param {char} mimeType The MIME type of the resource
 * @param {int} size Icon Size
 */
function createIcon(mimeType, size) {
    const symbolicIcon = mimeType ? Gio.content_type_get_symbolic_icon(mimeType)?.to_string() : null;
    return symbolicIcon
        ? new St.Icon({gicon: Gio.Icon.new_for_string(symbolicIcon), icon_size: size})
        : new St.Icon({icon_name: 'icon-missing', icon_size: size});
}

export const RecentFilesSearchProvider = class {
    constructor(recentFilesManager) {
        this.id = 'arcmenu.recent-files';
        this.isRemoteProvider = false;
        this.canLaunchSearch = true;
        this.recentFilesManager = recentFilesManager;

        // The files of the last finished search, by URI.
        this._recentFiles = new Map();

        this.appInfo = {
            get_description: () => _('Recent Files'),
            get_name: () => _('Recent Files'),
            get_id: () => 'arcmenu.recent-files',
            get_icon: () => Gio.Icon.new_for_string('document-open-recent-symbolic'),
        };
    }

    getResultMetas(fileUris) {
        const metas = fileUris.map(fileUri => {
            const rf = this._getRecentFile(fileUri);
            if (!rf)
                return undefined;
            const parent = rf.get_parent();
            return {
                id: fileUri,
                name: getFileName(rf),
                description: parent && getFilePath(parent), // can be null
                createIcon: size => createIcon(this.recentFilesManager.getMimeType(fileUri), size),
            };
        }).filter(m => m?.name !== undefined && m?.name !== null);

        return new Promise(resolve => resolve(metas));
    }

    filterResults(results, maxNumber) {
        return results.slice(0, maxNumber);
    }

    async getInitialResultSet(terms, cancellable) {
        this.recentFilesManager.cancelCurrentQueries();

        const recentFiles = await this.recentFilesManager.getRecentFiles();
        // A newer search has started, or the search has ended.
        if (!recentFiles || cancellable?.is_cancelled())
            return [];

        // Match the names first and query only the matches: querying every
        // recent file on each key press reaches network locations too.
        const lowerTerms = terms.map(term => term.toLowerCase());
        const uris = recentFiles.filter(uri => {
            const fileName = getFileName(Gio.File.new_for_uri(uri))?.toLowerCase();
            return lowerTerms.some(term => fileName?.includes(term));
        });

        const files = await Promise.all(uris.map(async uri => {
            try {
                const result = await this.recentFilesManager.queryInfoAsync(uri);
                return result.recentFile ?? null;
            } catch (e) {
                console.warn(e);
                return null;
            }
        }));

        // A newer search has started; its results must stay.
        if (cancellable?.is_cancelled())
            return [];

        this._recentFiles = new Map();
        for (const file of files) {
            if (file)
                this._recentFiles.set(file.get_uri(), file);
        }
        return [...this._recentFiles.keys()];
    }

    getSubsearchResultSet(previousResults, terms, cancellable) {
        return this.getInitialResultSet(terms, cancellable);
    }

    activateResult(fileUri, _terms) {
        const recentFile = this._getRecentFile(fileUri);
        if (recentFile) {
            const context = global.create_app_launch_context(0, -1);

            Gio.AppInfo.launch_default_for_uri_async(recentFile.get_uri(), context, null, (o, res) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(res);
                } catch (e) {
                    Main.notifyError(_('Failed to open “%s”').format(getFileName(recentFile)), e.message);
                }
            });
        }
    }

    launchSearch() {
        const context = global.create_app_launch_context(0, -1);
        const uri = 'recent:///';

        Gio.AppInfo.launch_default_for_uri_async(uri, context, null, (o, res) => {
            try {
                Gio.AppInfo.launch_default_for_uri_finish(res);
            } catch (e) {
                Main.notifyError(_('Failed to open “%s”').format(_('Recent Files')), e.message);
            }
        });
    }

    _getRecentFile(fileUri) {
        return this._recentFiles.get(fileUri);
    }
};

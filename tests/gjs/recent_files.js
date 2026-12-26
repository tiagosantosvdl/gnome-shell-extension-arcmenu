// Run by tests/recent_files_manager_test.js: the real RecentFilesManager with the real GIO and a history file of its own.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {RecentFilesManager} from './recentFilesManager.js';

const path = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
const [A, B, C, NOT_UTF8] = ['file:///tmp/a.txt', 'file:///tmp/b%20%26.txt', 'file:///tmp/c.txt', 'file:///tmp/caf%E9.txt'];

function check(actual, expected, what) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${what}: ${JSON.stringify(actual)} instead of ${JSON.stringify(expected)}`);
}

function write(entries) {
    const history = new GLib.BookmarkFile();
    for (const [uri, seconds] of entries) {
        history.set_mime_type(uri, 'text/plain');
        history.add_application(uri, 'Editor', 'editor %u');
        history.set_modified_date_time(uri, GLib.DateTime.new_from_unix_utc(1700000000 + seconds));
    }
    history.to_file(path);
}

function read() {
    const history = new GLib.BookmarkFile();
    history.load_from_file(path);
    return history.get_uris().sort();
}

async function run() {
    const manager = new RecentFilesManager();
    check(await manager.getRecentFiles(), [], 'no history yet');

    write([[A, 1], [B, 3], [NOT_UTF8, 2]]);
    check(await manager.getRecentFiles(), [B, NOT_UTF8, A], 'most recent first');
    check(manager.getMimeType(B), 'text/plain', 'type');

    write([[A, 1], [B, 3], [NOT_UTF8, 2], [C, 4]]);
    check(await manager.getRecentFiles(), [C, B, NOT_UTF8, A], 'after an application added a file');

    GLib.chmod(path, 0o600);
    await Promise.all([manager.removeItem(B), manager.removeItem(NOT_UTF8)]);
    check(read(), [A, C], 'saved without the removed files');
    check(await manager.getRecentFiles(), [C, A], 'listed without the removed files');
    const info = Gio.File.new_for_path(path).query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null);
    check(info.get_attribute_uint32('unix::mode') & 0o777, 0o600, 'permissions');

    GLib.unlink(path);
    check(await manager.getRecentFiles(), [], 'cleared history');
    manager.destroy();
    print('completed');
}

const loop = new GLib.MainLoop(null, false);
let failure = null;
run().catch(error => {
    failure = error;
}).finally(() => loop.quit());
loop.run();
if (failure) {
    printerr(failure.message, failure.stack);
    System.exit(1);
}

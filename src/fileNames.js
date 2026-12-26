import GLib from 'gi://GLib';

// Names on disk are bytes and need not be valid UTF-8, for example files
// unpacked from an old archive. Gio.File's get_basename() and get_path() throw
// for those. Their parse name is the percent-encoded URI, which is always text.

/**
 * @param {Gio.File} file
 * @returns {string} the name of the file, percent-encoded when it isn't valid UTF-8
 */
export function getFileName(file) {
    try {
        return file.get_basename();
    } catch {
        return GLib.path_get_basename(file.get_parse_name());
    }
}

/**
 * @param {Gio.File} file
 * @returns {string|null} the local path of the file, or its URI when the path
 * isn't valid UTF-8; null for a location without a local path.
 * Gio.File.parse_name() gives the file back.
 */
export function getFilePath(file) {
    try {
        return file.get_path();
    } catch {
        return file.get_uri();
    }
}

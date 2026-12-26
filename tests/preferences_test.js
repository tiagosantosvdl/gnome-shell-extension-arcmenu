// Run with: node --test tests/preferences_test.js
// Builds the real preferences pages with GTK in gjs and checks what they show and store (tests/gjs/preferences.js).
// The settings live in memory and no window is shown. Skipped where gjs, libadwaita or a display is missing.
import assert from './assert.js';
import {spawnSync} from 'node:child_process';
import {appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative, dirname} from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'arcmenu-preferences-'));
after(() => rmSync(dir, {recursive: true, force: true}));

// What GNOME Shell's preferences process provides. gettext answers an empty text with the header of the catalogue.
const shellModule = `
export const gettext = text => text === '' ? 'Project-Id-Version: ArcMenu <header>' : text;
export const ngettext = (one, many, count) => count === 1 ? one : many;
export const pgettext = (context, text) => text;
export const PACKAGE_VERSION = '50.1';
export class ExtensionPreferences {}
`;

// Defaults of an administrator that differ from the schema's
const administratorDefaults = `
[org.gnome.shell.extensions.arcmenu]
menu-layout='enterprise'
menu-height=700
menu-button-icon-size=26
menu-button-border-radius=(true, 12)
menu-button-left-click-action='None'
icon-size-apps=30
search-entry-border-radius=(true, 9)
power-display-style='Menu'
extra-categories=[(0, true), (1, true), (3, false), (2, true), (4, false)]
`;

// The checks find this application installed
const installedApp = `[Desktop Entry]
Type=Application
Name=Installed & <App>
Exec=true
`;

function prepare() {
    cpSync(join(root, 'src'), dir, {recursive: true});
    cpSync(join(root, 'metadata.json'), join(dir, 'metadata.json'));
    cpSync(join(root, 'schemas'), join(dir, 'schemas'), {recursive: true});
    cpSync(join(root, 'tests/gjs/preferences.js'), join(dir, 'run.js'));
    writeFileSync(join(dir, 'shell.js'), shellModule);
    writeFileSync(join(dir, 'schemas/90_administrator.gschema.override'), administratorDefaults);

    for (const name of readdirSync(dir, {recursive: true}).filter(file => file.endsWith('.js'))) {
        const file = join(dir, name);
        const shell = join(relative(dirname(file), dir), 'shell.js');
        writeFileSync(file, readFileSync(file, 'utf8')
            .replace(/'resource:\/\/\/org\/gnome\/Shell\/Extensions\/js\/[^']*'/g, `'./${shell}'`));
    }

    mkdirSync(join(dir, 'data/applications'), {recursive: true});
    writeFileSync(join(dir, 'data/applications/org.example.Installed.desktop'), installedApp);

    // Not exported by the page
    appendFileSync(join(dir, 'settings/generalPage.js'), '\nexport {HotkeyDialog};\n');

    const {error, status, stderr} =
        spawnSync('glib-compile-schemas', ['--strict', join(dir, 'schemas')], {encoding: 'utf8'});
    assert.equal(status, 0, `glib-compile-schemas: ${error ?? stderr}`);
}

function run() {
    const probe = spawnSync('gjs', ['-c', `
        Object.assign(imports.gi.versions, {Adw: '1', Gtk: '4.0'});
        imports.gi.Adw;
        print(imports.gi.Gtk.init_check() ? 'ready' : 'no display');`], {encoding: 'utf8'});
    if (probe.stdout?.trim() !== 'ready')
        return {skip: `gjs with libadwaita and a display is needed: ${probe.error?.message ?? (probe.stdout + probe.stderr)}`};

    prepare();
    const {stdout, stderr, status, signal} = spawnSync('gjs', ['-m', join(dir, 'run.js'), dir], {
        encoding: 'utf8',
        timeout: 60000,
        env: {
            ...process.env, GSETTINGS_BACKEND: 'memory', XDG_SESSION_TYPE: 'wayland', LC_ALL: 'C.UTF-8',
            XDG_DATA_HOME: join(dir, 'data'),
            // The dconf command would change the settings of the desktop
            DCONF_PROFILE: join(dir, 'no-dconf'),
        },
    });
    const lines = stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    return {
        results: lines.filter(line => line.name),
        completed: lines.some(line => line.completed),
        // GTK reports a broken widget or handler here
        problems: stderr.split('\n').filter(line => /JS ERROR|CRITICAL|WARNING/.test(line) && !line.endsWith('is deprecated.')),
        output: `status ${status}, signal ${signal}\n${stderr}`,
    };
}

const {skip, results = [], completed, problems, output} = run();

test('the preferences pages run to the end without an error', {skip}, () => {
    assert.ok(completed, output);
    assert.deepEqual(problems, []);
});

for (const {name, error} of results)
    test(name, () => assert.equal(error, undefined));

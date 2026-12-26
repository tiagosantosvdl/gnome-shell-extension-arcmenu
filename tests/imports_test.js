// Run with: node --test tests/imports_test.js
// A wrong import keeps the whole extension from loading, and the other tests
// replace the imports of the modules they run. Every import between the
// extension's own modules names an existing file and something it exports.
import assert from './assert.js';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {test} from 'node:test';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../src/', import.meta.url));
const modules = readdirSync(root, {recursive: true}).filter(file => file.endsWith('.js'));
const sources = new Map(modules.map(file => [join(root, file), readFileSync(join(root, file), 'utf8')]));

// The names in "a, b as c", with the name on the given side of "as".
const names = (list, side) => list.split(',').map(entry => entry.trim()).filter(Boolean)
    .map(entry => entry.split(/\s+as\s+/).at(side));

function exportsOf(source) {
    const found = new Set();
    for (const [, name] of source.matchAll(/^export (?:async )?(?:const|let|var|class|function\*?) (\w+)/gm))
        found.add(name);
    for (const [, list] of source.matchAll(/^export \{([^}]*)\}/gm))
        names(list, -1).forEach(name => found.add(name));
    if (/^export default /m.test(source))
        found.add('default');
    return found;
}

test('imports between the modules of the extension name an existing file and what it exports', () => {
    let checked = 0;
    for (const [file, source] of sources) {
        for (const [, what, from] of source.matchAll(/^import ([^;]*?) from ['"](\.[^'"]*)['"];/gm)) {
            const target = join(dirname(file), from);
            const where = `${relative(root, file)}: ${from}`;
            assert.ok(existsSync(target), `${where} does not exist`);
            const exported = exportsOf(sources.get(target));
            const check = name => {
                assert.ok(exported.has(name), `${where} does not export ${name}`);
                checked++;
            };

            const list = /\{([^}]*)\}/.exec(what)?.[1];
            if (list !== undefined)
                names(list, 0).forEach(check);
            const alias = /\* as (\w+)/.exec(what)?.[1];
            if (alias) {
                for (const [, name] of source.matchAll(new RegExp(`(?<![\\w.])${alias}\\.(\\w+)`, 'g')))
                    check(name);
            }
            if (/^\w+/.test(what))
                check('default');
        }
    }
    assert.ok(checked > 100, `only ${checked} names were checked`);
});

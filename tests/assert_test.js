// The assertions of the tests: the same results as Node's, and a short message for mock objects.

import test from 'node:test';
import strict from 'node:assert/strict';

import assert from './assert.js';

class Item {
    constructor(name) {
        this.name = name;
        this.menu = {items: [this]};
    }
}

const item = new Item('Files');
const data = {id: 'a', list: [1, null, undefined]};
const failure = compare => {
    try {
        compare();
    } catch (error) {
        return error;
    }
    return null;
};

for (const [name, a, b] of [
    ['equal', item, item], ['equal', NaN, NaN], ['notEqual', item, new Item('Files')], ['notEqual', 1, '1'],
    ['deepEqual', [item], [item]], ['deepEqual', data, structuredClone(data)], ['deepEqual', new Map([[1, 2]]), new Map([[1, 2]])],
    ['notDeepEqual', [1], ['1']],
])
    test(`${name} passes where Node's does`, () => strict.ok(!failure(() => assert[name](a, b)) && !failure(() => strict[name](a, b))));

for (const [name, a, b] of [
    ['equal', item, null], ['equal', item, new Item('Files')], ['notEqual', item, item],
    ['deepEqual', [item], []], ['deepEqual', {added: [item]}, {added: []}], ['deepEqual', new Map([[1, item]]), new Map()],
    ['deepEqual', () => {}, () => {}], ['notDeepEqual', [item], [item]],
]) {
    test(`${name} fails without the contents of the objects`, () => {
        const error = failure(() => assert[name](a, b, 'the items'));
        strict.equal(error.message, 'the items: the comparison of two objects failed; compare their names or ids');
        strict.deepEqual(Object.keys(error), []);
    });
}

test('a failed comparison of data shows the difference', () => {
    for (const [name, a, b] of [['equal', 1, 2], ['deepEqual', ['a'], ['b']], ['deepEqual', data, {...data, id: 'b'}]])
        strict.equal(failure(() => assert[name](a, b)).message, failure(() => strict[name](a, b)).message);
});

// Node's strict assertions, with a short message for objects that are not plain data.
//
// Node prints both values of a failed comparison with everything they refer to. For the mock of a
// menu item that is the whole menu, which takes gigabytes of memory.

import strict from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';

function isData(value, depth = 0) {
    if (value === null || !['object', 'function'].includes(typeof value))
        return true;
    if (depth > 5 || !(Array.isArray(value) || [null, Object.prototype].includes(Object.getPrototypeOf(value))))
        return false;
    return Object.values(value).every(item => isData(item, depth + 1));
}

function guard(compare, passes) {
    return (actual, expected, message) => {
        if (passes(actual, expected))
            return;
        if (isData(actual) && isData(expected))
            compare(actual, expected, message);
        throw new Error(`${message ?? compare.name}: the comparison of two objects failed; compare their names or ids`);
    };
}

export default {
    ...strict,
    equal: guard(strict.equal, Object.is),
    notEqual: guard(strict.notEqual, (actual, expected) => !Object.is(actual, expected)),
    deepEqual: guard(strict.deepEqual, isDeepStrictEqual),
    notDeepEqual: guard(strict.notDeepEqual, (actual, expected) => !isDeepStrictEqual(actual, expected)),
};

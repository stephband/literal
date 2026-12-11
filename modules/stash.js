
/**
stash(element)
stash(element, data)

Quick-and-dirty get or set a value against an element using a WeakMap. Useful
for stashing data for event delegation.

Note that the `value` attribute renderer uses `stash()` internally to store
values on elements, which is useful when you want an `<input>` to have a
non-string value. Where an `'input'` or `'change'` event is delegated these
values can be retrieved inside the handler by getting `stash(input)`.
**/

export const map = new WeakMap();

export default function stash(object, value) {
    switch (arguments.length) {
        case 0:
            throw new Error(`Literal stash() too few arguments (0)`);
        case 1:
            return map.get(object);
        case 2:
            map.set(object, value);
            return value;
        default:
            throw new Error(`Literal stash() too many arguments (${ arguments.length })`);
    }
}

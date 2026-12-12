/**
deno/compile-module.js
Compiles a Literal template string into an ES module source string exporting
`async ({ ... } = {}, data = {}, include) => render\`...\`` with static named
imports from Literal's scope (and optional project scope modules).
Using a top-level arrow function ensures `this === undefined` and avoids
exposing `arguments` or a `consts` binding to template expressions.
**/

const PARAM_NAMES = ['data', 'include', 'default'];

/**
quote(str)
Wraps a string in safely escaped single quotes for generated ES module code.
**/
function quote(str) {
    return `'${ str.replace(/\\/g, '\\\\').replace(/'/g, "\\'") }'`;
}

/**
normaliseConstNames(constNames)
Normalises `constNames` (array or comma-separated string) into identifier names.
**/
export function normaliseConstNames(constNames) {
    if (Array.isArray(constNames)) return constNames.map((s) => s.trim()).filter(Boolean);
    if (typeof constNames === 'string') return constNames.split(',').map((s) => s.trim()).filter(Boolean);
    return [];
}

/**
compileModule(source, options)
Wraps raw Literal template `source` in a standalone ES module string.
Later entries in `options.scopeImports` shadow earlier ones, and parameter or
`constNames` identifiers are excluded to prevent duplicate declarations.
**/
export default function compileModule(source, options = {}) {
    if (typeof source !== 'string') throw new TypeError('Template source must be a string');

    const constList    = normaliseConstNames(options.constNames);
    const scopeImports = options.scopeImports || [];
    const claimed      = new Set([...PARAM_NAMES, ...constList]);

    // Resolve shadowing right-to-left so project scope overrides base scope
    const importLines = [];
    for (let i = scopeImports.length - 1; i >= 0; i--) {
        const { from, names } = scopeImports[i];
        const picked = [];
        for (const name of names) {
            if (claimed.has(name)) continue;
            claimed.add(name);
            picked.push(name);
        }
        if (picked.length) {
            picked.sort();
            importLines.unshift(`import { ${ picked.join(', ') } } from ${ quote(from) };`);
        }
    }

    const lines = [];
    if (options.id) lines.push(`// Compiled by literal/deno/compile-module.js from ${ options.id }`);
    if (importLines.length) lines.push(...importLines);

    // Emit default async arrow function preserving template source verbatim
    const firstParam = constList.length ? `{ ${ constList.join(', ') } } = {}` : '{} = {}' ;
    lines.push(
        '',
        `export default async (${ firstParam }, data = {}, include) => render\`${ source }\`;`,
        ''
    );

    return lines.join('\n');
}

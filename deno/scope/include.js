/**
deno/scope/include.js
Singleton template and data registries plus runtime `include(url, data)` and
top-level `render(templateOrPath, consts, data)`.
Consults the template/data registries first, logs on any cache miss, and falls
back to dynamic `import()` (or `fetch()` / custom loader), caching the result.
Pure Web-Standard JS with no Deno, Node, or `new Function()` dependencies.
**/

// Default logger invoked whenever a template or data path misses its registry
function defaultLogger(kind, target, from) {
    console.log(`[Literal] Cache miss (${ kind }), importing ${ target }${ from ? ` (from ${ from })` : '' }`);
}

// Share singleton registries across duplicate module graphs (e.g. Vite/Deno/symlinks)
const STATE_KEY = Symbol.for('literal.include.state');
const state = globalThis[STATE_KEY] || (globalThis[STATE_KEY] = {
    templates:     {},
    templatePaths: new WeakMap(),
    data:          {},
    templateBase:  null,
    dataBase:      null,
    fallback:      null,
    logger:        defaultLogger
});

// Separate singleton registries for templates and data
export const templates = state.templates;
export const data      = state.data;

const R_PROTOCOL = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
normaliseKey(key)
Normalises a local relative path to POSIX format with a leading `./` or `../`.
Leaves root-relative paths (`/`) and absolute URLs (`https://`, `file://`) intact.
**/
export function normaliseKey(key) {
    const clean = key.replace(/#.*$/, '').replaceAll('\\', '/');
    if (R_PROTOCOL.test(clean) || clean.startsWith('/')) return clean;

    const parts = [];
    for (const seg of clean.split('/')) {
        if (!seg || seg === '.') continue;
        // Collapse `..` against previous non-`..` segment, or preserve leading `..`
        if (seg === '..') {
            if (parts.length && parts[parts.length - 1] !== '..') parts.pop();
            else parts.push('..');
            continue;
        }
        parts.push(seg);
    }

    const joined = parts.join('/');
    if (!joined) return './';
    return joined.startsWith('../') || joined === '..' ? joined : './' + joined ;
}

/**
resolvePath(basePath, target)
Resolves `target` relative to `basePath` (supporting POSIX paths and URLs).
**/
export function resolvePath(basePath, target) {
    const cleanTarget = target.replace(/#.*$/, '').replaceAll('\\', '/');

    // Absolute URLs and root-relative paths stand on their own
    if (R_PROTOCOL.test(cleanTarget) || cleanTarget.startsWith('/')) return cleanTarget;

    // Resolve relative paths against URL bases using standard URL semantics
    if (basePath && R_PROTOCOL.test(basePath)) {
        return new URL(cleanTarget, basePath).href;
    }

    // Strip filename from basePath to obtain its parent directory
    const normBase = basePath ? normaliseKey(basePath) : './';
    const slash    = normBase.lastIndexOf('/');
    const baseDir  = slash === -1 ? '' : normBase.slice(0, slash + 1) ;
    return normaliseKey(baseDir + cleanTarget);
}

/**
extractBody(html)
Extracts the inner contents of `<body>...</body>` when present.
**/
export function extractBody(html) {
    const pre = /<body[^>]*>/.exec(html);
    if (!pre) return html;
    const post = /<\/body\s*>/.exec(html);
    return post ? html.slice(pre.index + pre[0].length, post.index) : html ;
}

/**
registerTemplates(entries, baseUrl)
Seeds the singleton template registry from a `{ [path]: templateFn }` map.
Optionally sets `baseUrl` (e.g. `import.meta.url` of `templates.js`) for
relative fallback dynamic `import()` calls on cache misses.
**/
export function registerTemplates(entries, baseUrl) {
    if (baseUrl) state.templateBase = baseUrl;
    if (!entries || typeof entries !== 'object') return templates;

    for (const [key, value] of Object.entries(entries)) {
        const norm = normaliseKey(key);
        templates[norm] = value;
        if (typeof value === 'function') state.templatePaths.set(value, norm);
    }

    return templates;
}

/**
registerData(entries, baseUrl)
Seeds the singleton data registry from a `{ [path]: jsonOrData }` map.
**/
export function registerData(entries, baseUrl) {
    if (baseUrl) state.dataBase = baseUrl;
    if (!entries || typeof entries !== 'object') return data;

    for (const [key, value] of Object.entries(entries)) {
        data[normaliseKey(key)] = value;
    }

    return data;
}

/**
clearTemplates()
Empties the singleton template registry and resets `templateBase`.
**/
export function clearTemplates() {
    for (const key of Object.keys(templates)) delete templates[key];
    state.templateBase = null;
}

/**
clearData()
Empties the singleton data registry and resets `dataBase`.
**/
export function clearData() {
    for (const key of Object.keys(data)) delete data[key];
    state.dataBase = null;
}

/**
setFallback(loader)
Configures an optional fallback loader `(resolvedPath, meta) => Promise<any>`
invoked on cache misses before default `fetch()` / dynamic `import()`.
**/
export function setFallback(loader) {
    state.fallback = typeof loader === 'function' ? loader : null ;
}

/**
setLogger(fn)
Configures the logger invoked on registry cache misses (`null` restores default).
**/
export function setLogger(fn) {
    state.logger = typeof fn === 'function' ? fn : defaultLogger ;
}

/**
lookupTemplate(resolvedPath)
Looks up `resolvedPath` in the singleton template registry (checking both exact
path and precompiled `.js` key). Returns `{ key, value }` or `null`.
**/
function lookupTemplate(resolvedPath) {
    if (Object.hasOwn(templates, resolvedPath)) {
        return { key: resolvedPath, value: templates[resolvedPath] };
    }

    // Precompiled templates are keyed with `.js` appended (e.g. `./templates/nav.literal.js`)
    if (!resolvedPath.endsWith('.js')) {
        const jsKey = resolvedPath + '.js';
        if (Object.hasOwn(templates, jsKey)) {
            return { key: jsKey, value: templates[jsKey] };
        }
    }

    return null;
}

/**
toImportSpecifier(kind, resolvedPath)
Maps a missed path to an importable module specifier or URL.
**/
function toImportSpecifier(kind, resolvedPath) {
    // External URLs stand as given (whether .js module or static .html/.json)
    if (R_PROTOCOL.test(resolvedPath)) return resolvedPath;

    const base = kind === 'data' ? state.dataBase : state.templateBase ;
    const target = kind === 'template' && !/\.(?:mjs|cjs|js)$/i.test(resolvedPath) ?
        resolvedPath + '.js' :
        resolvedPath ;

    return base ? new URL(target, base).href : target ;
}

/**
isHtmlInclude(resolvedPath)
Returns true when an included path is `.html`, `.literal.html`, or legacy
`.html.literal` so its inner `<body>` is extracted upon inclusion.
**/
function isHtmlInclude(resolvedPath) {
    const stripped = resolvedPath.endsWith('.js') ? resolvedPath.slice(0, -3) : resolvedPath ;
    return stripped.endsWith('.html') || stripped.endsWith('.html.literal');
}

/**
loadUncached(kind, resolvedPath, sourcePath)
Logs a cache miss, invokes the custom fallback loader or dynamic `import()` /
`fetch()`, and stores the result in the appropriate singleton registry.
**/
async function loadUncached(kind, resolvedPath, sourcePath) {
    const specifier = toImportSpecifier(kind, resolvedPath);
    state.logger(kind, specifier, sourcePath);

    // Delegate to custom fallback loader when configured
    if (state.fallback) {
        const loaded = await state.fallback(resolvedPath, { kind, specifier, sourcePath });
        if (loaded !== undefined) return storeLoaded(kind, resolvedPath, loaded);
    }

    // Fetch raw JSON or static non-JS external URLs directly over HTTP(S)
    if (R_PROTOCOL.test(resolvedPath) && !/\.(?:mjs|cjs|js)$/i.test(resolvedPath)) {
        const response = await fetch(resolvedPath);
        if (!response.ok) {
            throw new Error(`Literal include failed to fetch ${ resolvedPath } (${ response.status })`);
        }
        const value = kind === 'data' || resolvedPath.endsWith('.json') ?
            await response.json() :
            await response.text() ;
        return storeLoaded(kind, resolvedPath, value);
    }

    // Fall back to standard dynamic ES module import
    const mod = specifier.endsWith('.json') ?
        await import(specifier, { with: { type: 'json' } }) :
        await import(specifier) ;
    const value = mod.default !== undefined ? mod.default : mod ;
    return storeLoaded(kind, resolvedPath, value);
}

/**
storeLoaded(kind, resolvedPath, value)
Caches a freshly loaded template or data entry in its singleton registry.
**/
function storeLoaded(kind, resolvedPath, value) {
    if (kind === 'data') {
        data[resolvedPath] = value;
        return { key: resolvedPath, value };
    }

    const cacheKey = !resolvedPath.endsWith('.js') && !R_PROTOCOL.test(resolvedPath) ?
        resolvedPath + '.js' :
        resolvedPath ;
    templates[cacheKey] = value;
    if (typeof value === 'function') state.templatePaths.set(value, cacheKey);
    return { key: cacheKey, value };
}

/**
resolveData(dataArg, sourcePath)
Resolves the optional second argument to `include(url, data)`: passes objects
through, defaults undefined to `{}`, and looks up string paths in the data registry.
**/
async function resolveData(dataArg, sourcePath) {
    if (dataArg === undefined) return {};
    if (typeof dataArg !== 'string') return dataArg;

    // Look up string data path in singleton data registry first
    const resolved = resolvePath(sourcePath, dataArg);
    if (Object.hasOwn(data, resolved)) return data[resolved];

    // Cache miss — log and load dynamically into data registry
    const loaded = await loadUncached('data', resolved, sourcePath);
    return loaded.value;
}

/**
createInclude(sourcePath, consts)
Returns a template-scoped `include(url, data)` function whose relative paths
resolve from `sourcePath` and whose lookups hit the singleton registries first.
**/
export function createInclude(sourcePath, consts = {}) {
    return async function include(url, dataArg) {
        if (typeof url !== 'string' || !url) {
            throw new Error('Literal include() requires a non-empty path or URL string');
        }

        // Resolve template path relative to calling template
        const resolved = resolvePath(sourcePath, url);

        // Resolve template entry and optional data path concurrently
        const [entry, resolvedData] = await Promise.all([
            Promise.resolve(lookupTemplate(resolved))
                .then((hit) => hit || loadUncached('template', resolved, sourcePath)),
            resolveData(dataArg, sourcePath)
        ]);

        // Execute template function (passing child include bound to its path) or use static string
        let output;
        if (typeof entry.value === 'function') {
            output = await entry.value(consts, resolvedData, createInclude(entry.key, consts));
        }
        else if (typeof entry.value === 'string') {
            output = entry.value;
        }
        else {
            throw new Error(`Literal template registry entry for "${ resolved }" is not a function or string`);
        }

        // Extract inner <body> when including .html or .html.literal documents
        return isHtmlInclude(resolved) ? extractBody(output) : output ;
    };
}

/**
render(templateOrPath, consts, dataObj)
Renders a top-level template by registry path OR compiled template function
(preserving full HTML documents without `<body>` extraction).
**/
export async function render(templateOrPath, consts = {}, dataObj = {}) {
    if (typeof templateOrPath === 'function') {
        const sourcePath = state.templatePaths.get(templateOrPath) || './';
        return await templateOrPath(consts, dataObj, createInclude(sourcePath, consts));
    }

    // Look up template by path in singleton registry or fall back on cache miss
    const resolved = normaliseKey(templateOrPath);
    const entry    = lookupTemplate(resolved) || await loadUncached('template', resolved, null);

    if (typeof entry.value === 'string') return entry.value;

    if (typeof entry.value !== 'function') {
        throw new Error(`Literal template registry entry for "${ resolved }" is not a function or string`);
    }

    return await entry.value(consts, dataObj, createInclude(entry.key, consts));
}

export default render;

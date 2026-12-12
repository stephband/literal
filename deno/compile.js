/**
deno/compile.js
Build-time compiler for Literal templates (Deno-native).
Extension rules:
- Files with `.literal` (`.literal`, `.literal.html`, `.literal.md`,
  `.literal.css`, `.literal.svg`, plus legacy `.html.literal`/`.css.literal`/
  `.md.literal`) are compiled as dynamic ES module template functions via
  `compile-module.js`.
- Plain `.md` files are compiled from Markdown to static HTML at build time via
  `npm:marked`. `.literal.md` files compile Markdown first while preserving
  `${ ... }`.
- Plain `.html`, `.css`, `.svg` files (no `.literal`) export static strings
  verbatim — backticks and `${` are completely inert.
Emits separate registry modules: `templates.js` and optional `data.js`.
**/

import * as path     from 'jsr:@std/path@1';
import { ensureDir } from 'jsr:@std/fs@1/ensure-dir';
import * as baseScope from './scope.js';
import compileModule, { normaliseConstNames } from './compile-module.js';
import { parseMarkdown, parseLiteralMarkdown } from './parse/parse-markdown.js';

const BASE_SCOPE_KEYS  = Object.keys(baseScope);
const R_LITERAL_EXT    = /\.literal(?:\.[^./]+)?$/i;
const R_MD_EXT         = /\.md(?:\.literal)?$/i;
const R_HTTP_URL       = /^https?:\/\//i;
const DEFAULT_DIR_EXTS = new Set([
    '.literal',
    '.literal.html', '.literal.md', '.literal.css', '.literal.svg',
    '.html.literal', '.md.literal', '.css.literal',
    '.html', '.md', '.css', '.svg'
]);

/**
toPosix(filePath)
Normalises OS path separators to POSIX `/` for ES module import specifiers.
**/
function toPosix(filePath) {
    return filePath.replaceAll('\\', '/');
}

/**
quote(str)
Wraps a string in safely escaped single quotes for generated ES module code.
**/
function quote(str) {
    return `'${ str.replace(/\\/g, '\\\\').replace(/'/g, "\\'") }'`;
}

/**
relativeImport(fromFile, toFile)
Computes a relative ES module import specifier from `fromFile` to `toFile`.
**/
function relativeImport(fromFile, toFile) {
    const rel = toPosix(path.relative(path.dirname(fromFile), toFile));
    return rel.startsWith('.') ? rel : './' + rel ;
}

/**
isHttpUrl(input)
Returns true when `input` is an `http://` or `https://` URL string.
**/
function isHttpUrl(input) {
    return typeof input === 'string' && R_HTTP_URL.test(input);
}

/**
urlOutputPath(baseOutDir, rawUrl)
Maps an `http://` or `https://` URL to a safe `.js` output path inside a
sibling `<baseOutDir>-http/` or `<baseOutDir>-https/` directory.
**/
function urlOutputPath(baseOutDir, rawUrl) {
    const parsed   = new URL(rawUrl);
    const proto    = parsed.protocol.slice(0, -1).toLowerCase();
    const host     = parsed.host.replaceAll(':', '_');
    const pathname = decodeURIComponent(parsed.pathname).replace(/^\/+/, '') || 'index';
    // Strip empty, `.`, and `..` segments so remote paths stay inside the output dir
    const safePath = pathname.split('/').filter((s) => s && s !== '.' && s !== '..').join('/');
    return path.join(`${ baseOutDir }-${ proto }`, host, `${ safePath }.js`);
}

/**
fetchText(url, fetchFn)
Fetches UTF-8 text from an `http(s)://` URL at build time.
**/
async function fetchText(url, fetchFn) {
    const response = await fetchFn(url);
    if (!response.ok) {
        throw new Error(`Literal compile failed to fetch ${ url } (${ response.status })`);
    }
    return await response.text();
}

/**
getExtension(filePath)
Returns compound extensions like `.literal.html` / `.html.literal` or simple
extensions like `.html` / `.md`. Handles both local paths and `http(s)://` URLs.
**/
function getExtension(filePath) {
    const target = isHttpUrl(filePath) ? new URL(filePath).pathname : filePath ;
    const base   = path.basename(target).toLowerCase();
    // Recognise `.literal.<ext>` and legacy `.<ext>.literal` compound extensions
    const compound = /(?:\.literal\.[^.]+|\.[^.]+\.literal)$/.exec(base);
    if (compound) return compound[0];
    return path.extname(base);
}

/**
collectInputFiles(inputs, dirExtensions)
Expands local files, directories, and `http(s)://` URLs into a deterministic
sorted list. Directories are walked recursively, skipping hidden dotfiles.
**/
async function collectInputFiles(inputs, dirExtensions) {
    const seen = new Set();

    async function walkDir(dirAbs) {
        const entries = [];
        for await (const entry of Deno.readDir(dirAbs)) {
            if (entry.name.startsWith('.')) continue;
            entries.push(entry);
        }

        // Sort directory entries for deterministic builds
        entries.sort((a, b) => a.name.localeCompare(b.name));

        for (const entry of entries) {
            const full = path.join(dirAbs, entry.name);
            if (entry.isDirectory) await walkDir(full);
            else if (entry.isFile && dirExtensions.has(getExtension(full))) seen.add(full);
        }
    }

    for (const input of inputs) {
        // Keep remote HTTP(S) URLs verbatim without touching the local filesystem
        if (isHttpUrl(input)) { seen.add(input); continue; }
        const abs  = path.resolve(input);
        const stat = await Deno.stat(abs);
        if (stat.isDirectory) await walkDir(abs);
        else if (stat.isFile) seen.add(abs);
    }

    return [...seen].sort();
}

/**
writeRegistryFile(filePath, items, prefix)
Emits an ES module importing each registry entry and exporting a key-to-value map.
**/
async function writeRegistryFile(filePath, items, prefix) {
    const importLines = [];
    const entryLines  = [];

    items.forEach((item, index) => {
        const ident = `${ prefix }${ index }`;
        const attr  = item.isJson ? " with { type: 'json' }" : '';
        importLines.push(`import ${ ident } from ${ quote(item.importSpec) }${ attr };`);
        entryLines.push(`    ${ quote(item.key) }: ${ ident }`);
    });

    const source = [
        '// Generated by literal/deno/compile.js',
        ...importLines,
        '',
        'export default {',
        entryLines.join(',\n'),
        '};',
        ''
    ].join('\n');

    await ensureDir(path.dirname(filePath));
    await Deno.writeTextFile(filePath, source);
}

/**
compileData(dataPaths, options)
Builds a standalone `data.js` registry module mapping each JSON/JS data file's
root-relative path to its static import. Returns `{ files, dataPath }`.
**/
export async function compileData(dataPaths, options = {}) {
    const inputList = Array.isArray(dataPaths) ? dataPaths : [dataPaths] ;
    const rootDir   = path.resolve(options.rootDir || Deno.cwd());
    const outDir    = path.resolve(options.outDir || path.join(rootDir, '.build'));
    const dataPath  = options.dataPath ? path.resolve(options.dataPath) : path.join(outDir, 'data.js') ;
    const fetchFn   = options.fetch || globalThis.fetch;

    const absPaths = await collectInputFiles(inputList, new Set(['.json', '.js']));
    const items    = [];
    const files    = new Map();

    for (const entry of absPaths) {
        // Remote HTTP(S) JSON URLs are fetched at build time into data-http/ or data-https/
        if (isHttpUrl(entry)) {
            const parsed  = JSON.parse(await fetchText(entry, fetchFn));
            const outFile = urlOutputPath(path.join(path.dirname(dataPath), 'data'), entry);
            const modSrc  = [
                `// Compiled by literal/deno/compile.js from ${ entry }`,
                `export default ${ JSON.stringify(parsed) };`,
                ''
            ].join('\n');

            await ensureDir(path.dirname(outFile));
            await Deno.writeTextFile(outFile, modSrc);
            files.set(entry, outFile);
            items.push({
                key:        entry,
                importSpec: relativeImport(dataPath, outFile),
                isJson:     false
            });
            continue;
        }

        const rel    = toPosix(path.relative(rootDir, entry));
        const key    = rel.startsWith('.') ? rel : './' + rel ;
        const isJson = path.extname(entry).toLowerCase() === '.json';

        // Validate JSON files early during build
        if (isJson) JSON.parse(await Deno.readTextFile(entry));

        files.set(entry, key);
        items.push({
            key,
            importSpec: relativeImport(dataPath, entry),
            isJson
        });
    }

    await writeRegistryFile(dataPath, items, 'd');
    return { files, dataPath };
}

/**
compileTemplate(sourcePath, options)
Compiles a single template file or `http(s)://` URL into an ES module.
Returns the path of the emitted JS module (does not emit `templates.js` unless
`options.registry` is true).
**/
export async function compileTemplate(sourcePath, options = {}) {
    const { files } = await compileTemplates([sourcePath], {
        registry: false,
        ...options
    });
    const key = isHttpUrl(sourcePath) ? sourcePath : path.resolve(sourcePath) ;
    return files.get(key);
}

/**
compileTemplates(inputs, options)
Compiles local files/directories and `http(s)://` URL templates into standalone
ES modules via `compile-module.js`, emits `templates.js` (templates only), and
optionally emits `data.js` when `options.data` is provided.
Local templates write to `outDir` (using `_/` for `../`), while `http://` and
`https://` URLs write to sibling `<outDir>-http/` and `<outDir>-https/` dirs.
Returns `{ files, templatesPath, dataPath }`.
**/
export async function compileTemplates(inputs, options = {}) {
    const inputList       = Array.isArray(inputs) ? inputs : [inputs] ;
    const rootDir         = path.resolve(options.rootDir || Deno.cwd());
    const outDir          = path.resolve(options.outDir || path.join(rootDir, '.build'));
    const baseScopeImport = options.baseScopeImport || 'literal/deno/scope.js';
    const emitRegistry    = options.registry !== false;
    const fetchFn         = options.fetch || globalThis.fetch;
    const templatesPath   = options.templatesPath ?
        path.resolve(options.templatesPath) :
        path.join(outDir, 'templates.js') ;
    const dirExtensions   = options.extensions ?
        new Set(options.extensions) :
        DEFAULT_DIR_EXTS ;
    const constList       = normaliseConstNames(options.constNames);

    // Discover named exports on optional project scope module
    const scopeModuleAbs = options.scopeModule ? path.resolve(options.scopeModule) : null ;
    let localScopeKeys = options.scopeKeys || [];
    if (scopeModuleAbs && !options.scopeKeys) {
        const mod = await import(path.toFileUrl(scopeModuleAbs).href);
        localScopeKeys = Object.keys(mod).filter((k) => k !== 'default');
    }

    const sourceFiles = await collectInputFiles(inputList, dirExtensions);
    const files       = new Map();
    const registry    = [];

    for (const entry of sourceFiles) {
        const ext    = getExtension(entry);
        const remote = isHttpUrl(entry);
        let keyBase;
        let outPath;
        let moduleId;
        let source;

        if (remote) {
            // Mirror remote HTTP(S) URLs into sibling <outDir>-http/ or <outDir>-https/
            keyBase  = entry;
            outPath  = urlOutputPath(outDir, entry);
            moduleId = entry;
            source   = await fetchText(entry, fetchFn);
        }
        else {
            const rel = toPosix(path.relative(rootDir, entry));
            keyBase   = rel.startsWith('.') ? rel : './' + rel ;
            // Mirror parent-relative `../` segments as `_/` so external templates stay inside outDir
            const safeRel = rel.replace(/^(?:\.\.\/)+/, (m) => '_/'.repeat(m.length / 3));
            outPath   = path.join(outDir, safeRel + '.js');
            moduleId  = keyBase + '.js';
            source    = await Deno.readTextFile(entry);
        }

        let compiledSrc;
        const isLiteral  = R_LITERAL_EXT.test(ext);
        const isMarkdown = R_MD_EXT.test(ext);

        if (isLiteral) {
            // Compile `.literal.md` Markdown to HTML while preserving live `${ ... }` expressions
            const body = isMarkdown ? parseLiteralMarkdown(source) : source ;
            const scopeImports = [{ from: baseScopeImport, names: BASE_SCOPE_KEYS }];
            if (scopeModuleAbs && localScopeKeys.length) {
                scopeImports.push({ from: relativeImport(outPath, scopeModuleAbs), names: localScopeKeys });
            }
            compiledSrc = compileModule(body, { id: keyBase, constNames: constList, scopeImports });
        }
        else {
            // Static files: compile `.md` to HTML at build time; export `.html`/`.css`/`.svg` verbatim
            const content = isMarkdown ? parseMarkdown(source) : source ;
            compiledSrc = [
                `// Compiled by literal/deno/compile.js from ${ keyBase }`,
                `export default ${ JSON.stringify(content) };`,
                ''
            ].join('\n');
        }

        await ensureDir(path.dirname(outPath));
        await Deno.writeTextFile(outPath, compiledSrc);
        files.set(entry, outPath);
        registry.push({
            key:        moduleId,
            importSpec: relativeImport(templatesPath, outPath),
            isJson:     false
        });
    }

    // Emit templates.js registry (templates only)
    if (emitRegistry) await writeRegistryFile(templatesPath, registry, 't');

    // Emit separate data.js registry when data files are configured
    let dataPath = null;
    if (options.data && options.data.length) {
        const dataResult = await compileData(options.data, {
            rootDir,
            outDir,
            dataPath: options.dataPath,
            fetch:    fetchFn
        });
        dataPath = dataResult.dataPath;
    }

    return {
        files,
        templatesPath: emitRegistry ? templatesPath : null,
        dataPath
    };
}

export default compileTemplates;

// CLI: deno run -A compile.js --out=... --consts=... --scope=... [--data=...] <paths...>
if (import.meta.main) {
    const entries = [];
    const data    = [];
    const options = {};

    for (const arg of Deno.args) {
        if (arg.startsWith('--out='))            options.outDir = arg.slice(6);
        else if (arg.startsWith('--root='))      options.rootDir = arg.slice(7);
        else if (arg.startsWith('--templates=')) options.templatesPath = arg.slice(12);
        else if (arg.startsWith('--data-out='))  options.dataPath = arg.slice(11);
        else if (arg.startsWith('--data='))      data.push(arg.slice(7));
        else if (arg.startsWith('--consts='))    options.constNames = arg.slice(9);
        else if (arg.startsWith('--scope='))     options.scopeModule = arg.slice(8);
        else if (arg.startsWith('--base='))      options.baseScopeImport = arg.slice(7);
        else                                     entries.push(arg);
    }

    if (data.length) options.data = data;

    if (!entries.length) {
        console.error('Usage: deno run -A compile.js --out=<dir> [--root=<dir>] [--consts=a,b] [--scope=<file>] [--data=<file>] <path...>');
        Deno.exit(1);
    }

    const { files, templatesPath, dataPath } = await compileTemplates(entries, options);
    console.log(`Compiled ${ files.size } templates → ${ templatesPath }${ dataPath ? `, data → ${ dataPath }` : '' }`);
}

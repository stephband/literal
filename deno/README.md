# Back-end Literal (`deno/`)

Build-time precompiler and pure-JS runtime for rendering Literal templates
without runtime `new Function()` or filesystem reads (works in Deno, Cloudflare
Workers, Node, and Bun).

## File extensions

- **`.literal`, `.literal.html`, `.literal.css`, `.literal.svg`** — Compiled
  to an async ES module function via `compile-module.js`. Evaluates `${ ... }`
  with `(consts, data, include)`.
- **`.literal.md`** — Compiled from Markdown to HTML at build time (`marked`),
  then wrapped as a template function evaluating `${ ... }` outside code blocks.
- **`.md`** — Compiled from Markdown to a static HTML string at build time
  (`marked`). Zero Markdown parser ships at runtime.
- **`.html`, `.css`, `.svg`** — Exported as a static string verbatim
  (backticks and `${` are completely inert).

When included via `include()`, `.html` and `.literal.html` files automatically
have their inner `<body>...</body>` extracted; top-level `render()` preserves
full documents.

## 1. Compile templates (build time, Deno)

```js
import { compileTemplates } from 'literal/deno/compile.js';

await compileTemplates(['./templates'], {
    rootDir:     Deno.cwd(),
    outDir:      './.build',
    data:        ['./deno.json'],           // optional -> .build/data.js
    constNames:  ['debug', 'url', 'user'],  // destructured from `consts`
    scopeModule: './scope.js'               // optional project named exports
});
```

Or via CLI:

```sh
deno run --allow-read --allow-write deno/compile.js \
    --out=.build \
    --consts=debug,url,user \
    --scope=scope.js \
    --data=deno.json \
    templates
```

This emits one `.js` file per local template under `.build/templates/` (with
`_/` segments mirroring parent-relative `../` paths), remote URL templates
under `.build/templates-http/` and `.build/templates-https/`, plus
`.build/templates.js` (template registry) and `.build/data.js` (optional data
registry).

## 2. Seed registries & render (runtime)

```js
import templates from './.build/templates.js';
import dataMap   from './.build/data.js';
import {
    registerTemplates,
    registerData,
    render
} from 'literal/deno/scope/include.js';

registerTemplates(templates);
registerData(dataMap);

const html = await render('./templates/index.literal.html', consts, data);
```

- Inside templates, `include(pathOrUrl, dataOrPath)` resolves paths relative to
  the current template and checks the singleton `templates` / `data` registries
  first.
- On a cache miss it logs `[Literal] Cache miss (...)`, falls back to dynamic
  `import()` / `fetch()` (or a custom `setFallback(fn)` loader), and caches the
  result.
- Both `include(variable, data)` and external `https://...` URLs work at
  runtime.

## 3. Scope

Base helpers live in `deno/scope.js` as named ES exports. Pass a `scopeModule`
exporting named helpers to extend or shadow them at compile time.

## Tests

```sh
deno test --allow-read --allow-write --config deno.json \
    deno/compile.test.js
```

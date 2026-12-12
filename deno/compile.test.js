/**
Unit tests for literal/deno/compile-module.js, compile.js, parse-markdown.js,
and scope/include.js.
Run with: deno test --allow-read --allow-write --config deno.json deno/compile.test.js
**/

import { assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import * as path from 'jsr:@std/path@1';
import compileModule from './compile-module.js';
import { compileTemplate, compileTemplates } from './compile.js';
import {
    clearData,
    clearTemplates,
    data as dataCache,
    registerData,
    registerTemplates,
    render,
    setFallback,
    setLogger,
    templates as templateCache
} from './scope/include.js';

const SCOPE_ABS = path.toFileUrl(path.resolve(new URL('./scope.js', import.meta.url).pathname)).href;

/**
withTempProject(files, fn)
Creates an isolated temp workspace with `files` and resets singleton registries afterwards.
**/
async function withTempProject(files, fn) {
    const dir = await Deno.makeTempDir({ prefix: 'literal-precompile-' });
    clearTemplates();
    clearData();
    setFallback(null);
    setLogger(null);

    try {
        for (const [rel, content] of Object.entries(files)) {
            const full = path.join(dir, rel);
            await Deno.mkdir(path.dirname(full), { recursive: true });
            await Deno.writeTextFile(full, content);
        }
        return await fn(dir);
    }
    finally {
        clearTemplates();
        clearData();
        setFallback(null);
        setLogger(null);
        await Deno.remove(dir, { recursive: true });
    }
}

Deno.test('compileModule wraps template verbatim with named scope imports and shadowing', () => {
    const src = compileModule('<h1>${ shout(url.pathname) }</h1>', {
        id: './templates/page.literal.html',
        constNames: ['debug', 'url'],
        scopeImports: [
            { from: 'literal/deno/scope.js', names: ['render', 'id', 'debug', 'shout'] },
            { from: '../../scope.js', names: ['shout'] }
        ]
    });

    // Base scope excludes `debug` (constName) and `shout` (shadowed by project scope)
    assertStringIncludes(src, "import { id, render } from 'literal/deno/scope.js';");
    assertStringIncludes(src, "import { shout } from '../../scope.js';");
    assertStringIncludes(src, 'export default async ({ debug, url } = {}, data = {}, include) => render`<h1>${ shout(url.pathname) }</h1>`;');
});

Deno.test('precompiles .literal.html templates with consts, base scope, async arrays, and clean arrow scope', async () => {
    await withTempProject({
        'templates/page.literal.html': '<h1>${ url.pathname }</h1><p>${ values(data.items).map(v => `<span>${ slugify(v) }</span>`) }</p><i>${ typeof this }|${ typeof arguments }|${ typeof consts }</i>'
    }, async (dir) => {
        const out = await compileTemplate(path.join(dir, 'templates/page.literal.html'), {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            constNames: ['debug', 'url'],
            baseScopeImport: SCOPE_ABS
        });

        // Import and execute compiled ES module without new Function
        const { default: renderPage } = await import(path.toFileUrl(out).href);
        const html = await renderPage(
            { debug: false, url: { pathname: '/jazz' } },
            { items: { a: 'Blue In Green', b: 'So What' } }
        );

        assertEquals(html, '<h1>/jazz</h1><p><span>blue-in-green</span><span>so-what</span></p><i>undefined|undefined|undefined</i>');
    });
});

Deno.test('treats plain .html as pure static strings (backticks and ${ inert) while extracting <body> on include()', async () => {
    await withTempProject({
        'templates/static.html': '<!DOCTYPE html><body><p>Press `Enter` for ${ literal }</p></body>',
        'templates/page.literal.html': '<main>${ include("./static.html") }</main>'
    }, async (dir) => {
        const { templatesPath } = await compileTemplates([path.join(dir, 'templates')], {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            baseScopeImport: SCOPE_ABS
        });

        const { default: templates } = await import(path.toFileUrl(templatesPath).href);
        registerTemplates(templates);

        // Plain .html compiles to a static string, not a function
        assertEquals(typeof templates['./templates/static.html.js'], 'string');
        assertEquals(
            await render('./templates/page.literal.html', {}, {}),
            '<main><p>Press `Enter` for ${ literal }</p></main>'
        );
    });
});

Deno.test('compiles .md to static HTML and .literal.md to dynamic template at build time via npm:marked', async () => {
    const staticMd = [
        '# The Dots',
        '',
        'Write `jazz` charts fast.',
        '',
        '```js',
        'const chord = `Dm7 ${ root }`;',
        '```'
    ].join('\n');

    const dynamicMd = [
        '# Welcome ${ user.first_name }',
        '',
        'Tags: ${ data.tags.map(t => `<em>${ t }</em>`).join(", ") }',
        '',
        '```js',
        'const re = /\\d+/;',
        'const tpl = `stay ${ literal }`;',
        '```'
    ].join('\n');

    await withTempProject({
        'templates/about.md': staticMd,
        'templates/guide.literal.md': dynamicMd,
        'templates/page.literal.html': '<article>${ include("./about.md") }${ include("./guide.literal.md", data) }</article>'
    }, async (dir) => {
        const { templatesPath } = await compileTemplates([path.join(dir, 'templates')], {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            constNames: ['user'],
            baseScopeImport: SCOPE_ABS
        });

        const { default: templates } = await import(path.toFileUrl(templatesPath).href);
        registerTemplates(templates);

        // Static .md is pre-rendered to an HTML string (zero Marked at runtime)
        assertEquals(typeof templates['./templates/about.md.js'], 'string');
        assertEquals(typeof templates['./templates/guide.literal.md.js'], 'function');

        const html = await render('./templates/page.literal.html', { user: { first_name: 'Miles' } }, { tags: ['modal', 'bebop'] });

        // Static Markdown heading + language-js code block
        assertStringIncludes(html, '<h1>The Dots</h1>');
        assertStringIncludes(html, '<pre><code class="language-js">const chord = `Dm7 ${ root }`;');

        // Dynamic .literal.md evaluates live expressions while keeping fenced code literal
        assertStringIncludes(html, '<h1>Welcome Miles</h1>');
        assertStringIncludes(html, 'Tags: <em>modal</em>, <em>bebop</em>');
        assertStringIncludes(html, 'const re = /\\d+/;');
        assertStringIncludes(html, 'const tpl = `stay ${ literal }`;');
    });
});

Deno.test('emits separate templates.js and data.js registries and renders nested includes', async () => {
    await withTempProject({
        'deno.json': JSON.stringify({ localImports: { 'fn/': '/local/fn/' }, imports: { 'fn/': 'https://cdn/fn/' } }),
        'templates/includes/import-map.literal': '<script type="importmap">${ debug ? JSON.stringify(data.localImports) : JSON.stringify(data.imports) }</script>',
        'templates/includes/btn.html': '<!DOCTYPE html><body><button>OK</button></body>',
        'templates/includes/card.literal': '<article>${ data.title }${ include("./btn.html") }</article>',
        'templates/index.literal.html': '${ debug ? include("includes/import-map.literal", "../deno.json") : "" }${ include("./includes/card.literal", { title: data.name }) }'
    }, async (dir) => {
        const { files, templatesPath, dataPath } = await compileTemplates(
            [path.join(dir, 'templates')],
            {
                rootDir: dir,
                outDir: path.join(dir, 'out'),
                data: [path.join(dir, 'deno.json')],
                constNames: 'debug, url',
                baseScopeImport: SCOPE_ABS
            }
        );

        // templates.js holds only the 4 templates; data.js holds deno.json separately
        assertEquals(files.size, 4);
        const { default: templates } = await import(path.toFileUrl(templatesPath).href);
        const { default: dataMap }   = await import(path.toFileUrl(dataPath).href);

        assertEquals(Object.keys(templates).includes('./deno.json'), false);
        assertEquals(Object.keys(dataMap), ['./deno.json']);

        registerTemplates(templates);
        registerData(dataMap);
        assertEquals(Boolean(dataCache['./deno.json']), true);

        // Track unexpected cache misses (there should be none)
        const misses = [];
        setLogger((kind, target) => misses.push(`${ kind }:${ target }`));

        const renderIndex = templates['./templates/index.literal.html.js'];
        const devHtml = await render(renderIndex, { debug: true, url: {} }, { name: 'Doxy' });
        assertEquals(devHtml, '<script type="importmap">{"fn/":"/local/fn/"}</script><article>Doxy<button>OK</button></article>');

        const prodHtml = await render('./templates/index.literal.html', { debug: false, url: {} }, { name: 'Doxy' });
        assertEquals(prodHtml, '<article>Doxy<button>OK</button></article>');
        assertEquals(misses, []);
    });
});

Deno.test('supports dynamic include(variable, data) at runtime against the template registry', async () => {
    await withTempProject({
        'templates/widgets/chord.literal': '<b class="chord">${ data.label }</b>',
        'templates/widgets/note.literal':  '<i class="note">${ data.label }</i>',
        'templates/page.literal.html': '<main>${ include(`./widgets/${ data.kind }.literal`, { label: data.label }) }</main>'
    }, async (dir) => {
        const { templatesPath } = await compileTemplates([path.join(dir, 'templates')], {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            baseScopeImport: SCOPE_ABS
        });

        // Verify template body was preserved verbatim
        const pageCode = await Deno.readTextFile(path.join(dir, 'out/templates/page.literal.html.js'));
        assertStringIncludes(pageCode, 'include(`./widgets/${ data.kind }.literal`');

        const { default: templates } = await import(path.toFileUrl(templatesPath).href);
        registerTemplates(templates);

        assertEquals(
            await render('./templates/page.literal.html', {}, { kind: 'chord', label: 'Dm7' }),
            '<main><b class="chord">Dm7</b></main>'
        );
        assertEquals(
            await render('./templates/page.literal.html', {}, { kind: 'note', label: 'F#4' }),
            '<main><i class="note">F#4</i></main>'
        );
    });
});

Deno.test('logs cache miss and falls back to dynamic import() for uncached templates, then caches them', async () => {
    await withTempProject({
        'templates/page.literal.html': '<section>${ include("./lazy.literal", { text: data.text }) }</section>',
        'templates/lazy.literal': '<em>${ data.text }</em>'
    }, async (dir) => {
        // Compile both templates, but seed ONLY page.literal.html into the registry
        const pageOut = await compileTemplate(path.join(dir, 'templates/page.literal.html'), {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            baseScopeImport: SCOPE_ABS
        });
        await compileTemplate(path.join(dir, 'templates/lazy.literal'), {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            baseScopeImport: SCOPE_ABS
        });

        const { default: renderPage } = await import(path.toFileUrl(pageOut).href);
        const outBaseUrl = path.toFileUrl(path.join(dir, 'out/templates.js')).href;
        registerTemplates({ './templates/page.literal.html.js': renderPage }, outBaseUrl);

        // Capture cache-miss logs
        const logs = [];
        setLogger((kind, target, from) => logs.push({ kind, target, from }));

        // First render misses cache, logs, dynamically imports lazy.literal.js, and caches it
        const first = await render(renderPage, {}, { text: 'Giant Steps' });
        assertEquals(first, '<section><em>Giant Steps</em></section>');
        assertEquals(logs.length, 1);
        assertEquals(logs[0].kind, 'template');
        assertStringIncludes(logs[0].target, 'lazy.literal.js');
        assertEquals(typeof templateCache['./templates/lazy.literal.js'], 'function');

        // Second render hits cache with zero additional cache-miss logs
        const second = await render(renderPage, {}, { text: 'Naima' });
        assertEquals(second, '<section><em>Naima</em></section>');
        assertEquals(logs.length, 1);
    });
});

Deno.test('supports external URLs via registry and fallback loader, plus project scopeModule', async () => {
    await withTempProject({
        'scope.js': 'export function shout(s) { return s.toUpperCase(); }\n',
        'templates/ext.literal.html': '<div>${ shout(data.head) }|${ include("https://cdn.example.com/cached.literal", { v: 1 }) }|${ include("https://cdn.example.com/remote.literal", { v: 2 }) }</div>',
        'templates/bad.literal.html': '${ if (true) }'
    }, async (dir) => {
        const extOut = await compileTemplate(path.join(dir, 'templates/ext.literal.html'), {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            scopeModule: path.join(dir, 'scope.js'),
            baseScopeImport: SCOPE_ABS
        });
        const badOut = await compileTemplate(path.join(dir, 'templates/bad.literal.html'), {
            rootDir: dir,
            outDir: path.join(dir, 'out'),
            baseScopeImport: SCOPE_ABS
        });

        const { default: renderExt } = await import(path.toFileUrl(extOut).href);
        registerTemplates({
            './templates/ext.literal.html.js': renderExt,
            'https://cdn.example.com/cached.literal': (_c, d) => `CACHED:${ d.v }`
        });

        const misses = [];
        setLogger((_kind, target) => misses.push(target));
        setFallback((target) => {
            if (target === 'https://cdn.example.com/remote.literal') {
                return (_c, d) => `REMOTE:${ d.v }`;
            }
        });

        const html = await render(renderExt, {}, { head: 'jazz' });
        assertEquals(html, '<div>JAZZ|CACHED:1|REMOTE:2</div>');
        assertEquals(misses, ['https://cdn.example.com/remote.literal']);

        // Syntax errors in a template surface when the generated module is imported
        await assertRejects(() => import(path.toFileUrl(badOut).href), Error);
    });
});

Deno.test('mirrors external parent-relative templates under _/ segments inside outDir without collisions', async () => {
    await withTempProject({
        'shared/templates/figure.literal': '<figure>${ include("./media.literal", data) }</figure>',
        'shared/templates/media.literal':  '<img src="${ data.src }" />',
        'app/templates/page.literal.html': '<main>${ include("../../shared/templates/figure.literal", data) }</main>'
    }, async (dir) => {
        const templatesRoot = path.join(dir, 'app/templates');
        const outTemplates  = path.join(dir, 'app/.build/templates');
        const templatesPath = path.join(dir, 'app/.build/templates.js');

        const { files } = await compileTemplates(
            [templatesRoot, path.join(dir, 'shared/templates')],
            {
                rootDir: templatesRoot,
                outDir: outTemplates,
                templatesPath,
                baseScopeImport: SCOPE_ABS
            }
        );

        // External ../../shared/templates/figure.literal lands under outDir/_/_/shared/templates/
        const figOut = files.get(path.join(dir, 'shared/templates/figure.literal'));
        assertEquals(figOut, path.join(outTemplates, '_/_/shared/templates/figure.literal.js'));

        // Registry keys preserve exact relative paths so both root and nested includes resolve cleanly
        const { default: templates } = await import(path.toFileUrl(templatesPath).href);
        registerTemplates(templates);

        const html = await render('./page.literal.html', {}, { src: '/img.png' });
        assertEquals(html, '<main><figure><img src="/img.png" /></figure></main>');
    });
});

Deno.test('compiles http:// and https:// URL templates and remote JSON into sibling -http/-https dirs', async () => {
    await withTempProject({
        'app/templates/page.literal.html': '<section>${ include("https://cdn.example.com/lib/card.literal", "https://cdn.example.com/data.json") }${ include("http://legacy.example.com:8080/note.md") }</section>'
    }, async (dir) => {
        const templatesRoot = path.join(dir, 'app/templates');
        const outTemplates  = path.join(dir, 'app/.build/templates');
        const templatesPath = path.join(dir, 'app/.build/templates.js');
        const dataPath      = path.join(dir, 'app/.build/data.js');

        // Hermetic fetch stub serving both https:// and http:// URLs
        const remoteFiles = {
            'https://cdn.example.com/lib/card.literal': '<article>${ data.title }${ include("./badge.literal", data) }</article>',
            'https://cdn.example.com/lib/badge.literal': '<span>${ data.tag }</span>',
            'https://cdn.example.com/data.json': JSON.stringify({ title: 'So What', tag: 'modal' }),
            'http://legacy.example.com:8080/note.md': '**Classic**'
        };
        const mockFetch = (url) => {
            const body = remoteFiles[url];
            return Promise.resolve(new Response(body ?? 'Not Found', { status: body ? 200 : 404 }));
        };

        const { files } = await compileTemplates(
            [
                templatesRoot,
                'https://cdn.example.com/lib/card.literal',
                'https://cdn.example.com/lib/badge.literal',
                'http://legacy.example.com:8080/note.md'
            ],
            {
                rootDir: templatesRoot,
                outDir: outTemplates,
                templatesPath,
                dataPath,
                data: ['https://cdn.example.com/data.json'],
                baseScopeImport: SCOPE_ABS,
                fetch: mockFetch
            }
        );

        // Verify sibling -https/ and -http/ directories keep URLs isolated from templates/
        assertEquals(
            files.get('https://cdn.example.com/lib/card.literal'),
            path.join(dir, 'app/.build/templates-https/cdn.example.com/lib/card.literal.js')
        );
        assertEquals(
            files.get('http://legacy.example.com:8080/note.md'),
            path.join(dir, 'app/.build/templates-http/legacy.example.com_8080/note.md.js')
        );

        const { default: templates } = await import(path.toFileUrl(templatesPath).href);
        const { default: dataMap }   = await import(path.toFileUrl(dataPath).href);
        registerTemplates(templates);
        registerData(dataMap);

        // Zero cache misses — remote templates, nested relative URL include, Markdown, and remote JSON all hit registry
        const misses = [];
        setLogger((kind, target) => misses.push(`${ kind }:${ target }`));

        const html = await render('./page.literal.html', {}, {});
        assertEquals(html, '<section><article>So What<span>modal</span></article><p><strong>Classic</strong></p>\n</section>');
        assertEquals(misses, []);
    });
});

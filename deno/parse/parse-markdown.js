/**
deno/parse/parse-markdown.js
Modern ESM Markdown parser backed by `npm:marked@18` (GFM enabled, clean
`<pre><code class="language-...">` output for CSS-based front-end highlighting).
Also provides `parseLiteralMarkdown()` for `.literal.md` templates containing
live `${ ... }` expressions alongside Markdown prose and code blocks.
**/

import { Marked } from 'npm:marked@18';

const marked = new Marked({
    gfm: true
});

/**
skipQuoted(src, start)
Advances past a single- or double-quoted JS string literal starting at `start`.
**/
function skipQuoted(src, start) {
    const q = src[start];
    let i = start + 1;

    while (i < src.length) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) return i + 1;
        i++;
    }
    return src.length;
}

/**
findExpressionEnd(src, start)
Finds the closing `}` matching a `${` expression starting at `start` (after `{`).
**/
function findExpressionEnd(src, start) {
    let i = start;
    let depth = 1;

    while (i < src.length) {
        const ch = src[i];
        // Skip quoted strings inside the JS expression
        if (ch === "'" || ch === '"') { i = skipQuoted(src, i); continue; }

        // Skip nested backtick template literals inside the JS expression
        if (ch === '`') {
            i++;
            while (i < src.length) {
                if (src[i] === '\\') { i += 2; continue; }
                if (src[i] === '`') { i++; break; }
                if (src[i] === '$' && src[i + 1] === '{') {
                    i = findExpressionEnd(src, i + 2) + 1;
                    continue;
                }
                i++;
            }
            continue;
        }

        if (ch === '{') { depth++; i++; continue; }
        if (ch === '}') {
            depth--;
            if (depth === 0) return i;
            i++;
            continue;
        }
        i++;
    }

    throw new SyntaxError(`Unterminated \${ ... } expression in Markdown template at offset ${ start }`);
}

/**
maskLiteralExpressions(src)
Replaces live `${ ... }` expressions outside fenced/inline Markdown code with
inert placeholders so Marked does not mangle JS operators (`=>`, `<`, `_`).
**/
function maskLiteralExpressions(src) {
    const exprs = [];
    let out = '';
    let i = 0;

    while (i < src.length) {
        // Detect fenced code blocks at start of line (``` or ~~~)
        if (i === 0 || src[i - 1] === '\n') {
            const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(src.slice(i));
            if (fenceMatch) {
                const fenceChar = fenceMatch[1][0];
                const fenceLen  = fenceMatch[1].length;
                const lineEnd   = src.indexOf('\n', i);
                let j = lineEnd === -1 ? src.length : lineEnd + 1 ;
                const closeRe = new RegExp(`^ {0,3}${ fenceChar }{${ fenceLen },}[ \\t]*(?:\\r?\\n|$)`);

                // Advance until matching closing fence or EOF
                while (j < src.length) {
                    if (closeRe.test(src.slice(j))) {
                        const endNl = src.indexOf('\n', j);
                        j = endNl === -1 ? src.length : endNl + 1 ;
                        break;
                    }
                    const nextNl = src.indexOf('\n', j);
                    j = nextNl === -1 ? src.length : nextNl + 1 ;
                }

                out += src.slice(i, j);
                i = j;
                continue;
            }
        }

        // Preserve inline code spans (`...` or ``...``) verbatim
        if (src[i] === '`') {
            let tickLen = 0;
            while (src[i + tickLen] === '`') tickLen++;
            const closer = '`'.repeat(tickLen);
            const end = src.indexOf(closer, i + tickLen);
            if (end !== -1) {
                out += src.slice(i, end + tickLen);
                i = end + tickLen;
                continue;
            }
            out += closer;
            i += tickLen;
            continue;
        }

        // Preserve escaped sequences such as `\${`
        if (src[i] === '\\' && src[i + 1] === '$' && src[i + 2] === '{') {
            out += '${';
            i += 3;
            continue;
        }

        // Mask live `${ ... }` expression with a Markdown-safe placeholder
        if (src[i] === '$' && src[i + 1] === '{') {
            const close = findExpressionEnd(src, i + 2);
            const index = exprs.push(src.slice(i, close + 1)) - 1;
            out += `@@LITERALEXPR${ index }@@`;
            i = close + 1;
            continue;
        }

        out += src[i];
        i++;
    }

    return { masked: out, exprs };
}

/**
parseMarkdown(text)
Parses a full Markdown document into HTML via `npm:marked`.
**/
export function parseMarkdown(text) {
    return marked.parse(text);
}

/**
parseLiteralMarkdown(text)
Parses a `.literal.md` template into HTML while preserving `${ ... }`
expressions outside code blocks and escaping static backticks/backslashes for
safe embedding inside a JS tagged template literal.
**/
export function parseLiteralMarkdown(text) {
    const { masked, exprs } = maskLiteralExpressions(text);
    const html = marked.parse(masked);

    // Escape static template-literal metacharacters before restoring expressions
    const escaped = html
        .replace(/\\/g, '\\\\')
        .replace(/`/g, '\\`')
        .replace(/\$\{/g, '\\${');

    return escaped.replace(/@@LITERALEXPR(\d+)@@/g, (_m, n) => exprs[Number(n)]);
}

/**
markdown(text)
Default helper: parses multi-line text as block Markdown and single-line text
as inline Markdown.
**/
export default function markdown(text) {
    return /\n/.test(text) ?
        marked.parse(text) :
        marked.parseInline(text) ;
}

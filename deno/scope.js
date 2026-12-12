/**
deno/scope.js
Base set of server-side Literal template scope helpers exported as named ES
module exports so compiled template modules can import them directly.
**/

// Base fn helpers already used by Literal
export { default as args }        from 'fn/args.js';
export { default as cache }       from 'fn/cache.js';
export { default as get }         from 'fn/get.js';
export { default as id }          from 'fn/id.js';
export { default as isDefined }   from 'fn/is-defined.js';
export { default as noop }        from 'fn/noop.js';
export { default as nothing }     from 'fn/nothing.js';
export { default as overload }    from 'fn/overload.js';
export { default as remove }      from 'fn/remove.js';

// Literal length & string helpers
export { px, em, rem }            from './parse/parse-length.js';
// TODO: Address markdown parsing separately
// export { default as markdown } from './parse/parse-markdown.js';
// TODO: Address documentation comments() separately
// export { default as comments } from './scope/comments.js';
export { default as render }      from './scope/render.js';
export { default as pluralise }   from '../modules/scope/pluralise.js';

// Extended library of fn helpers
export { default as by }          from 'fn/by.js';
export { default as capture }     from 'fn/capture.js';
export { default as choose }      from 'fn/choose.js';
export { default as clamp }       from 'fn/clamp.js';
export { default as equals }      from 'fn/equals.js';
export { default as exec }        from 'fn/exec.js';
export { default as last }        from 'fn/last.js';
export { default as matches }     from 'fn/matches.js';
export { default as normalise }   from 'fn/normalise.js';
export { default as denormalise } from 'fn/denormalise.js';
export { default as getPath }     from 'fn/get-path.js';
export { default as setPath }     from 'fn/set-path.js';
export { default as slugify }     from 'fn/slugify.js';
export { default as toCamelCase } from 'fn/to-camel-case.js';
export { default as deg }         from 'fn/to-deg.js';
export { default as rad }         from 'fn/to-rad.js';
export { default as wrap }        from 'fn/wrap.js';

// Math functions and constants
export const abs      = Math.abs;
export const acos     = Math.acos;
export const acosh    = Math.acosh;
export const asin     = Math.asin;
export const asinh    = Math.asinh;
export const atan     = Math.atan;
export const atanh    = Math.atanh;
export const atan2    = Math.atan2;
export const ceil     = Math.ceil;
export const cbrt     = Math.cbrt;
export const expm1    = Math.expm1;
export const clz32    = Math.clz32;
export const cos      = Math.cos;
export const cosh     = Math.cosh;
export const exp      = Math.exp;
export const floor    = Math.floor;
export const fround   = Math.fround;
export const hypot    = Math.hypot;
export const imul     = Math.imul;
export const log      = Math.log;
export const log1p    = Math.log1p;
export const log2     = Math.log2;
export const log10    = Math.log10;
export const max      = Math.max;
export const min      = Math.min;
export const pow      = Math.pow;
export const random   = Math.random;
export const round    = Math.round;
export const sign     = Math.sign;
export const sin      = Math.sin;
export const sinh     = Math.sinh;
export const sqrt     = Math.sqrt;
export const tan      = Math.tan;
export const tanh     = Math.tanh;
export const trunc    = Math.trunc;
export const E        = Math.E;
export const LN10     = Math.LN10;
export const LN2      = Math.LN2;
export const LOG10E   = Math.LOG10E;
export const LOG2E    = Math.LOG2E;
export const PI       = Math.PI;
export const SQRT1_2  = Math.SQRT1_2;
export const SQRT2    = Math.SQRT2;
export const f16round = Math.f16round;

// Sane versions of isFinite() and isNaN() from Number
export const isFinite  = Number.isFinite;
export const isInteger = Number.isInteger;
export const isNaN     = Number.isNaN;

// Object functions
export const assign  = Object.assign;
export const entries = Object.entries;
export const keys    = Object.keys;
export const values  = Object.values;

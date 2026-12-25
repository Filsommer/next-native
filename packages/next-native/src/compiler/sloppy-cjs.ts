// Implicit globals of sloppy-mode CommonJS modules. A CommonJS module without "use strict" may assign names it never
// declares (`ndf2 = 0;` in ntcjs' color naming): in sloppy mode that creates a global, and Next's bundlers keep such a
// module sloppy (each module is a plain function), so Chrome runs it. The web islands page's chunks are ES modules,
// strict as a whole, where the same assignment throws ReferenceError: intentui's /colors lost its whole colour generator
//. The native islands bundle is a sloppy IIFE and needs nothing (the web islands
// build only: parsing every such module natively cost the bundle guard ~2 %). For each name such a module assigns but
// declares nowhere, the module first creates the global property as sloppy mode would (`if (!("x" in globalThis))
// globalThis.x = void 0;`): the assignment then writes that property, reads see it, and other modules see it too.
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';

type Node = { type: string; [k: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string';

const CJS = /\bmodule\.exports\b|\bexports\.[\w$]+\s*=/;
// a "use strict" directive at the top (after comments): the module is strict in Chrome too. A block comment ends at its
// first `*/` (`[^*]|\*(?!\/)`, not a lazy `[\s\S]*?`): with the lazy form a module that opens with comments and has no
// directive (webpack's eval-devtool output: `/***/` and `/*!*** … ***!*/` markers, @react-jvectormap/core) backtracked
// through every later `*/`, exponentially: tailadmin's web islands build never finished (corpus-resweep-5 §5)
export const STRICT = /^(?:\s|\/\/[^\n]*\n|\/\*(?:[^*]|\*(?!\/))*\*\/)*(['"])use strict\1/;
// the CommonJS wrapper's and the environment's names
const PROVIDED = new Set(['module', 'exports', 'require', 'global', 'globalThis', 'window', 'self', '__dirname', '__filename', 'undefined', 'NaN', 'Infinity']);

/** Names the program assigns (`x = …`, `x++`, `for (x in …)`) that no declaration in it binds (any scope: a name bound
 *  anywhere is left alone, which only errs towards leaving the module as it was). */
export function implicitGlobals(code: string, id = 'module.cjs'): string[] {
  const parsed = parseSync(id.replace(/\?.*$/, '').replace(/\.(mjs|js)$/, '.cjs'), code);
  if (parsed.errors.length) return [];
  const declared = new Set<string>(), assigned = new Set<string>();
  const bind = (p: unknown): void => {
    if (!isNode(p)) return;
    if (p.type === 'Identifier') declared.add(p.name as string);
    else if (p.type === 'ObjectPattern') for (const q of p.properties as Node[]) bind(q.type === 'RestElement' ? q.argument : q.value);
    else if (p.type === 'ArrayPattern') for (const q of p.elements as Node[]) bind(q);
    else if (p.type === 'RestElement') bind(p.argument);
    else if (p.type === 'AssignmentPattern') bind(p.left);
  };
  const target = (t: unknown) => { if (isNode(t) && t.type === 'Identifier') assigned.add(t.name as string); };
  const visit = (n: Node) => {
    switch (n.type) {
      case 'VariableDeclarator': bind(n.id); break;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        bind(n.id); for (const p of (n.params as Node[]) ?? []) bind(p); break;
      case 'ClassDeclaration': case 'ClassExpression': bind(n.id); break;
      case 'CatchClause': bind(n.param); break;
      case 'ImportSpecifier': case 'ImportDefaultSpecifier': case 'ImportNamespaceSpecifier': bind(n.local); break;
      case 'AssignmentExpression': target(n.left); break;
      case 'UpdateExpression': target(n.argument); break;
      case 'ForInStatement': case 'ForOfStatement': target(n.left); break;
    }
    for (const k in n) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c); } else if (isNode(v)) visit(v);
    }
  };
  visit(parsed.program as unknown as Node);
  return [...assigned].filter((x) => !declared.has(x) && !PROVIDED.has(x)).sort();
}

export function sloppyGlobals(): RolldownPlugin {
  return {
    name: 'nn-sloppy-globals',
    transform: {
      filter: { id: { exclude: /^\0|\.(?:tsx?|mts|cts|json|css)(?:\?|$)/ }, code: { include: CJS, exclude: STRICT } },
      handler(code, id) {
        const names = implicitGlobals(code, id);
        if (!names.length) return null;
        // on the first line (after a hashbang), so the module's lines keep their numbers
        const head = code.startsWith('#!') ? code.indexOf('\n') + 1 : 0;
        const decl = names.map((x) => `if (!(${JSON.stringify(x)} in globalThis)) globalThis[${JSON.stringify(x)}] = void 0;`).join(' ');
        return { code: code.slice(0, head) + decl + ' ' + code.slice(head) };
      },
    },
  };
}

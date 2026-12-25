// Findings and the dev/release messages come from the same resolved client graph.
// Keep absolute paths and application data out of runtime messages.
import fs from 'node:fs';
import { exportNames } from './server-actions.ts';
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { bindings, type Node } from './bindings.ts';
import { cachedDomScan, displayId, type DomScan } from './dom.ts';
import { packageOf } from './instrumentation.ts';

export interface Hint { module: string; reason: string; fix: string; owner: string }
export const webFix = 'Use a .native.tsx variant for native UI, or isolate the browser code in a smaller "use web" component.';
const sdkFix = 'Use dom.browser for a non-visual SDK, a .native.tsx variant for native behavior, or "use web" for DOM events.';
const key = (n: Node) => n.computed ? (n.property as Node).value : (n.property as Node).name;
const globals = new Set(['window', 'globalThis', 'self', 'document']);
// Ref listeners have a different event surface from React props. Window also
// receives page scroll and resize independently of the native element path.
const unsupportedInput = /^(wheel|keypress|keyup|drag(?:start|end|enter|exit|over|leave)?|drop|contextmenu|auxclick|beforeinput|composition(?:start|update|end)|copy|cut|paste)$/;
const elementOnly = /^(?:mouse|pointer)(?:enter|leave)$/;

// Resolve static property names without running user code. A variable is safe to
// follow only when this declaration is unique and never assigned again.
function literal(n: Node, init: (n: Node) => Node | null, depth = 0): string | undefined {
  if (depth > 4) return;
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  const value = init(n);
  if (value) return literal(value, init, depth + 1);
  const c = n.callee as Node | undefined;
  if (n.type !== 'CallExpression' || c?.type !== 'MemberExpression' || key(c) !== 'join') return;
  const list = c.object as Node, args = n.arguments as Node[];
  if (list.type !== 'ArrayExpression' || args.length !== 1 || args[0].value !== '') return;
  const parts = (list.elements as Node[]).map(x => x?.type === 'Literal' ? x.value : null);
  if (parts.every(x => typeof x === 'string')) return parts.join('');
}

// Only cache source-derived facts. Binding policy and diagnostics belong to
// this build, and the cache should retain neither the AST nor the module text.
function analyze(code: string, id: string) {
  const parsed = parseSync(id.replace(/\?.*$/, '').replace(/\.[cm]?js$/, '.jsx'), code);
  if (parsed.errors.length) return { events: [], edits: [] };
  const events = new Set<string>();
  const calls: Node[] = [], reads: Node[] = [], names = new Set(code.match(/[\w$]+/g) ?? []);
  const otherUses: Node[] = [];
  const { resolve, assigns } = bindings(parsed.program as unknown as Node, names, n => {
    if (n.type === 'CallExpression') {
      const c = n.callee as Node;
      if ((c.type === 'MemberExpression' && key(c) === 'addEventListener')
        || (c.type === 'Identifier' && c.name === 'addEventListener')) calls.push(n);
    }
    if (n.type === 'MemberExpression' && key(n) === 'readyState') reads.push(n);
  }, !code.includes('readyState') ? undefined : (id, parent) => {
    if (parent.type === 'MemberExpression' && ((!parent.computed && parent.property === id)
      || (parent.object === id && key(parent) === 'readyState'))) return;
    if (parent.type === 'Property' && parent.key === id && !parent.computed) return;
    otherUses.push(id);
  });
  const init = (n: Node) => {
    const b = n.type === 'Identifier' && resolve(n);
    return b && !assigns.some(a => resolve(a) === b) ? b.init : null;
  };
  for (const call of calls) {
    const arg = (call.arguments as Node[])[0];
    const type = arg && literal(arg, init);
    if (!type) continue;
    const callee = call.callee as Node;
    if (callee.type === 'Identifier' && resolve(callee)) continue;
    const obj = callee.object as Node | undefined;
    const source = obj && (init(obj) ?? obj);
    const global = !source || (source.type === 'Identifier' && globals.has(String(source.name)) && !resolve(source));
    if (unsupportedInput.test(type) || (global && elementOnly.test(type)))
      events.add(type);
  }
  const edits = new Set<Node>();
  for (const n of reads) {
    const obj = n.object as Node, source = init(obj) ?? obj;
    if (source.type !== 'MemberExpression') continue;
    const root = source.object as Node;
    if (root.type !== 'Identifier' || !['window', 'self', 'globalThis'].includes(String(root.name)) || resolve(root)) continue;
    if ((source.computed ? literal(source.property as Node, init) : key(source)) !== 'document') continue;
    // Only rebind a readiness-only alias. Otherwise the DOM scan must see
    // its original initializer, e.g. for doc.createElement("input").
    if (source !== obj && otherUses.some(id => id.name === obj.name && resolve(id)?.init === source)) continue;
    edits.add(source);
  }
  return { events: [...events], edits: [...edits].map(({ start, end }) => ({ start, end })).sort((a, b) => b.start - a.start) };
}

export function compatibilityHints(scan: DomScan, bound: (id: string) => boolean, skip: (id: string) => boolean): RolldownPlugin {
  return {
    name: 'nn-compatibility-hints',
    transform: {
      filter: { id: /\.[cm]?[jt]sx?(?:\?.*)?$/, code: /readyState|addEventListener|\b(?:document|window|self|globalThis)\b/ },
      handler(code, id) {
        if (id.startsWith('\0') || skip(id)) return null;
        if (!scan.exports && !code.includes('readyState')) return null;
        const browser = bound(id);
        const note = (reason: string, fix = sdkFix) => {
          if (!scan.exports) return;
          const previous = scan.hints.get(id);
          if (!previous) scan.hints.set(id, { reason, fix });
          else if (!previous.reason.includes(reason)) previous.reason += ' ' + reason;
        };
        if (browser) {
          note('Browser globals are bound to a limited document. UI listeners and DOM recording are inert.',
            'Track events explicitly. Use "use web" for DOM interaction or "!package" in dom.browser to opt out of an SDK binding.');
          return null;
        }
        if (/typeof\s+document\b/.test(code) && /addEventListener/.test(code))
          note('A document probe can skip window or document listeners on the native no-DOM path.');
        if (!/readyState|addEventListener/.test(code)) return null;
        const { events, edits } = cachedDomScan('compatibility', code, id, () => analyze(code, id));
        for (const type of events)
          note('Native input does not deliver the "' + type + '" DOM event to this listener. Controls relying on it may not respond.', webFix);
        if (!edits.length) return null;
        note('Document readiness is bound to the loaded browser facade at module initialization.', webFix);
        for (const n of edits) code = code.slice(0, n.start) + '__nnBrowserDocument' + code.slice(n.end);
        return { code, map: null };
      },
    },
  };
}

export function clientHints(scan: DomScan, roots: { file: string }[], web: Set<string>, root: string): Hint[] {
  const hints = new Map<string, Hint>();
  const labels = new Map<string, string>();
  const label = (id: string) => {
    if (!labels.has(id)) {
      const names = exportNames(fs.readFileSync(id, 'utf8'), id);
      labels.set(id, displayId(root, id) + '#' + (names.join(', ') || '*'));
    }
    return labels.get(id)!;
  };
  // The bundler reports real paths, but a project opened through a symlink has roots under another name.
  const real = (file: string) => { try { return fs.realpathSync(file); } catch { return file; } };
  const proxied = new Set([...web].flatMap(id => [id, real(id)]));
  const owners = new Map(roots.map(r => [real(r.file), real(r.file)]));
  for (const [file, owner] of owners) {
    if (proxied.has(file)) continue;
    const hint = scan.hints.get(file);
    const module = packageOf(file) ?? displayId(root, file);
    if (hint) hints.set(module + hint.reason, { ...hint, module, owner: label(owner) });
    for (const dep of scan.graph.get(file) ?? []) if (!owners.has(dep)) owners.set(dep, owner);
  }
  return [...hints.values()].sort((a, b) => a.module.localeCompare(b.module));
}

// A failed call can identify a missing browser method. A property read alone cannot.
// Keep the original member access and argument list so getters, this, optional calls
// and argument side effects still follow JavaScript evaluation order.
import { RolldownMagicString, type RolldownPlugin } from 'rolldown';
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';
import { cachedDomScan } from './dom.ts';
import { MISSING_METHODS } from '../runtime/chrome-members.js';

const methods = new Map(Object.entries(MISSING_METHODS));
const hint = new RegExp(`(?:\\.\\s*|\\[\\s*["'])(?:${[...methods.keys()].join('|')})\\b`);

// Wrapping a receiver in the middle of a?.b.c() would end the short circuit at b.
// Explicit parentheses already end the chain and are retained by the parser.
function inChain(node: ESTree.Expression): boolean {
  while (node.type === 'MemberExpression' || node.type === 'CallExpression' || node.type === 'TSNonNullExpression') {
    if (node.type === 'TSNonNullExpression') node = node.expression;
    else if (node.optional) return true;
    else node = node.type === 'CallExpression' ? node.callee : node.object;
  }
  return false;
}

function rewrite(code: string, id: string) {
  if (code.includes('__nnDOMCall')) return null;
  const file = id.replace(/\?.*$/, '').replace(/\.[mc]?js$/, '.jsx');
  const parsed = parseSync(file, code, { preserveParens: true });
  if (parsed.errors.length) return null;
  let edits: RolldownMagicString | undefined;
  new Visitor({
    CallExpression(call) {
      const m = call.callee;
      if (call.optional || m.type !== 'MemberExpression' || m.object.type === 'Super') return;
      const name = m.computed ? (m.property.type === 'Literal' ? m.property.value : null)
        : m.property.type === 'Identifier' ? m.property.name : null;
      if (typeof name !== 'string') return;
      const tags = methods.get(name);
      if (!tags || inChain(m.object)) return;
      // The document defines and the second DOM scan both need document.x
      // intact. The global document already has its own marked error.
      const receiver = m.object;
      if (receiver.type === 'Identifier' && receiver.name === 'document') return;
      if (receiver.type === 'MemberExpression' && !receiver.computed
        && receiver.property.type === 'Identifier' && receiver.property.name === 'document') return;
      edits ??= new RolldownMagicString(code);
      edits.appendLeft(receiver.start, '__nnDOMCall(');
      edits.appendLeft(receiver.end, `,${JSON.stringify(name)},${JSON.stringify(tags)})`);
    },
  }).visit(parsed.program);
  return edits;
}

// Rolldown consumes its native edit buffer. Cache only the resulting text
// on repeat release builds. Dev needs a fresh buffer for the source map.
export function markRequiredCalls(code: string, id: string, dev = false) {
  if (dev) {
    const edits = rewrite(code, id);
    return edits ? { code: edits } : null;
  }
  const text = cachedDomScan('m', code, id, () => rewrite(code, id)?.toString());
  return text === undefined ? null : { code: text };
}

export function requiredCalls(skip: (id: string) => boolean, dev: boolean): RolldownPlugin {
  return {
    name: 'nn-required-dom-calls',
    transform: {
      filter: { code: { include: hint } },
      handler(code, id) {
        if (id.startsWith('\0') || skip(id)) return null;
        return markRequiredCalls(code, id, dev);
      },
    },
  };
}

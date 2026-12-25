// Rolldown's strict execution order wraps module initialization in self-replacing
// functions. A getter returning one of those functions, or a var assigned inside
// one, MUST stay live. Only specialize the private shared-chunk export table,
// before minification. Public entry namespace descriptors stay untouched.
import { cachedDomScan } from './dom.ts';
import type { RolldownPlugin } from 'rolldown';
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';

const getter = /^Object\.defineProperty\(exports, '([\w$]+)', \{\s*enumerable: true,\s*get: function \(\) \{\s*return ([\w$]+);\s*\}\s*\}\);$/;

export function plainChunkExports(code: string): string | null {
  if (!code.includes('Object.defineProperty(exports, ') || !code.includes('get: function ()')) return null;
  const parsed = parseSync('chunk.js', code);
  if (parsed.errors.length) return null;
  const stable = new Set<string>();
  const edits: { start: number; end: number; key: string; name: string }[] = [];
  for (const stmt of parsed.program.body) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id) stable.add(stmt.id.name);
    if (stmt.type === 'VariableDeclaration' && stmt.kind === 'const') {
      for (const d of stmt.declarations) if (d.id.type === 'Identifier' && d.init) stable.add(d.id.name);
    }
    if (stmt.type !== 'ExpressionStatement' || stmt.expression.type !== 'CallExpression') continue;
    const match = getter.exec(code.slice(stmt.start, stmt.end));
    if (match && match[1] !== '__proto__' && stable.has(match[2])) {
      edits.push({ start: stmt.start, end: stmt.end, key: match[1], name: match[2] });
    }
  }
  if (!edits.length) return null;

  // Over-approximate writes, even in shadowing scopes. Destructuring and loop
  // targets can reassign a declaration too. Direct eval can write any binding.
  function write(target: ESTree.Node) {
    if (target.type === 'Identifier') stable.delete(target.name);
    else if (target.type === 'ArrayPattern') { for (const item of target.elements) if (item) write(item); }
    else if (target.type === 'ObjectPattern') { for (const p of target.properties) write(p.type === 'RestElement' ? p.argument : p.value); }
    else if (target.type === 'RestElement') write(target.argument);
    else if (target.type === 'AssignmentPattern') write(target.left);
    else if (target.type === 'VariableDeclaration') { for (const d of target.declarations) write(d.id); }
    else if (target.type !== 'MemberExpression') stable.clear();
  }
  new Visitor({
    AssignmentExpression: n => write(n.left),
    UpdateExpression: n => write(n.argument),
    ForInStatement: n => write(n.left),
    ForOfStatement: n => write(n.left),
    VariableDeclaration(n) { if (n.kind === 'var') write(n); },
    CallExpression(n) { if (n.callee.type === 'Identifier' && n.callee.name === 'eval') stable.clear(); },
  }).visit(parsed.program);
  let result = '', offset = 0;
  for (const { start, end, key, name } of edits) {
    if (!stable.has(name)) continue;
    result += code.slice(offset, start) + `Object.defineProperty(exports, '${key}', { enumerable: true, value: ${name} });`;
    offset = end;
  }
  return offset ? result + code.slice(offset) : null;
}

export const chunkExports: RolldownPlugin = {
  name: 'nn-plain-chunk-exports',
  renderChunk(code, chunk) {
    if (chunk.isEntry || !chunk.exports.length) return null;
    return cachedDomScan('chunk-exports', code, '', () => plainChunkExports(code));
  },
};

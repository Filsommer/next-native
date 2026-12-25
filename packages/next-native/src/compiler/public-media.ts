// Offline bundles have no server to resolve a client component's computed media URL.
// Infer a file pattern only inside a literal public directory, with a known extension.
// Never evaluate app code or follow a computed path on disk.
import { parseSync, Visitor, type ESTree } from 'rolldown/utils';

const media = /\.(?:avif|gif|jpe?g|png|svg|webp|m4a|mov|mp[34]|ogg|wav|webm)(?:[?#]|$)/i;
const hole = '\0';

export function computedMedia(chunks: string[], files: string[], basePath?: string): Set<string> {
  const dirs = new Map<string, string[]>();
  for (const file of files) {
    const slash = file.lastIndexOf('/');
    if (slash < 1 || !media.test(file)) continue;
    const dir = '/' + file.slice(0, slash + 1);
    if (!dirs.has(dir)) dirs.set(dir, []);
    dirs.get(dir)!.push(file.slice(slash + 1));
  }
  const found = new Set<string>();
  if (!dirs.size) return found;
  for (const code of chunks) {
    if (!/["'`]\/[^/"'`\s]+\//.test(code) || !/\.[a-z0-9]{3,4}["'`?#]/i.test(code)) continue;
    const parsed = parseSync('chunk.js', code);
    if (parsed.errors.length) continue;
    // A closure can run both before and after a later write. Keep the original
    // matches, then revisit the chunk with those captures treated as unknown.
    type Binding = { id: ESTree.Node; depth: number; value: string; captured?: boolean };
    const writtenCaptures = new Set<ESTree.Node>();
    const scopes = [new Map<string, Binding>()];
    let depth = 0;
    function lookup(name: string) {
      for (let i = scopes.length - 1; i >= 0; i--) {
        const binding = scopes[i].get(name);
        if (binding) return binding;
      }
    }
    let parts = new WeakMap<object, string>();
    function part(node: ESTree.Node): string {
      if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
      if (node.type === 'Identifier') {
        const binding = lookup(node.name);
        if (!binding || binding.value === hole) return hole;
        if (binding.depth !== depth) {
          if (writtenCaptures.has(binding.id)) return hole;
          binding.captured = true;
        }
        return binding.value;
      }
      return parts.get(node) ?? hole;
    }
    function record(node: ESTree.Node, value: string) {
      // Bound repeated concatenation (including e.g. x = x + x in generated code).
      if (value.length > 1024) return;
      parts.set(node, value);
      if (!value.startsWith('/') || !value.includes(hole)) return;
      const url = value.split(/[?#]/, 1)[0];
      if (!media.test(url)) return;
      const slash = url.lastIndexOf('/');
      const dir = url.slice(0, slash + 1);
      const pieces = url.slice(slash + 1).split(hole);
      if (pieces.length < 2) return;
      // Match the static fragments in order within one basename. Avoid a chain of
      // wildcard regexes with unbounded backtracking on a nearly matching filename.
      const first = pieces.shift()!, last = pieces.pop()!;
      for (const prefix of basePath && dir.startsWith(basePath + '/') ? [dir, dir.slice(basePath.length)] : [dir]) {
        for (const name of dirs.get(prefix) ?? []) {
          if (!name.startsWith(first) || !name.endsWith(last)) continue;
          let pos = first.length;
          for (const piece of pieces) {
            const at = name.indexOf(piece, pos);
            if (at < 0) { pos = Infinity; break; }
            pos = at + piece.length;
          }
          if (pos <= name.length - last.length) found.add(prefix.slice(1) + name);
        }
      }
    }
    // A write (even in a conditional) makes the initializer unreliable. Forget
    // only the nearest binding, keeping unmodified URL prefixes in outer scopes.
    function forget(node: ESTree.Node) {
      switch (node.type) {
        case 'Identifier': {
          const binding = lookup(node.name);
          if (binding) {
            if (binding.captured) writtenCaptures.add(binding.id);
            binding.value = hole;
          }
          break;
        }
        case 'ArrayPattern': for (const item of node.elements) if (item) forget(item); break;
        case 'ObjectPattern': for (const prop of node.properties) forget(prop.type === 'Property' ? prop.value : prop); break;
        case 'AssignmentPattern': forget(node.left); break;
        case 'RestElement': forget(node.argument); break;
      }
    }
    // Minifiers often reuse a short name as both a URL prefix and a callback
    // parameter. Don't substitute the outer prefix for the callback's argument.
    function enterFunction(fn: { params: ESTree.Node[] }) {
      depth++;
      const locals = new Map<string, Binding>();
      for (const param of fn.params) if (param.type === 'Identifier') locals.set(param.name, { id: param, depth, value: hole });
      scopes.push(locals);
    }
    function leaveScope() { scopes.pop(); }
    function leaveFunction() { depth--; leaveScope(); }
    const visitor = new Visitor({
      FunctionDeclaration: enterFunction, 'FunctionDeclaration:exit': leaveFunction,
      FunctionExpression: enterFunction, 'FunctionExpression:exit': leaveFunction,
      ArrowFunctionExpression: enterFunction, 'ArrowFunctionExpression:exit': leaveFunction,
      BlockStatement() { scopes.push(new Map()); },
      'BlockStatement:exit': leaveScope,
      'VariableDeclarator:exit'(node) {
        if (node.id.type === 'Identifier') {
          scopes.at(-1)!.set(node.id.name, { id: node.id, depth, value: node.init ? part(node.init) : hole });
        }
      },
      'AssignmentExpression:exit'(node) { forget(node.left); },
      'UpdateExpression:exit'(node) { forget(node.argument); },
      ForOfStatement(node) { forget(node.left); },
      ForInStatement(node) { forget(node.left); },
      'BinaryExpression:exit'(node) {
        if (node.operator === '+') record(node, part(node.left) + part(node.right));
      },
      'TemplateLiteral:exit'(node) {
        let s = node.quasis[0].value.cooked ?? '';
        node.expressions.forEach((expr, i) => { s += part(expr) + (node.quasis[i + 1].value.cooked ?? ''); });
        record(node, s);
      },
    });
    visitor.visit(parsed.program);
    if (writtenCaptures.size) {
      scopes[0].clear();
      parts = new WeakMap();
      visitor.visit(parsed.program);
    }
  }
  return found;
}

// Follow a text node only into a style element. A sheet implementation can
// keep tags in a list, pass them between local helpers or store them on this.
// Index only modules using style text or CSSOM. Reject mixed/unknown writers.
import { bindings, type Node } from './bindings.ts';

const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && 'type' in v;
const member = (n: Node) => n.type === 'MemberExpression' && !n.computed ? (n.property as Node).name as string : '';
const adds = new Set(['appendChild', 'insertBefore', 'append', 'prepend', 'replaceChildren']);
const styleMethods = new Set([...adds, 'getAttribute', 'hasAttribute', 'getAttributeNames', 'setAttribute', 'removeAttribute',
  'matches', 'closest', 'getRootNode', 'removeChild', 'hasChildNodes', 'remove', 'after', 'before']);
const textMembers = new Set(['data', 'nodeValue', 'textContent', 'wholeText', 'appendData', 'length', 'nodeType', 'nodeName', 'parentNode', 'parentElement', 'isConnected', 'remove']);

export function styleTextCalls(program: Node): Set<number> | null {
  const parent = new Map<Node, Node>(), names = new Set<string>();
  const collect = (n: Node) => {
    if (n.type === 'Identifier') names.add(n.name as string);
    for (const v of Object.values(n)) for (const child of Array.isArray(v) ? v : [v]) {
      if (isNode(child)) { parent.set(child, n); collect(child); }
    }
  };
  collect(program);
  const { resolve, assigns } = bindings(program, names, () => {});
  const local = (id: Node) => resolve(id)?.local;
  const reassigned = new Set(assigns.map(local));
  const functions = new Map<string, Node>(), writes = new Map<string, Node[]>(), returns = new Map<Node, Node[]>();
  const put = <T>(map: Map<T, Node[]>, key: T, value: Node) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(value);
  };
  // Class methods share a receiver. Also recognize the transpiled forms
  // C.prototype.method = function… and var p = C.prototype; p.method = …
  const receiver = (at: Node): string => {
    for (let n = parent.get(at); n; n = parent.get(n)) {
      if (n.type === 'ClassBody') return 'class' + n.start;
      if (!/^Function/.test(n.type)) continue;
      const p = parent.get(n)!;
      if (p.type === 'MethodDefinition') continue;
      if (p.type === 'AssignmentExpression') {
        const obj = (p.left as Node).object as Node | undefined;
        const proto = obj?.type === 'Identifier' ? resolve(obj)?.init : obj;
        if (proto && member(proto) === 'prototype') {
          const ctor = local(proto.object as Node);
          if (ctor) return 'this' + ctor.start;
        }
      }
      return 'this' + ((n.id as Node)?.start ?? n.start);
    }
    return '';
  };
  const key = (n: Node): string => {
    if (n.type === 'ThisExpression') return receiver(n);
    if (n.type === 'Identifier') {
      const b = resolve(n);
      if (b?.init?.type === 'ThisExpression' && !reassigned.has(b.local)) return receiver(b.init);
      return b ? 'id' + b.local.start : '';
    }
    if (member(n)) {
      const base = key(n.object as Node);
      if (base) return base + '.' + member(n);
    }
    return '';
  };
  // A list can be read through an alias, and a write through the alias
  // contaminates the original too. Keep aliases separate for scalar writes.
  const listKey = (n: Node, seen = new Set<Node>()): string => {
    const b = n.type === 'Identifier' && resolve(n);
    if (b && b.init && !reassigned.has(b.local) && !seen.has(b.local) && seen.size < 32
      && (b.init.type === 'Identifier' || member(b.init))) {
      seen.add(b.local);
      return listKey(b.init, seen);
    }
    return key(n);
  };
  const listWrites = new Map<string, Node[]>();
  // An untracked alias can write anything. Use the program as an unknown
  // value (never a style), propagated like any other element write. Scalar
  // tags and other lists in the same scope are unaffected.
  const escapeList = (n: Node) => {
    const k = listKey(n);
    if (k) put(listWrites, k, program);
  };
  const escapes = (n: Node, p: Node) => {
    if (p.test === n) return false;
    switch (p.type) {
      case 'MemberExpression': case 'CallExpression': // indexed separately
      case 'UnaryExpression': case 'BinaryExpression': return false;
      case 'VariableDeclarator': return p.init === n && (p.id as Node).type !== 'Identifier';
      case 'AssignmentExpression': return p.right === n && (!key(p.left as Node) || parent.get(p)?.type !== 'ExpressionStatement');
      case 'Property': return p.value === n;
      case 'FunctionExpression': case 'FunctionDeclaration': case 'ArrowFunctionExpression': return p.body === n;
      default: return true;
    }
  };
  const write = (target: Node, value: Node) => {
    // A pattern writes each target, not the pattern as a whole. We don't
    // resolve individual extracted values, so keep the pattern as unknown.
    if (target.type === 'ArrayPattern') {
      for (const item of target.elements as Node[]) if (item) write(item, target);
      return;
    }
    if (target.type === 'ObjectPattern') {
      for (const prop of target.properties as Node[]) write((prop.value ?? prop.argument) as Node, target);
      return;
    }
    if (target.type === 'AssignmentPattern' || target.type === 'RestElement') {
      write((target.left ?? target.argument) as Node, value);
      return;
    }
    const k = key(target);
    if (k) {
      put(writes, k, value);
      if (/Function/.test(value.type)) functions.set(k, value);
    } else if (target.type === 'MemberExpression' && target.computed) {
      put(listWrites, listKey(target.object as Node), value);
    }
  };
  const calls: Node[] = [];
  for (const [n, p] of parent) {
    // Includes object values, conditional branches and parameter defaults.
    if ((n.type === 'Identifier' || member(n)) && escapes(n, p)) escapeList(n);
    if (n.type === 'FunctionDeclaration' && n.id) functions.set(key(n.id as Node), n);
    if (n.type === 'MethodDefinition' && !n.static && !n.computed) functions.set('class' + p.start + '.' + (n.key as Node).name, n.value as Node);
    if (n.type === 'PropertyDefinition' && !n.static && !n.computed && isNode(n.value)) put(writes, 'class' + p.start + '.' + (n.key as Node).name, n.value);
    if (n.type === 'VariableDeclarator' && n.init) write(n.id as Node, n.init as Node);
    if (n.type === 'AssignmentExpression') write(n.left as Node, n.right as Node);
    if (n.type === 'ArrowFunctionExpression' && (n.body as Node).type !== 'BlockStatement') put(returns, n, n.body as Node);
    if (n.type === 'ReturnStatement' && n.argument) {
      let fn: Node | undefined = p;
      while (fn && !/Function/.test(fn.type)) fn = parent.get(fn);
      if (fn) put(returns, fn, n.argument as Node);
    }
    if (n.type === 'CallExpression') calls.push(n);
  }
  for (const call of calls) {
    const c = call.callee as Node, args = call.arguments as Node[];
    if (['push', 'unshift', 'splice', 'fill'].includes(member(c))) {
      for (const arg of args.slice(member(c) === 'splice' ? 2 : 0)) put(listWrites, listKey(c.object as Node), arg);
    }
    const fn = key(c) && functions.get(key(c));
    const params = fn ? fn.params as Node[] : [];
    params.forEach((param, i) => {
      if (param.type === 'Identifier') write(param, args[i] ?? call);
    });
    // Opaque callees and destructured, default or rest parameters can also
    // mutate a caller's list through a binding we haven't indexed.
    args.forEach((arg, i) => {
      if (params[i]?.type !== 'Identifier') escapeList(arg);
    });
  }

  // Reads follow parameters to arguments below. Element writes travel in the
  // same direction too: put(list, ref) can change list[0] in the caller.
  // Wait for every call site so nested helpers work in either source order.
  for (const [target, values] of listWrites) {
    const pending = new Set([target]);
    for (const k of pending) {
      for (const value of values) put(writes, k + '[]', value);
      for (const source of writes.get(k) ?? []) {
        const arg = listKey(source);
        if (arg) pending.add(arg);
      }
    }
  }

  const elements = (list: Node, seen = new Set<string>()): Node[] | null => {
    const k = listKey(list), sources = writes.get(k);
    if (!k || !sources || seen.has(k) || seen.size > 32) return null;
    const items = [...writes.get(k + '[]') ?? []];
    for (const source of sources) {
      if (source.type === 'ArrayExpression') items.push(...source.elements as Node[]);
      else {
        const other = elements(source, new Set(seen).add(k));
        if (!other) return null;
        items.push(...other);
      }
    }
    return items;
  };
  const style = (n: Node, seen = new Set<Node>()): boolean => {
    if (seen.has(n) || seen.size > 32) return false;
    const next = new Set(seen).add(n);
    let sources: Node[] | undefined;
    if (n.type === 'CallExpression') {
      const c = n.callee as Node;
      if (member(c) === 'createElement') {
        const tag = (n.arguments as Node[])[0];
        return tag?.value === 'style' || (tag?.type === 'TemplateLiteral' && !(tag.expressions as Node[]).length
          && (tag.quasis as { value: { cooked: string } }[])[0].value.cooked === 'style');
      }
      const fn = key(c) && functions.get(key(c));
      if (fn) sources = returns.get(fn);
    } else if (n.type === 'MemberExpression' && n.computed) {
      sources = elements(n.object as Node) ?? undefined;
    } else if (n.type === 'SequenceExpression') return style((n.expressions as Node[]).at(-1)!, next);
    else if (n.type === 'ConditionalExpression') sources = [n.consequent, n.alternate] as Node[];
    else if (n.type === 'ParenthesizedExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSAsExpression') return style(n.expression as Node, next);
    else sources = writes.get(key(n));
    const values = sources?.filter((s) => s && s.raw !== 'null');
    return !!values?.length && values.every((s) => style(s, next));
  };
  // A list of styles does not make arbitrary element methods available.
  // A null result keeps the factory itself on the web, even in CSSOM-only code.
  for (const call of calls) {
    const c = call.callee as Node;
    if (member(c) && !styleMethods.has(member(c)) && style(c.object as Node)) return null;
  }
  const intoStyle = (arg: Node, p: Node) => {
    if (p.type !== 'CallExpression') return false;
    const c = p.callee as Node;
    return adds.has(member(c)) && (!['insertBefore', 'appendChild'].includes(member(c)) || (p.arguments as Node[])[0] === arg)
      && style(c.object as Node);
  };
  const safe = new Set<number>();
  for (const call of calls) {
    if (member(call.callee as Node) !== 'createTextNode') continue;
    const p = parent.get(call)!;
    if (intoStyle(call, p)) { safe.add(call.start); continue; }
    // An assignment expression used as a value can leak the text to a
    // different receiver even if every later use of the name is safe.
    if (p.type === 'AssignmentExpression' && parent.get(p)?.type !== 'ExpressionStatement') continue;
    const id = (p.type === 'VariableDeclarator' ? p.id : p.type === 'AssignmentExpression' ? p.left : null) as Node | null;
    if (!id || id.type !== 'Identifier' || !local(id)) continue;
    let used = false, ok = true;
    for (const [ref, owner] of parent) {
      if (ref.type !== 'Identifier' || ref.name !== id.name || ref === id || ref === local(id)
        || (owner.property === ref && !owner.computed) || local(ref) !== local(id)) continue;
      if (owner.object === ref && textMembers.has(member(owner))) continue;
      if ((owner.type === 'UnaryExpression' && owner.operator === '!') || owner.test === ref) continue;
      if (intoStyle(ref, owner)) used = true;
      else { ok = false; break; }
    }
    if (used && ok) safe.add(call.start);
  }
  return safe;
}

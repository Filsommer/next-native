// Both the asset and store transforms need to distinguish a particular binding from
// unrelated variables with the same spelling. Index only the requested names.
export type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const FUNCTION = /^(?:Function|ArrowFunction)/;
const SCOPE = /^(?:Program|BlockStatement|StaticBlock|For(?:In|Of)?Statement|SwitchStatement|CatchClause|(?:Arrow)?Function)/;

type Binding = { name: string; local: Node; scope: Node; init: Node | null };

/** Collect uses in inspect, then resolve them after seeing declarations later in the same scope. */
export function bindings(program: Node, names: ReadonlySet<string>, inspect: (node: Node) => void,
  reference?: (id: Node, parent: Node) => void) {
  const binds: Binding[] = [], assigns: Node[] = [];
  const stack: Node[] = [];
  const scopeOf = (kind: string, skip = 0) => stack.findLast((n, i) => i < stack.length - skip && (kind === 'var' ? FUNCTION.test(n.type) || n.type === 'Program' || n.type === 'StaticBlock' : SCOPE.test(n.type)))!;
  // kind: the binding the identifiers of this pattern make (var / lex / param / assign), '' outside a pattern
  const walk = (n: unknown, kind: string, skip = 0): void => {
    if (Array.isArray(n)) { for (const c of n) walk(c, kind, skip); return; }
    if (!isNode(n)) return;
    if (n.type === 'Identifier') {
      if (!kind && reference) reference(n, stack.at(-1)!);
      if (kind && names.has(n.name as string)) {
        if (kind === 'assign') assigns.push(n);
        else {
          const parent = stack.at(-1);
          const init = parent?.type === 'VariableDeclarator' && parent.id === n ? parent.init as Node | null : null;
          binds.push({ name: n.name as string, local: n, scope: scopeOf(kind, skip), init });
        }
      }
      return;
    }
    inspect(n);
    stack.push(n);
    visit(n, kind);
    stack.pop();
  };
  const visit = (n: Node, kind: string): void => {
    switch (n.type) {
      case 'VariableDeclarator': {
        const id = n.id as Node, init = n.init as Node | null;
        walk(id, (stack.at(-2)!.kind as string) === 'var' ? 'var' : 'lex', 1);
        walk(init, ''); return;
      }
      case 'FunctionDeclaration': case 'ClassDeclaration': walk(n.id, 'lex', 1); break;
      case 'FunctionExpression': case 'ClassExpression': if (isNode(n.id) && names.has(n.id.name as string)) binds.push({ name: n.id.name as string, local: n.id, scope: n, init: null }); break;
      case 'ImportSpecifier': case 'ImportDefaultSpecifier': case 'ImportNamespaceSpecifier':
        walk(n.local, 'lex'); return;
      case 'CatchClause': walk(n.param, 'lex'); walk(n.body, ''); return;
      case 'AssignmentExpression': walk(n.left, 'assign'); walk(n.right, ''); return;
      case 'UpdateExpression': walk(n.argument, 'assign'); return;
      case 'AssignmentPattern': walk(n.left, kind); walk(n.right, ''); return;
      case 'Property': if (kind) { if (n.computed) walk(n.key, ''); walk(n.value, kind); return; } break;
    }
    const fn = FUNCTION.test(n.type), pattern = kind && /^(?:Object|Array)Pattern$|^RestElement$/.test(n.type) ? kind : '';
    if (fn) walk(n.params, 'param');
    for (const k in n) if (k !== 'type' && !(fn && k === 'params')) walk(n[k], pattern);
  };
  walk(program, '');
  // the binding a name at a place resolves to: the innermost scope's, when that scope binds it once
  const resolve = (id: Node) => {
    const holding = binds.filter((b) => b.name === id.name && b.scope.start <= id.start && id.end <= b.scope.end);
    const size = Math.min(...holding.map((b) => b.scope.end - b.scope.start)), inner = holding.filter((b) => b.scope.end - b.scope.start === size);
    return inner.length === 1 ? inner[0] : null;
  };
  return { resolve, assigns };
}

// The island boundary moved up to the importing component (SPEC §12): a render function given to an element inside a
// web island (`<ComboboxList>{(item) => <ComboboxItem …/>}</ComboboxList>`, Base UI's `render={(p) => <b {...p} />}`)
// cannot cross the bridge (functions cross as calls back to native, never as something React renders), so the island
// rendered nothing in its place. The compiler sees the arrow: the module's top-level component that writes it renders
// in the web island instead (its web islands page copy, islands.ts webTags), with everything it renders, so the
// function never crosses. Only this component moves; the module and its other components stay native.
import { parseSync } from 'rolldown/utils';

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const FUNCTION = /^(ArrowFunctionExpression|FunctionExpression)$/;

/** `X` / `Ns.X` of a JSX element name. */
function jsxName(n: unknown): string | null {
  if (!isNode(n)) return null;
  if (n.type === 'JSXIdentifier') return n.name as string;
  if (n.type === 'JSXMemberExpression') { const o = jsxName(n.object); return o ? `${o}.${(n.property as Node).name as string}` : null; }
  return null;
}

/** Whether a node holds JSX (a render function returns elements). */
function hasJsx(n: unknown): boolean {
  if (Array.isArray(n)) return n.some(hasJsx);
  if (!isNode(n)) return false;
  if (n.type === 'JSXElement' || n.type === 'JSXFragment') return true;
  return Object.entries(n).some(([k, v]) => k !== 'type' && typeof v === 'object' && hasJsx(v));
}

/** The top-level components of the module (`function X`, `const X = …`, exported or not): [name, what renders, the
 *  declaration, the top-level statement holding it]. */
function components(body: Node[]): [string, Node, Node, Node][] {
  const out: [string, Node, Node, Node][] = [];
  for (const st of body) {
    const decl = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration as Node | null : st;
    if (!isNode(decl)) continue;
    const id = isNode(decl.id) && decl.id.type === 'Identifier' ? decl.id.name as string : null;
    if (decl.type === 'FunctionDeclaration' && id && /^[A-Z]/.test(id)) out.push([id, decl, decl, st]);
    else if (decl.type === 'VariableDeclaration' && (decl.declarations as Node[]).length === 1) {
      const d = (decl.declarations as Node[])[0];
      if (isNode(d.id) && d.id.type === 'Identifier' && /^[A-Z]/.test(d.id.name as string) && isNode(d.init)) out.push([d.id.name as string, d.init, decl, st]);
    }
  }
  return out;
}

export interface Lift {
  /** the component that moves into the web island */
  component: string;
  /** the element given the function, and the prop ("children" for a function child) */
  via: string; prop: string;
}

/**
 * The module's top-level components that give a function child, or a function prop that returns JSX, to an element
 * inside a web island (`isWeb(name)`: the JSX type `X` / `Ns.X` renders as one). Event handlers (no JSX) cross as calls.
 */
export function liftedComponents(code: string, file: string, isWeb: (name: string) => boolean): Lift[] {
  let program: Node;
  try { program = parseSync(file.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code).program as unknown as Node; } catch { return []; }
  const out: Lift[] = [];
  for (const [name, root] of components(program.body as Node[])) {
    let found: Omit<Lift, 'component'> | null = null;
    const visit = (n: unknown, inside: boolean) => {
      if (found) return;
      if (Array.isArray(n)) { for (const c of n) visit(c, inside); return; }
      if (!isNode(n)) return;
      if (n.type === 'JSXElement') {
        const opening = n.openingElement as Node;
        const el = jsxName(opening.name) ?? '';
        const web = inside || (/^[A-Z]|\./.test(el) && isWeb(el));
        if (web) {
          for (const a of opening.attributes as Node[]) {
            const v = a.type === 'JSXAttribute' && isNode(a.value) && a.value.type === 'JSXExpressionContainer' ? a.value.expression as Node : null;
            const prop = isNode(a.name) ? (a.name as Node).name as string : '';
            if (v && FUNCTION.test(v.type) && (prop === 'children' || hasJsx(v.body))) { found = { via: el, prop }; return; }
          }
          for (const c of n.children as Node[]) {
            if (c.type === 'JSXExpressionContainer' && isNode(c.expression) && FUNCTION.test(c.expression.type)) { found = { via: el, prop: 'children' }; return; }
          }
        }
        visit(opening.attributes, web);
        visit(n.children, web);
        return;
      }
      for (const [k, v] of Object.entries(n)) if (k !== 'type' && typeof v === 'object') visit(v, inside);
    };
    visit(root, false);
    if (found) out.push({ component: name, ...(found as Omit<Lift, 'component'>) });
  }
  return out;
}

/**
 * `code` with the lifted components' bindings set to their web islands (`webComponent(key, export)`) before anything
 * else in the module reads them (a module-level `{ combobox: ComboboxDemo }` map keeps what it read): a function
 * declaration's at the module's start (it is hoisted), a `const`'s (made `let`) right after its declaration.
 */
export function liftCode(code: string, file: string, lifts: { local: string; key: string; export: string }[], proxyModule: string): string {
  let program: Node;
  try { program = parseSync(file.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code).program as unknown as Node; } catch { return code; }
  const body = program.body as Node[];
  // after the imports (the proxy's module is initialized there in a bundle), else after the directives
  const imports = body.filter((st) => st.type === 'ImportDeclaration');
  const first = imports.length ? imports[imports.length - 1].end : body.find((st) => !(st.type === 'ExpressionStatement' && st.directive))?.start ?? code.length;
  const set = (l: { local: string; key: string; export: string }) => `;${l.local} = __nnWebLift(${JSON.stringify(l.key)}, ${JSON.stringify(l.export)});\n`;
  const edits: [number, number, string][] = []; // [at, removed length, inserted]
  const found = new Map(components(body).map(([n, , d, st]) => [n, [d, st]] as const));
  for (const l of lifts) {
    const [d, st] = found.get(l.local) ?? [];
    if (!d || !st) continue;
    if (d.type === 'FunctionDeclaration') { edits.push([first, 0, set(l)]); continue; }
    if (d.kind === 'const' && code.startsWith('const', d.start)) edits.push([d.start, 5, 'let  ']);
    edits.push([st.end, 0, '\n' + set(l)]);
  }
  let out = code;
  for (const [at, n, text] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, at) + text + out.slice(at + n);
  return out + `\n;import { webComponent as __nnWebLift } from ${JSON.stringify(proxyModule)};\n`;
}

// Dev hint for `@next-native/core/platform` (SPEC §10.0 item 3): a platform check that only picks a className or a style
// belongs in CSS, where the `ios:` / `android:` / `native:` variants of @next-native/core/tailwind.css do it without JavaScript
// and without per-platform builds diverging. `platform` is for logic (in-app purchase vs Stripe, a "get the app" banner).
// Lint-style: a check counts as styling when it sits in a `className`/`style` attribute, in the arguments of cn(),
// clsx(), cva() or twMerge(), or in a variable named like a class or style; everything else is left alone.
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { isPlatformImport, PLATFORM_IMPORT } from './package-name.ts';

type Node = { type: string; start: number; end: number; [k: string]: unknown };
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';
const STYLE_ATTRS = new Set(['className', 'class', 'style']);
const CLASS_HELPERS = new Set(['cn', 'clsx', 'classnames', 'cva', 'twMerge', 'twJoin', 'cx']);
const STYLE_NAME = /class|style/i;

/** The 1-based lines of `code` where a `@next-native/core/platform` check only picks a className or a style. */
export function platformStylingChecks(code: string, file: string): number[] {
  if (!PLATFORM_IMPORT.test(code)) return [];
  const parsed = parseSync(file.replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return [];
  const program = parsed.program as unknown as Node;
  const names = new Set<string>();
  for (const s of program.body as Node[]) {
    if (s.type !== 'ImportDeclaration' || !isPlatformImport((s.source as { value: string }).value)) continue;
    for (const spec of s.specifiers as Node[]) names.add((spec.local as { name: string }).name);
  }
  if (!names.size) return [];
  const reads = (n: unknown): boolean =>
    isNode(n) && (n.type === 'Identifier' ? names.has(n.name as string) : Object.values(n).some((v) => (Array.isArray(v) ? v.some(reads) : reads(v))));
  const lines = new Set<number>();
  const visit = (n: Node, styling: boolean) => {
    if (styling && (n.type === 'ConditionalExpression' || n.type === 'LogicalExpression') && reads(n.type === 'ConditionalExpression' ? n.test : n.left)) {
      lines.add(code.slice(0, n.start).split('\n').length);
    }
    for (const [k, v] of Object.entries(n)) {
      const inside = styling
        || (n.type === 'JSXAttribute' && k === 'value' && STYLE_ATTRS.has((n.name as { name?: string }).name ?? ''))
        || (n.type === 'CallExpression' && k === 'arguments' && CLASS_HELPERS.has((n.callee as { name?: string }).name ?? ''))
        || (n.type === 'VariableDeclarator' && k === 'init' && STYLE_NAME.test((n.id as { name?: string }).name ?? ''))
        || (n.type === 'Property' && k === 'value' && STYLE_NAME.test((n.key as { name?: string }).name ?? ''));
      if (Array.isArray(v)) { for (const c of v) if (isNode(c)) visit(c, inside); } else if (isNode(v)) visit(v, inside);
    }
  };
  visit(program, false);
  return [...lines].sort((a, b) => a - b);
}

// places already reported by this process: a dev session builds the islands more than once (the DOM scan's one-shot
// build, then the dev engine; again on restarts), each with its own plugin
const seen = new Set<string>();

/** Dev islands builds: warns once per place and process (`root`: the app, for short paths). */
export function platformHints(root: string, warn: (message: string) => void = (m) => console.warn(m)): RolldownPlugin {
  return {
    name: 'nn-platform-hint',
    transform: {
      filter: { code: PLATFORM_IMPORT },
      handler(code, id) {
        if (id.startsWith('\0') || id.includes(`${path.sep}node_modules${path.sep}`)) return null;
        for (const line of platformStylingChecks(code, id.replace(/\?.*$/, ''))) {
          const where = `${path.relative(root, id)}:${line}`;
          if (seen.has(where)) continue;
          seen.add(where);
          warn(`next-native: ${where}: this \`@next-native/core/platform\` check only changes styling; use the ios:, android: or native: variants of @next-native/core/tailwind.css instead ( item 3)`);
        }
        return null;
      },
    },
  };
}

// island-has-selectors: native selector matching over a web island's content. The converter gives every :has() argument
// and sibling relation's compound its CSS text (`q`, selectors.ts islandQueries); the island page answers them with
// matches() (src/runtime/webview/queries.js) and native reads the answers (NNSelector islandAny…). shadcn v4's
// package-manager blocks: `has-data-[slot=tabs]:p-0` on the <pre> around a tabs web island kept their padding on MAIN.
import assert from 'node:assert/strict';
import test from 'node:test';
import { convertStyles } from '../index.ts';
import { matchCss } from '../styles/selectors.ts';

test('relative :has() chains keep their anchor, negation and CSS for island queries', () => {
  const css = '.peer:not(:has(> .a + .b ~ .c .d)) + .item{opacity:.25}' +
    '@media (hover:hover){.peer:has(> .a + .b:hover){opacity:.25}}';
  const { table, warnings } = convertStyles([{ href: '/a.css', css }]);
  assert.deepEqual(warnings, []);
  const match = table.classes.item[0][3]!;
  assert.equal(matchCss(match), '.peer:not(:has(> .a + .b ~ .c .d)) + *');
  assert.match(JSON.stringify(match), /"q":"\.peer:not\(:has\(> \.a \+ \.b ~ \.c \.d\)\)"/);
  assert.equal(table.classes.peer[0][1], '', 'hover on the last step absorbs the media gate');
  assert.equal(matchCss(table.classes.peer[0][3]!), ':has(> .a + .b:hover)');
});

test('a relation inside :is() stays independent of the :has() anchor', () => {
  const css = '.peer:has(> :is(.r .a) + .b:is(.c .d)) + .item{opacity:.25}';
  const { table, warnings } = convertStyles([{ href: '/a.css', css }]);
  assert.deepEqual(warnings, []);
  assert.equal(matchCss(table.classes.item[0][3]!), '.peer:has(> :is(.r .a) + :is(.c .b.d)) + *');
  const invalid = convertStyles([{ href: '/a.css', css: '.x:has(.a :not(.b:has(.c))){opacity:.25}' }]);
  assert.equal(invalid.table.classes.x?.length ?? 0, 0);
});

test('island queries: q on :has() arguments and sibling relations, as CSS the island page can match', () => {
  const css = '.has-data-\\[slot\\=tabs\\]\\:p-0:has([data-slot=tabs]){padding:0}' +
    '.peer:checked~.peer-checked\\:hidden{display:none}' +
    '.x:has(>.a\\:b:not([hidden]):nth-child(2n+1)){color:red}' +
    '.y:not(:has(+[aria-expanded="true" i])){color:blue}' +
    '.z:has(.ok:popover-open){color:green}.w:has(:first-child:lang(de,fr)){color:#010203}';
  const { table } = convertStyles([{ href: '/a.css', css }]);
  const q = (cls: string) => JSON.stringify(table.classes[cls][0][3]);
  assert.match(q('has-data-[slot=tabs]:p-0'), /"q":"\[data-slot=\\"tabs\\"\]"/);
  assert.match(q('peer-checked:hidden'), /"q":"\.peer:checked"/);
  assert.match(q('x'), /"q":"\.a\\\\:b:not\(\[hidden\]\):nth-child\(2n\+1\)"/);
  assert.match(q('y'), /"q":"\[aria-expanded=\\"true\\" i\]"/);
  assert.match(q('z'), /"q":"\.ok:popover-open"/);
  assert.match(q('w'), /"q":":first-child:is\(:lang\(de\),:lang\(fr\)\)"/);
  // no CSS form here: no query (the island matches as itself natively, as before)
  assert.equal(matchCss({ s: ['before'] }), null);
  assert.equal(matchCss({ a: [[':in-top-layer']] }), null);
  assert.equal(matchCss({ c: ['2xl:p-4'] }), '.\\32 xl\\:p-4');
});

// A stub DOM: elements with attributes, matches() for `[name="value"]` / `.class` compounds
class El {
  children: El[];
  attrs: Record<string, string>;
  constructor(attrs: Record<string, string> = {}, kids: El[] = []) { this.attrs = attrs; this.children = kids; }
  matches(q: string): boolean {
    if (q === 'bad[') throw new SyntaxError('invalid');
    const m = /^\[([\w-]+)="([^"]*)"\]$/.exec(q);
    if (m) return this.attrs[m[1]] === m[2];
    return q.startsWith('.') && (this.attrs.class ?? '').split(' ').includes(q.slice(1));
  }
  querySelector(q: string): El | null {
    for (const c of this.children) { if (c.matches(q)) return c; const d = c.querySelector(q); if (d) return d; }
    return null;
  }
}

test('island queries: the page answers each query (any / root / first / last) and posts only changes', async () => {
  const frames: (() => void)[] = [];
  let observer: ((records: { attributeName: string | null }[]) => void) | null = null;
  Object.assign(globalThis, {
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    MutationObserver: class { constructor(fn: (records: { attributeName: string | null }[]) => void) { observer = fn; } observe() {} },
  });
  const { watchQueries } = await import('../../runtime/webview/queries.js');
  const posted: { type: string; answers: number[] }[] = [];
  const container = new El() as El & { addEventListener: () => void };
  container.addEventListener = () => {};
  const w = watchQueries(container, (m: { type: string; answers: number[] }) => posted.push(m));
  const flush = () => { while (frames.length) frames.shift()!(); };
  w.set(['[data-slot="tabs"]', '.peer', 'bad[']);
  flush();
  assert.equal(posted.length, 0, 'nothing rendered yet: no answer (native matches the island as itself meanwhile)');
  container.children = [new El({ 'data-slot': 'tabs' }, [new El({ class: 'peer' })]), new El({ class: 'peer' })];
  observer!([{ attributeName: null }]);
  flush();
  assert.deepEqual(posted, [{ type: 'queries', answers: [1 | 2 | 4, 1 | 2 | 8, 0] }]);
  observer!([{ attributeName: null }]);
  flush();
  assert.equal(posted.length, 1, 'the same answers are not posted again');
  container.children = [new El({}, [new El({ 'data-slot': 'tabs' })])];
  observer!([{ attributeName: 'style' }]);
  flush();
  assert.equal(posted.length, 1, 'inline style changes alone (an animation\'s frames) are not checked');
  observer!([{ attributeName: null }]);
  flush();
  assert.deepEqual(posted[1].answers, [1, 0, 0], 'deep in the island: any only');
});

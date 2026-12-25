// Reference style resolver for the next-native runtime.
// This is the algorithm the Swift runtime must implement (port 1:1). It consumes the table produced by convert.ts.
//
//   computeTree(node, table, env)  node = { tag, cls: string[], state?: {hover,active,focus,...}, children: node[] }
//                                  env  = { scheme: 'light'|'dark', width, height, canHover: bool, reduceMotion: bool }
// returns node.computed (absolute px values, colors as hex / {p3}) for every node.

const INITIAL = {
  display: 'inline', color: '#000000', fontFamily: 'Times New Roman', fontSize: 16, fontWeight: 400, fontStyle: 'normal',
  lineHeight: 'normal', letterSpacing: 'normal', textAlign: 'start', textTransform: 'none', whiteSpace: 'normal', visibility: 'visible',
  pointerEvents: 'auto', flexDirection: 'row', flexWrap: 'nowrap', flexGrow: 0, flexShrink: 1, flexBasis: 'auto',
  alignItems: 'normal', justifyContent: 'normal', alignSelf: 'auto', rowGap: 'normal', columnGap: 'normal',
  backgroundColor: '#00000000', opacity: 1, filter: [], textDecorationLine: 'none', boxSizing: 'content-box',
  borderTopStyle: 'none', borderRightStyle: 'none', borderBottomStyle: 'none', borderLeftStyle: 'none',
  position: 'static', overflow: 'visible',
  borderTopWidth: 3, borderRightWidth: 3, borderBottomWidth: 3, borderLeftWidth: 3, // 'medium'; zeroed when the side's style is none
  borderTopColor: 'currentColor', borderRightColor: 'currentColor', borderBottomColor: 'currentColor', borderLeftColor: 'currentColor',
  borderTopLeftRadius: 0, borderTopRightRadius: 0, borderBottomRightRadius: 0, borderBottomLeftRadius: 0,
  marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0,
  width: 'auto', height: 'auto', minWidth: 'auto', minHeight: 'auto', maxWidth: 'none', maxHeight: 'none',
};
// shorthand keys emitted by the converter -> longhands (applied in cascade order, so later longhands win)
const SHORTHANDS = {
  margin: ['marginTop', 'marginRight', 'marginBottom', 'marginLeft'],
  padding: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'],
  borderWidth: ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'],
  borderStyle: ['borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle'],
  borderColor: ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'],
  borderRadius: ['borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius'],
  gap: ['rowGap', 'columnGap'],
  // logical keys (the runtimes map them by direction; the fixtures are left-to-right)
  marginInlineStart: ['marginLeft'], marginInlineEnd: ['marginRight'], paddingInlineStart: ['paddingLeft'], paddingInlineEnd: ['paddingRight'],
  insetInlineStart: ['left'], insetInlineEnd: ['right'], borderStartStartRadius: ['borderTopLeftRadius'], borderStartEndRadius: ['borderTopRightRadius'],
  borderEndStartRadius: ['borderBottomLeftRadius'], borderEndEndRadius: ['borderBottomRightRadius'],
  borderInlineStartWidth: ['borderLeftWidth'], borderInlineEndWidth: ['borderRightWidth'], borderInlineStartStyle: ['borderLeftStyle'],
  borderInlineEndStyle: ['borderRightStyle'], borderInlineStartColor: ['borderLeftColor'], borderInlineEndColor: ['borderRightColor'],
};

// condition key: "" or atoms joined by "+"; every atom must hold
export function matches(cond, env, state = {}) {
  if (!cond) return true;
  for (const a of cond.split('+')) {
    let m;
    if (a === 'dark' || a === 'light') { if (env.scheme !== a) return false; }
    else if ((m = /^([wh])(>=|>|<=|<|=)([\d.]+)$/.exec(a))) {
      const v = m[1] === 'w' ? env.width : env.height, n = +m[3];
      if (!({ '>=': v >= n, '>': v > n, '<=': v <= n, '<': v < n, '=': v === n })[m[2]]) return false;
    }
    else if (a === 'portrait' || a === 'landscape') { if ((env.width > env.height ? 'landscape' : 'portrait') !== a) return false; }
    else if (a === 'can-hover') { if (!env.canHover) return false; }
    else if (a === 'no-hover') { if (env.canHover) return false; }
    else if (a === 'reduce-motion') { if (!env.reduceMotion) return false; }
    else if (a === 'motion-ok') { if (env.reduceMotion) return false; }
    else if (a === 'contrast-more') { if (!env.contrastMore) return false; }
    else if (!state[a]) return false; // element states: hover, active, focus, focus-visible, disabled, checked ...
  }
  return true;
}

/** The attribute conditions of an entry's structural match (`a`; a "!" name negates), against `node.attrs`. */
function attributesMatch(match, node) {
  for (const [raw, op, value] of match?.a ?? []) {
    const negated = raw.startsWith('!');
    const v = node.attrs?.[negated ? raw.slice(1) : raw];
    const hit = v !== undefined && (op === undefined || (op === '=' && v === value));
    if (hit === negated) return false;
  }
  return true;
}

export function specifiedStyle(node, table, env) {
  const entries = [];
  const add = (list) => { if (list) for (const e of list) entries.push(e); };
  add(table.tags['*']);
  add(table.tags[node.tag]);
  for (const c of node.cls ?? []) add(table.classes[c]); // unknown class -> dev warning in the runtime
  const live = entries.filter((e) => matches(e[1], env, node.state) && attributesMatch(e[3], node)).sort((a, b) => a[0] - b[0]);
  const s = {};
  for (const [, , props] of live) for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('--')) { (s.__vars ??= {})[k] = v; continue; }
    if (SHORTHANDS[k]) for (const l of SHORTHANDS[k]) s[l] = v; else s[k] = v;
  }
  if (node.style) Object.assign(s, node.style); // inline style={{...}} (already normalized) wins over classes
  return s;
}

const em = (v) => (typeof v === 'string' && v.endsWith('em') ? parseFloat(v) : null);
const pct = (v) => (typeof v === 'string' && v.endsWith('%') ? parseFloat(v) : null);

/** The marker of a root template invalid on the root element (NNStyleTable's invalidVar): no fallback to :root's. */
const INVALID_VAR = '\u0000invalid';

export function computeStyle(node, table, env, parent) {
  const s = specifiedStyle(node, table, env);
  const c = {};
  const inherited = new Set(table.inherited);
  for (const [k, init] of Object.entries(INITIAL)) c[k] = parent && inherited.has(k) ? parent[k] : init;
  // custom properties as the runtimes: the element's own, the inherited ones (all but element-local), then :root's for
  // the scheme; on the root element the root templates (root vars reading other vars) resolve against its own vars
  const own = s.__vars ?? {};
  const local = new Set(table.local ?? []);
  const rootVars = { ...table.vars.light, ...(env.dark ? table.vars.dark : {}) };
  const ivars = { ...(parent?.__ivars ?? {}) };
  for (const [k, v] of Object.entries(own)) if (!local.has(k)) ivars[k] = v;
  const lookup = (name) => { const v = own[name] ?? ivars[name] ?? rootVars[name]; return v === INVALID_VAR ? undefined : v == null ? v : String(v); };
  if (!parent) {
    for (const [k, v] of Object.entries(rootVars)) {
      if (typeof v !== 'string' || !v.includes('var(') || k in own) continue;
      ivars[k] = substituteOrNull(v, lookup, table.initial ?? {}) ?? INVALID_VAR;
    }
  }
  Object.defineProperty(c, '__ivars', { value: ivars, enumerable: false });
  for (const [k, v] of Object.entries(s)) {
    if (k === '__vars') continue;
    if (v === 'inherit') c[k] = parent ? parent[k] : INITIAL[k];
    else if (v === 'initial') c[k] = INITIAL[k];
    else if (v?.$css != null) {
      const text = substituteOrNull(v.$css, lookup, table.initial ?? {});
      c[k] = text == null ? (inherited.has(k) && parent ? parent[k] : INITIAL[k]) : k === 'fontFamily' ? fontFamily(text, table) : composed(k, text);
    } else c[k] = v;
  }
  const pFont = parent ? parent.fontSize : 16;
  // font-size first: em/% relative to the parent's font size
  if (em(c.fontSize) != null) c.fontSize = em(c.fontSize) * pFont;
  else if (pct(c.fontSize) != null) c.fontSize = (pct(c.fontSize) / 100) * pFont;
  // font-weight bolder/lighter relative to parent (CSS Fonts 4 table)
  if (c.fontWeight === 'bolder') { const p = parent?.fontWeight ?? 400; c.fontWeight = p < 350 ? 400 : p < 550 ? 700 : p < 900 ? 900 : p; }
  if (c.fontWeight === 'lighter') { const p = parent?.fontWeight ?? 400; c.fontWeight = p < 550 ? 100 : p < 750 ? 400 : 700; }
  // lengths in em are relative to this element's (computed) font size; letter-spacing then inherits as px
  for (const k of Object.keys(c)) {
    if (k === 'fontSize' || k === 'lineHeight') continue;
    if (em(c[k]) != null) c[k] = em(c[k]) * c.fontSize;
    else if (typeof c[k] === 'string' && /vh$|vw$/.test(c[k])) c[k] = (parseFloat(c[k]) / 100) * (c[k].endsWith('vh') ? env.height : env.width);
  }
  // line-height: number px stays px (inherits as px); "1.5" multiplier inherits as multiplier; em/% -> px now
  if (em(c.lineHeight) != null) c.lineHeight = em(c.lineHeight) * c.fontSize;
  else if (pct(c.lineHeight) != null) c.lineHeight = (pct(c.lineHeight) / 100) * c.fontSize;
  // currentColor
  for (const k of ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'textDecorationColor']) if (c[k] === 'currentColor') c[k] = c.color;
  // border width is 0 when the style is none (CSS computed-value rule)
  for (const side of ['Top', 'Right', 'Bottom', 'Left']) if (c[`border${side}Style`] === 'none' || c[`border${side}Style`] === 'hidden') c[`border${side}Width`] = 0;
  // blockification: children of a flex container are flex items -> inline/inline-block become block
  if (parent && (parent.display === 'flex' || parent.display === 'inline-flex')) {
    if (c.display === 'inline' || c.display === 'inline-block') c.display = 'block';
    else if (c.display === 'inline-flex') c.display = 'flex';
  }
  if (!parent && (c.display === 'inline' || c.display === 'inline-block')) c.display = 'block'; // root is blockified
  return c;
}

// Composed values: element-local var() references in template text are substituted after the cascade (the
// element's own vars, then @property initial values, then the fallback). The Swift runtime parses every composed
// property; this reference only parses `filter` (what the Chrome fixtures compare) and keeps the others as text.
function substitute(text, vars, initial, depth = 0) {
  let out = '', i = 0;
  while (i < text.length) {
    const at = text.indexOf('var(', i);
    if (at < 0 || depth > 32) return out + text.slice(i);
    out += text.slice(i, at);
    let j = at + 4, level = 1, comma = -1;
    for (; j < text.length && level > 0; j++) {
      if (text[j] === '(') level++; else if (text[j] === ')') level--; else if (text[j] === ',' && level === 1 && comma < 0) comma = j;
    }
    const name = text.slice(at + 4, comma < 0 ? j - 1 : comma).trim();
    const value = vars[name] ?? initial[name] ?? (comma < 0 ? '' : text.slice(comma + 1, j - 1));
    out += substitute(value, vars, initial, depth + 1);
    i = j;
  }
  return out;
}
/** substitute() with a lookup; null when a var without fallback is missing (invalid at computed-value time). */
function substituteOrNull(text, lookup, initial, depth = 0) {
  let out = '', i = 0;
  while (i < text.length) {
    const at = text.indexOf('var(', i);
    if (at < 0 || depth > 32) return out + text.slice(i);
    out += text.slice(i, at);
    let j = at + 4, level = 1, comma = -1;
    for (; j < text.length && level > 0; j++) {
      if (text[j] === '(') level++; else if (text[j] === ')') level--; else if (text[j] === ',' && level === 1 && comma < 0) comma = j;
    }
    const name = text.slice(at + 4, comma < 0 ? j - 1 : comma).trim();
    const v = lookup(name) ?? initial[name];
    let value = v == null ? null : substituteOrNull(v, lookup, initial, depth + 1);
    if (value == null && comma >= 0) value = substituteOrNull(text.slice(comma + 1, j - 1), lookup, initial, depth + 1);
    if (value == null) return null;
    out += value;
    i = j;
  }
  return out;
}
/** A font stack as the runtimes pick one family (NNInlineStyle.fontFamily). */
function fontFamily(stack, table) {
  const generic = { 'system-ui': 'system', '-apple-system': 'system', BlinkMacSystemFont: 'system', 'ui-sans-serif': 'system', 'sans-serif': 'sans-serif',
    'ui-monospace': 'system-mono', 'SFMono-Regular': 'system-mono', monospace: 'system-mono', 'ui-serif': 'system-serif', 'ui-rounded': 'system-rounded', serif: 'Times New Roman' };
  const installed = new Set(['Arial', 'Helvetica', 'Helvetica Neue', 'Times New Roman', 'Georgia', 'Courier New', 'Menlo', 'Avenir', 'Avenir Next', 'Verdana', 'Trebuchet MS', 'Palatino']);
  for (const raw of stack.split(',')) {
    const name = raw.trim().replace(/^["']|["']$/g, '');
    if (generic[name]) return generic[name];
    if (table.fonts?.[name] || installed.has(name)) return name;
  }
  return stack.split(',').map((n) => n.trim().replace(/^["']|["']$/g, '')).join(','); // nothing available: the names (the runtimes' fallback)
}
function composed(prop, text) {
  if (prop !== 'filter') return text.trim();
  return [...text.matchAll(/([a-z-]+)\(([^)]*)\)/g)].map(([, f, a]) => [f, a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a)]);
}

export function computeTree(node, table, env, parent = null) {
  node.computed = computeStyle(node, table, env, parent);
  for (const ch of node.children ?? []) computeTree(ch, table, env, node.computed);
  return node;
}

// convenience used by the Swift port too: line height in px for NSParagraphStyle (min/max line height)
export function lineHeightPx(c) { return c.lineHeight === 'normal' ? null : typeof c.lineHeight === 'string' ? parseFloat(c.lineHeight) * c.fontSize : c.lineHeight; }

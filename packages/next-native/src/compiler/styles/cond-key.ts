// A condition key (styles.md §3.6): the atoms of an entry's condition in a fixed order, joined by "+". Its own module, free
// of lightningcss, so the islands runtime files run-time stylesheets with the same keys (runtime/web/sheets.js).

// fixed atom order: scheme, size, orientation, motion/contrast, pointer, states, platform
const atomRank = (a: string) =>
  a === 'light' || a === 'dark' || a === 'os-light' || a === 'os-dark' ? 0 : /^[wh][<>=]/.test(a) ? 1 : a === 'portrait' || a === 'landscape' ? 2
    : a.includes('motion') || a.includes('contrast') || a.includes('transparency') ? 3 : a.startsWith('can') && a.endsWith('hover') ? 4
    : a === 'ios' || a === 'android' || a === 'native' || a === 'glass' || a === 'no-glass' || /^(no-)?device-/.test(a) ? 6 : a.startsWith('@') ? 7 : 5;

/** `hoverGated`: the selector tests :hover somewhere (also group-hover on an ancestor), which already implies the
 *  (hover:hover) gate on touch devices (styles.md §3.6: press counts as hover). */
export function condKey(atoms: string[], hoverGated = false): string {
  const set = [...new Set(atoms)];
  // the (hover:hover) gate is folded into the :hover state; standalone it stays as can-hover
  const out = hoverGated || set.includes('hover') ? set.filter((a) => a !== 'can-hover') : set;
  return out.sort((a, b) => atomRank(a) - atomRank(b) || a.localeCompare(b)).join('+');
}

// Native selector matching over a web island's content (SPEC §12): native cannot see the page's DOM, so the :has()
// arguments and sibling relations of the app's style table that an element of the island may be tested against
// (styles.json `q`: compiler/styles/selectors.ts islandQueries; native sends them with the mount) are tested here with
// matches(), and the answers go to native whenever they change: {type: "queries", answers}, one number per query, bits
// 1 an element of the island matches, 2 a root does, 4 the first root does, 8 the last root does (NNSelector.islandAny,
// islandRoot, islandFirst, islandLast). shadcn's code blocks: `has-data-[slot=tabs]:p-0` over a tabs island.
export function watchQueries(container, post) {
  let queries = [], last = null, queued = false;
  const answer = () => {
    queued = false;
    const roots = [...container.children];
    if (!roots.length && last === null) return; // not rendered yet: native matches the island as its own element meanwhile
    const test = (el, q) => { try { return !!el && el.matches(q); } catch { return false; } };
    const answers = queries.map((q) => {
      let bits = 0;
      if (roots.some((r) => test(r, q))) bits |= 3;
      else { try { if (container.querySelector(q)) bits |= 1; } catch {} }
      if (test(roots[0], q)) bits |= 4;
      if (test(roots[roots.length - 1], q)) bits |= 8;
      return bits;
    });
    const key = answers.join();
    if (key !== last) { last = key; post({ type: "queries", answers }); }
  };
  const check = () => { if (queries.length && !queued) { queued = true; requestAnimationFrame(answer); } };
  // content, attributes (`data-state`) and the states a query may test (`:checked`, `:focus-within`) inside the island;
  // not inline styles alone (an animation writes one every frame; no query tests `style`)
  new MutationObserver((records) => { if (records.some((r) => r.attributeName !== "style")) check(); })
    .observe(container, { childList: true, subtree: true, attributes: true, characterData: false });
  for (const type of ["change", "input", "focusin", "focusout"]) container.addEventListener(type, check, true);
  return { set(list) { queries = Array.isArray(list) ? list : []; last = null; check(); } };
}

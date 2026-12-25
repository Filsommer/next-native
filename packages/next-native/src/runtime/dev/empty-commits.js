// DevTools sees even commits with no mutation phase (no resetAfterCommit).
// React 19.3's PerformedWork bit marks a component that actually rendered.
// Prune reused subtrees: their flags can still describe a previous commit.
export function watchEmptyCommits(hook, warn) {
  const changed = new WeakSet(), streaks = new WeakMap();
  const previous = hook.onCommitFiberRoot;
  hook.onCommitFiberRoot = function (renderer, root, priority, failed) {
    previous?.apply(this, arguments);
    const sent = changed.delete(root.containerInfo);
    if (failed || sent) { streaks.delete(root); return; }
    let renders = 0, busiest, count = 0;
    const types = new Map();
    function visit(parent) {
      if (!(parent.subtreeFlags & 1) || parent.alternate?.child === parent.child) return;
      for (let f = parent.child; f; f = f.sibling) {
        if ((f.flags & 1) && (f.tag === 0 || f.tag === 1 || f.tag === 11 || f.tag === 15)) {
          renders++;
          const n = (types.get(f.type) || 0) + 1;
          types.set(f.type, n);
          if (n > count) { busiest = f.type; count = n; }
        }
        visit(f);
      }
    }
    visit(root.current);
    const streak = renders > 30 ? (streaks.get(root) || 0) + 1 : 0;
    streaks.set(root, streak);
    if (streak === 3) {
      const name = busiest?.displayName || busiest?.name || busiest?.render?.name || "Anonymous";
      warn(`next-native: three consecutive commits with over 30 component renders and no native batch. Last commit rendered ${renders} components including ${count} × ${name}. Check parent subscriptions, unstable props and React Compiler skip reports in the dev terminal.`);
    }
  };
  return container => changed.add(container);
}

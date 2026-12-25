// The compiler's fixture app is a project of its own: Next's module paths ("[project]/app/counter.tsx") start here,
// not at the npm workspace root above it (src/compiler/next-config.ts).
export default { turbopack: { root: import.meta.dirname } };

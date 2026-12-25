// a probe whose value leaves the module (an exported isBrowser value): folded, reported as unjudged (dev, check)
// expect-held:
// expect-unjudged: 4
export const isBrowser = typeof window !== "undefined" && typeof document !== "undefined";

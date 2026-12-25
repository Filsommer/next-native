// Loaded before a scenario that runs a dev bundle built with next.config's default reactStrictMode (true: island roots
// are strict, as Next's app router): development React renders twice and runs effects twice on mount (Chrome under
// next dev alike:). Scenarios read it where a count doubles.
globalThis.__nnStrictDev = true;

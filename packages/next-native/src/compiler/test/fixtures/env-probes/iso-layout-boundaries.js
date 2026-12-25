// env-probe-sweep skeptic shapes/c03-paren.js, c01-iso-regex.js: another object's `window.document`, a parenthesized
// test whose `(` the selector pattern does not take: left alone (the islands build failed to parse, or threw at load);
// Radix's / @sentry/react's spellings still answered
import * as React from "react";
import { useEffect, useLayoutEffect } from "react";
export const a = (globalThis?.document) ? useLayoutEffect : useEffect;
export const c = (typeof window !== "undefined" && window.document) ? useLayoutEffect : useEffect;
export const d = $window.document ? useLayoutEffect : useEffect;
export const e = holder.window.document ? useLayoutEffect : useEffect;
export const f = Boolean(globalThis?.document) ? React.useLayoutEffect : React.useEffect;
export const g = globalThis?.document ? useLayoutEffect : useEffect;
// expect-includes: export const a = (globalThis?.document) ? useLayoutEffect : useEffect;
// expect-includes: export const c = (typeof window !== "undefined" && window.document) ? useLayoutEffect : useEffect;
// expect-includes: export const d = $window.document ? useLayoutEffect : useEffect;
// expect-includes: export const e = holder.window.document ? useLayoutEffect : useEffect;
// expect-includes: export const f = true ? React.useLayoutEffect : React.useEffect;
// expect-includes: export const g = true ? useLayoutEffect : useEffect;

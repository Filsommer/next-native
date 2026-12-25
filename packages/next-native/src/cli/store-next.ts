// The Next releases the app's store builds read. A binary never adopts a
// deployment of a Next it does not read (its embedded manifest's `nextSupported`, next-version.ts `binaryNext`): it keeps
// its content and follows the update rules (the store gate). So that a deploy does not land there by surprise,
// `build ios --archive` and `build android --aab` record what the store binary reads in next-native.config.json
// `storeNext` (commit it: the host's `next build` reads it), and the publish step, `build` and `doctor` compare a
// deployment's Next with it. Without a record (no store build since this check) nothing is known, so nothing is said.
import fs from 'node:fs';
import path from 'node:path';
import { nextList, readsNext } from '../compiler/next-version.ts';

export type StorePlatform = 'ios' | 'android';
const NAMES: Record<StorePlatform, string> = { ios: 'iOS', android: 'Android' };

/** next-native.config.json `storeNext`: platform → the Next releases its last store build reads (as recorded). */
export function storeNextOf(projectDir: string): Partial<Record<StorePlatform, string[]>> {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(projectDir, 'next-native.config.json'), 'utf8').replace(/^﻿/, '')) as { storeNext?: unknown };
    const out: Partial<Record<StorePlatform, string[]>> = {};
    for (const p of ['ios', 'android'] as const) {
      const v = (raw.storeNext as Record<string, unknown> | undefined)?.[p];
      if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) out[p] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** The platforms whose last store build does not read Next `next`, each with what it reads. */
export function storeSkew(projectDir: string, next: string | null): { platform: StorePlatform; reads: string[] }[] {
  if (!next) return [];
  return Object.entries(storeNextOf(projectDir)).filter(([, reads]) => !readsNext(reads, next))
    .map(([platform, reads]) => ({ platform: platform as StorePlatform, reads: reads! }));
}

/** One sentence when a deployment of Next `next` is one the last store build(s) do not read, else null. */
export function storeSkewWarning(projectDir: string, next: string | null, only?: StorePlatform): string | null {
  const off = storeSkew(projectDir, next).filter((s) => !only || s.platform === only);
  if (!off.length) return null;
  const builds = off.map((s) => `the ${NAMES[s.platform]} store build reads Next ${nextList(s.reads)}`).join(', ');
  return `this deployment is Next ${next}, ${builds} (next-native.config.json storeNext): ship a store build first, or older installs will see the update prompt`;
}

/** The config's text with `storeNext.<platform>` set to `reads`, the rest as written (only that member changes). */
export function withStoreNext(text: string, platform: StorePlatform, reads: string[]): string {
  const raw = JSON.parse(text) as { storeNext?: Record<string, unknown> };
  const value = { ...(raw.storeNext && typeof raw.storeNext === 'object' ? raw.storeNext : {}), [platform]: reads };
  const expected = JSON.stringify(value);
  const one = (v: unknown) => JSON.stringify(v).replace(/([{,])"/g, '$1 "').replace(/":/g, '": ').replace(/}$/, ' }');
  const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? '  ';
  const candidates = [
    // the member is there (an object of arrays: no braces inside): replaced
    () => text.replace(/("storeNext"\s*:\s*)\{[^{}]*\}/, (_, key: string) => `${key}${one(value)}`),
    // the last member of the config
    () => text.replace(/\s*\}\s*$/, (end) => `,\n${indent}"storeNext": ${one(value)}${end.startsWith('\n') ? end : '\n}\n'}`),
  ];
  for (const edit of candidates) {
    const t = edit();
    try { if (t !== text && JSON.stringify((JSON.parse(t) as typeof raw).storeNext) === expected) return t; } catch { /* the next way */ }
  }
  return JSON.stringify({ ...raw, storeNext: value }, null, 2) + '\n';
}

/**
 * After a store build: what its binary reads (the bundle's embedded manifest `nextSupported`) recorded for `platform`.
 * Returns the line to print (null: nothing changed, or a bundle without the field).
 */
export function recordStoreNext(projectDir: string, platform: StorePlatform, bundleDir: string): string | null {
  let reads: unknown;
  try { reads = (JSON.parse(fs.readFileSync(path.join(bundleDir, 'manifest.json'), 'utf8')) as { nextSupported?: unknown }).nextSupported; } catch { return null; }
  if (!Array.isArray(reads) || !reads.length) return null;
  const file = path.join(projectDir, 'next-native.config.json');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/^﻿/, '') : '{}\n';
  if (JSON.stringify(storeNextOf(projectDir)[platform]) === JSON.stringify(reads)) return null;
  fs.writeFileSync(file, withStoreNext(text, platform, reads as string[]));
  return `this ${NAMES[platform]} store build reads Next ${nextList(reads as string[])}: recorded in next-native.config.json storeNext (commit it: deploys of another Next warn)`;
}

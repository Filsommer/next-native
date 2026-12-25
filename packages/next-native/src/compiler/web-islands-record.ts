// next-native.web-islands.json (island-safety-net): the client components found to use a browser API native islands
// lack, by `next-native dev` (a component that fell back on a device, runtime/safety-net.js) or `next-native build`'s
// render pass (render-pass.ts). Committed with the app: every build reads it (config.ts adds its entries to `dom.web`,
// as "recorded"), so they render as web islands from the start, a release build too. Entries are app files
// ("app/editor.tsx") or packages ("some-editor"), as `dom.web`'s; remove one once the component works natively.
import fs from 'node:fs';
import path from 'node:path';
import { packageOf } from './instrumentation.ts';
import { keyToFile } from './client-modules.ts';

export const RECORD_FILE = 'next-native.web-islands.json';
export interface RecordEntry { why: string; found: string }
const ABOUT = 'Client components next-native renders as web islands because they use a browser API native islands lack, '
  + 'found by `next-native dev` (on a device) or `next-native build` (its render pass). Commit this file: every build reads it. '
  + 'Remove an entry once the component works natively.';

export function readRecord(projectDir: string): Record<string, RecordEntry> {
  const file = path.join(projectDir, RECORD_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { web?: Record<string, RecordEntry> };
    return raw.web && typeof raw.web === 'object' ? raw.web : {};
  } catch (e) {
    throw new Error(`${RECORD_FILE}: ${(e as Error).message}`);
  }
}

/** The record's entry for a client module key ("[project]/…/app/x.tsx#default"): its file from the project, or its package. */
export function recordEntry(projectDir: string, root: string, key: string): string {
  const file = keyToFile(root, key.replace(/#[^#/]*$/, ''));
  return packageOf(file) ?? path.relative(fs.realpathSync(projectDir), file).split(path.sep).join('/');
}

/** Adds entries not recorded yet; returns the ones it added. */
export function record(projectDir: string, found: { entry: string; why: string }[], by: string): string[] {
  const web = readRecord(projectDir);
  const added = found.filter((f) => !(f.entry in web) && (web[f.entry] = { why: f.why, found: by }));
  if (!added.length) return [];
  const sorted = Object.fromEntries(Object.keys(web).sort().map((k) => [k, web[k]]));
  fs.writeFileSync(path.join(projectDir, RECORD_FILE), JSON.stringify({ about: ABOUT, web: sorted }, null, 2) + '\n');
  return added.map((f) => f.entry);
}

// The line runtime/safety-net.js `report` logs for a component that fell back on a device (its fixed start, written and
// read only by next-native): `next-native: client component <key>#<export> needs a DOM (<why>); safety net: …`.
const FELL_BACK = /^next-native: client component (\S+)#[\w$]* needs a DOM \(([^]*)\); safety net: /;
/** next-native dev: records the component a device's log line names (runtime/safety-net.js); the entry it added, or null. */
export function recordLogLine(projectDir: string, root: string, line: string, platform: string, today = new Date()): string | null {
  const m = FELL_BACK.exec(line);
  if (!m) return null;
  const key = m[1].startsWith('[') ? m[1] : '[project]/' + m[1];
  return record(projectDir, [{ entry: recordEntry(projectDir, root, key), why: m[2] }], `next-native dev, ${platform}, ${today.toISOString().slice(0, 10)}`)[0] ?? null;
}

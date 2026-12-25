// The app's Web App Manifest (Next's `app/manifest.ts|js|json|webmanifest` metadata route, the web standard): its
// `orientation` decides which orientations the native shells support (SPEC §4.8). Without a manifest, or without the
// field, apps are portrait, as Expo's template and most phone apps are.
import fs from 'node:fs';
import path from 'node:path';
import { nextDir } from './next-config.ts';

export type WebOrientation = 'any' | 'natural' | 'landscape' | 'landscape-primary' | 'landscape-secondary' | 'portrait' |
  'portrait-primary' | 'portrait-secondary';
const ORIENTATIONS = new Set<string>(['any', 'natural', 'landscape', 'landscape-primary', 'landscape-secondary', 'portrait',
  'portrait-primary', 'portrait-secondary']);
export const DEFAULT_ORIENTATION: WebOrientation = 'portrait';

/**
 * The manifest's JSON: `next build`'s output for the metadata route (`.next/server/app/manifest.webmanifest.body`, also
 * what a generated `manifest.ts` gives), else a static `app/manifest.json|webmanifest` (also under `src/app`). null when
 * the app has none (a `manifest.ts` is only known after `next build`).
 */
export function readWebManifest(projectDir: string): Record<string, unknown> | null {
  const next = nextDir(projectDir);
  const candidates = [
    path.join(next, 'server/app/manifest.webmanifest.body'), path.join(next, 'server/app/manifest.json.body'),
    'app/manifest.json', 'app/manifest.webmanifest', 'src/app/manifest.json', 'src/app/manifest.webmanifest',
  ];
  for (const rel of candidates) {
    const file = path.resolve(projectDir, rel);
    if (!fs.existsSync(file)) continue;
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (json && typeof json === 'object') return json;
    } catch {}
  }
  return null;
}

/** The manifest's `orientation` (unknown values warn and fall back to portrait). */
export function appOrientation(projectDir: string, warn: (m: string) => void = (m) => console.warn(m)): WebOrientation {
  const o = readWebManifest(projectDir)?.orientation;
  if (o === undefined) return DEFAULT_ORIENTATION;
  if (typeof o === 'string' && ORIENTATIONS.has(o)) return o as WebOrientation;
  warn(`manifest orientation ${JSON.stringify(o)}: not a Web App Manifest orientation; using portrait`);
  return DEFAULT_ORIENTATION;
}

/**
 * `android:screenOrientation` for a manifest orientation (close to Chrome's mapping for a WebAPK; `portrait` is
 * `portrait`, as Expo's `"orientation": "portrait"` writes it): `landscape` follows the sensor between both landscapes,
 * `any` allows every orientation, `natural` is the device's natural one (portrait on phones).
 */
export function androidScreenOrientation(o: WebOrientation): string {
  switch (o) {
    case 'portrait-secondary': return 'reversePortrait';
    case 'landscape-primary': return 'landscape';
    case 'landscape-secondary': return 'reverseLandscape';
    case 'landscape': return 'sensorLandscape';
    case 'any': return 'fullSensor';
    case 'natural': return 'nosensor';
    case 'portrait': case 'portrait-primary': default: return 'portrait';
  }
}

/** Info.plist `UISupportedInterfaceOrientations` (iPhone) for a manifest orientation. */
export function iosOrientations(o: WebOrientation): string[] {
  const P = 'UIInterfaceOrientationPortrait', U = 'UIInterfaceOrientationPortraitUpsideDown';
  const L = 'UIInterfaceOrientationLandscapeLeft', R = 'UIInterfaceOrientationLandscapeRight';
  switch (o) {
    case 'portrait-secondary': return [U];
    case 'landscape': return [L, R];
    case 'landscape-primary': return [R]; // the device rotated counter-clockwise: home indicator on the right
    case 'landscape-secondary': return [L];
    case 'any': return [P, L, R];
    case 'portrait': case 'portrait-primary': case 'natural': default: return [P];
  }
}

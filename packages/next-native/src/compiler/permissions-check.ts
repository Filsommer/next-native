// `next-native check`: device permissions the app's code needs (navigator.geolocation, navigator.permissions.query of
// geolocation; devicemotion / deviceorientation) against what next-native.config.json `permissions` declares
// (src/cli/permissions.ts). The app's own source only: a package that asks for the position or motion is not seen.
import fs from 'node:fs';
import path from 'node:path';
import type { CheckFinding } from './check.ts';

const LOCATION = /\bnavigator\s*\.\s*geolocation\b|\.geolocation\s*\.\s*(?:getCurrentPosition|watchPosition)\b|\bname\s*:\s*["']geolocation["']/;

const MOTION = /\bDevice(?:Motion|Orientation)Event\b|["'`]device(?:motion|orientation(?:absolute)?)["'`]|\bondevice(?:motion|orientation)\b/;

interface Kind { key: 'location' | 'motion'; re: RegExp; what: string; supported: string; missing: string; fix: string }
const KINDS: Kind[] = [
  { key: 'location', re: LOCATION, what: 'navigator.geolocation',
    supported: 'CoreLocation (iOS) / LocationManager (Android) with the app\'s location permission (permissions.location)',
    missing: 'the app\'s builds declare no location permission: every request fails with PERMISSION_DENIED (code 1)',
    fix: 'add "permissions": {"location": "<why the app needs the position>"} to next-native.config.json (iOS shows it in its prompt), then rebuild the app' },
  { key: 'motion', re: MOTION, what: 'devicemotion / deviceorientation',
    supported: 'Core Motion (iOS: after DeviceMotionEvent.requestPermission(), as Safari) / SensorManager (Android) (permissions.motion)',
    missing: 'iOS: DeviceMotionEvent.requestPermission() answers "denied" and no motion events fire (Android works without it)',
    fix: 'add "permissions": {"motion": "<why the app reads motion>"} to next-native.config.json (NSMotionUsageDescription), then rebuild the app' },
];

export function permissionFindings(dir: string, sources: Map<string, string>, all: boolean): CheckFinding[] {
  let declared: Record<string, unknown> = {};
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'next-native.config.json'), 'utf8').replace(/^\uFEFF/, '')) as { permissions?: Record<string, unknown> };
    declared = c.permissions ?? {};
  } catch { /* no config: nothing declared */ }
  return KINDS.flatMap((k): CheckFinding[] => {
    const ok = typeof declared[k.key] === 'string' && !!(declared[k.key] as string).trim();
    const uses = [...sources].flatMap(([file, code]) => {
      const m = k.re.exec(code);
      return m ? [{ file: path.relative(dir, file).split(path.sep).join('/'), line: code.slice(0, m.index).split('\n').length }] : [];
    });
    if (!uses.length || (ok && !all)) return [];
    const [first, ...more] = uses;
    return [{
      ...first, area: 'dom', what: k.what,
      status: ok ? 'supported' : 'partial',
      consequence: ok ? k.supported : k.missing,
      fix: ok ? '' : k.fix,
      source: 'permissions (SPEC §14, src/cli/permissions.ts)',
      ...(more.length ? { more } : {}),
    }];
  });
}

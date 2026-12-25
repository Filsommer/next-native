// exact-rules (item 6): the curated package lists (instrumentation.ts BROWSER_SDKS, dom.ts DOM_OPTIONAL, LAYOUT_GAPS,
// FUNCTION_GAPS) stay overrides: none of their reasons has an exact signal in the code (a no-DOM path the scan cannot
// follow, an interaction native does not deliver, an SDK that must see the browser window), and detecting them would move
// packages between native and web islands for apps that work today. Each entry here records the versions its rule was
// verified with (the reports named, or the corpus app that runs it); `next-native check` warns when the app has a version
// outside the range: the rule may no longer hold there. Entries without a recorded version are not listed (no warning).
import fs from 'node:fs';
import path from 'node:path';

type Verified = { range: string; rule: string };
const SDK = 'sees the browser window (instrumentation.ts BROWSER_SDKS)';
const OPTIONAL = 'takes its no-DOM path (dom.ts DOM_OPTIONAL)';
const GAP = 'stays a web island for a native gap (dom.ts LAYOUT_GAPS)';
export const VERIFIED: Record<string, Verified> = {
  'mixpanel-browser': { range: '>=2.79.0 <3', rule: SDK }, // analytics-sdk-anywhere: 2.79.0, 2.86.0, 2.87.0
  'posthog-js': { range: '>=1.396.2 <2', rule: `${SDK}; ${OPTIONAL}` }, // 1.396.2 … 1.457.12
  '@amplitude/analytics-browser': { range: '>=2.49.4 <3', rule: SDK }, // 2.49.4, 2.52.0
  '@segment/analytics-next': { range: '>=1.84.4 <2', rule: SDK },
  '@sentry/nextjs': { range: '>=11.23.0 <12', rule: `${SDK}; ${OPTIONAL}` },
  '@datadog/browser-rum': { range: '>=7.19.0 <8', rule: SDK },
  '@vercel/analytics': { range: '>=1.4.1 <3', rule: SDK }, // 1.4.1 (corpus), 2.0.1
  '@microsoft/clarity': { range: '>=1.0.2 <2', rule: SDK },
  botid: { range: '>=1.5.11 <2', rule: SDK },
  'react-hook-form': { range: '>=7.62.0 <8', rule: OPTIONAL }, // 7.62.0 (corpus: shadcn/ui v4), 7.71.1, 7.88.0, 7.91.0 (corpus)
  refractor: { range: '>=5.0.0 <6', rule: OPTIONAL },
  '@zag-js/react': { range: '>=1.31.1 <2', rule: GAP },
  'react-colorful': { range: '>=5.8.1 <6', rule: GAP },
  're-resizable': { range: '>=6.11.2 <7', rule: GAP },
  '@stripe/react-stripe-js': { range: '>=7.1.0 <8', rule: GAP },
  '@stripe/stripe-js': { range: '>=10.5.0 <11', rule: GAP },
  '@floating-ui/react': { range: '>=0.26.28 <0.28', rule: 'keeps useDismiss a DOM use (dom.ts FUNCTION_GAPS)' }, // 0.26.28, 0.27.20
};

const parts = (v: string) => v.replace(/^v/, '').split(/[-+]/)[0].split('.').map((n) => Number(n) || 0);
const compare = (a: string, b: string) => {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};
/** Whether `version` is in `range` (">=a <b": the only form VERIFIED uses). */
export function inRange(version: string, range: string): boolean {
  const m = /^>=(\S+) <(\S+)$/.exec(range);
  if (!m) throw new Error(`verified.ts: a range is ">=a <b", not ${range}`);
  return compare(version, m[1]) >= 0 && compare(version, m[2]) < 0;
}

/** The installed version of `name` as the app resolves it (node_modules at or above `appDir`), or null. */
function installedVersion(appDir: string, name: string): string | null {
  for (let d = path.resolve(appDir); ; d = path.dirname(d)) {
    const file = path.join(d, 'node_modules', name, 'package.json');
    if (fs.existsSync(file)) {
      try { return String(JSON.parse(fs.readFileSync(file, 'utf8')).version); } catch { return null; }
    }
    if (path.dirname(d) === d) return null;
  }
}

/** `next-native check`'s warnings: a curated package the app has at a version outside the verified range. */
export function verifiedRangeWarnings(appDir: string): string[] {
  const out: string[] = [];
  for (const [name, { range, rule }] of Object.entries(VERIFIED)) {
    const version = installedVersion(appDir, name);
    if (version && !inRange(version, range)) {
      out.push(`${name} ${version} is outside the versions next-native verified (${range}): natively it ${rule}, which may not hold for this version; `
        + (rule.includes('BROWSER_SDKS') ? `to remove browser globals add "!${name}" to dom.browser in next-native.config.json`
          : 'what differs from Chrome is worth a report (a dom.web / dom.native entry in next-native.config.json overrides the rule)'));
    }
  }
  return out;
}

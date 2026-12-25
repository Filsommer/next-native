// check-cold-dropin-lints: what the user's cold drop-in of Vela (Turborepo + pnpm, Next 15 → 16) hit that `next-native
// check` did not predict, as findings: a web island a layout wraps around {children} (the whole app in one WebView),
// the Next / React version floor (and a workspace override pinning React below it), two @types/react. Each test fails
// on MAIN df39c388 (no such finding, or no versionFindings).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkApp, type CheckFinding } from '../../compiler/check.ts';
import { typesFindings } from '../../compiler/check-dropin.ts';
import { versionAdvice, versionFindings } from '../link.ts';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const modules = (() => { for (let d = REPO; ; d = path.dirname(d)) if (fs.existsSync(path.join(d, 'node_modules/react'))) return path.join(d, 'node_modules'); })();
const dirs: string[] = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

/** A folder of files (no node_modules links). */
function tree(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dropin-')));
  dirs.push(dir);
  for (const [f, s] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); }
  return dir;
}
/** An app whose node_modules links every package of the checkout's (the islands build resolves react, next…), plus `own` packages. */
function app(files: Record<string, string>, own: Record<string, string> = {}): string {
  const dir = tree({ 'package.json': '{"name":"dropin-app","private":true,"dependencies":{"next":"*"}}', ...files });
  fs.mkdirSync(path.join(dir, 'node_modules'));
  for (const name of fs.readdirSync(modules)) fs.symlinkSync(path.join(modules, name), path.join(dir, 'node_modules', name));
  for (const [f, s] of Object.entries(own)) { fs.mkdirSync(path.dirname(path.join(dir, 'node_modules', f)), { recursive: true }); fs.writeFileSync(path.join(dir, 'node_modules', f), s); }
  return dir;
}
const brief = (f: CheckFinding) => `${f.file}:${f.line} ${f.status} ${f.area} ${f.what}`;
const pkgJson = (name: string, version: string, more = {}) => JSON.stringify({ name, version, ...more });

test('check-cold-dropin-lints: a web island a layout wraps around {children} is a finding at the layout (direct, through an app provider, in a route group); siblings, guarded and .native providers are not', async () => {
  const layout = (body: string, imports: string) => `${imports}\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return (\n    <html>\n      <body>\n${body}\n      </body>\n    </html>\n  );\n}\n`;
  const dir = app({
    'app/layout.tsx': layout([
      '        <Analytics>',
      '          <Providers>',
      '            {children}',
      '          </Providers>',
      '        </Analytics>',
      '        <Chart />',
      '        <Tracker>{children}</Tracker>',
    ].join('\n'), 'import { Providers } from "./providers";\nimport { Chart } from "@/components/chart";\nimport Analytics from "../components/analytics";\nimport { Tracker } from "../components/tracker";'),
    'tsconfig.json': '{"compilerOptions":{"jsx":"preserve","paths":{"@/*":["./*"]}}}',
    // a native provider that passes children on to a theme provider portalling in render: a web island (vela-trial-gaps' control;
    // into a page element: a portal into document.body is native since chartlib-native)
    'app/providers.tsx': '"use client";\nimport { ThemeRoot } from "../components/theme";\nexport function Providers({ children }: { children: React.ReactNode }) {\n  return <ThemeRoot mode="dark">{children}</ThemeRoot>;\n}\n',
    'components/theme.tsx': '"use client";\nimport { createPortal } from "react-dom";\nexport function ThemeRoot({ children }: { children: React.ReactNode; mode: string }) {\n  return <div>{children}{createPortal(<i />, document.body.lastElementChild!)}</div>;\n}\n',
    // an analytics SDK that reads the DOM when it loads (mixpanel-browser 2.86's shape): its provider is a web island
    'components/analytics.tsx': '"use client";\nimport { useEffect } from "react";\nimport track from "track-sdk";\nexport default function Analytics({ children }: { children: React.ReactNode }) {\n  useEffect(() => { track.init("t"); }, []);\n  return <>{children}</>;\n}\n',
    // a canvas chart beside {children}: a web island, not around the page
    'components/chart.tsx': '"use client";\nexport function Chart() {\n  return <canvas ref={(c) => c?.getContext("2d")} />;\n}\n',
    // a provider loading its SDK in an effect only: guarded, native around its children
    'components/tracker.tsx': '"use client";\nimport { useEffect } from "react";\nexport function Tracker({ children }: { children: React.ReactNode }) {\n  useEffect(() => { document.head.appendChild(document.createElement("script")); }, []);\n  return <>{children}</>;\n}\n',
    // a route group's layout around a web island of its own; and one whose provider has a .native variant
    'app/(gated)/layout.tsx': 'import { Shell } from "../../components/shell";\nexport default function Gated({ children }: { children: React.ReactNode }) {\n  return <Shell.Frame>{children}</Shell.Frame>;\n}\n',
    'components/shell.tsx': '"use client";\nfunction Frame({ children }: { children: React.ReactNode }) {\n  return <div ref={(el) => { if (el) el.innerHTML = "<b>x</b>"; }}>{children}</div>;\n}\nexport const Shell = { Frame };\n',
    'app/(gated)/page.tsx': 'export default function Page() {\n  return <p>gated</p>;\n}\n',
    'app/(open)/layout.tsx': 'import { Wrap } from "../../components/wrap";\nexport default function Open({ children }: { children: React.ReactNode }) {\n  return <Wrap>{children}</Wrap>;\n}\n',
    'components/wrap.tsx': '"use client";\nexport function Wrap({ children }: { children: React.ReactNode }) {\n  return <div>{children}{document.title}</div>;\n}\n',
    'components/wrap.native.tsx': '"use client";\nexport function Wrap({ children }: { children: React.ReactNode }) {\n  return <>{children}</>;\n}\n',
    'app/(open)/page.tsx': 'export default function Page() {\n  return <p>open</p>;\n}\n',
    'app/page.tsx': 'export default function Page() {\n  return <p>home</p>;\n}\n',
  }, {
    'track-sdk/package.json': pkgJson('track-sdk', '1.0.0', { main: 'index.js' }),
    'track-sdk/index.js': 'const frame = document.createElement("iframe");\ndocument.body.appendChild(frame);\nexport default { init() { frame.contentWindow.postMessage("init", "*"); } };\n',
  });
  const r = await checkApp(dir);
  const whole = r.findings.filter((f) => f.what.includes('around {children}'));
  assert.deepEqual(whole.map(brief), [
    'app/(gated)/layout.tsx:3 partial dom <Shell.Frame> around {children} is a web island (components/shell.tsx)',
    'app/layout.tsx:9 partial dom <Analytics> around {children} is a web island (components/analytics.tsx)',
    'app/layout.tsx:10 partial dom <Providers> → <ThemeRoot> around {children} is a web island (components/theme.tsx)',
  ], r.findings.map(brief).join('\n'));
  assert.match(whole[0].consequence, /^every page under app\/\(gated\)\/ renders inside that web island: one WebView for the whole screen/);
  assert.match(whole[1].consequence, /^every page under app\/ renders/);
  // (track-sdk is no known analytics SDK: the plain hint)
  assert.match(whole[1].fix, /^components\/analytics\.native\.tsx beside it that renders \{children\} without the DOM part \(only the native app uses it\), or move/);
  assert.match(whole[2].fix, /^components\/theme\.native\.tsx beside it that renders \{children\} without the DOM part \(only the native app uses it\), or move the DOM part into a leaf/);
  // the islands themselves are still listed as before
  assert.ok(r.findings.some((f) => f.file === 'components/chart.tsx'), r.findings.map(brief).join('\n'));
  assert.ok(r.findings.some((f) => f.file === 'components/tracker.tsx' && /in an effect of a component that renders no element/.test(f.what)));
});

test('racketshop-trial: a layout provider imported through tsconfig baseUrl (no paths) that is a web island is named at the layout', async () => {
  const dir = app({
    'tsconfig.json': '{"compilerOptions":{"jsx":"preserve","baseUrl":"."}}',
    'app/layout.tsx': 'import { CartProvider } from "components/cart/cart-context";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body><CartProvider>{children}</CartProvider></body></html>;\n}\n',
    // the provider calls a helper of the app that injects a tag's script (it needs a DOM)
    'components/cart/cart-context.tsx': '"use client";\nimport { track } from "lib/ads";\nexport function CartProvider({ children }: { children: React.ReactNode }) {\n  return <div onClick={() => track()}>{children}</div>;\n}\n',
    'lib/ads.ts': 'export function track() {\n  const s = document.createElement("script");\n  s.src = "https://example.com/tag.js";\n  document.head.appendChild(s);\n}\n',
    'app/page.tsx': 'export default function Page() {\n  return <p>home</p>;\n}\n',
  });
  const r = await checkApp(dir);
  assert.deepEqual(r.findings.filter((f) => f.what.includes('around {children}')).map(brief),
    ['app/layout.tsx:3 partial dom <CartProvider> around {children} is a web island (components/cart/cart-context.tsx)'], r.findings.map(brief).join('\n'));
});

test('analytics-sdk-anywhere: a known analytics SDK\'s provider around {children} is no web island (MAIN: one, with a no-op .native hint)', async () => {
  const dir = app({
    'app/layout.tsx': 'import { MixpanelProvider } from "./mixpanel";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body><MixpanelProvider>{children}</MixpanelProvider></body></html>;\n}\n',
    'app/mixpanel.tsx': '"use client";\nimport { useEffect } from "react";\nimport mixpanel from "mixpanel-browser";\nexport function MixpanelProvider({ children }: { children: React.ReactNode }) {\n  useEffect(() => { mixpanel.init("t"); }, []);\n  return <>{children}</>;\n}\n',
    'app/page.tsx': 'export default function Page() {\n  return <p>home</p>;\n}\n',
  }, {
    'mixpanel-browser/package.json': pkgJson('mixpanel-browser', '2.86.0', { main: 'index.js' }),
    // (its bundled rrweb's iframe check runs while the module loads: vela-gaps-fix §2; the browser document's now)
    'mixpanel-browser/index.js': 'var f = document.createElement("iframe");\ndocument.body.appendChild(f);\nexport default { init: function () { return f.contentWindow; } };\n',
  });
  const r = await checkApp(dir);
  assert.ok(!r.findings.some(x => x.what.includes('around {children}')), r.findings.map(brief).join('\n'));
  const sdk = r.findings.filter(x => x.file === 'app/mixpanel.tsx');
  assert.equal(sdk.length, 1);
  assert.match(sdk[0].what, /mixpanel-browser.*#MixpanelProvider/);
  assert.match(sdk[0].consequence, /inert/);
  assert.match(sdk[0].fix, /dom.browser/);
});

test('check-cold-dropin-lints fix: only the imported component\'s own JSX is followed, and a .native variant is what native renders (skeptic S1, S2)', async () => {
  const layout = (name: string, imp: string, body: string) => `${imp}\nexport default function ${name}({ children }: { children: React.ReactNode }) {\n  return ${body};\n}\n`;
  const page = 'export default function Page() {\n  return <p>page</p>;\n}\n';
  const dir = app({
    'app/layout.tsx': layout('Root', 'import { Providers } from "./providers";', '<html><body><Providers>{children}</Providers></body></html>'),
    // S2: providers.tsx wraps {children} in a web island; providers.native.tsx (what native renders) does not
    'app/providers.tsx': '"use client";\nimport { Drawer } from "@/components/drawer";\nexport function Providers({ children }: { children: React.ReactNode }) {\n  return <Drawer>{children}</Drawer>;\n}\n',
    'app/providers.native.tsx': '"use client";\nexport function Providers({ children }: { children: React.ReactNode }) {\n  return <>{children}</>;\n}\n',
    'tsconfig.json': '{"compilerOptions":{"jsx":"preserve","paths":{"@/*":["./*"]}}}',
    'components/drawer.tsx': '"use client";\nexport function Drawer({ children }: { children: React.ReactNode }) {\n  return <div ref={(el) => { if (el) el.innerHTML = "<b>x</b>"; }}>{children}</div>;\n}\n',
    // S1: a native parts file whose Frame passes {children} to a div, beside a MobileNav that wraps its own in the drawer
    'components/parts.tsx': '"use client";\nimport { memo } from "react";\nimport { Drawer } from "./drawer";\nexport function Frame({ children }: { children: React.ReactNode }) {\n  return <main>{children}</main>;\n}\nexport function MobileNav({ children }: { children: React.ReactNode }) {\n  return <Drawer>{children}</Drawer>;\n}\nfunction Inner({ children }: { children: React.ReactNode }) {\n  return <Drawer>{children}</Drawer>;\n}\nfunction Outer({ children }: { children: React.ReactNode }) {\n  return <section><Inner>{children}</Inner></section>;\n}\nexport const Nav = memo(Outer);\nexport const Parts = { Frame, MobileNav };\n',
    'app/(frame)/layout.tsx': layout('FrameLayout', 'import { Frame } from "@/components/parts";', '<Frame>{children}</Frame>'),
    'app/(frame)/a/page.tsx': page,
    'app/(object)/layout.tsx': layout('ObjectLayout', 'import { Parts } from "@/components/parts";', '<Parts.Frame>{children}</Parts.Frame>'),
    'app/(object)/b/page.tsx': page,
    // controls: the export that does wrap {children} in the drawer, through an object, memo + a local component, a namespace
    'app/(nav)/layout.tsx': layout('NavLayout', 'import { MobileNav } from "@/components/parts";', '<MobileNav>{children}</MobileNav>'),
    'app/(nav)/c/page.tsx': page,
    'app/(nav2)/layout.tsx': layout('Nav2Layout', 'import { Parts } from "@/components/parts";', '<Parts.MobileNav>{children}</Parts.MobileNav>'),
    'app/(nav2)/d/page.tsx': page,
    'app/(memo)/layout.tsx': layout('MemoLayout', 'import { Nav } from "@/components/parts";', '<Nav>{children}</Nav>'),
    'app/(memo)/e/page.tsx': page,
    'app/(ns)/layout.tsx': layout('NsLayout', 'import * as P from "@/components/parts";', '<><P.Frame>{children}</P.Frame><P.MobileNav>{children}</P.MobileNav></>'),
    'app/(ns)/f/page.tsx': page,
    'app/page.tsx': page,
  });
  const r = await checkApp(dir);
  const whole = r.findings.filter((f) => f.what.includes('around {children}'));
  assert.deepEqual(whole.map(brief), [
    'app/(memo)/layout.tsx:3 partial dom <Nav> → <Inner> → <Drawer> around {children} is a web island (components/drawer.tsx)',
    'app/(nav)/layout.tsx:3 partial dom <MobileNav> → <Drawer> around {children} is a web island (components/drawer.tsx)',
    'app/(nav2)/layout.tsx:3 partial dom <Parts.MobileNav> → <Drawer> around {children} is a web island (components/drawer.tsx)',
    'app/(ns)/layout.tsx:3 partial dom <P.MobileNav> → <Drawer> around {children} is a web island (components/drawer.tsx)',
  ], r.findings.map(brief).join('\n'));
  // the drawer is still listed as a web island of its own
  assert.ok(r.findings.some((f) => f.file === 'components/drawer.tsx'), r.findings.map(brief).join('\n'));
});

test('check-cold-dropin-lints fix: an SDK that uses the DOM only when initialized makes its provider a web island as CommonJS (read as a whole), not as ESM (react-gtm-module\'s shape)', async () => {
  // react-gtm-module 2.0.11 / react-hotjar 6.3.1: no DOM read while the module loads (a Node load with a trapping
  // document touches none), only inside initialize(); the provider calls it in an effect
  const provider = (sdk: string) => `"use client";\nimport { useEffect } from "react";\nimport TagManager from "${sdk}";\nexport function Gtm({ children }: { children: React.ReactNode }) {\n  useEffect(() => { TagManager.initialize({ gtmId: "GTM-X" }); }, []);\n  return <>{children}</>;\n}\n`;
  const init = 'function initialize(o) {\n  var s = document.createElement("script");\n  s.innerHTML = o.gtmId;\n  document.head.appendChild(s);\n}\n';
  const dir = app({
    'app/layout.tsx': 'import { Gtm } from "./gtm";\nimport { Gtm as GtmEsm } from "./gtm-esm";\nexport default function Layout({ children }: { children: React.ReactNode }) {\n  return <html><body><Gtm><GtmEsm>{children}</GtmEsm></Gtm></body></html>;\n}\n',
    'app/gtm.tsx': provider('gtm-cjs'),
    'app/gtm-esm.tsx': provider('gtm-esm'),
    'app/page.tsx': 'export default function Page() {\n  return <p>home</p>;\n}\n',
  }, {
    'gtm-cjs/package.json': pkgJson('gtm-cjs', '2.0.11', { main: 'index.js' }),
    'gtm-cjs/index.js': `'use strict';\n${init}module.exports = { initialize: initialize };\n`,
    'gtm-esm/package.json': pkgJson('gtm-esm', '2.0.11', { main: 'index.js', type: 'module' }),
    'gtm-esm/index.js': `${init}export default { initialize };\n`,
  });
  const r = await checkApp(dir);
  assert.deepEqual(r.findings.filter((f) => f.what.includes('around {children}')).map(brief),
    ['app/layout.tsx:4 partial dom <Gtm> around {children} is a web island (app/gtm.tsx)'], r.findings.map(brief).join('\n'));
  assert.ok(r.findings.some((f) => f.file === 'app/gtm-esm.tsx' && /in an effect of a component that renders no element/.test(f.what)), r.findings.map(brief).join('\n'));
});

test('check-cold-dropin-lints: the Next / React floor is a check finding at package.json; a workspace override pinning React is named at its line', () => {
  // Vela's main: Next 15.5.9, React pinned to 19.2.0 by the root's pnpm.overrides
  const ws = tree({
    'package.json': '{\n  "name": "vela",\n  "private": true,\n  "pnpm": {\n    "overrides": {\n      "react": "19.2.0",\n      "react-dom": "19.2.0"\n    }\n  },\n  "packageManager": "pnpm@9.15.9"\n}\n',
    'pnpm-lock.yaml': 'lockfileVersion: "9.0"\n',
    'apps/web/package.json': '{\n  "name": "web",\n  "dependencies": {\n    "next": "15.5.9",\n    "react": "19.2.3"\n  }\n}\n',
    'apps/web/node_modules/next/package.json': pkgJson('next', '15.5.9'),
    'node_modules/react/package.json': pkgJson('react', '19.2.0'),
  });
  const web = path.join(ws, 'apps/web');
  const [f15, ...rest] = versionFindings(web);
  assert.equal(rest.length, 0);
  assert.equal(brief(f15), '../../package.json:6 unsupported project next 15.5.9 (next-native supports >=16.4.5 <16.6), react 19.2.0 (next-native needs ≥ 19.3)');
  assert.match(f15.consequence, /^next-native reads Next's build output and payloads, which change between minors: verified with 16\.4 and 16\.5, build stops on another \(dev warns\); React below 19\.3 is below next-native's peer dependency/);
  assert.match(f15.fix, /^\.\.\/\.\.\/package\.json pins react to 19\.2\.0 for the whole workspace, .*; then Next's codemod, pnpm dlx @next\/codemod@latest upgrade 16.5 --skip-adoption \(guide: existing-app\.md#upgrade-to-next-16\)$/);
  // the advice doctor and dev print is unchanged
  assert.equal(versionAdvice(web), 'next 15.5.9 (next-native supports >=16.4.5 <16.6), react 19.2.0 (next-native needs ≥ 19.3): upgrade with Next\'s codemod, pnpm dlx @next/codemod@latest upgrade 16.5 --skip-adoption (it upgrades react and react-dom too; README: An existing app)');
  // after the codemod's bump of the app alone: Next 16, React still pinned (pnpm ≥ 11: the override in pnpm-workspace.yaml)
  fs.writeFileSync(path.join(web, 'node_modules/next/package.json'), pkgJson('next', '16.4.6'));
  fs.writeFileSync(path.join(ws, 'package.json'), '{"name":"vela","private":true}\n');
  fs.writeFileSync(path.join(ws, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\noverrides:\n  "@types/react": 19.2.7\n  react: 19.2.0\n');
  const [pinned] = versionFindings(web);
  assert.equal(brief(pinned), '../../pnpm-workspace.yaml:5 partial project react 19.2.0 (next-native needs ≥ 19.3)');
  assert.match(pinned.fix, /^\.\.\/\.\.\/pnpm-workspace\.yaml pins react to 19\.2\.0 /);
  // no override: the app's own line, the add command
  fs.rmSync(path.join(ws, 'pnpm-workspace.yaml'));
  const [own] = versionFindings(web);
  assert.equal(brief(own), 'package.json:5 partial project react 19.2.0 (next-native needs ≥ 19.3)');
  assert.match(own.fix, /^pnpm add react@\^19\.3 react-dom@\^19\.3 /);
  // an older 16: partial (dev runs, build stops)
  fs.writeFileSync(path.join(ws, 'node_modules/react/package.json'), pkgJson('react', '19.3.1'));
  fs.writeFileSync(path.join(web, 'node_modules/next/package.json'), pkgJson('next', '16.4.4'));
  assert.deepEqual(versionFindings(web).map(brief), ['package.json:4 partial project next 16.4.4 (next-native supports >=16.4.5 <16.6)']);
  fs.writeFileSync(path.join(web, 'node_modules/next/package.json'), pkgJson('next', '16.4.6'));
  assert.deepEqual(versionFindings(web), []);
});

test('check-cold-dropin-lints: the app\'s @types/react against the one its React packages resolve (a hoisted root copy); a deeper nested copy is no finding', () => {
  // Vela after the codemod: the app's @types/react 19.3.0, the root's 19.2.7 for the hoisted Radix packages
  const ws = tree({
    'package.json': '{"name":"ws","private":true}',
    'apps/web/package.json': '{\n  "name": "web",\n  "dependencies": {\n    "@radix-ui/react-slot": "^1",\n    "zod": "^3"\n  },\n  "devDependencies": {\n    "@types/react": "19.3.0"\n  }\n}\n',
    'apps/web/node_modules/@types/react/package.json': pkgJson('@types/react', '19.3.0'),
    'node_modules/@types/react/package.json': pkgJson('@types/react', '19.2.7'),
    'node_modules/@radix-ui/react-slot/package.json': pkgJson('@radix-ui/react-slot', '1.2.4', { peerDependencies: { react: '*', '@types/react': '*' } }),
    'node_modules/zod/package.json': pkgJson('zod', '3.25.0'),
    // use-sidecar's own nested copy (a dependency of a dependency): skipLibCheck's business
    'node_modules/use-sidecar/package.json': pkgJson('use-sidecar', '1.1.3', { peerDependencies: { react: '*' } }),
    'node_modules/use-sidecar/node_modules/@types/react/package.json': pkgJson('@types/react', '19.2.1'),
  });
  const web = path.join(ws, 'apps/web');
  assert.deepEqual(typesFindings(web).map(brief), ['package.json:8 partial project @types/react 19.3.0 for the app, 19.2.7 for @radix-ui/react-slot']);
  // one version at the root: nothing
  fs.rmSync(path.join(web, 'node_modules'), { recursive: true });
  assert.deepEqual(typesFindings(web), []);
});

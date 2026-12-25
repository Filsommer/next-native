// First-run experience: doctor's Node and signing checks, next dev's error
// summaries, `next-native link` for an app outside the checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { nodeCheck, onlyForPhones, probeSigning } from '../commands/doctor.ts';
import { nextErrorHint, nextErrorReporter, parseNextError, type NextError } from '../dev/next-errors.ts';
import { pickTeam, parseProfile } from '../ios/signing.ts';
import { addCommand, clearDevCacheOnNodeChange, clearTurbopackCache, ensureLink, ignoreGeneratedFiles, inferredRoot, linkProblems, linkStatus, setUpAgents, setUpApp, versionAdvice, wrapNextConfig } from '../link.ts';
import { pkgDir } from '../project.ts';
import { repoGitEnv } from '../../compiler/test/repo-git.ts';

test('doctor Node: the installed CLI needs rolldown and unflagged require(esm)', () => {
  for (const v of ['v20.9.0', 'v20.18.3', 'v21.7.3', 'v22.5.1', 'v22.9.0', 'v22.11.0']) {
    const w = nodeCheck(v);
    assert.equal(w.status, 'fail', v);
    assert.match(w.detail, /20\.19.*22\.12/);
    assert.match(w.fix!, /nvm install 24/);
  }
  for (const v of ['v20.19.0', 'v20.20.1', 'v22.12.0', 'v22.13.0', 'v24.18.0']) assert.equal(nodeCheck(v).status, 'ok', v);
});

test('doctor signing: without a connected iPhone a failure is info "only needed for a real iPhone"', () => {
  const c = onlyForPhones({ name: 'Device signing', status: 'fail', detail: 'team X: no devices' });
  assert.equal(c.status, 'info');
  assert.match(c.detail, /only needed for a real iPhone/);
  assert.equal(onlyForPhones({ name: 'x', status: 'ok', detail: 'd' }).status, 'ok');
});

// antigravity-round-1 (taken from the outside commit): the signing build ran on every doctor (10-13 s of 11-15) though
// its answer without a phone was only information
test('doctor signing probe: skipped without a connected iPhone; --signing-probe opts in, --no-signing-probe opts out', () => {
  assert.equal(probeSigning({ phoneConnected: false }), false);
  assert.equal(probeSigning({ phoneConnected: true }), true);
  assert.equal(probeSigning({ phoneConnected: false, signingProbe: true }), true);
  assert.equal(probeSigning({ phoneConnected: true, noSigningProbe: true }), false);
  assert.equal(probeSigning({ phoneConnected: false, signingProbe: true, noSigningProbe: true }), false);
});

const profile = (team: string, devices: string[], expires = '2099-01-01T00:00:00Z') => `<?xml version="1.0"?><plist><dict>
<key>ExpirationDate</key><date>${expires}</date>
<key>ProvisionedDevices</key><array>${devices.map((d) => `<string>${d}</string>`).join('')}</array>
<key>TeamIdentifier</key><array><string>${team}</string></array></dict></plist>`;

test('signing team: the one whose unexpired profiles register devices (the target phone first), not the first identity', () => {
  const p = parseProfile(profile('ABCDE12345', ['00008150-AAA', 'BBB']));
  assert.deepEqual(p, { team: 'ABCDE12345', devices: ['00008150-AAA', 'BBB'], expires: Date.parse('2099-01-01T00:00:00Z') });
  const profiles = [
    parseProfile(profile('ABCDE12345', ['A', 'B', 'C']))!,
    parseProfile(profile('FGHIJ67890', []))!, // a store profile: no devices
    parseProfile(profile('OLDTEAM000', ['A', 'B', 'C', 'D'], '2020-01-01T00:00:00Z'))!, // expired
    parseProfile(profile('OTHERTEAM1', ['Z']))!,
  ];
  assert.equal(pickTeam(profiles, ['FGHIJ67890', 'ABCDE12345']), 'ABCDE12345');
  assert.equal(pickTeam(profiles, ['FGHIJ67890'], Date.now(), 'Z'), 'OTHERTEAM1', 'the team that registers the target phone');
  assert.equal(pickTeam([], ['FGHIJ67890', 'ABCDE12345']), 'FGHIJ67890', 'no profiles: the first identity as before');
  assert.equal(pickTeam([], []), null);
});

const feed = (lines: string[], node = 'v22.9.0') => {
  const out: NextError[] = [];
  const r = nextErrorReporter((e) => out.push(e), node);
  for (const l of lines) r.line(l);
  r.flush();
  return out;
};

test('next dev errors: the require(esm) CSS failure gets its file, message, stack and the Node hint, once', () => {
  const block = [
    '○ Compiling / ...',
    '⨯ ./app/globals.css',
    'Error: Error evaluating Node.js code',
    'Error: require() of ES Module /x/node_modules/magic-string/dist/index.mjs not supported.',
    'Instead change the require of /x/node_modules/magic-string/dist/index.mjs to a dynamic import()',
    '  (from /x/node_modules/@tailwindcss/turbopack/dist/index.js)',
    '    [at TracingChannel.traceSync (node:diagnostics_channel:315:14)]',
    '',
    '',
    ' GET / 500 in 1976ms (next.js: 1784ms, application-code: 191ms)',
  ];
  const out = feed([...block, ...block.slice(1)]);
  assert.equal(out.length, 1, 'a repeat for the next request is not printed again');
  assert.equal(out[0].where, './app/globals.css');
  assert.match(out[0].message.join('\n'), /require\(\) of ES Module/);
  assert.equal(out[0].stack.length, 2);
  assert.match(out[0].hint!, /v22\.9\.0.*nvm install 24/s);
  // after a successful compile, the same error is news again
  assert.equal(feed([...block, ' GET / 200 in 20ms', ...block.slice(1)]).length, 2);
});

test('next dev errors: a runtime error with its stack; a next-native resolution failure (and a panic) get the link hint', () => {
  const [rt] = feed(['⨯ Error: boom from a client component', '    at Boom (app/boom.tsx:4:9)', '    at stringify (<anonymous>)', '  digest: "123"', '}', ' GET /boom 500 in 20ms']);
  assert.equal(rt.where, 'Error: boom from a client component');
  assert.deepEqual(rt.stack, ['at Boom (app/boom.tsx:4:9)', 'at stringify (<anonymous>)']);
  assert.equal(rt.hint, null);
  const [nf] = feed(['⨯ ./app/globals.css:2:1', "Module not found: Can't resolve '@next-native/core/tailwind.css'", '']);
  assert.match(nf.hint!, /next-native link/);
  assert.match(nf.hint!, /\.next\/dev\/cache\/turbopack/);
  const [panic] = feed(['FATAL: An unexpected Turbopack error occurred.', 'To help, click: https://bugs.nextjs.org/search?title=x&body=webpack%20loader%20path%20%22%2Fa%2Fnext-native%2Ftailwind.css%22%20is%20outside%20configured%20roots' + 'x'.repeat(120), '-----']);
  assert.match(panic.hint!, /next-native link/);
  assert.equal(panic.message.length, 0, 'the bug-report URL is not shown');
  assert.equal(nextErrorHint('TypeError: x is not a function'), null);
  assert.equal(parseNextError([]), null);
});

test('init: declarations after a config literal stay outside the wrapper', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-config-'));
  try {
    for (const [file, src] of [
      ['next.config.mjs', 'export default { reactStrictMode: true };\nfunction helper() {}\n'],
      ['next.config.js', 'module.exports = {}\nconst options = { enabled: true }\n'],
      ['next.config.ts', 'const opts = {};\nexport default {}\nconst other = plugin(opts)\n'],
    ]) {
      const config = path.join(app, file);
      fs.writeFileSync(config, src);
      assert.throws(() => setUpApp(app, { agents: false }), /could not wrap .*then run init again/);
      assert.equal(fs.readFileSync(config, 'utf8'), src);
      fs.unlinkSync(config);
    }
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('wrapNextConfig: create-next-app shapes, ESM and CommonJS; unknown shapes are left alone', () => {
  const cna = 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  /* config options here */\n};\n\nexport default nextConfig;\n';
  assert.equal(wrapNextConfig(cna, false), 'import type { NextConfig } from "next";\nimport { withNextNative } from "@next-native/core/next";\n\nconst nextConfig: NextConfig = {\n  /* config options here */\n};\n\nexport default withNextNative(nextConfig);\n');
  assert.equal(wrapNextConfig('export default {\n  a: 1,\n} satisfies NextConfig;\n', false), 'import { withNextNative } from "@next-native/core/next";\nexport default withNextNative({\n  a: 1,\n} satisfies NextConfig);\n');
  assert.equal(wrapNextConfig("const x = require('y');\nmodule.exports = nextConfig;\n", true),
    "const x = require('y');\nconst { withNextNative } = require(\"@next-native/core/next\");\nmodule.exports = withNextNative(nextConfig);\n");
  assert.equal(wrapNextConfig('export default defineConfig(() => ({}));\n', false), null);
});

test('link: an app outside the checkout needs the file: dependency, the symlink and withNextNative; dev relinks', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-link-'));
  try {
    fs.writeFileSync(path.join(app, 'package-lock.json'), '{}');
    fs.writeFileSync(path.join(app, 'next.config.ts'), 'export default {};\n');
    const rel = path.relative(app, fs.realpathSync(pkgDir));
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: {} }));
    assert.equal(inferredRoot(app), app);
    let s = linkStatus(app);
    assert.deepEqual([s.needed, s.declared, s.linked, s.configured], [true, false, false, false]);
    assert.equal(linkProblems(app, s).length, 2);

    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ dependencies: { 'next-native': `file:${rel}` } }));
    fs.writeFileSync(path.join(app, 'next.config.ts'), 'import { withNextNative } from "@next-native/core/next";\nexport default withNextNative({});\n');
    fs.mkdirSync(path.join(app, '.next/dev/cache/turbopack'), { recursive: true });
    // npm install <pkg> by a package manager without the declaration deleted the symlink: dev puts it back
    assert.equal(ensureLink(app), true);
    s = linkStatus(app);
    assert.deepEqual([s.declared, s.linked, s.configured], [true, true, true]);
    assert.deepEqual(linkProblems(app, s), []);
    assert.ok(!fs.existsSync(path.join(app, '.next/dev/cache/turbopack')), "Turbopack's cache is cleared with a relink");
    assert.match(fs.readFileSync(path.join(app, '.gitignore'), 'utf8'), /^\/\.next-native\/$/m, 'dev ignores .next-native/ in a linked app');
    assert.equal(ensureLink(app), false, 'nothing to do the second time');
    assert.equal(clearTurbopackCache(app), false);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
  // an app inside the checkout (a workspace) needs nothing
  assert.equal(linkStatus(path.join(pkgDir, '../../examples/apps/demo')).needed, false);
});

// nn-skill-fix (skeptic): create-next-app's .gitignore does not list .next-native/, so link adds it (once)
test('link: .next-native/ goes into the app\'s .gitignore once; an existing entry is kept', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-ignore-'));
  try {
    const gi = path.join(app, '.gitignore');
    fs.writeFileSync(gi, '# next.js\n/.next/\n/out/'); // create-next-app's shape, here without a final newline
    assert.equal(ignoreGeneratedFiles(app), true);
    assert.equal(fs.readFileSync(gi, 'utf8'), '# next.js\n/.next/\n/out/\n\n# next-native build output\n/.next-native/\n');
    assert.equal(ignoreGeneratedFiles(app), false, 'nothing to do the second time');
    for (const line of ['.next-native', '.next-native/', '/.next-native', '.next-native/**']) {
      fs.writeFileSync(gi, `node_modules\n${line}\n`);
      assert.equal(ignoreGeneratedFiles(app), false, line);
    }
    fs.writeFileSync(gi, '.next-native-old/\n');
    assert.equal(ignoreGeneratedFiles(app), true, 'a longer name is not the entry');
    fs.rmSync(gi);
    assert.equal(ignoreGeneratedFiles(app), true);
    assert.equal(fs.readFileSync(gi, 'utf8'), '# next-native build output\n/.next-native/\n');
    if (spawnSync('git', ['--version']).status === 0) {
      // Borrow only the Git directory. Ignore the checkout's index and resolve rules in the fixture.
      const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: pkgDir, env: repoGitEnv, encoding: 'utf8' }).trim();
      const ignored = () => spawnSync('git', [
        `--git-dir=${gitDir}`, `--work-tree=${app}`, '-c', 'core.excludesFile=/dev/null',
        'check-ignore', '--no-index', '-q', '.next-native/ios/App.ipa',
      ], { cwd: app }).status;
      fs.mkdirSync(path.join(app, '.next-native/ios'), { recursive: true });
      fs.writeFileSync(path.join(app, '.next-native/ios/App.ipa'), 'x');
      assert.equal(ignored(), 0, 'git ignores the build output');
      fs.writeFileSync(gi, '.next-native-old/\n');
      assert.equal(ignored(), 1, 'the export or checkout must not supply the missing ignore rule');
    }
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

// first-run-experience fix (skeptic): a require(esm) failure on Node 22.9 stays in Turbopack's dev cache on 22.23
test('Node change: next dev on another Node than last time clears the dev cache; the hint says when the failure is cached', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-node-'));
  const cache = path.join(app, '.next/dev/cache/turbopack');
  const fill = () => fs.mkdirSync(path.join(cache, 'x'), { recursive: true });
  try {
    assert.equal(clearDevCacheOnNodeChange(app, 'v22.9.0'), null, 'no cache: nothing to clear');
    fill();
    assert.equal(clearDevCacheOnNodeChange(app, 'v22.9.0'), null, 'same Node: the cache stays');
    assert.ok(fs.existsSync(cache));
    assert.equal(clearDevCacheOnNodeChange(app, 'v22.23.2'), 'v22.9.0');
    assert.ok(!fs.existsSync(cache), 'cleared after the Node upgrade');
    fill();
    assert.equal(clearDevCacheOnNodeChange(app, 'v22.23.2'), null);
    fs.rmSync(path.join(app, '.next-native'), { recursive: true });
    assert.equal(clearDevCacheOnNodeChange(app, 'v22.23.2'), 'unknown', 'a cache without a stamp (plain next dev) is cleared once');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
  const esm = 'Error: require() of ES Module /x/node_modules/magic-string/dist/index.mjs not supported.';
  assert.match(nextErrorHint(esm, 'v22.9.0')!, /cannot require\(\).*nvm install 24/s);
  const cached = nextErrorHint(esm, 'v22.23.2')!;
  assert.doesNotMatch(cached, /cannot/, 'not the false "v22.23.2 cannot require() ES modules"');
  assert.match(cached, /cached by Turbopack from an older Node.*rm -rf \.next\/dev\/cache\/turbopack/s);
  assert.match(nodeCheck('v22.9.0').fix!, /rm -rf \.next\/dev\/cache\/turbopack/, "doctor's Node fix names the cache");
});

// install-guide-skills: an app that installs next-native from npm (no link) gets withNextNative and the ignore line
// from `next-native init` (create-next-app 16.4.6's next.config.ts and .gitignore)
test('init: an installed next-native wraps next.config, ignores .next-native/ and clears the cache, once', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-init-'));
  try {
    const cna = 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {\n  /* config options here */\n  cacheComponents: true,\n};\n\nexport default nextConfig;\n';
    fs.writeFileSync(path.join(app, 'next.config.ts'), cna);
    fs.writeFileSync(path.join(app, '.gitignore'), '# next.js\n/.next/\n');
    fs.mkdirSync(path.join(app, '.next/dev/cache/turbopack'), { recursive: true });
    assert.deepEqual(setUpApp(app, { agents: false }), ['wrapped next.config.ts in withNextNative', 'added .next-native/ to .gitignore', "cleared Turbopack's cache (.next/…/cache/turbopack)"]);
    assert.match(fs.readFileSync(path.join(app, 'next.config.ts'), 'utf8'), /^import \{ withNextNative \} from "@next-native\/core\/next";$[\s\S]*^export default withNextNative\(nextConfig\);$/m);
    assert.match(fs.readFileSync(path.join(app, '.gitignore'), 'utf8'), /^\/\.next-native\/$/m);
    assert.deepEqual(setUpApp(app, { agents: false }), [], 'nothing to do the second time');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

// skill-eval-real-apps: existing apps export their config through plugins (TailAdmin's next-intl, magicui
// portfolio's content-collections): init failed ("could not wrap") and skipped .gitignore and the agent skill
test('wrapNextConfig: a config written inline in the plugins is wrapped itself, innermost (racketshop-trial)', () => {
  const intl = 'import createNextIntlPlugin from "next-intl/plugin";\n\nconst withNextIntl = createNextIntlPlugin("./i18n/request.ts");\n\nexport default withNextIntl({\n  experimental: { serverActions: { bodySizeLimit: "6mb" } },\n  async redirects() {\n    return [{ source: "/a", destination: "/b)", permanent: true }];\n  },\n});\n';
  assert.equal(wrapNextConfig(intl, false), 'import createNextIntlPlugin from "next-intl/plugin";\nimport { withNextNative } from "@next-native/core/next";\n\nconst withNextIntl = createNextIntlPlugin("./i18n/request.ts");\n\nexport default withNextIntl(withNextNative({\n  experimental: { serverActions: { bodySizeLimit: "6mb" } },\n  async redirects() {\n    return [{ source: "/a", destination: "/b)", permanent: true }];\n  },\n}));\n');
  assert.match(wrapNextConfig("const withA = require('a')();\nmodule.exports = withA(withB({ x: '}' }), { opt: 1 });\n", true)!, /^module\.exports = withA\(withB\(withNextNative\(\{ x: '\}' \}\)\), \{ opt: 1 \}\);$/m);
  // not a call's argument: left to the other shapes
  assert.equal(wrapNextConfig('export default defineConfig(() => ({}));\n', false), null);
});

// trial-apps-on-phones: the config init wraps inline (`withNextIntl(withNextNative({ … }))`) failed `next build`'s type
// check: with only `withNextNative<T extends object>` a redirects() mixing entries with and without `has` lost its
// literal types (`type: "host"` became string). The wrapped file must type-check as the unwrapped one did.
test('wrapNextConfig: an inline config wrapped inside a plugin still type-checks against NextConfig', () => {
  const ts = createRequire(import.meta.url)('typescript');
  const root = path.resolve(pkgDir, '../..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-wrap-types-'));
  try {
    const src = 'import type { NextConfig } from "next";\ndeclare function withNextIntl(config?: NextConfig): NextConfig;\n\nexport default withNextIntl({\n  async redirects() {\n    return [\n      { source: "/:p*", has: [{ type: "host", value: "a.example" }], destination: "https://b.example/:p*", permanent: true },\n      { source: "/products/:h", destination: "/product/:h", permanent: true },\n    ];\n  },\n  images: { remotePatterns: [{ protocol: "https", hostname: "cdn.example" }] },\n});\n\nexport const fn = withNextNative(async (phase: string) => ({ output: phase === "x" ? "standalone" as const : undefined }));\n';
    const wrapped = wrapNextConfig(src, false)!;
    assert.match(wrapped, /withNextIntl\(withNextNative\(\{/);
    fs.writeFileSync(path.join(dir, 'next.config.ts'), wrapped);
    const program = ts.createProgram([path.join(dir, 'next.config.ts')], {
      strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, types: [], baseUrl: dir,
      paths: { '@next-native/core/next': [path.join(pkgDir, 'src/next.d.ts')], next: [path.join(root, 'node_modules/next/index.d.ts')] },
    });
    const errors = ts.getPreEmitDiagnostics(program).map((d: { messageText: unknown }) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.deepEqual(errors, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy menu overlays still type-check on Base UI popups with @next-native/core/next', (t) => {
  const ts = createRequire(import.meta.url)('typescript');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-menu-types-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.resolve(pkgDir, '../../node_modules'), path.join(dir, 'node_modules'));
  const file = path.join(dir, 'page.tsx');
  fs.writeFileSync(file, `
    import type {} from "@next-native/core/next";
    import { Select } from "@base-ui/react/select";
    import { Menu } from "@base-ui/react/menu";
    export default () => <><Select.Popup data-native-overlay="menu" /><Menu.Popup data-native-overlay="menu" /></>;
    // @ts-expect-error Unknown overlay values still fail.
    const invalid = <Menu.Popup data-native-overlay="other" />;
  `);
  const program = ts.createProgram([file], {
    strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.ReactJSX, types: [],
  });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map((d: { messageText: unknown }) => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});

// racketshop-trial skeptic: a curried plugin's OPTIONS literal was wrapped (`bundleAnalyzer(withNextNative({ enabled
// }))(config)`) and init said "wrapped": the config Next loads had no publish hook. Such a chain is left to the developer.
test('wrapNextConfig: a plugin options literal followed by the config call is not wrapped', () => {
  for (const [src, cjs] of [
    ['import bundleAnalyzer from "@next/bundle-analyzer";\nimport baseConfig from "./base.config.mjs";\nexport default bundleAnalyzer({ enabled: process.env.ANALYZE === "true" })(baseConfig);\n', false],
    ['const nextConfig: import("next").NextConfig = {\n  reactStrictMode: true,\n};\nexport default bundleAnalyzer({ enabled: true })(nextConfig);\n', false],
    ['const nextConfig = Object.freeze({ reactStrictMode: true });\nexport default bundleAnalyzer({ enabled: true })(nextConfig);\n', false],
    ['import createMDX from "@next/mdx";\nexport default createMDX({ extension: /\\.mdx?$/ })({\n  pageExtensions: ["ts", "tsx", "mdx"],\n});\n', false],
    ['const withPWA = require("next-pwa");\nconst nextConfig = buildConfig();\nmodule.exports = withPWA({ dest: "public" })(nextConfig);\n', true],
    ['export default withA(createMDX({ extension: /x/ })(config));\n', false],
  ] as const) assert.equal(wrapNextConfig(src, cjs), null, src);
  // the config literal in a call that ends the chain is still wrapped (Sentry: config first, options second)
  assert.match(wrapNextConfig('export default withSentryConfig({ reactStrictMode: true }, { org: "o" });\n', false)!, /withSentryConfig\(withNextNative\(\{ reactStrictMode: true \}\), \{ org: "o" \}\);/);
});

test('wrapNextConfig: the config object inside plugins is wrapped itself, innermost', () => {
  const intl = 'import type { NextConfig } from "next";\nimport createNextIntlPlugin from "next-intl/plugin";\n\nconst withNextIntl = createNextIntlPlugin();\n\nconst nextConfig: NextConfig = {\n  images: { localPatterns: [{ pathname: "/**" }] },\n};\n\nexport default withNextIntl(nextConfig);\n';
  assert.equal(wrapNextConfig(intl, false), 'import type { NextConfig } from "next";\nimport createNextIntlPlugin from "next-intl/plugin";\nimport { withNextNative } from "@next-native/core/next";\n\nconst withNextIntl = createNextIntlPlugin();\n\nconst nextConfig: NextConfig = {\n  images: { localPatterns: [{ pathname: "/**" }] },\n};\n\nexport default withNextIntl(withNextNative(nextConfig));\n');
  const cc = 'import { withContentCollections } from "@content-collections/next";\n\n/** @type {import(\'next\').NextConfig} */\nconst nextConfig = {\n  reactStrictMode: true,\n};\n\n// withContentCollections must be the outermost plugin\nexport default withContentCollections(nextConfig);\n';
  assert.match(wrapNextConfig(cc, false)!, /^export default withContentCollections\(withNextNative\(nextConfig\)\);$/m);
  assert.match(wrapNextConfig('const config = {};\nexport default withA(\n  withB(config, { x: 1 }),\n);\n', false)!, /withA\(\n  withB\(withNextNative\(config\), \{ x: 1 \}\),\n\);/);
  assert.match(wrapNextConfig('const nextConfig = {};\nexport default createNextIntlPlugin("./i18n.ts")(nextConfig);\n', false)!, /createNextIntlPlugin\("\.\/i18n\.ts"\)\(withNextNative\(nextConfig\)\);/);
  assert.equal(wrapNextConfig("const { withX } = require('x');\nconst nextConfig = {};\nmodule.exports = withX(nextConfig);\n", true),
    "const { withX } = require('x');\nconst { withNextNative } = require(\"@next-native/core/next\");\nconst nextConfig = {};\nmodule.exports = withX(withNextNative(nextConfig));\n");
  // two config objects named, or the config named twice: left to the developer
  assert.equal(wrapNextConfig('const a = {};\nconst b = {};\nexport default merge(a, b);\n', false), null);
  assert.equal(wrapNextConfig('const a = {};\nexport default withX(a, a);\n', false), null);
});

// skill-eval-real-apps skeptic: the plugin path wrapped any top-level object the export named once, and ran before
// the object-literal path: next-learn's securityHeaders became headers: [withNextNative(securityHeaders)] (config
// unwrapped, init said "wrapped"), Sentry's options object became the "config"
test('wrapNextConfig: an object literal export wins; plugins wrap only their first argument', () => {
  const learn = "import type { NextConfig } from 'next';\n\nconst securityHeaders = { key: 'X-Frame-Options', value: 'DENY' };\n\nexport default {\n  async headers() {\n    return [{ source: '/:path*', headers: [securityHeaders] }];\n  },\n} satisfies NextConfig;\n";
  assert.equal(wrapNextConfig(learn, false), "import type { NextConfig } from 'next';\nimport { withNextNative } from \"@next-native/core/next\";\n\nconst securityHeaders = { key: 'X-Frame-Options', value: 'DENY' };\n\nexport default withNextNative({\n  async headers() {\n    return [{ source: '/:path*', headers: [securityHeaders] }];\n  },\n} satisfies NextConfig);\n");
  const sentry = 'import { withSentryConfig } from "@sentry/nextjs";\n\nconst sentryOptions = { silent: true };\n\nexport default withSentryConfig({ reactStrictMode: true }, sentryOptions);\n';
  assert.match(wrapNextConfig(sentry, false)!, /^export default withSentryConfig\(withNextNative\(\{ reactStrictMode: true \}\), sentryOptions\);$/m, 'the config is the inline literal, not sentryOptions');
  assert.match(wrapNextConfig('const h = {};\nexport default withX({ headers: [h] });\n', false)!, /^export default withX\(withNextNative\(\{ headers: \[h\] \}\)\);$/m);
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-init-'));
  try {
    fs.writeFileSync(path.join(app, 'next.config.ts'), learn);
    assert.ok(setUpApp(app, { agents: false }).includes('wrapped next.config.ts in withNextNative'));
    const out = fs.readFileSync(path.join(app, 'next.config.ts'), 'utf8');
    assert.match(out, /^export default withNextNative\(\{$/m);
    assert.doesNotMatch(out, /withNextNative\(securityHeaders\)/);
    const unknown = 'export default defineConfig(() => ({}));\n';
    fs.writeFileSync(path.join(app, 'next.config.ts'), unknown);
    assert.throws(() => setUpApp(app, { agents: false }), /could not wrap next\.config\.ts/);
    assert.equal(fs.readFileSync(path.join(app, 'next.config.ts'), 'utf8'), unknown, 'left as it was');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('init: a config it cannot wrap still gets .gitignore and the agent skill, then says how to wrap it', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-init-'));
  try {
    fs.writeFileSync(path.join(app, 'next.config.ts'), 'export default defineConfig(() => ({}));\n');
    assert.throws(() => setUpApp(app, { agents: false }), /could not wrap next\.config\.ts \(did the rest: added \.next-native\/ to \.gitignore\)[\s\S]*withOtherPlugin\(withNextNative\(nextConfig\)\)/);
    assert.match(fs.readFileSync(path.join(app, '.gitignore'), 'utf8'), /^\/\.next-native\/$/m);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('init / doctor: an older Next 16 or React 19.2 gets the upgrade command of the app\'s package manager', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-versions-'));
  const pkg = (name: string, version: string) => {
    fs.mkdirSync(path.join(app, 'node_modules', name), { recursive: true });
    fs.writeFileSync(path.join(app, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
  };
  try {
    fs.writeFileSync(path.join(app, 'package.json'), '{}');
    fs.writeFileSync(path.join(app, 'pnpm-lock.yaml'), '');
    pkg('next', '16.1.1'); pkg('react', '19.2.3');
    assert.equal(addCommand(app), 'pnpm add');
    assert.equal(versionAdvice(app), 'next 16.1.1 (next-native supports >=16.4.5 <16.6), react 19.2.3 (next-native needs ≥ 19.3): upgrade with pnpm add next@~16.5.0 react@^19.3 react-dom@^19.3');
    pkg('next', '16.4.0-canary.12'); pkg('react', '19.3.1');
    assert.equal(versionAdvice(app), 'next 16.4.0-canary.12 (next-native supports >=16.4.5 <16.6): upgrade with pnpm add next@~16.5.0');
    pkg('next', '16.4.4');
    assert.equal(versionAdvice(app), 'next 16.4.4 (next-native supports >=16.4.5 <16.6): upgrade with pnpm add next@~16.5.0');
    pkg('next', '16.4.5');
    assert.equal(versionAdvice(app), null);
    pkg('next', '16.5.9');
    assert.equal(versionAdvice(app), null);
    pkg('next', '16.4.6');
    fs.rmSync(path.join(app, 'pnpm-lock.yaml'));
    fs.writeFileSync(path.join(app, 'package-lock.json'), '{}');
    pkg('react', '19.2.8');
    assert.equal(versionAdvice(app), 'react 19.2.8 (next-native needs ≥ 19.3): upgrade with npm install react@^19.3 react-dom@^19.3');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('withNextNative: a plugin result that is a function or a Promise keeps its config', async () => {
  const { withNextNative } = (await import('../../next.cjs')).default as { withNextNative: (c: unknown) => any };
  const fromFn = await withNextNative((phase: string) => ({ reactStrictMode: phase === 'p', transpilePackages: ['x'] }))('p', {});
  assert.equal(fromFn.reactStrictMode, true);
  // (+ @next-native/push when the cwd resolves it, as this repository's does: sign-in-helper.test.ts)
  const own = (l: string[]) => l.filter((p) => p !== '@next-native/push');
  assert.deepEqual(own(fromFn.transpilePackages), ['x', '@next-native/core', 'next-native']);
  const fromPromise = await withNextNative(Promise.resolve({ basePath: '/docs' }));
  assert.equal(fromPromise.basePath, '/docs');
  assert.deepEqual(own(fromPromise.transpilePackages), ['@next-native/core', 'next-native']);
});

test('init: skill setup preserves files, unfinished directories and live links without SKILL.md', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-skill-'));
  try {
    const file = path.join(app, '.claude/skills/next-native');
    const dir = path.join(app, '.agents/skills/next-native');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'local');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'draft.md'), 'draft');
    setUpAgents(app);
    assert.equal(fs.readFileSync(file, 'utf8'), 'local');
    assert.equal(fs.readFileSync(path.join(dir, 'draft.md'), 'utf8'), 'draft');
    fs.unlinkSync(file);
    fs.symlinkSync(dir, file, 'dir');
    assert.deepEqual(setUpAgents(app), []);
    assert.equal(fs.realpathSync(file), fs.realpathSync(dir));
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

// install-guide-skills: init points the project's agents at the installed skill through node_modules/@next-native/core (not
// pnpm's versioned store path, which an upgrade removes): AGENTS.md (create-next-app's, kept) + .claude/skills
test('init: AGENTS.md, .claude/skills/next-native and .agents/skills/next-native reach the installed skill through node_modules, once', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-agents-'));
  try {
    const store = path.join(app, 'node_modules/.pnpm/@next-native+core@0.1.0/node_modules/@next-native/core/skill/next-native');
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, 'SKILL.md'), '---\nname: next-native\n---\n');
    fs.writeFileSync(path.join(store, '../../package.json'), '{"name":"@next-native/core"}');
    fs.mkdirSync(path.join(app, 'node_modules/@next-native'));
    fs.symlinkSync('../.pnpm/@next-native+core@0.1.0/node_modules/@next-native/core', path.join(app, 'node_modules/@next-native/core'), 'dir');
    const nextBlock = '<!-- BEGIN:nextjs-agent-rules -->\nRead node_modules/next/dist/docs/.\n<!-- END:nextjs-agent-rules -->\n';
    fs.writeFileSync(path.join(app, 'AGENTS.md'), nextBlock);
    assert.equal(setUpAgents(app).length, 3);
    const md = fs.readFileSync(path.join(app, 'AGENTS.md'), 'utf8');
    assert.ok(md.startsWith(nextBlock), "Next's block stays first and unchanged");
    assert.match(md, /read `node_modules\/@next-native\/core\/skill\/next-native\/SKILL\.md`/);
    const link = path.join(app, '.claude/skills/next-native');
    assert.equal(fs.readlinkSync(link), '../../node_modules/@next-native/core/skill/next-native');
    assert.ok(fs.existsSync(path.join(link, 'SKILL.md')));
    // the cross-agent folder (Codex, Copilot, Cursor, Gemini CLI, …): the same relative link
    const shared = path.join(app, '.agents/skills/next-native');
    assert.equal(fs.readlinkSync(shared), '../../node_modules/@next-native/core/skill/next-native');
    assert.ok(fs.existsSync(path.join(shared, 'SKILL.md')));
    assert.deepEqual(setUpAgents(app), [], 'nothing to do the second time');
    // a developer's own copy is kept; a dangling link (node_modules gone) is replaced
    fs.rmSync(shared);
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'SKILL.md'), 'mine');
    fs.rmSync(link);
    fs.symlinkSync('../../gone', link, 'dir');
    assert.deepEqual(setUpAgents(app), ['linked .claude/skills/next-native → the installed skill (Claude Code)']);
    assert.equal(fs.readFileSync(path.join(shared, 'SKILL.md'), 'utf8'), 'mine');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

// install-guide-skills: Node does not strip types under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING), so
// an installed package's CLI ran nothing; bin/ts-hook.mjs strips the package's own .ts files there
test('an installed copy (under node_modules) runs its TypeScript through bin/ts-hook.mjs', { skip: !((await import('node:module')) as { registerHooks?: unknown }).registerHooks }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-installed-'));
  try {
    const pkg = path.join(dir, 'node_modules/@next-native/core');
    fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
    fs.mkdirSync(path.join(pkg, 'src'), { recursive: true });
    fs.copyFileSync(path.join(pkgDir, 'bin/ts-hook.mjs'), path.join(pkg, 'bin/ts-hook.mjs'));
    fs.writeFileSync(path.join(pkg, 'src/a.ts'), 'import { b } from "./b.ts";\nconst n: number = b(2);\nconsole.log(`ok ${n}`);\n');
    fs.writeFileSync(path.join(pkg, 'src/b.ts'), 'export function b(x: number): number { return x * 21; }\n');
    const script = `await import(${JSON.stringify(path.join(pkg, 'bin/ts-hook.mjs'))}); await import(${JSON.stringify(path.join(pkg, 'src/a.ts'))});`;
    const plain = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `await import(${JSON.stringify(path.join(pkg, 'src/a.ts'))});`], { encoding: 'utf8' });
    assert.notEqual(plain.status, 0, 'without the hook Node refuses');
    const r = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, 'ok 42\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// install-guide-skills: "^1.2.12" let a fresh install take rolldown 1.3.2, whose HMR runtime has a dynamic import()
// (loadLazyChunk) that Hermes cannot parse: Android dev islands failed with "SyntaxError: 352:11:Invalid expression".
// The bundler is pinned to the version the repository's lockfile tests; rolldown pins its platform bindings to its own
// version (optionalDependencies), so an app gets the binding of its machine at that version (lean-audit: a binding in
// our dependencies broke npm install off arm64 Macs; package.test.ts).
test('package.json pins rolldown to one exact version, which pins its bindings', () => {
  const deps = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).dependencies;
  assert.match(deps.rolldown, /^\d+\.\d+\.\d+$/);
  const rolldown = JSON.parse(fs.readFileSync(path.join(pkgDir, '../../node_modules/rolldown/package.json'), 'utf8'));
  assert.equal(rolldown.version, deps.rolldown);
  for (const [name, v] of Object.entries(rolldown.optionalDependencies ?? {})) if (name.startsWith('@rolldown/binding-')) assert.equal(v, deps.rolldown, name);
});

// init-node-and-skills: an app installed on Node 22.9 has no rolldown binding (npm skips the optional package,
// EBADENGINE); rolldown's own message blames an npm bug. The fix line names the Node and the package manager's command.
test('a skipped rolldown binding: the one-line fix per package manager and Node', async () => {
  const { isMissingBinding, missingBindingFix } = await import('../util/native-binding.ts');
  assert.ok(isMissingBinding(new Error('Cannot find native binding. npm has a bug related to optional dependencies (https://github.com/npm/cli/issues/4828).')));
  assert.ok(!isMissingBinding(new Error('Cannot find module rolldown')));
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-binding-'));
  try {
    fs.writeFileSync(path.join(app, 'package.json'), '{}');
    fs.writeFileSync(path.join(app, 'package-lock.json'), '{}');
    assert.equal(missingBindingFix(app, 'v24.18.0'),
      "rolldown's native binding is not installed (npm skips it, EBADENGINE, on unsupported Node versions): with this Node (v24.18.0) run `npm install`");
    assert.match(missingBindingFix(app, 'v20.19.0'), /with this Node .*run `npm install`$/);
    assert.match(missingBindingFix(app, 'v22.9.0'), /switch to Node 24 \(nvm install 24\), then run `npm install`$/);
    fs.rmSync(path.join(app, 'package-lock.json'));
    fs.writeFileSync(path.join(app, 'pnpm-lock.yaml'), '');
    assert.match(missingBindingFix(app, 'v24.18.0'), /\(pnpm skips it.*run `rm -rf node_modules && pnpm install`$/);
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

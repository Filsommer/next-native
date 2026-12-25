// The compiler's error paths a developer meets through the CLI: each names the file
// and the fix instead of a bare ENOENT or JSON position.
// Run: node --experimental-strip-types --no-warnings --test src/compiler/test/error-dx.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { bundleRelative, initialRouteWarning, routeExists } from '../bundle.ts';
import { readConfig } from '../config.ts';
import { readBuildId } from '../next-config.ts';
import type { Routing } from '../routing.ts';

test('no next build output (--skip-next-build, publish before a build): says so, not ENOENT', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-errdx-'));
  try {
    assert.throws(() => readBuildId(dir), /no next build output in .*\.next \(BUILD_ID is missing\): run next build first, or drop --skip-next-build/);
    fs.mkdirSync(path.join(dir, '.next'));
    fs.writeFileSync(path.join(dir, '.next/BUILD_ID'), 'abc\n');
    assert.equal(readBuildId(dir), 'abc');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('next-native.config.json with a syntax error: the error names the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-errdx-'));
  try {
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), '{ "name": "Acme", }');
    assert.throws(() => readConfig(dir), /next-native\.config\.json: .*JSON/);
    // a UTF-8 byte order mark (Windows PowerShell 5.1's Set-Content -Encoding utf8, older Notepad) is not an error
    fs.writeFileSync(path.join(dir, 'next-native.config.json'), '\uFEFF{ "name": "Acme" }');
    assert.equal(readConfig(dir).name, 'Acme');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('routeExists: an initialRoute the app has no page for is told apart from a dynamic one', () => {
  const page = (p: string) => ({ page: p, segments: p.split('/').filter(Boolean) });
  const routing: Routing = {
    pages: ['/', '/blog/[slug]', '/docs/[[...path]]', '/shop/[...rest]', '/about'].map(page),
    redirects: [{ source: '/old', destination: '/', regex: '^/old(?:/)?$', keys: [] }],
    rewrites: { beforeFiles: [], afterFiles: [], fallback: [] },
  };
  for (const r of ['/', '/about', '/blog/hello', '/docs', '/docs/a/b', '/shop/x', '/old']) assert.ok(routeExists(routing, r), r);
  for (const r of ['/home', '/blog', '/blog/a/b', '/shop', '/about/me']) assert.ok(!routeExists(routing, r), r);
});

test('initialRouteWarning: with a proxy / middleware (it may rewrite / to /en) the 404 claim is not made', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-errdx-'));
  try {
    const routing: Routing = {
      pages: [{ page: '/[locale]', segments: ['[locale]'] }],
      redirects: [], rewrites: { beforeFiles: [], afterFiles: [], fallback: [] },
    };
    assert.match(initialRouteWarning(dir, routing, '/'), /^initial route \/ matches no page of the app .*opens on its 404 page/);
    assert.match(initialRouteWarning(dir, routing, '/en?x=1'), /^initial route \/en\?x=1 is not prerendered \(static\); the app needs serverUrl/);
    // vela-release-build: the warning says what an offline launch shows (the path without its query)
    assert.match(initialRouteWarning(dir, routing, '/en?x=1'), /Private responses are never saved for offline launch\. Without a saved public page the app shows "Could not load \/en"/);
    for (const file of ['proxy.ts', 'src/middleware.js']) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), 'export function proxy() {}\n');
      const w = initialRouteWarning(dir, routing, '/');
      assert.doesNotMatch(w, /404/, file);
      assert.match(w, new RegExp(`is not prerendered \\(static\\) and no page matches it \\(app/\\*\\*/page\\.\\*\\), unless ${file.replace('.', '\\.')} rewrites it; the app needs serverUrl`), file);
      fs.rmSync(path.join(dir, file));
    }
    fs.writeFileSync(path.join(dir, 'proxy.test.ts'), ''); // not a proxy file
    assert.match(initialRouteWarning(dir, routing, '/'), /404/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bundleRelative: manifest.json names bundle files with / on Windows too (the shells look assets up by that name)', () => {
  assert.equal(bundleRelative('C:\\a\\bundle', 'C:\\a\\bundle\\routes\\index.rsc', path.win32), 'routes/index.rsc');
  assert.equal(bundleRelative('/a/bundle', '/a/bundle/routes/(tabs)/feed.rsc', path.posix), 'routes/(tabs)/feed.rsc');
});

test('runtimeChunk: a runtime module\'s chunk name uses / on Windows too (the shells load islands/<name>.js by it)', async () => {
  const { runtimeChunk } = await import('../islands.ts');
  assert.equal(runtimeChunk('C:\\pkg\\src\\runtime\\web\\document.js', 'C:\\pkg\\src\\runtime', path.win32), 'next-native/web/document');
  assert.equal(runtimeChunk('/pkg/src/runtime/web/url.js', '/pkg/src/runtime', path.posix), 'next-native/web/url');
});

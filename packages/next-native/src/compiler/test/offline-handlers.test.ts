// A route can have both its own response and children. Exercise the release copy, not just discovery.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildBundle } from '../bundle.ts';

for (const platform of ['ios', 'android'] as const) {
  for (const order of [['/feed', '/feed/latest'], ['/feed/latest', '/feed']]) {
    test(`offline handlers (${platform}): ${order.join(' then ')}`, async (t) => {
      const projectDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nn-handlers-')));
      t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
      const write = (file: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
        fs.writeFileSync(path.join(projectDir, file), text);
      };
      fs.symlinkSync(fileURLToPath(new URL('../../../../../node_modules', import.meta.url)), path.join(projectDir, 'node_modules'));
      write('package.json', '{"name":"offline-handlers","private":true}');
      write('app/page.tsx', 'export default function Page(){return null}');
      write('.next/BUILD_ID', 'handlers');
      write('.next/server/app/page_client-reference-manifest.js', 'globalThis.__RSC_MANIFEST={"/page":{"clientModules":{}}};');
      write('.next/server/app-paths-manifest.json', '{"/page":"app/page.js"}');
      write('.next/app-path-routes-manifest.json', '{"/page":"/"}');
      write('.next/routes-manifest.json', '{"basePath":"","redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]}}');
      write('.next/server/app/index.rsc', '0:' + JSON.stringify({ links: order }) + '\n');
      write('.next/prerender-manifest.json', JSON.stringify({
        routes: { '/': { srcRoute: null, dataRoute: '/index.rsc' },
          ...Object.fromEntries(order.map((url) => [url, { routeType: 'route', dataRoute: null }])) },
        dynamicRoutes: {},
      }));
      for (const url of order) write('.next/server/app' + url + '.body', 'response ' + url);

      const outDir = path.join(projectDir, 'nn');
      await buildBundle({ projectDir, outDir, mode: 'release', bake: 'all', platform });
      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
      for (const url of order) {
        const file = manifest.staticHandlers?.[url];
        assert.ok(file?.startsWith('handlers/'), `missing body for ${url}`);
        assert.equal(fs.readFileSync(path.join(outDir, file), 'utf8'), 'response ' + url);
      }
      assert.equal(fs.existsSync(path.join(outDir, 'public/feed')), false);

      // A public descendant must neither hide the handler nor be overwritten by it.
      write('public/feed/icon.svg', '<svg/>');
      write('.next/server/app/index.rsc', '0:' + JSON.stringify({ links: [...order, '/feed/icon.svg'] }) + '\n');
      const mixed = await buildBundle({ projectDir, outDir, mode: 'release', bake: 'all', platform });
      assert.equal(fs.readFileSync(path.join(outDir, 'public/feed/icon.svg'), 'utf8'), '<svg/>');
      assert.equal(fs.readFileSync(path.join(outDir, mixed.manifest.staticHandlers!['/feed']), 'utf8'), 'response /feed');

      const online = await buildBundle({ projectDir, outDir, mode: 'release', bake: 'all', platform, serverUrl: 'https://example.invalid' });
      assert.equal(online.manifest.staticHandlers, undefined);
      assert.equal(fs.existsSync(path.join(outDir, 'handlers')), false);
    });
  }
}

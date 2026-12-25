// Cold drop-ins of open-source apps: the CLI stops a new user met following the
// README on create-t3-turbo and tailwind-nextjs-starter-blog. The whole documented path (install, init, build, the first
// screen) runs in over's shapes; these are its unit-sized checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import { nextErrorReporter, type NextError } from '../dev/next-errors.ts';
import { wrapNextConfig } from '../link.ts';
import { clientEnv } from '../../compiler/next-config.ts';
import { scriptEnv, scriptEnvFiles } from '../../compiler/script-env.ts';
import { nextEnv } from '../next.ts';

const write = (dir: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};

/** create-t3-turbo's apps/nextjs: every next command through `pnpm with-env`, the .env at the workspace root. */
function t3Shape(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dropin-t3-'));
  write(root, '.env', "POSTGRES_URL=\"postgres://localhost/x\"\nAUTH_SECRET='from-root'\n# comment\nAUTH_DISCORD_ID=''\n");
  write(root, 'apps/nextjs/package.json', JSON.stringify({
    name: '@acme/nextjs',
    scripts: { build: 'pnpm with-env next build', dev: 'pnpm with-env next dev', start: 'pnpm with-env next start', 'with-env': 'dotenv -e ../../.env --' },
  }));
  return root;
}

test('scriptEnvFiles: the env files dotenv-cli loads in the app\'s script, through other scripts', () => {
  const root = t3Shape();
  try {
    const app = path.join(root, 'apps/nextjs');
    const files = (script: 'dev' | 'build' | 'start') => scriptEnvFiles(app, script).map((f) => f.file);
    for (const script of ['dev', 'build', 'start'] as const) assert.deepEqual(files(script), [path.join(root, '.env')]);
    // other spellings: dotenv-cli by name, several -e, `npm run`, a missing file is skipped, flags after `--` are next's
    write(root, 'apps/nextjs/.env.local', 'A=1\n');
    write(root, 'apps/nextjs/package.json', JSON.stringify({ scripts: {
      dev: 'npm run env -- next dev -e x', env: 'dotenv-cli -e .env.local -e ../../.env -e ./missing.env --override --',
    } }));
    assert.deepEqual(scriptEnvFiles(app, 'dev'), [{ file: path.join(app, '.env.local'), override: true }, { file: path.join(root, '.env'), override: true }]);
    assert.deepEqual(files('build'), []); // no build script
    write(root, 'apps/nextjs/package.json', JSON.stringify({ scripts: { dev: 'next dev --turbopack', build: 'next build' } }));
    assert.deepEqual(files('dev'), []);
    // only the part that runs next: a later step's file is not next's
    write(root, 'apps/nextjs/.env.x', 'X=1\n');
    write(root, 'apps/nextjs/package.json', JSON.stringify({ scripts: { build: 'next build && dotenv -e .env.x -- node sitemap.js' } }));
    assert.deepEqual(files('build'), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** `dev` loads .env.dev, `build` .env.prod (dotenv-cli), `start` both; the page reads NEXT_PUBLIC_API_URL. */
function devProdShape(app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dropin-env-'))): string {
  write(app, 'package.json', JSON.stringify({ scripts: {
    dev: 'dotenv -e .env.dev -- next dev', build: 'dotenv -e .env.prod -- next build', start: 'dotenv -e .env.prod -e .env.dev -- next start',
  } }));
  write(app, '.env.dev', 'NEXT_PUBLIC_API_URL=http://localhost:4000\nHOST=localhost\nDATABASE_URL=postgres://${HOST}/app\n');
  write(app, '.env.prod', 'NEXT_PUBLIC_API_URL=https://api.example.com\nHOST=db.local\nDATABASE_URL=postgres://${HOST}/app\nMISSING=${NOPE:-fallback}\nPRICE=\\$5\nSELF=$SELF\n');
  return app;
}

test('scriptEnv: the files of the command\'s own script, as dotenv-cli 10 gives them ($VAR expanded, the shell wins)', async () => {
  const app = devProdShape();
  try {
    // dotenv-cli 10.0.0's own output for these files
    assert.deepEqual(scriptEnv(app, 'build', {}), {
      NEXT_PUBLIC_API_URL: 'https://api.example.com', HOST: 'db.local', DATABASE_URL: 'postgres://db.local/app', MISSING: 'fallback', PRICE: '$5', SELF: '$SELF',
    });
    assert.equal(scriptEnv(app, 'dev', {}).NEXT_PUBLIC_API_URL, 'http://localhost:4000');
    assert.equal(scriptEnv(app, 'dev', {}).DATABASE_URL, 'postgres://localhost/app');
    assert.equal(scriptEnv(app, 'start', {}).NEXT_PUBLIC_API_URL, 'https://api.example.com'); // the first file wins
    // a variable already set wins, and is what a reference expands to; -o: the files win, the last one first
    assert.deepEqual(scriptEnv(app, 'build', { HOST: 'shell', SELF: 'me' }), {
      NEXT_PUBLIC_API_URL: 'https://api.example.com', DATABASE_URL: 'postgres://shell/app', MISSING: 'fallback', PRICE: '$5',
    });
    write(app, 'a.env', 'A=1\n');
    write(app, 'b.env', 'A=2\n');
    write(app, 'package.json', JSON.stringify({ scripts: { build: 'dotenv -o -e a.env -e b.env -- next build', dev: 'dotenv -e a.env -e b.env -- next dev' } }));
    assert.deepEqual([scriptEnv(app, 'build', { A: '0' }).A, scriptEnv(app, 'dev', { A: '0' }).A, scriptEnv(app, 'dev', {}).A], ['2', undefined, '1']);
    fs.rmSync(path.join(app, 'package.json'));
    devProdShape(app);
    // next build / dev / start get their script's: the processes next-native starts and its own next.config load
    assert.equal(nextEnv(app, 'build').NEXT_PUBLIC_API_URL, 'https://api.example.com');
    assert.equal(nextEnv(app, 'dev').NEXT_PUBLIC_API_URL, 'http://localhost:4000');
    const client = (mode: 'release' | 'dev') => clientEnv(app, mode, { recorded: false }).then((e) => e['process.env.NEXT_PUBLIC_API_URL']);
    assert.equal(await client('release'), '"https://api.example.com"');
    assert.equal(await client('dev'), '"http://localhost:4000"');
    assert.equal(process.env.NEXT_PUBLIC_API_URL, undefined, 'the CLI\'s own environment is left alone');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test('wrapNextConfig: a config exported as a function (tailwind-nextjs-starter-blog) is wrapped whole', () => {
  // the starter blog's next.config.js, shortened: a require that opens a multi-line call, a function export
  const blog = `const { withContentlayer } = require('next-contentlayer2')

const withBundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true',
})

const securityHeaders = [{ key: 'X-Frame-Options', value: 'DENY' }]

/**
 * @type {import('next/dist/next-server/server/config').NextConfig}
 **/
module.exports = () => {
  const plugins = [withContentlayer, withBundleAnalyzer]
  return plugins.reduce((acc, next) => next(acc), {
    reactStrictMode: true,
    async headers() {
      return [{ source: '/(.*)', headers: securityHeaders }] // a '}' in a comment
    },
    webpack: (config) => {
      config.module.rules.push({ test: /\\.svg$/, use: ['@svgr/webpack'] })
      return config
    },
  })
}
`;
  const out = wrapNextConfig(blog, true)!;
  assert.ok(out, 'wrapped');
  assert.match(out, /^const \{ withContentlayer \} = require\('next-contentlayer2'\)\nconst \{ withNextNative \} = require\("@next-native\/core\/next"\);\n/);
  assert.match(out, /^module\.exports = withNextNative\(\(\) => \{\n {2}const plugins/m);
  assert.ok(out.trimEnd().endsWith('})\n});'), out.slice(-30));
  assert.doesNotThrow(() => new vm.Script(out), 'valid JavaScript');
  // ESM shapes
  assert.equal(wrapNextConfig('export default async (phase) => ({ reactStrictMode: true })\n', false),
    'import { withNextNative } from "@next-native/core/next";\nexport default withNextNative(async (phase) => ({ reactStrictMode: true }));\n');
  assert.equal(wrapNextConfig('export default function config(phase) {\n  return { a: "}" }\n}\n', false),
    'import { withNextNative } from "@next-native/core/next";\nexport default withNextNative(function config(phase) {\n  return { a: "}" }\n});\n');
  // a require inside the function's body (skeptic §2.3): the import goes before the export, at the top level, and the
  // file runs (new vm.Script alone accepts a const in the wrong place)
  const run = (code: string) => {
    const module = { exports: {} as unknown };
    const require = (id: string) => (id === '@next-native/core/next' ? { withNextNative: (c: unknown) => ({ wrapped: c }) } : { PHASE_DEVELOPMENT_SERVER: 'dev', id });
    new vm.Script(`(function (module, require) {\n${code}\n})`).runInThisContext()(module, require);
    const out = (module.exports as { wrapped: (phase: string) => unknown }).wrapped;
    return typeof out === 'function' ? out('dev') : out;
  };
  const inBody = `module.exports = (phase) => {
  const { PHASE_DEVELOPMENT_SERVER } = require('next/constants');
  return { reactStrictMode: phase !== PHASE_DEVELOPMENT_SERVER };
};
`;
  assert.deepEqual(run(wrapNextConfig(inBody, true)!), { reactStrictMode: false });
  assert.match(wrapNextConfig(inBody, true)!, /^const \{ withNextNative \} = require/);
  const both = `const path = require('path');\n${inBody}`;
  assert.match(wrapNextConfig(both, true)!, /^const path = require\('path'\);\nconst \{ withNextNative \}/);
  assert.deepEqual(run(wrapNextConfig(both, true)!), { reactStrictMode: false });
  // the object-literal shape with a require inside webpack(): broke before the function wrap too
  const literal = `const a = require('a');\nmodule.exports = {\n  webpack: (c) => {\n    const b = require('b');\n    return c;\n  },\n};\n`;
  assert.match(wrapNextConfig(literal, true)!, /^const a = require\('a'\);\nconst \{ withNextNative \}/);
  assert.equal(typeof (run(wrapNextConfig(literal, true)!) as { webpack: unknown }).webpack, 'function');
  // code after the function: not a shape it knows
  assert.equal(wrapNextConfig('module.exports = () => ({})\nfunction helper() {}\n', true), null);
});

test('next dev\'s experiments list is no error: "⨯ turbopackRustReactCompiler" (Next-js-Boilerplate) is not reported', () => {
  const errors: NextError[] = [];
  const r = nextErrorReporter((e) => errors.push(e));
  // entries with a value or a reason (app-info-log.js) do not end the list: `· cpus: 4` then `⨯ turbopackFileSystemCacheForDev`
  for (const l of ['- Experiments (use with caution):', '  · clientTraceMetadata', '  · cpus: 4', '  · x: "a" (set by y)',
    '  ⨯ turbopackFileSystemCacheForDev', '  ✓ turbopackGc (enabled by default)', '  ? \x1b[9mnotAKey\x1b[29m (invalid experimental key)',
    '  ⨯ turbopackRustReactCompiler', '',
    '○ Compiling /[locale] ...', '⨯ ./app/page.tsx:3:1', "Module not found: Can't resolve 'x'", '']) r.line(l);
  r.flush();
  assert.equal(errors.length, 1, JSON.stringify(errors));
  assert.match(errors[0].where ?? '', /app\/page\.tsx/);
});

test('racketshop-trial: dev islands get next.config images\' remotePatterns (Next\'s dev client checks a src against them), release does not', async () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-dropin-img-'));
  try {
    write(app, 'package.json', JSON.stringify({ name: 'img' }));
    fs.symlinkSync(path.resolve(import.meta.dirname, '../../../../../node_modules'), path.join(app, 'node_modules')); // next's own config loader
    write(app, 'next.config.mjs', 'export default { images: { remotePatterns: [{ protocol: "https", hostname: "cdn.shopify.com", pathname: "/s/files/**" }] } };\n');
    const opts = async (mode: 'release' | 'dev') => JSON.parse((await clientEnv(app, mode, { recorded: false }))['process.env.__NEXT_IMAGE_OPTS']);
    const dev = await opts('dev');
    assert.equal(dev.remotePatterns?.[0]?.hostname, 'cdn.shopify.com');
    assert.ok('localPatterns' in dev && 'domains' in dev);
    assert.equal((await opts('release')).remotePatterns, undefined, 'as Next: the check runs in development only');
  } finally {
    fs.rmSync(app, { recursive: true, force: true });
  }
});

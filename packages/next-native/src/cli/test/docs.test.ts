// The developer docs name CLI commands, flags, next-native.config.json fields, MCP tools and README sections: each one
// must still exist in the code, so a renamed or removed flag fails here rather than in a reader's terminal
//. Read as text: the README (root and package), docs/LIMITS.md, docs/HOW-IT-MAPS.md, the agent skill, the guides
// (docs/guides) and @next-native/push's README (docs-sync-3).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseDevArgs } from '../dev/session.ts';
import { readConfigFile } from '../project.ts';
import { readConfig } from '../../compiler/config.ts';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultBake } from '../../compiler/bundle.ts';
import { KNOWN_PROPS } from '../../compiler/styles/known-props.ts';
import { PRUNABLE_WEB_APIS } from '../../compiler/web-apis.ts';

const pkg = fileURLToPath(new URL('../../../', import.meta.url));
const repo = path.join(pkg, '../..');
// Tests of the working repository's planning docs, reports and private apps skip where those are absent (the public
// export: scripts/public-export).
const WORKING_REPO = !fs.existsSync(path.join(repo, 'docs/SPEC.md')) && 'the working repository\'s docs/SPEC.md and docs/reports are not here';
const read = (f: string) => fs.readFileSync(f, 'utf8');
const skill = path.join(pkg, 'skill/next-native');
const pages = path.join(repo, 'docs/pages');
const DOCS = [
  ...fs.readdirSync(pages).filter(f => f.endsWith('.md')).map(f => path.join(pages, f)),
  path.join(pkg, 'README.md'),
  path.join(skill, 'SKILL.md'),
  ...fs.readdirSync(path.join(skill, 'references')).map((f) => path.join(skill, 'references', f)),
  ...[path.join(repo, 'README.md'), path.join(repo, 'docs/LIMITS.md'), path.join(repo, 'docs/HOW-IT-MAPS.md'), path.join(repo, 'packages/push/README.md')].filter((f) => fs.existsSync(f)),
  ...(fs.existsSync(path.join(repo, 'docs/guides')) ? fs.readdirSync(path.join(repo, 'docs/guides')).filter((f) => f.endsWith('.md')).map((f) => path.join(repo, 'docs/guides', f)) : []),
];

test('the READMEs and skill link the twelve landing features to the same references', () => {
  const features = ['Navigation', 'Updates', 'Presentation', 'Styling', 'Animations', 'Streaming',
    'Server Actions', 'Layouts', 'Native overrides', 'Web APIs', 'Push notifications', 'Web islands'];
  const overlay = path.join(repo, 'scripts/public-export/overlay/framework/README.md');
  const index = (file: string) => {
    const section = read(file).split(/^## How it works$/m)[1]?.split(/^## /m)[0] ?? '';
    const out = new Map<string, string>();
    for (const [, title, url] of section.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
      if (!features.includes(title)) continue;
      const [target, anchor] = url.split('#');
      // The public export places its overlay README at the repository root.
      const dest = path.resolve(file === overlay ? repo : path.dirname(file), target);
      assert.equal(path.dirname(dest), path.join(skill, 'references'), `${file}: ${url}`);
      const doc = read(dest);
      if (anchor) assert.ok(doc.split('\n').some((line) => line.startsWith('## ') &&
        line.slice(3).toLowerCase().replaceAll(' ', '-') === anchor), `${file}: ${url}`);
      out.set(title, dest + (anchor ? '#' + anchor : ''));
    }
    assert.deepEqual([...out.keys()].sort(), [...features].sort(), file);
    return out;
  };
  const expected = index(path.join(skill, 'SKILL.md'));
  for (const file of [path.join(repo, 'README.md'), path.join(pkg, 'README.md'), overlay]) {
    if (file !== overlay || fs.existsSync(file)) assert.deepEqual(index(file), expected, file);
  }
});

for (const [app, workspace] of [['Shop', 'shop'], ['Halo', 'demo-app']]) {
  if (WORKING_REPO && workspace === 'demo-app') {
    test('the public deployment guide omits the private app', () => {
      assert.equal(fs.existsSync(path.join(repo, 'examples', workspace)), false);
      assert.doesNotMatch(read(path.join(repo, 'docs/guides/hosting.md')), /^\s*\|\s*Halo\s*\|/m);
    });
    continue;
  }
  test(`Railway starts ${app} from the standalone deployment root`, () => {
    const section = read(path.join(repo, 'docs/guides/hosting.md')).split(/^## Railway$/m)[1]?.split(/^## /m)[0] ?? '';
    const row = section.split('\n').find(line => line.trimStart().startsWith(`| ${app} |`)) ?? '';
    const dir = `examples/${workspace}`;
    assert.deepEqual([...row.matchAll(/`([^`]+)`/g)].map(match => match[1]), [
      `${dir}/public`, `${dir}/.next/static`, `node ${dir}/server.js`,
    ]);
    assert.match(section, /`\.next\/standalone`[^.\n]*deployment root/i);
    assert.match(section, /from the deployment root/i);
  });
}

test('Google Play explains how to supply bundletool before the AAB command', () => {
  const play = read(path.join(pages, 'stores.md')).split('## Google Play')[1];
  const build = play.indexOf('npx next-native build android --release --aab');
  assert.ok(build > 0);
  const setup = play.slice(0, build);
  assert.match(setup, /bundletool-all.*\.jar/);
  assert.match(setup, /NN_BUNDLETOOL_CP/);
});

test('the agent setup page names the package the agent installs', () => {
  assert.match(read(path.join(pages, 'agents.md')), /`@next-native\/core`/);
});

test('the existing-app guide links to headings that survive the public export', () => {
  const guide = path.join(repo, 'docs/guides/existing-app.md');
  const overlay = path.join(repo, 'scripts/public-export/overlay/framework/README.md');
  for (const [, url, file, anchor] of read(guide).matchAll(/\]\((([./\w-]+\.md)#([\w-]+))\)/g)) {
    const target = path.resolve(path.dirname(guide), file);
    const exported = target === path.join(repo, 'README.md') && fs.existsSync(overlay) ? overlay : target;
    const headings = [...read(exported).matchAll(/^#{1,6} (.+)$/gm)];
    assert.ok(headings.some(([, title]) => title.toLowerCase().replace(/[^\w -]/g, '').replaceAll(' ', '-') === anchor),
      `${url} missing in ${path.relative(repo, exported)}`);
  }
});

for (const file of [path.join(repo, 'docs/REFERENCE.md'), path.join(skill, 'references/debugging.md')]) {
  test(`the layout warning docs in ${path.basename(file)} cover re-exported providers`, () => {
    const item = read(file).split(/^\* /m).find((s) => s.includes('<Providers>') && s.includes('{children}')) ?? '';
    assert.match(item, /`check` (?:can|may) [^.!]*layout/i);
    assert.match(item, /re-export|barrel/i);
  });
}

test('the styling reference lists the CSS lookup and each Tailwind utility with its actual value', () => {
  const doc = read(path.join(skill, 'references/styling.md'));
  const css = read(path.join(pkg, 'tailwind.css'));
  for (const name of KNOWN_PROPS) {
    if (!name.startsWith('-nn-')) assert.ok(doc.includes('`' + name + '`'), name);
  }
  for (const [, name] of css.matchAll(/@custom-variant ([\w-]+)/g)) assert.ok(doc.includes('`' + name + ':`'), name);
  const rows = doc.split('\n').filter((s) => s.startsWith('| `--native-'));
  const utilities = [...css.matchAll(/@utility ([\w-]+)\s*\{\s*(--native-[\w-]+):\s*([^;]+);/g)];
  assert.ok(utilities.length > 0);
  assert.equal(utilities.length, css.match(/@utility /g)?.length);
  for (const [, name, prop, value] of utilities) {
    const row = rows.find((s) => s.startsWith('| `' + prop + '`'));
    assert.ok(row?.includes('`' + name + '` → `' + value + '`'), `${name}: ${prop} = ${value}`);
  }
});

for (const file of [path.join(repo, 'docs/guides/client-only.md'), path.join(skill, 'references/client-only.md')]) {
  const guide = path.relative(repo, file);
  test(`${guide} requires signed release updates on both kinds of host`, () => {
    const doc = read(file);
    const row = doc.split('\n').find((line) => line.startsWith('| Updates |'));
    assert.ok(row);
    const [, , offline, exported, server] = row.split('|');
    assert.doesNotMatch(offline, /OTA|over the air/i);
    for (const mode of [exported, server]) assert.match(mode, /\bsigned\b/i);
    assert.match(doc, /release apps reject unsigned manifests/i);
    for (const step of ['ota keygen', 'updates.publicKeys', 'NN_OTA_SIGNING_KEY', 'ota verify']) {
      assert.ok(doc.includes(step), `missing release step: ${step}`);
    }
  });

  test(`${guide} gives the compiler's bake defaults on both platforms`, () => {
    const doc = read(file);
    const withServer = /with a `serverUrl` the default is\s+`"(\w+)"`/i.exec(doc)?.[1];
    const withoutServer = /no `serverUrl`[^|]*?`bake` defaults to `"(\w+)"`/i.exec(doc)?.[1];
    for (const platform of ['ios', 'android'] as const) {
      assert.equal(withServer, defaultBake('https://recipes.example.com', platform), platform);
      assert.equal(withoutServer, defaultBake(undefined, platform), platform);
    }
  });
}

test('the CLI reference calls for a restart after island config edits', () => {
  const guide = read(path.join(skill, 'references/cli-and-config.md'));
  const step = guide.split(/\.\s+/).find((s) => s.includes('`dom`') && s.includes('`aliases`') && /islands/.test(s));
  assert.match(step ?? '', /restart|rerun/i);
});

test('the offline reference distinguishes root and nested icon routes', () => {
  const guide = read(path.join(skill, 'references/client-only.md'));
  const handlers = guide.split(/^\* |\n\n/m).find((s) => s.includes('GET Route Handler')) ?? '';
  assert.match(handlers, /(?:skip|exclude)[^.]*root[^.]*`\/icon\.svg`/i);
  assert.match(handlers, /(?:include|copy|bundle)[^.]*`\/feed\/icon\.svg`/i);
});

test('the updates example calls the named Next config wrapper in Node ESM', () => {
  const doc = read(path.join(skill, 'references/updates.md'));
  const example = doc.match(/```js\n([\s\S]*?)```/u)?.[1];
  assert.ok(example, 'missing next.config.mjs example');
  assert.match(example, /export default withNextNative\(/);
  // Node's default import of the CommonJS entry is the whole exports object.
  execFileSync(process.execPath, ['--input-type=module'], { cwd: pkg, input: example });
  assert.match(example, /import\s*\{\s*withNextNative\s*\}\s*from ['"]@next-native\/core\/next['"]/);
  assert.doesNotMatch(doc, /named or default export/i);
});

test('the styling reference distinguishes Android rail and markup modes', () => {
  const row = read(path.join(skill, 'references/styling.md')).split('\n').find((l) => l.startsWith('| `--native-tabbar`'));
  assert.ok(row);
  const usage = row.split('|')[3];
  assert.match(usage, /Android[^.]*`system`[^.]*rail/);
  assert.match(usage, /`sidebar`[^.]*markup/);
});

test('the push reference identifies web island no-ops and empty notification history', () => {
  const doc = read(path.join(skill, 'references/push.md'));
  const island = doc.split(/\n\n/).find((p) => p.includes('"use web"')) ?? '';
  const web = read(path.join(repo, 'packages/push/src/client.web.js'));
  const stubs = [...web.matchAll(/^  (\w+): (?:none,|async \(\) => \{\},)/gm)];
  assert.ok(stubs.length > 0);
  for (const [, name] of stubs) assert.ok(island.includes('`' + name + '`'), name);
  assert.match(island, /no-ops|do nothing/);
  assert.match(island, /getLastNotification\(\).*received: null, clicked: null/s);
  assert.match(island, /native client component/);
});

test('the Web API keep list and update functions are discoverable by name', () => {
  const web = read(path.join(skill, 'references/web-apis.md'));
  for (const { api } of PRUNABLE_WEB_APIS) assert.ok(web.includes('| `' + api + '` |'), api);
  const updates = read(path.join(skill, 'references/updates.md'));
  const types = read(path.join(pkg, 'src/updates/types.ts')).replace(/\/\*[\s\S]*?\*\//g, '');
  const states = /export type UpdateState\s*=([^;]+);/.exec(types);
  assert.ok(states);
  for (const [, state] of states[1].matchAll(/'([^']+)'/g)) assert.ok(updates.includes('| `' + state + '` |'), state);
  for (const [, field] of types.matchAll(/^  (\w+)\??(?:\(\))?:/gm)) assert.ok(updates.includes('`' + field), field);

  for (const file of ['index.ts', 'index.native.ts']) {
    const names = [...read(path.join(pkg, 'src/updates', file)).matchAll(/^export function (\w+)/gm)];
    assert.ok(names.length > 0);
    for (const [, name] of names) assert.ok(updates.includes('`' + name + '('), name);
  }
});

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'test' ? [] : tsFiles(p);
    return e.name.endsWith('.ts') ? [p] : [];
  });
}
const cliSource = tsFiles(path.join(pkg, 'src/cli')).map(read).join('\n');
const main = read(path.join(pkg, 'src/cli/main.ts'));
// `next-native push …` runs @next-native/push's own CLI (commands/push.ts): its flags are read there
const pushSource = ['cli.js', 'setup.js'].map((f) => read(path.join(repo, 'packages/push/src', f))).join('\n');

/** Fenced blocks of a language (sh, json, jsonc) with the file they are in. */
function blocks(lang: RegExp): { file: string; text: string }[] {
  return DOCS.flatMap((file) => [...read(file).matchAll(/```(\w*)\n([\s\S]*?)```/g)]
    .filter((m) => lang.test(m[1])).map((m) => ({ file: path.relative(repo, file), text: m[2] })));
}

/** `next-native <command> …` invocations: shell blocks' lines and inline code spans. */
function invocations(): { file: string; line: string }[] {
  const out: { file: string; line: string }[] = [];
  for (const b of blocks(/^(sh|bash)?$/)) {
    for (const line of b.text.split('\n')) if (/next-native(\.mjs)? [a-z]/.test(line)) out.push({ file: b.file, line: line.replace(/#.*/, '') });
  }
  for (const file of DOCS) {
    for (const m of read(file).matchAll(/`((?:npx |pnpm exec )?next-native [a-z][^`]*)`/g)) out.push({ file: path.relative(repo, file), line: m[1] });
  }
  return out;
}

test('signing guide distinguishes omitted publicKeys from an empty list', () => {
  const guide = read(path.join(repo, 'docs/guides/ota-signing.md'));
  assert.match(guide, /`updates\.publicKeys` is omitted/);
  assert.match(guide, /`"publicKeys": \[\]`.*skip.*automatic key/);
  assert.doesNotMatch(guide, /first release build without a key/);
});

test('installation and starter commands avoid the unrelated unscoped npm package', () => {
  const overlay = path.join(repo, 'scripts/public-export/overlay/framework/README.md');
  for (const file of [...DOCS, ...(fs.existsSync(overlay) ? [overlay] : []), ...tsFiles(path.join(pkg, 'src/cli'))]) {
    assert.doesNotMatch(read(file), /\b(?:npm (?:install|i) next-native(?=[@\s`'"]|$)|npx next-native create\b)/m, path.relative(repo, file));
  }
});

test('every command the docs run is a CLI command', () => {
  const known = new Set([...main.matchAll(/^\s+(\w+): async \(\)/gm)].map((m) => m[1]));
  for (const m of main.matchAll(/\['(inspect)'[^\]]*\]/g)) for (const n of m[0].matchAll(/'(\w+)'/g)) known.add(n[1]);
  assert.ok(known.has('dev') && known.has('logs') && known.has('init'), `main.ts's command table moved: ${[...known]}`);
  const missing = invocations().flatMap(({ file, line }) => [...line.matchAll(/next-native(?:\.mjs)? ([a-z]+)/g)]
    .map((m) => m[1]).filter((c) => !known.has(c) && !['and', 'or', 'is', 'app'].includes(c)).map((c) => `${file}: ${c} (${line.trim()})`));
  assert.deepEqual(missing, [], 'commands the docs name that the CLI does not have');
});

test('every flag the docs pass to next-native exists in the CLI', () => {
  const missing: string[] = [];
  for (const { file, line } of invocations()) {
    const cmd = line.slice(line.search(/next-native(\.mjs)? [a-z]/));
    for (const m of cmd.matchAll(/(?<![\w-])--([a-z][a-z0-9-]*)/g)) {
      const flag = m[1];
      const used = cliSource.includes(`--${flag}`) || (/next-native push /.test(cmd) && pushSource.includes(`'--${flag}'`)) || new RegExp(`['"]${flag}['"]\\s*:|\\b${flag.replace(/-/g, '\\-')}\\s*:\\s*\\{`).test(cliSource);
      if (!used) missing.push(`${file}: --${flag} (${line.trim()})`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'flags the docs name that no CLI source reads');
});

test('every next-native.config.json field the docs name is read by the code', () => {
  const source = ['src/cli/project.ts', 'src/cli/splash.ts', 'src/cli/permissions.ts', 'src/compiler/config.ts',
    'src/compiler/native-packages.ts', 'src/cli/native-packages.ts', 'src/cli/sign-in.ts', 'src/links/index.ts'].map((f) => read(path.join(pkg, f))).join('\n');
  // Example values inside a field (Info.plist keys, entitlements), not fields.
  const data = new Set(['AcmeGreeting', 'aps-environment', 'name', 'next-native', 'url', 'sha256', 'file']);
  const isData = (k: string) => data.has(k) || k.startsWith('NSPrivacy'); // Apple's PrivacyInfo.xcprivacy keys inside "ios.privacy"
  const missing: string[] = [];
  for (const b of blocks(/^jsonc?$/)) {
    if (/"(scripts|tasks|compilerOptions|overrides)"\s*:/.test(b.text)) continue; // package.json scripts / pnpm overrides, turbo.json
    if (/"main"\s*:/.test(b.text) && /"compatibility_date"\s*:/.test(b.text)) continue; // wrangler.jsonc
    for (const m of b.text.matchAll(/"([A-Za-z][\w-]*)"\s*:/g)) {
      if (isData(m[1])) continue;
      if (!new RegExp(`\\b${m[1]}\\b`).test(source)) missing.push(`${b.file}: "${m[1]}"`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'config fields the docs name that no config type or reader has');
});

test('the MCP tools the docs list are the server\'s', () => {
  const tools = new Set([...read(path.join(pkg, 'src/cli/commands/mcp.ts')).matchAll(/^\s+name: '(\w+)',/gm)].map((m) => m[1]));
  assert.ok(tools.has('dev_status'), 'mcp.ts tool list moved');
  const missing: string[] = [];
  for (const file of DOCS) {
    const text = read(file);
    // A list of tools: a line with dev_status and the backticked or bare names around it.
    for (const m of text.matchAll(/dev_status[\s\S]{0,400}?logs/g)) {
      for (const n of m[0].matchAll(/`?([a-z]+_?[a-z]*)`?/g)) {
        const name = n[1];
        if (/_/.test(name) && !tools.has(name)) missing.push(`${path.relative(repo, file)}: ${name}`);
      }
      for (const t of tools) if (!m[0].includes(t)) missing.push(`${path.relative(repo, file)}: lists the tools without ${t}`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'MCP tool lists out of date');
});

test('"README: <section>" references in the docs, the skill and check\'s messages name a README section', () => {
  // the README's sections and its reference's (docs/REFERENCE.md, linked from the README's Reference list)
  const headings = [path.join(pkg, 'README.md'), path.join(repo, 'docs/REFERENCE.md')].filter((f) => fs.existsSync(f))
    .flatMap((f) => [...read(f).matchAll(/^## (.+)$/gm)].map((m) => m[1].replace(/`/g, '').toLowerCase()));
  const files = [...DOCS, path.join(repo, 'docs/COMPAT.md'), path.join(pkg, 'src/compiler/compat.ts'), path.join(pkg, 'src/cli/main.ts'),
    ...tsFiles(path.join(pkg, 'src/cli/commands'))].filter((f) => fs.existsSync(f));
  const missing: string[] = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/(?:README|REFERENCE(?:\.md)?)[:,]? "?([A-Z][A-Za-z ()/-]+?)(?=["`).;,]|$)/gm)) {
      const name = m[1].replace(/\s*\($/, '').trim().toLowerCase();
      if (!headings.some((h) => h.startsWith(name) || name.startsWith(h))) missing.push(`${path.relative(repo, file)}: README "${m[1]}"`);
    }
  }
  assert.deepEqual([...new Set(missing)], [], 'README sections the docs point at that do not exist');
});

// Limits the code states in its own comments and constants: docs/LIMITS.md (the full list the READMEs point to) has a
// row for each while the code still says so, and drops it when the code changes.
test('docs/LIMITS.md keeps the limits the runtime and dev code state', (t) => {
  const limitsFile = path.join(repo, 'docs/LIMITS.md');
  if (!fs.existsSync(limitsFile)) return t.skip('no docs/LIMITS.md (package outside the repo)');
  const lines = read(limitsFile).split('\n');
  const has = (...words: RegExp[]) => lines.some((l) => words.every((w) => w.test(l)));
  const swift = read(path.join(pkg, 'ios/Runtime/DOM/Table/NNTable.swift'));
  const kotlin = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/dom/NNTable.kt'));
  const companion = read(path.join(pkg, 'src/cli/dev/companion.ts'));

  const sample = swift.match(/static let sample = (\d+)/)?.[1];
  assert.ok(sample, 'NNTable.swift no longer has `static let sample`: update this test and LIMITS');
  assert.equal(kotlin.match(/const val SAMPLE = (\d+)/)?.[1], sample, 'Swift and Kotlin sample different virtual rows');
  assert.ok(has(/virtual list/, new RegExp(`first ${sample} rows`)), `LIMITS: virtual table columns from the first ${sample} rows`);

  const virtualRowSpan = /Not done:[^]*?rows spanning rows of a virtual\s*(?:\/\/\s*)?row group/.test(swift);
  assert.equal(has(/`rowspan`/, /virtual row group/), virtualRowSpan, 'LIMITS row for rowspan in a virtual row group vs NNTable.swift "Not done"');

  const noWebRefresh = /web islands page \(SPEC §12\) has no Fast Refresh/.test(companion);
  assert.equal(has(/web islands have no Fast Refresh/), noWebRefresh, 'LIMITS row for web islands in dev vs companion.ts');
});

// The style epoch wrapper also forwards to native.commit. runtime-stylesheets.test.ts checks the bridge order.
test('the styling guide matches the order of queued rules and class commits', () => {
  const guide = read(path.join(skill, 'references/styling.md'));
  const host = read(path.join(pkg, 'src/runtime/host-config.js'));
  if (/flushSheets.*\s+(?:native\.)?commit\(/.test(host)) {
    assert.match(guide, /insertion effects[^.]*rules\s+before the corresponding native class commit/i);
    assert.doesNotMatch(guide, /class before its rules/i);
  } else {
    assert.doesNotMatch(guide, /rules[^.]*before React commits/i);
    assert.match(guide, /useInsertionEffect[^.]*class before its rules/i);
  }
});

test('the location guide matches Android provider selection and first-fix scheduling', () => {
  const guide = read(path.join(skill, 'references/web-apis.md'));
  const geo = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/js/NNGeolocation.kt'));
  if (!geo.includes('postDelayed(')) assert.doesNotMatch(guide, /temporary GPS|second request[^.]*first fix/i);
  const api = geo.match(/SDK_INT >= (\d+) && lm\.hasProvider\(LocationManager\.FUSED_PROVIDER\)/)?.[1];
  assert.ok(api, 'check the fused provider API level in NNGeolocation.kt');
  assert.match(guide, new RegExp(`API ${api}[^.]*fused provider`));
});

test('the debugging guide only describes text backing features present on iOS', () => {
  const guide = read(path.join(skill, 'references/debugging.md'));
  const view = read(path.join(pkg, 'ios/Runtime/DOM/NNBoxView.swift'));
  if (!view.includes('updateTextVisibility')) assert.doesNotMatch(guide, /release distant backing/i);
  if (!view.includes('NNTextPrefetch')) assert.doesNotMatch(guide, /prepare nearby text/i);
  if (!view.includes('NNTextBandLayer')) assert.doesNotMatch(guide, /paragraphs in tiles/i);
});

// The dev button's gestures are NNDevMenu's (both twins): dev-fab-keep-style-1 removed its long press and styles 2-5, and
// the skill still said "hold the button: its five styles" (its skeptic). A doc may describe holding the button only
// while a twin's NNDevMenu handles a long press.
test('the docs describe no dev-button long press or styles the dev menu does not have', () => {
  const swift = read(path.join(pkg, 'ios/Runtime/Dev/NNDevMenu.swift'));
  const kotlin = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/dev/NNDevMenu.kt'));
  if (/UILongPressGestureRecognizer/.test(swift) || /onLongClick|LongClickListener|onLongPress/.test(kotlin)) return;
  const stale: string[] = [];
  for (const file of DOCS) {
    read(file).split('\n').forEach((line, i) => {
      if (/\bhold the (dev )?button\b|\b(long[- ]press|hold)(ing)? (on )?the (floating )?dev button|dev button'?s? (\w+ )?styles|\bfive styles\b|Dev tools style/i.test(line)) stale.push(`${path.relative(repo, file)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(stale, [], 'NNDevMenu (iOS and Android) has no long press and one style: drop these');
});

// The Android README's "Not here yet" list names the input types NNControl.kt maps to no control (docs-sync cut `color`
// as "supported" by mistake), and none of the ones it does map: the code decides.
test('the Android README\'s "Not here yet" input types are the ones NNControl.kt has no control for', () => {
  const kotlin = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/forms/NNControl.kt'));
  const kind = kotlin.match(/fun kind\(el: NNElement\)[^]*?"input" -> when \(inputType\(el\)\) \{([^]*?)\n\s*else -> TEXT/)?.[1];
  assert.ok(kind, 'NNControl.kt kind() moved: update this test');
  const types = (cases: string) => [...cases.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
  const unmapped = kind.split('\n').filter((l) => /->\s*0\s*$/.test(l)).flatMap(types).filter((t) => t !== 'hidden' && t !== 'image');
  const mapped = kind.split('\n').filter((l) => !/->\s*0\s*$/.test(l)).flatMap(types);
  const readme = read(path.join(pkg, 'android/README.md'));
  const notHere = readme.match(/^Not here yet:[^]*?\n\n/m)?.[0];
  assert.ok(notHere, 'android/README.md lost its "Not here yet" paragraph');
  for (const t of unmapped) assert.ok(new RegExp(`<input type=${t}>`).test(notHere), `android/README.md "Not here yet" must name <input type=${t}> (NNControl.kt maps it to no control)`);
  for (const t of mapped) assert.ok(!new RegExp(`type=${t}\\b`).test(notHere), `android/README.md "Not here yet" names type=${t}, which NNControl.kt has a control for`);
  const limits = read(path.join(repo, 'docs/LIMITS.md'));
  for (const t of unmapped) assert.ok(new RegExp(`\\| \`<input type="${t}">\` on Android`).test(limits), `LIMITS: a row for <input type="${t}"> on Android`);
});

// Code samples import names from next-native's subpaths and @next-native/push: each name must be exported by every file
// the subpath resolves to (types, native and web entries), so a renamed function fails here (docs-sync-3).
test('names the docs import from @next-native/core/* and @next-native/push/* are exported', () => {
  const pkgs: Record<string, string> = { '@next-native/core': pkg, 'next-native': pkg, '@next-native/push': path.join(repo, 'packages/push') };
  const exported = (file: string, name: string, depth = 0): boolean => {
    const text = read(file);
    if (new RegExp(`export\\s+(declare\\s+)?(default\\s+)?(async\\s+)?(function\\*?|const|let|var|class|type|interface|enum)\\s+${name}\\b`).test(text)) return true;
    if (new RegExp(`export\\s*(type\\s*)?\\{[^}]*\\b${name}\\b[^}]*\\}|export \\* as ${name}\\b`).test(text)) return true;
    if (new RegExp(`(module\\.)?exports\\.${name}\\s*=|module\\.exports\\s*=\\s*\\{[^}]*\\b${name}\\b`).test(text)) return true;
    return depth < 2 && [...text.matchAll(/export \* from ['"](\.[^'"]+)['"]/g)].some((m) => {
      const base = path.resolve(path.dirname(file), m[1]);
      const f = [base, ...['.ts', '.js', '.d.ts', '/index.ts', '/index.js'].map((e) => base.replace(/\.js$/, '') + e)].find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
      return !!f && exported(f, name, depth + 1);
    });
  };
  const missing: string[] = [];
  let seen = 0;
  let core = 0; // docs-sync-11: since import-name-core the docs import @next-native/core/…, which the pattern below did not match
  for (const file of DOCS) {
    for (const m of read(file).matchAll(/import\s*(type\s*)?\{([^}]+)\}\s*from\s*['"](next-native|@next-native\/(?:core|push))(\/[\w/-]+)['"]/g)) {
      const [, typeOnly, names, spec, sub] = m;
      const root = pkgs[spec];
      const entry = JSON.parse(read(path.join(root, 'package.json'))).exports?.[`.${sub}`];
      if (!entry) { missing.push(`${path.relative(repo, file)}: ${spec}${sub} is no export of the package`); continue; }
      const all = [...new Set(typeof entry === 'string' ? [entry] : Object.values(entry) as string[])].filter((f) => /\.(ts|js|cjs|mjs)$/.test(f));
      for (const raw of names.split(',')) {
        const name = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0];
        if (!/^\w+$/.test(name)) continue;
        seen++;
        if (spec === '@next-native/core') core++;
        // A type is in the types entry only (a .d.ts beside JS); a value in every entry.
        const types = typeof entry === 'string' ? all : [entry.types].filter(Boolean);
        const files = typeOnly || /^type\s/.test(raw.trim()) ? types : all;
        for (const f of files) if (!exported(path.join(root, f), name)) missing.push(`${path.relative(repo, file)}: ${name} from ${spec}${sub} (${f})`);
      }
    }
  }
  assert.ok(seen > 10 && core > 10, `the docs' imports moved (${seen} names found, ${core} from @next-native/core)`);
  assert.deepEqual([...new Set(missing)], [], 'names the docs import that the package does not export');
});

// docs-sync-4: an "open bug" a doc states cites the skeptic report that found it; once that skeptic's fix round has
// merged (reports/<name>-fix.md, -fix-2.md for a second skeptic) the sentence is stale: say what is left and cite the fix.
export function staleOpenBugs(file: string, text: string, reports: string): string[] {
  const units: string[] = [];
  let cur: string[] = [];
  const flush = () => { if (cur.length) units.push(cur.join(' ')); cur = []; };
  for (const line of text.split('\n')) {
    if (line.startsWith('|')) { flush(); units.push(line); }
    else if (!line.trim() || /^\s*[*-] /.test(line) || line.startsWith('#')) { flush(); if (line.trim()) cur.push(line); }
    else cur.push(line);
  }
  flush();
  return units.flatMap((u) => {
    if (!/\bopen bug\b|\bOpen \((?:iOS|Android)\)/i.test(u)) return [];
    return [...u.matchAll(/(?:reports\/)?([\w-]+?)-skeptic(?:-(\d+))?(?:\.md|\/| §)/g)].flatMap((m) => {
      const fix = `${m[1]}-fix${m[2] && m[2] !== '1' ? `-${m[2]}` : ''}.md`;
      return fs.existsSync(path.join(reports, fix)) ? [`${file}: open bug cites ${m[1]}-skeptic${m[2] ? `-${m[2]}` : ''} but reports/${fix} merged: "${u.slice(0, 120)}…"`] : [];
    });
  });
}

test('no doc states an open bug whose skeptic\'s fix round has merged', () => {
  const reports = path.join(repo, 'docs/reports');
  const files = [...DOCS, path.join(repo, 'docs/COMPAT.md')].filter((f) => fs.existsSync(f));
  assert.deepEqual(files.flatMap((f) => staleOpenBugs(path.relative(repo, f), read(f), reports)), []);
});

// docs-sync-4 fix: an `h-full` web island's in-flow content taller than its parent grows it only under a flexed or %
// parent; both runtimes keep it at a px parent's height (NNWebIslandView.adjust / NNWebIsland.adjust skip the min-height
// when the parent has a px height) and the island's web view does not scroll, so the rest is cut. docs-sync-4 wrote
// "fills its parent's definite height and in-flow content taller than that still grows it" (a px height is definite).
test('the docs say which parents a web island\'s in-flow content grows past, as the runtimes decide', () => {
  const swift = read(path.join(pkg, 'ios/Runtime/WebIslands/NNWebIslandView.swift'));
  const kotlin = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/web/NNWebIsland.kt'));
  const pxCuts = /parent\.style\?\[\.height\]\.number == nil/.test(swift);
  assert.equal(/layoutParent\(element\)\?\.style\?\.get\(NNProp\.height\)\?\.number == null/.test(kotlin), pxCuts, 'Swift and Kotlin differ on a px parent around an h-full web island');
  const files = [path.join(skill, 'references/writing-code.md'), path.join(repo, 'docs/LIMITS.md')].filter((f) => fs.existsSync(f));
  const wrong: string[] = [];
  for (const f of files) {
    const text = read(f).replace(/\s+/g, ' ');
    for (const m of text.matchAll(/in-flow content taller than ([^,;.|]*)/g))
      if (pxCuts && !/flexed/.test(m[1])) wrong.push(`${path.relative(repo, f)}: "in-flow content taller than ${m[1]}" (a px parent cuts it: say a flexed or % parent)`);
    if (/in-flow content taller/.test(text) && pxCuts && !/px parent[^.|]*\bcut/.test(text))
      wrong.push(`${path.relative(repo, f)}: no sentence says a px parent cuts an h-full web island's taller in-flow content`);
  }
  assert.deepEqual(wrong, []);
});

// expo-port-skill fix: both runtimes draw a sheet's grabber themselves (iOS prefersGrabberVisible, Android NNSheetLayer's
// drag handle), so a Drawer example that draws its own handle bar shows two handles natively unless the bar is
// native:hidden (porting-from-expo.md's bottom sheet had `mx-auto mt-2 h-1 w-12 …` with no native:hidden).
test('a sheet example\'s own handle bar is native:hidden, and the docs say the native sheet draws its grabber', () => {
  const swift = read(path.join(pkg, 'ios/Runtime/Presentation/NNOverlayController.swift'));
  const kotlin = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/app/NNSheetLayer.kt'));
  // (a route's formSheet may opt out with `grabber: false`, SPEC §10.6a; an overlay only with `grabber={false}`: the vaul
  // shim, whose app draws the handle (shadcn's Drawer); Base UI / Radix sheets show it)
  assert.match(swift, /sheet\.prefersGrabberVisible = (true|route\?\.grabber \?\? (overlay\?\.element\?\.props\["grabber"\]\?\.bool \?\? )?true)$/m, 'iOS sheets no longer show the system grabber: revisit this test');
  assert.match(kotlin, /HANDLE_TOP/, 'Android sheets no longer draw a drag handle: revisit this test');
  const wrong: string[] = [];
  for (const { file, text } of blocks(/^(tsx|jsx)$/)) {
    if (!/<(Drawer\.Popup|Sheet\w*|DrawerContent)\b/.test(text)) continue;
    // a handle bar: an empty, centred, short and narrow div (h-1 / h-1.5 / h-2 and a w-*), or one commented as the handle
    for (const line of text.split('\n')) {
      const bar = /<div className="([^"]*)"\s*\/>/.exec(line);
      if (!bar) continue;
      const isHandle = /handle|grabber/i.test(line) || (/\bmx-auto\b/.test(bar[1]) && /\bh-(1|1\.5|2)\b/.test(bar[1]) && /\bw-\d/.test(bar[1]));
      if (isHandle && !/\bnative:hidden\b/.test(bar[1])) wrong.push(`${file}: "${line.trim()}" (add native:hidden: the native sheet draws its own grabber)`);
    }
    const doc = read(path.join(repo, file)).replace(/\s+/g, ' ');
    if (!/native sheet draws its own grabber/.test(doc)) wrong.push(`${file}: no sentence says the native sheet draws its own grabber`);
  }
  assert.deepEqual(wrong, []);
});

// docs-sync-5: push's guide was reachable only from the root README's one "Guides:" sentence and from no guide a new app
// starts from. Every guide in docs/guides must be linked from the root README (its Guides list) and from the starter
// guide's next steps, so a guide a track adds is not orphaned.
// docs-sync-6: passkeys.md was linked from the README's limitations only, not its Guides list: the link must be in the
// list (the "### Guides" section).
test('every guide in docs/guides is linked from the root README and the starter guide', () => {
  const dir = path.join(repo, 'docs/guides');
  const guides = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  const readme = read(path.join(repo, 'README.md')).split(/^### Guides$/m)[1]?.split(/^##/m)[0] ?? '';
  const starter = read(path.join(dir, 'starter.md'));
  const wrong: string[] = [];
  for (const g of guides) {
    if (!readme.includes(`](docs/guides/${g})`)) wrong.push(`README.md: no link to docs/guides/${g} in its Guides list`);
    if (g !== 'starter.md' && !new RegExp(`\\]\\((\\./)?${g.replace('.', '\\.')}\\)`).test(starter)) wrong.push(`docs/guides/starter.md: no link to ${g}`);
  }
  assert.deepEqual(wrong, []);
});

// docs-sync-6: push.md, store-release.md and hosting.md were not in the package (prepack), though the skill and the
// package README send an agent in an installed app to them. Every guide ships.
test('the package ships every guide in docs/guides (prepack)', async () => {
  const { SHIPPED_DOCS } = await import('../../../bin/pack.mjs');
  const missing = fs.readdirSync(path.join(repo, 'docs/guides')).filter((f) => f.endsWith('.md') && !SHIPPED_DOCS.includes(`docs/guides/${f}`));
  assert.deepEqual(missing, []);
});

// juno-perf-fixes-skeptic: the skill recommended `animation-timeline: scroll()` / `view()` as "stepped per frame
// natively"; view() timelines have no effect natively (COMPAT, compat.ts, references/limits.md). A skill or guide line
// naming view() timelines says they are dropped.
// docs-sync-8: view-timelines (fb5581a8 + fix 2cba8ede) plays view() timelines, view-timeline and the named ranges on
// both twins, so the guard flips: no skill or guide line may still call view() dropped / without effect natively.
test('the skill and the guides do not call view() timelines dropped natively (view-timelines plays them)', () => {
  const files = [...fs.readdirSync(path.join(skill, 'references')).map((f) => path.join(skill, 'references', f)), path.join(skill, 'SKILL.md'),
    ...(fs.existsSync(path.join(repo, 'docs/guides')) ? fs.readdirSync(path.join(repo, 'docs/guides')).map((f) => path.join(repo, 'docs/guides', f)) : [])]
    .filter((f) => f.endsWith('.md') && fs.existsSync(f));
  const bad = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').map((l, i) => [l, i + 1] as const)
    .filter(([l]) => /\bview\(\)/.test(l) && /dropped|no effect|not supported/.test(l))
    .map(([, i]) => `${path.relative(repo, f)}:${i}`));
  assert.deepEqual(bad, []);
});

// contact-picker-skeptic: the README's example asked for ["name", "email", "tel"], which on Android (NNContactPicker.kt:
// only `email` or `tel` without the other opens the e-mail / phone picker) returns `email: []` and `tel: []`, and no
// doc said so. While the Android picker routes that way, the README, LIMITS, SPEC §14 and COMPAT say it, SPEC's status
// is partial for Android, and no README example asks for both.
test('the contact picker docs say Android returns no e-mail / phone when both are asked for', { skip: WORKING_REPO }, () => {
  const kt = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/js/NNContactPicker.kt'));
  if (!/listOf\("email"\) -> Email\.CONTENT_TYPE; listOf\("tel"\) -> Phone\.CONTENT_TYPE; else -> null/.test(kt)) return; // Android reads both now: update the docs and this test
  const readme = read(path.join(repo, 'docs/REFERENCE.md')); // the package README's reference
  const section = readme.slice(readme.indexOf('## Contacts (`navigator.contacts`)'), readme.indexOf('## Realtime'));
  const row = (text: string, head: string) => text.split('\n').find((l) => l.startsWith(head)) ?? '';
  const spec = row(read(path.join(repo, 'docs/SPEC.md')), '| `navigator.contacts` (Contact Picker API) |');
  const places = {
    'README Contacts': section,
    'LIMITS': row(read(path.join(repo, 'docs/LIMITS.md')), '| Contacts are the Contact Picker API only'),
    'SPEC §14': spec,
    'COMPAT': row(read(path.join(repo, 'docs/COMPAT.md')), '| `navigator.contacts` (Contact Picker API) |'),
  };
  const missing = Object.entries(places).filter(([, t]) => !/Android[^|]*`email` and `tel` together[^|]*`\[\]`/.test(t)).map(([k]) => k);
  assert.deepEqual(missing, [], 'say: Android, `email` and `tel` together … `[]`');
  assert.match(spec.split('|').at(-2) ?? '', /🟡 Android/, 'SPEC §14 status: partial for Android');
  const code = [...section.matchAll(/```tsx\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');
  assert.ok(![...code.matchAll(/select\(\[([^\]]*)\]/g)].some((m) => /"email"/.test(m[1]) && /"tel"/.test(m[1])), 'the README example asks for email and tel together');
});

// The historical Next 16.4 composite includes selected reruns on different revisions.
test('the archived Android count stays in the historical V0 entry, off public pages', { skip: WORKING_REPO }, () => {
  const d = path.join(repo, 'docs/reports/next-conformance-13-android/data/published.json');
  const { pass, counted, pct } = JSON.parse(read(d)).published;
  const history = read(path.join(repo, 'docs/V0.md')).split('Historical Next 16.4 composite:')[1]?.split('\n')[0];
  assert.ok(history?.includes(`${pct.toFixed(1)} % Android`) && history.includes(`${pass} / ${counted}`));
  for (const file of ['README.md', 'scripts/public-export/overlay/framework/README.md', 'packages/next-native/README.md',
    'docs/LIMITS.md', 'docs/COMPAT.md', 'examples/landing/lib/content.ts', 'examples/landing/app/page.tsx']) {
    assert.doesNotMatch(read(path.join(repo, file)), /\b(?:92\.[09]\s*%|745\s*(?:of|\/)\s*810|748\s*(?:of|\/)\s*805|reachable maximum)/, file);
  }
});

test('landing docs target the framework export on the package default branch', { skip: WORKING_REPO }, async () => {
  const sources = pathToFileURL(path.join(repo, 'examples/landing/lib/sources.ts'));
  const { DOCS, DOCS_BASE } = await import(sources.href) as { DOCS: Record<string, string>; DOCS_BASE: string };
  const homepage = JSON.parse(read(path.join(pkg, 'package.json'))).homepage;
  if (!process.env.NEXT_PUBLIC_DOCS_BASE?.trim()) {
    assert.equal(DOCS_BASE, homepage.replace('/tree/', '/blob/').split('/packages/')[0]);
  }
  const specs = read(path.join(repo, 'scripts/public-export/allowlist.txt')).split('\n')
    .map(line => line.split('#')[0].trim()).filter(Boolean)
    .map(line => line.startsWith('!') ? ':(glob,exclude)' + line.slice(1) : ':(glob)' + line);
  const shipped = new Set(execFileSync('git', ['ls-files', '--', ...specs], { cwd: repo, encoding: 'utf8' }).split('\n'));
  assert.equal(DOCS.readme, 'README.md');
  for (const target of Object.values(DOCS)) {
    const file = target.split('#')[0];
    assert.ok(shipped.has(file) || fs.existsSync(path.join(repo, 'scripts/public-export/overlay/framework', file)), file);
  }
});

// how-it-maps-doc skeptic: HOW-IT-MAPS said sessionStorage was SQLite like IndexedDB; the runtimes keep it in memory for
// the app process (NNWebStorage.swift's `session`, NNWebBridge.kt's `session` map) and only IndexedDB is a SQLite file.
// The storage rows must say what each runtime keeps, per API.
test('docs/HOW-IT-MAPS.md says where each runtime keeps sessionStorage and IndexedDB', (t) => {
  const mapsFile = path.join(repo, 'docs/HOW-IT-MAPS.md');
  if (!fs.existsSync(mapsFile)) return t.skip('no docs/HOW-IT-MAPS.md (package outside the repo)');
  const swiftStorage = read(path.join(pkg, 'ios/Runtime/JS/Web/NNWebStorage.swift'));
  const kotlinBridge = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/js/NNWebBridge.kt'));
  const sessionInMemory = /sessionStorage, in memory for the app process/.test(swiftStorage) && /private val session = LinkedHashMap</.test(kotlinBridge);
  const idbSqlite = /import SQLite3/.test(read(path.join(pkg, 'ios/Runtime/JS/Web/NNWebIndexedDB.swift')))
    && /android\.database\.sqlite/.test(read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/js/NNIndexedDB.kt')));
  assert.ok(sessionInMemory && idbSqlite, 'the runtimes changed where sessionStorage / IndexedDB live: update this test and HOW-IT-MAPS');
  // Each table row naming the API in its Web cell: every runtime cell names the API with its store (cells may hold
  // several APIs separated by ';').
  const rows = read(mapsFile).split('\n').filter((l) => /^\|/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  const wrong: string[] = [];
  for (const [api, store] of [['sessionStorage', /in memory for the app process/], ['IndexedDB', /SQLite/]] as const) {
    const hits = rows.filter((r) => r[0]?.includes(api));
    if (!hits.length) wrong.push(`no row for ${api}`);
    for (const r of hits) for (const cell of r.slice(1, 3)) {
      const part = cell.split(';').find((p) => p.includes(api)) ?? '';
      if (!store.test(part)) wrong.push(`${api}: "${cell}" (want ${api}: ${store.source})`);
      if (api === 'sessionStorage' && /SQLite/.test(part)) wrong.push(`sessionStorage: "${cell}" says SQLite`);
    }
  }
  assert.deepEqual(wrong, []);
});

// device-run-friction skeptic: README "Run on your phone" said `next build && next start`, then `run ios --release
// --device`. run / build (bundleIOS, bundleAndroid) run `next build` again unless --skip-next-build, so the running
// next start kept serving the old build and the app was built from the new one ("could not adopt"). A paragraph or
// shell block that has the reader start next start (a chained or flagged command, or a shell line of its own: not
// `preview`'s "next build + next start") and then build a release app with run / build must pass --skip-next-build.
test('a doc that starts next start before a release run / build skips its next build', () => {
  const sources = ['src/cli/commands/build.ts', 'src/cli/android/build.ts'].map((f) => read(path.join(pkg, f)));
  assert.ok(sources.every((s) => /if \(!o\.skipNextBuild\) await tl\.stage\('next build', \(\) => nextBuild\(/.test(s)),
    'bundleIOS / bundleAndroid no longer run next build by default: update this test');
  const wrong: string[] = [];
  for (const file of DOCS) {
    for (const para of read(file).split(/\n\s*\n/)) {
      const start = para.search(/&& next start|next start -[a-zA-Z]|^\s*(?:npx )?next start\b/m);
      if (start < 0) continue;
      for (const m of para.slice(start).matchAll(/next-native (?:run|build) (?:ios|android)\b[^`\n]*--release[^`\n]*/g)) {
        if (!/--skip-next-build|--bundle-only/.test(m[0])) wrong.push(`${path.relative(repo, file)}: ${m[0].trim()}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

// island-terminology fix: the shipped docs (README, skill, LIMITS, HOW-IT-MAPS, guides, COMPAT) call a client component
// rendered natively a client component; "island" is a web island's word (a WebView), kept only in the islands bundle /
// build's names. The skeptic found "a native island", "a mounted island", "defined in islands", "no island rendered",
// "the islands' JS context" left after the rename.
test('the docs say client component, not island, for natively rendered client components', () => {
  const NATIVE_ISLAND = [/\bnative islands?\b(?! (bundle|build)\b)/i, /\b(an?|no) island rendered\b/, /\bmounted island\b/, /\bdefined in islands\b/,
    /\bislands' JS context\b/, /\bislands runtime\b/, /\bisland mount\b/, /\bnearest island\b/, /\bnative island\\'s\b/];
  const files = [...DOCS, path.join(repo, 'docs/COMPAT.md'), path.join(pkg, 'src/compiler/compat.ts')].filter((f) => fs.existsSync(f));
  const found = files.flatMap((f) => read(f).split('\n').flatMap((l, i) => NATIVE_ISLAND.filter((p) => p.test(l))
    .map((p) => `${path.relative(repo, f)}:${i + 1}: ${l.match(p)![0]}`)));
  assert.deepEqual(found, []);
});

// docs-sync-8-skeptic: the docs said a trackpad's two-finger swipe goes back on a Mac and that no signed build with
// extension targets was verified. ios-on-mac-run §2 wired the swipe (allowedScrollTypesMask) but never had a real
// trackpad; halo-swift-twin-benchmark (a signed device release with a widget + share extension) and ios-on-mac-run
// (automatic signing, app + extensions) made signed builds with targets: what stays open is the extensions working on
// a device. Whitespace is folded, so a claim wrapped across lines is still one claim.
const DOC_SET = () => [...DOCS, ...['docs/SPEC.md', 'docs/V0.md', 'docs/COMPAT.md'].map((f) => path.join(repo, f))].filter((f) => fs.existsSync(f));

// docs-sync-9: docs-sync-8 wrote ten skeptics' must-fix as open in its own words ("open (its skeptic, the fix round not
// merged)", "fix pending", "no fix round merged", "still open from <track>'s skeptic"); the fix rounds merged hours later
// and the rows stayed (lost-rechecks-1127 §3, docs-sync-8's re-check). staleOpenBugs (above) wants "open bug" next to a
// `-skeptic.md` citation and a `-fix.md` report, and the acr-19 check reads one removed row, so neither saw them. Here a
// table cell or a sentence that says a track's fix round is unmerged or its skeptic's item open fails once that fix
// landed: docs/reports/<track>-fix.md, or a "Fix round" / "Fix of the skeptic's must-fix" heading in
// docs/reports/<track>.md or in a report the same cell / sentence cites. A second skeptic (`<track>-skeptic-2`) waits
// for <track>-fix-2.md only.
const UNMERGED = /not merged|fix pending|no fix round|fix round queued|still open|open bug|open must-fix|\bopen \([^)]*skeptic|\bopen:\s+\[?[\w-]+-skeptic/gi;
const UNMERGED_FIX = /fix (round )?(is )?not merged|fix pending|no fix round|fix round queued/i;
const FIX_HEADING = /^#{2,4} [\d.\s]*(fix round|fix of the skeptic)/im;
export function unmergedFixClaims(file: string, text: string, reports: string): string[] {
  const has = (p: string) => fs.existsSync(path.join(reports, p));
  const fixHeading = (p: string) => has(p) && FIX_HEADING.test(read(path.join(reports, p)));
  const pieces = text.split('\n').flatMap((l) => (l.startsWith('|') ? l.split(' | ') : [l]))
    .join('\n').split(/\n(?=\s*(?:[*-] |#|\|)|\s*\n)|(?<=[.;]) (?=[A-Z(`])/);
  const out = new Set<string>();
  for (const piece of pieces) {
    if (!piece.match(UNMERGED)) continue;
    const fixed: string[] = [];
    for (const m of piece.matchAll(/\b([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?:'s (?:skeptic|fix round)|-skeptic(?:-(\d+))?\b)/g)) {
      if (m[2] && m[2] !== '1') { if (has(`${m[1]}-fix-${m[2]}.md`)) fixed.push(`${m[1]}-fix-${m[2]}.md`); continue; }
      if (has(`${m[1]}-fix.md`)) fixed.push(`${m[1]}-fix.md`); else if (fixHeading(`${m[1]}.md`)) fixed.push(`${m[1]}.md's fix round`);
    }
    for (const m of piece.matchAll(/branch `([\w-]+)`/g)) if (has(`${m[1]}-fix.md`) || fixHeading(`${m[1]}.md`)) fixed.push(`branch ${m[1]}'s fix`);
    const cited = [...piece.matchAll(/reports\/([\w./-]+?)\.md/g)].map((m) => m[1]);
    for (const r of cited) if (!/-(skeptic|fix)(-\d+)?$/.test(r) && (has(`${r}-fix.md`) || fixHeading(`${r}.md`))) fixed.push(has(`${r}-fix.md`) ? `${r}-fix.md` : `${r}.md's fix round`);
    // "its skeptic, the fix round not merged" / "the open bugs of its skeptic" with no track named cannot be checked: name it
    if (!fixed.length && (UNMERGED_FIX.test(piece) || /\bits skeptic\b/.test(piece)) && !cited.length && !/[a-z0-9]-[a-z0-9-]+(?:'s (?:skeptic|fix round)|-skeptic)|branch `/.test(piece))
      out.add(`${file}: says a fix round is unmerged without naming the track or citing its report: "${piece.trim().slice(0, 140)}…"`);
    if (fixed.length) out.add(`${file}: calls a fix unmerged / an item open, but ${[...new Set(fixed)].join(', ')} merged: "${piece.trim().slice(0, 140)}…"`);
  }
  return [...out];
}

test('no doc calls a skeptic\'s item open or its fix round unmerged once that fix round merged', () => {
  const reports = path.join(repo, 'docs/reports');
  assert.deepEqual(DOC_SET().flatMap((f) => unmergedFixClaims(path.relative(repo, f), read(f), reports)), []);
});
const folded = (f: string) => read(f).replace(/\s+/g, ' ');
test('the docs do not state a real trackpad\'s swipe back as checked while ios-on-mac-run had no trackpad', { skip: WORKING_REPO }, () => {
  if (!/Not verified with a real trackpad/.test(read(path.join(repo, 'docs/reports/ios-on-mac-run.md')))) return; // a hand check ran: update the docs and this test
  const bad = DOC_SET().flatMap((f) => [...folded(f).matchAll(/trackpad's two-finger swipe/g)]
    .filter((m) => !/not (checked|verified) with a real trackpad/.test(folded(f).slice(m.index, m.index + 220)))
    .map((m) => `${path.relative(repo, f)}: ${folded(f).slice(m.index, m.index + 100)}`));
  assert.deepEqual(bad, []);
});
test('the docs do not call a signed build with extension targets unmade (halo-swift-twin-benchmark, ios-on-mac-run made them)', { skip: WORKING_REPO }, () => {
  if (!/widget \+ share extension/.test(read(path.join(repo, 'docs/reports/halo-swift-twin-benchmark.md')))) return;
  const STALE = /no signed (device )?build (verified yet|of (one|a target|an app with targets))|not yet seen on a signed build|and a signed build with extension targets|not yet: a signed device build of an app with targets/gi;
  const bad = DOC_SET().flatMap((f) => [...folded(f).matchAll(STALE)].map((m) => `${path.relative(repo, f)}: ${m[0]}`));
  assert.deepEqual(bad, []);
});

// docs-sync-8-skeptic: LIMITS kept "a link to the URL shown whose page now redirects" open on both platforms, though
// both twins send that link through app-router-conformance-20-fix's whole-route fallback (unhandledError), and iOS's
// forward navigation after a prefetch takes the same fallback. The acr-19 skeptic's probe on MAIN (docs-sync-8-fix §1):
// V passes on both; G / H / I / U land on iOS (a second request), never on Android. While both twins have the
// fallback, no doc keeps the URL-shown redirect open, and LIMITS' acr-19 row is not a "both platforms" row.
test('the docs keep app-router-conformance-19\'s open items as the probe on MAIN shows them (the acr-20 fix\'s fallback)', () => {
  const swift = read(path.join(pkg, 'ios/Runtime/Navigation/NNRouter.swift'));
  const kt = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/app/NNNavigator.kt'));
  if (!/unhandledError/.test(swift) || !/unhandledError/.test(kt)) return; // the fallback is gone: re-run the probe and update the docs and this test
  const bad = DOC_SET().flatMap((f) => [...folded(f).matchAll(/URL shown whose page now redirects/g)]
    .filter((m) => !/follow/.test(folded(f).slice(m.index, m.index + 120)))
    .map((m) => `${path.relative(repo, f)}: ${folded(f).slice(Math.max(0, m.index - 60), m.index + 80)}`));
  const row = read(path.join(repo, 'docs/LIMITS.md')).split('\n').find((l) => l.startsWith('| **Open bug**') && l.includes('app-router-conformance-19-skeptic')) ?? '';
  if (/both platforms;/.test(row)) bad.push('docs/LIMITS.md: the acr-19 row says both platforms, though iOS lands redirect() / error.tsx / notFound() after a prefetch');
  assert.deepEqual(bad, []);
});

// autofocus-keyboard-skeptic: the merge (6a33edd5) made React's autoFocus raise the keyboard on both twins and removed
// check's autoFocus rule, but the bundled skill still told porting agents the keyboard stays down for autoFocus (use a
// focus() effect instead) and that check flags it (limits.md, porting-from-expo.md twice, debugging.md). While both
// twins' text controls focus with the keyboard for autoFocus and check has no autoFocus rule, no shipped doc says
// autoFocus keeps the keyboard down, and the skill's list of what check names leaves autoFocus out.
test('the docs do not say autoFocus keeps the keyboard down or that check flags it (autofocus-keyboard)', () => {
  const swift = read(path.join(pkg, 'ios/Runtime/Forms/NNTextControl.swift'));
  const kt = read(path.join(pkg, 'android/runtime/kotlin/dev/nextnative/render/NNControlView.kt'));
  const check = ['check-platform.ts', 'check.ts'].map((f) => read(path.join(pkg, 'src/compiler', f))).join('\n');
  if (!/NNFocus\.focus/.test(swift) || /softFocus/.test(swift) || !/autoFocus\(\)/.test(kt) || /autoFocus/i.test(check)) return; // autoFocus changed again: update the docs and this test
  const STALE = /keyboard (stays|is kept|kept) down|keeps? the keyboard down|without (raising|showing) the keyboard|soft[- ]focus(es)?\b|Safari's rule/i;
  const bad = DOC_SET().flatMap((f) => folded(f).split(/(?<=[.|])\s/).filter((s) => /autoFocus|autofocus/.test(s) && STALE.test(s))
    .map((s) => `${path.relative(repo, f)}: ${s.slice(0, 160)}`));
  const debugging = folded(path.join(skill, 'references/debugging.md'));
  const checkSection = debugging.slice(debugging.indexOf('## `next-native check`'), debugging.indexOf('## ', debugging.indexOf('## `next-native check`') + 3));
  if (/autoFocus/.test(checkSection)) bad.push('skill references/debugging.md: check is said to name `autoFocus`');
  assert.deepEqual(bad, []);
});

test('the launch pages, package and skill agree on versions and reference data', async () => {
  const page = (name: string) => read(path.join(pages, name + '.md'));
  const { section } = await import('../../../bin/doc-tables.mjs');
  const { SHIPPED_DOCS } = await import('../../../bin/pack.mjs');
  const manifest = JSON.parse(read(path.join(pkg, 'package.json')));
  const agent = read(path.join(skill, 'SKILL.md'));
  for (const range of [manifest.engines.node, manifest.peerDependencies.next, manifest.peerDependencies.react]) {
    for (const text of [agent, page('quick-start')]) assert.ok(text.includes('`' + range + '`'), range);
  }
  for (const name of ['libraries', 'limits']) {
    assert.ok(page(name).includes(section(name)), 'regenerate with node packages/next-native/bin/doc-tables.mjs');
  }
  const rows = (name: string) => [...page(name).matchAll(/^\| `([\w-]+)` \|/gm)].map(m => m[1]).sort();
  const project = read(path.join(pkg, 'src/cli/project.ts')).split('const CONFIG_KEYS:')[1].split('};')[0];
  const keys = [...project.matchAll(/\b(\w+): (?:null|\[)/g)].map(m => m[1]).filter(k => !['schema', 'storeNext'].includes(k));
  assert.deepEqual(rows('config'), keys.sort());
  const commands = [...main.matchAll(/^  (\w+): async \(\)/gm)].map(m => m[1]);
  const agents = main.match(/\['inspect'[^\]]*\]/)![0].match(/\w+/g)!;
  assert.deepEqual(rows('commands'), [...commands, ...agents].sort());
  for (const name of ['config', 'commands', 'limits', 'libraries']) assert.ok(agent.includes('docs/pages/' + name + '.md'));
  const flags = new Set(cliSource.match(/--[a-z][\w-]*/g));
  for (const flag of page('commands').match(/--[a-z][\w-]*/g) ?? []) assert.ok(flags.has(flag), flag);
  for (const file of fs.readdirSync(pages).filter(f => f.endsWith('.md'))) {
    assert.ok(SHIPPED_DOCS.includes('docs/pages/' + file));
    const text = read(path.join(pages, file));
    assert.doesNotMatch(text, /native-(?:sheet|popover|tabbar)|\.tgz/);
    for (const [, target, anchor] of text.matchAll(/\]\(([\w-]+)\.md(?:#([\w-]+))?\)/g)) {
      const other = page(target);
      if (anchor) assert.ok(other.toLowerCase().replace(/[^\w\s#-]/g, '').replace(/ /g, '-').includes('#-' + anchor), file + ': ' + anchor);
    }
  }
});

test('the CLI parses each quick start target and each page config example', () => {
  const quickStart = read(path.join(pages, 'quick-start.md'));
  const commands = quickStart.matchAll(/^npx next-native dev (.+)$/gm);
  const targets = [...commands].map(([, args]) => parseDevArgs(args.split(' ')).targets[0]);
  assert.deepEqual(targets.map(t => [t.platform, t.device]),
    [['ios', undefined], ['android', undefined], ['ios', ''], ['android', '']]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-page-config-'));
  try {
    const file = path.join(dir, 'next-native.config.json');
    for (const example of blocks(/^json$/).filter(b => b.file.startsWith('docs/pages/'))) {
      fs.writeFileSync(file, example.text);
      readConfigFile(file, message => assert.fail(example.file + ': ' + message));
      readConfig(dir);
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

test('debugging and limits link to the whole-screen WebView instructions', () => {
  for (const reference of ['debugging', 'limits']) {
    const file = path.join(skill, 'references', reference + '.md');
    const link = read(file).match(/\]\(([^)]+\/troubleshooting\.md)#([\w-]+)\)/);
    assert.ok(link, reference + ' missing link to the troubleshooting section');
    const target = read(path.resolve(path.dirname(file), link[1]));
    const section = target.split(/^## /m).find(s => s.split('\n')[0].toLowerCase().replaceAll(' ', '-') === link[2]);
    assert.match(section ?? '', /provider.*WebView|WebView.*provider/is);
  }
});

test('Libraries counts the production sample once and keeps predictions separate', () => {
  const text = read(path.join(pages, 'libraries.md'));
  const part = (heading: string) => text.split('\n### ' + heading + '\n')[1]?.split('\n### ')[0] ?? '';
  const names = (heading: string) => [...part(heading).matchAll(/`([^`]+)`/g)].map(m => m[1]);
  const native = names('Native');
  const web = names('In a WebView');
  const failed = names('Does not work');
  const all = [...native, ...web, ...failed, ...names('Not verified')];
  assert.equal(all.length, 150);
  assert.equal(new Set(all).size, 150);
  assert.ok(names('Not tried on a phone yet').includes('@uploadthing/react'));
  assert.ok(names('Not tried on a phone yet').every(name => !all.includes(name)));
  assert.ok(names('Notes').every(name => all.includes(name)));
  assert.ok(native.includes('zustand') && native.includes('react-intl'));
  assert.ok(web.includes('react-hotkeys-hook'));
  assert.ok(native.includes('better-auth') && native.includes('react-helmet-async'));
  assert.ok(web.includes('@react-pdf/renderer') && web.includes('@stripe/react-stripe-js'));
  assert.ok(failed.includes('web-vitals') && failed.includes('@vercel/speed-insights'));
  const catalog = path.join(repo, 'bench/libraries/cases.json');
  if (fs.existsSync(catalog)) {
    const cases = JSON.parse(read(catalog));
    assert.deepEqual(all.sort(), Array.from({ length: 150 }, (_, i) => cases[i + 1].name).sort());
  }
  const files = ['docs/COMPAT.md', 'README.md', 'packages/next-native/README.md', 'scripts/public-export/overlay/framework/README.md'];
  for (const doc of [text, ...files.map(file => path.join(repo, file)).filter(file => fs.existsSync(file)).map(read)]) {
    assert.ok(doc.includes(`**${native.length + web.length} of 150**`));
    assert.ok(doc.includes(`**${native.length}** ran natively and **${web.length}** used a WebView`));
  }
});

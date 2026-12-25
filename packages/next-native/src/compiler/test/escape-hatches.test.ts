import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildIslands, buildWebIslands } from '../index.ts';
import { readConfig } from '../config.ts';
import { browserPackage } from '../instrumentation.ts';
import { runScenario } from './jsc.ts';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-escape-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(config: object, page: string, extra: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'app-'));
  const manifest = 'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"}}};';
  for (const [file, text] of Object.entries({
    'app/page.tsx': '"use client";\n' + page,
    'next-native.config.json': JSON.stringify(config),
    '.next/server/app/page_client-reference-manifest.js': manifest,
    '.next/dev/server/app/page_client-reference-manifest.js': manifest,
    ...extra,
  })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const pkg of ['react', 'react-dom', 'next', '@next-native']) {
    fs.symlinkSync(path.join(repo, 'node_modules', pkg), path.join(dir, 'node_modules', pkg));
  }
  return { projectDir: dir, outFile: path.join(dir, 'out/islands.js') };
}

function scenario(o: ReturnType<typeof project>, code: string, props: object = {}) {
  const js = path.join(o.projectDir, 'scenario.js');
  fs.writeFileSync(js, `globalThis.__scenario = [{name:"mount",run:function(){
    var key = "[project]/app/page.tsx", logs = [];
    console.warn = function(){logs.push(Array.from(arguments).join(" "))};
    __nnMountIsland(-1,key,"default",JSON.stringify(${JSON.stringify(props)}));
    var web = nn.find(-1,function(n){return n.tag==="nn-web"});
    ${code}
  }}]`);
  const result = runScenario(o.outFile, js);
  assert.ok(result.ok, result.output);
}

test('selectors respect pnpm, scope boundaries, local paths and last matching browser rule', () => {
  const sdk = browserPackage(['@team/*', '!@team/private', '!@sentry/*', '@sentry/one', './lib/sdk.ts'], tmp);
  assert.equal(sdk(tmp + '/node_modules/.pnpm/x/node_modules/@team/a/index.js'), true);
  assert.equal(sdk(tmp + '/node_modules/@team/private/index.js'), false);
  assert.equal(sdk(tmp + '/node_modules/@teams/a/index.js'), false);
  assert.equal(sdk(tmp + '/node_modules/@sentry/two/index.js'), false);
  assert.equal(sdk(tmp + '/node_modules/@sentry/one/index.js'), true);
  assert.equal(sdk(tmp + '/lib/sdk.ts'), true);
  assert.equal(sdk(tmp + '/other/lib/sdk.ts'), false);
  for (const config of [{ dom: { webOnError: ['*'] } }, { dom: { browser: [false] } }, { aliases: { x: false } }, { aliases: 'lib' }, { dom: { unshim: ['./file.ts'] } }]) {
    assert.throws(() => readConfig(project(config, '').projectDir), /next-native.config.json/);
  }
});

for (const platform of ['ios', 'android'] as const) {
  test(`${platform} explicit web wins over optional SDK, shim, hostless effect, strict and fallback off`, async () => {
    const o = project({ dom: { strict: true, fallback: 'off', web: ['@sentry/*', 'sonner'] } },
      'import { useEffect } from "react"; import { init } from "@sentry/foo"; import { toast } from "sonner"; export default function Provider({children}) { useEffect(()=>{init();toast("x")},[]); return children; }', {
        'node_modules/@sentry/foo/index.js': 'export function init() { return 1 }',
        'node_modules/sonner/index.js': 'export function toast() { return 2 }',
      });
    const r = await buildIslands({ ...o, platform, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map((m) => m.key), ['[project]/app/page.tsx']);
    assert.ok(r.dom.some((f) => f.module.includes('@sentry/foo')), JSON.stringify(r.dom));
    assert.ok(r.dom.some((f) => f.module.includes('sonner')), JSON.stringify(r.dom));
    scenario(o, 'nn.check(!!web, JSON.stringify(nn.tree(-1)))');
  });

  test(`${platform} local browser initialization, built-in SDK opt-out, unshim and longest alias`, async () => {
    const o = project({ dom: { browser: ['./lib/sdk.ts', '!@sentry/foo'], unshim: ['sonner'] },
      aliases: { 'lib': './bad', 'lib/title': './native/title.ts' } },
    'import { ready } from "../lib/sdk"; import { probe } from "@sentry/foo"; import { toast } from "sonner"; import { title } from "lib/title"; export default function Page(){return <p>{[ready, probe(), toast(), title].join("/")}</p>}', {
      'lib/sdk.ts': 'export const ready = window.document.readyState;',
      'node_modules/@sentry/foo/index.js': 'export const probe = () => typeof document;',
      'node_modules/sonner/index.js': 'export function toast(){return "published"}',
      'native/title.ts': 'export const title = "replacement"',
    });
    const r = await buildIslands({ ...o, platform, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web, []);
    scenario(o, 'nn.check(nn.text(-1)==="complete/undefined/published/replacement",nn.text(-1))');
  });
}

for (const mode of ['dev', 'release'] as const) {
  test(`webOnError keeps the original error in dev and reports a structured retry in release (${mode})`, async () => {
    const o = project({ dom: { webOnError: ['./app/page.tsx'] } },
      'export default function Page({ok}) { if (!ok && typeof document === "undefined") throw new Error("fluent probe"); return <p>ok</p> }');
    const r = await buildIslands({ ...o, mode, watch: mode === 'dev' });
    try {
      assert.ok(r.ok, r.error);
      assert.equal(r.web[0]?.reason, 'on error', JSON.stringify([r.modules,r.web,r.dom]));
      scenario(o, `nn.check(web && web.props.module===key, JSON.stringify(nn.tree(-1)));
        if ("${mode}" === "release") {
          var retries = logs.filter(l=>l.includes("dom.webOnError"));
          nn.check(retries.length === 1 && !retries[0].includes("fluent probe"), JSON.stringify(logs));
          var report = JSON.parse(retries[0]);
          nn.check(report.event === "next-native.compatibility" && report.owner.includes("page.tsx") && report.fix, retries[0]);
        } else nn.check(logs.filter(l=>l.includes("dom.webOnError") && l.includes("fluent probe")).length===1,JSON.stringify(logs));
        nn.check(!JSON.parse(__nnSafetyNet()).fell.length, "no persistent record");
        __nnMountIsland(-2,key,"default",JSON.stringify({ok:true}));
        nn.check(nn.text(-2)==="ok", "second instance stays native");`);
      const w = await buildWebIslands({ projectDir: o.projectDir, mode, modules: r.web, deps: r.webDeps, outDir: path.join(o.projectDir, 'web'), css: '' });
      assert.ok(w.bytes);
    } finally { await r.close?.(); }
  });
}

test('check distinguishes a conditional copy from a web leaf and diagnoses unused rules and offline handoffs', async () => {
  const { checkApp } = await import('../index.ts');
  const { overridesCheck } = await import('../../cli/commands/doctor.ts');
  const o = project({ dom: { webOnError: ['./app/page.tsx', './app/typo.tsx'] }, routes: { '/map/**': 'browser' } },
    'export default function Page(){return <p>ok</p>}');
  const r = await checkApp(o.projectDir, { all: true });
  assert.equal(r.findings.find(f => f.what === 'dom.webOnError ./app/page.tsx')?.status, 'supported');
  assert.match(r.findings.find(f => f.what.includes('typo.tsx'))?.fix ?? '', /use client/);
  if (!process.env.NEXT_NATIVE_SERVER_URL) {
    assert.match(r.findings.find(f => f.what.includes('/map/**'))?.fix ?? '', /serverUrl/);
    assert.equal((await overridesCheck(o.projectDir))?.status, 'fail');
  }
});

test('a package client reference from a Server Component goes straight to web', async () => {
  const key = '[project]/node_modules/sonner/index.js';
  const o = project({ dom: { web: ['sonner'] } }, 'export default function Page(){return null}', {
    'node_modules/sonner/index.js': '"use client"; export default function Toast(){return "published"}',
    '.next/server/app/page_client-reference-manifest.js': `globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{"[project]/app/page.tsx":{"id":"1"},"${key}":{"id":"2"}}};`,
  });
  const r = await buildIslands({ ...o, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.deepEqual(r.web.map(m => m.key), [key], JSON.stringify([r.modules,r.dom]));
  scenario(o, `__nnMountIsland(-2,"${key}","default","{}");
    nn.check(!!nn.find(-2,n=>n.tag==="nn-web"),JSON.stringify(nn.tree(-2)))`);
});

test('native can keep one caller of a DOM dependency native, explicit web still wins', async () => {
  for (const force of [false, true]) {
    const o = project({ dom: { native: ['./app/page.tsx'], web: force ? ['chart'] : [] } },
      'import { draw } from "chart"; export default function Page({show}){return <p>{show ? draw() : "native"}</p>}', {
        'node_modules/chart/index.js': 'export function draw(){return document.createElement("canvas")}',
      });
    const r = await buildIslands({ ...o, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.equal(r.web.length, Number(force));
    scenario(o, force ? 'nn.check(!!web,"explicit web")' : 'nn.check(nn.text(-1)==="native","native")');
  }
});

test('webOnError leaves Next control flow and post-commit failures alone', async () => {
  for (const body of [
    'throw Object.assign(new Error("not found"),{digest:"NEXT_HTTP_ERROR_FALLBACK;404"})',
    'useLayoutEffect(()=>{throw new Error("already committed")},[]); return <p>mounted</p>',
  ]) {
    const o = project({ dom: { webOnError: ['./app/page.tsx'] } },
      `import {useLayoutEffect} from "react"; export default function Page(){${body}}`);
    const r = await buildIslands({ ...o, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.equal(r.web[0]?.reason, 'on error');
    scenario(o, 'nn.check(!web && !logs.some(l=>l.includes("dom.webOnError")), JSON.stringify(logs))');
  }
});

test('browser is a soft route only and requires a server in release', async () => {
  const { routePresentations } = await import('../config.ts');
  const { buildBundle } = await import('../bundle.ts');
  const routes = { '/map/**': { presentation: 'browser', overInitial: true }, '/map/pin': 'push' };
  const notes: string[] = [];
  const rules = routePresentations(routes, m => notes.push(m));
  assert.deepEqual(rules?.map(r => r.presentation), ['push', 'browser']);
  assert.equal(rules?.[1].overInitial, undefined);
  assert.match(notes.join(' '), /overInitial/);
  const { projectDir } = project({ routes }, '');
  for (const serverUrl of ['', 'file:///map']) {
    await assert.rejects(buildBundle({ projectDir, mode: 'release', outDir: path.join(projectDir, 'release'), serverUrl }), /browser.*serverUrl/);
  }
});

test('an app alias replaces a shimmed import while the web bundle keeps the published package', async () => {
  const o = project({ aliases: { sonner: './native/sonner.ts' }, dom: { webOnError: ['./app/page.tsx'] } },
    'import { toast } from "sonner"; export default function Page(){return <p>{toast()}</p>}', {
      'node_modules/sonner/index.js': 'export const toast = () => "published-sonner"',
      'native/sonner.ts': 'export const toast = () => "app-sonner"',
    });
  const r = await buildIslands({ ...o, mode: 'release' });
  assert.ok(r.ok, r.error);
  scenario(o, 'nn.check(nn.text(-1)==="app-sonner",nn.text(-1))');
  const outDir = path.join(o.projectDir, 'out-web');
  await buildWebIslands({ projectDir: o.projectDir, mode: 'dev', modules: r.web, deps: r.webDeps, outDir, css: '' });
  const js = fs.readFileSync(path.join(outDir, 'web/islands.js'), 'utf8');
  assert.match(js, /published-sonner/);
  assert.doesNotMatch(js, /app-sonner/);
});

test('explicit local web beats a native variant', async () => {
  const o = project({ dom: { web: ['./app/page.tsx'] } }, 'export default function Page(){return <p>web</p>}', {
    'app/page.native.tsx': 'export default function Page(){return <p>native</p>}',
  });
  const r = await buildIslands({ ...o, mode: 'release' });
  assert.ok(r.ok, r.error);
  assert.equal(r.web[0]?.reason, 'config');
  scenario(o, 'nn.check(!!web,JSON.stringify(nn.tree(-1)))');
});

for (const mode of ['dev', 'release'] as const) {
  test(`webOnError forwards client page promises to the web host (${mode})`, async () => {
    const o = project({ dom: { webOnError: ['./app/page.tsx'] } }, `
      import { use } from 'react';
      export default function Page({ params, searchParams }) {
        const text = use(params).id + use(searchParams).q;
        if (typeof globalThis.__nnMountIsland === 'function') {
          globalThis.nativeText = text;
          throw new Error('native failure');
        }
        return <p>{text}</p>;
      }`);
    const r = await buildIslands({ ...o, mode });
    assert.ok(r.ok, r.error);
    scenario(o, `nn.check(!!web, JSON.stringify([nn.tree(-1),logs]));
      var p = JSON.parse(web.props.props);
      nn.check(globalThis.nativeText==="a1" && logs.some(l=>l.includes("dom.webOnError")), JSON.stringify(logs));
      nn.check(!("serverProvidedParams" in p) && p.extra==="keep" &&
        p.params.$nnPromise && p.params.status==="fulfilled" && p.params.value.id==="a" &&
        p.searchParams.$nnPromise && p.searchParams.status==="fulfilled" && p.searchParams.value.q==="1",
        JSON.stringify(p));`, { serverProvidedParams: { params: { id: 'a' }, searchParams: { q: '1' } }, extra: 'keep' });
  });

  test(`webOnError respects the nearest boundary after commit (${mode})`, async () => {
    const o = project({ dom: { webOnError: ['./app/page.tsx'] } }, `
      import { Component, useState } from 'react';
      export class Catcher extends Component {
        static getDerivedStateFromError(error) { return { error } }
        render() { return this.state?.error ? <p>{this.state.error.message}</p> : this.props.children }
      }
      export default function Page({ fail }) {
        const [clicked, setClicked] = useState(false);
        if (clicked || fail) throw new Error(clicked ? 'caught update' : 'first render');
        return <button onClick={()=>setClicked(true)}>tap</button>;
      }`);
    const r = await buildIslands({ ...o, mode });
    assert.ok(r.ok, r.error);
    scenario(o, `var asked=[];
      __nn.islandError = function(at){ asked.push(at); return true };
      function nested(at, between, fail) {
        __nn.boundariesBetween = () => between;
        __nnMountIsland(at,key,"Catcher",JSON.stringify({children:{$nnSlot:at-1,
          islands:[{at:at-2,module:key,export:"default",props:{fail}}]}}));
      }
      nested(-10,"",true);
      nn.check(!!nn.find(-12,n=>n.tag==="nn-web"),"initial error retries inside the parent");
      var retries = logs.filter(l=>l.includes("dom.webOnError")).length;
      nn.check(retries > 0, "initial retry reported");
      nested(-20,"",false);
      nn.tap(nn.byText(-22,"tap"));
      nn.check(nn.text(-20)==="caught update" && !asked.length,JSON.stringify([nn.text(-20),asked]));
      nested(-30,"error",false);
      nn.tap(nn.byText(-32,"tap"));
      nn.check(asked.join()==="-32","segment handles update: "+JSON.stringify(asked));
      nn.check(logs.filter(l=>l.includes("dom.webOnError")).length===retries,JSON.stringify(logs));`);
  });
}

for (const platform of ['ios', 'android'] as const) {
  test(`${platform} browser bindings preserve explicit web selection through a local module`, async () => {
    const o = project({ dom: { browser: ['./native/sdk.ts'], web: ['sonner'] } },
      'import { notify } from "../native/sdk"; export default function Page(){return <p>{notify()}</p>}', {
        'native/sdk.ts': 'import { toast } from "sonner"; export function notify(){return toast(document.readyState)}',
        'node_modules/sonner/index.js': 'export function toast(s){return s}',
      });
    const r = await buildIslands({ ...o, platform, mode: 'release' });
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.web.map(m => m.key), ['[project]/app/page.tsx']);
    scenario(o, 'nn.check(!!web, JSON.stringify(nn.tree(-1)))');
  });
}

test('check diagnoses browser routes in a production app with no client entries', async (t) => {
  const { checkApp } = await import('../index.ts');
  const { NEXT_NATIVE_SERVER_URL } = process.env;
  delete process.env.NEXT_NATIVE_SERVER_URL;
  t.after(() => { if (NEXT_NATIVE_SERVER_URL !== undefined) process.env.NEXT_NATIVE_SERVER_URL = NEXT_NATIVE_SERVER_URL; });
  const o = project({ routes: { '/map': 'browser' } }, '', {
    'app/page.tsx': 'export default function Page(){return <p>server</p>}',
    '.next/server/app/page_client-reference-manifest.js': 'globalThis.__RSC_MANIFEST["/page"] = {"clientModules":{}};',
  });
  const r = await checkApp(o.projectDir, { all: true });
  assert.equal(r.files.client, 0);
  assert.match(r.findings.find(f => f.what === 'routes /map → browser')?.fix ?? '', /serverUrl/);
});

test('check recognizes webOnError on the native export of a partially web module', async () => {
  const { checkApp } = await import('../index.ts');
  const o = project({ dom: { webOnError: ['./app/page.tsx'] } }, `
    export function Widget(){return document.createElement('canvas')}
    export default function Page(){throw new Error('retry default')}`);
  const result = await buildIslands({ ...o, mode: 'release' });
  assert.ok(result.ok, result.error);
  assert.deepEqual(result.web[0]?.exports, ['Widget']);
  scenario(o, 'nn.check(web && web.props.export==="default" && logs.some(l=>l.includes("dom.webOnError")),JSON.stringify(logs))');
  const r = await checkApp(o.projectDir, { all: true });
  assert.equal(r.findings.find(f => f.what === 'dom.webOnError ./app/page.tsx')?.status, 'supported');
});

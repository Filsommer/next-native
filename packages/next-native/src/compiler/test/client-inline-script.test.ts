import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { buildBundle, buildIslands } from '../index.ts';
import { publishDeployment, publishPrerenders } from '../ota.ts';
import { runScenario } from './jsc.ts';

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-client-script-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.resolve(import.meta.dirname, '../../../../../node_modules'), path.join(dir, 'node_modules'));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  write('package.json', '{"name":"script-fixture","private":true}');
  const check = async (html: string, scenario: string) => {
    write('.next/prerender-manifest.json', '{"routes":{"/":{"dataRoute":"/index.rsc"}}}');
    write('.next/server/app/index.rsc', '');
    write('.next/server/app/index.html', html);
    const outFile = path.join(dir, 'out/islands.js');
    const result = await buildIslands({ projectDir: dir, outFile, mode: 'release' });
    assert.ok(result.ok, result.error);
    write('scenario.js', scenario);
    const run = runScenario(outFile, path.join(dir, 'scenario.js'));
    assert.ok(run.ok, run.output);
  };
  return { dir, write, check };
}

test('only classic scripts present in the initial HTML run, before their own island effects', async (t) => {
  const { write, check } = fixture(t);
  const init = 'window.order.push("init"); window.updateDOM = () => window.order.push("effect")';
  write('app/theme.jsx', `"use client";
    import { useEffect, useLayoutEffect, useState } from "react";
    export function Missing() {
      useEffect(() => { window.notInstalled(); }, []);
      return <script>{'window.notInstalled = () => window.order.push("wrong page")'}</script>;
    }
    export default function Theme() {
      const [ready, set] = useState(false);
      useLayoutEffect(() => { window.order.push("layout"); }, []);
      useEffect(() => { window.updateDOM(); set(true); }, []);
      return <>
        <script dangerouslySetInnerHTML={{__html: ${JSON.stringify(init)}}} />
        <script>{'window.order.push("text")'}</script>
        <script type="application/json">{'window.order.push("json")'}</script>
        <script src="/other">{'window.order.push("src")'}</script>
        <script noModule>{'window.order.push("nomodule")'}</script>
        <script>{'window.order.push("client-only")'}</script>
        {ready && <script>{'window.order.push("late")'}</script>}
        <button>{ready ? "ready" : "waiting"}</button>
      </>;
    }`);
  await check(`<script>${init}</script><script>window.order.push("text")</script>
    <script type="application/json">window.order.push("json")</script><script src="/other">window.order.push("src")</script>
    <script nomodule>window.order.push("nomodule")</script><template><script>window.order.push("client-only")</script></template>`,
  `globalThis.order = [];
    globalThis.__scenario = [{name: "startup", run: function () {
      var key = "[project]/app/theme.jsx";
      var h = __nnMountIsland(-71, key, "default", "{}", 8);
      nn.check(order.join() === "init,text,layout,effect", order.join());

      __nnUpdateIsland(h, '{"newProp":1}');
      __nnSetRoute('{"pathname":"/later","search":"","params":{}}', 8);
      __nnMountIsland(-72, key, "default", "{}", 8);
      nn.check(order.join() === "init,text,layout,effect,layout,effect", order.join());
    }}, {name: "after passive updates", run: function () {
      var errors = [];
      __nn.islandError = function (at, message) { errors.push(message); return false; };
      __nnMountIsland(-73, "[project]/app/theme.jsx", "Missing", "{}", 8);
      nn.check(errors.length === 0, "missing initializer stays local to the island " + errors.join());
      nn.check(nn.text(-71).includes("ready"), "effect completed");
      nn.check(order.join() === "init,text,layout,effect,layout,effect", "no script on a client update");
    }}];`);
});

test('unrelated effect errors reach the route boundary with a missing or throwing initializer', async (t) => {
  const { write, check } = fixture(t);
  const broken = 'window.setup = (() => { throw Error("broken") })()';
  write('app/theme.jsx', `"use client";
    import { useEffect, useLayoutEffect } from "react";
    export function Missing() {
      useEffect(() => { window.unrelated(); }, []);
      return <script>{'window.setup = () => {}'}</script>;
    }
    export function Generic() {
      useEffect(() => { throw new TypeError("undefined is not a function"); }, []);
      return <script>{'window.setup = () => {}'}</script>;
    }
    export function Throws() {
      useLayoutEffect(() => { throw new ReferenceError("unrelated reference"); }, []);
      return <script>{${JSON.stringify(broken)}}</script>;
    }`);
  await check(`<script>${broken}</script>`,
  `globalThis.__scenario = [{name: "effect failures", run: function () {
    var errors = [], error = console.error;
    __nn.islandError = function (at, message, digest, root, global) { errors.push(at + " " + global + " " + message); return true; };
    console.error = function () {};
    try {
      __nnMountIsland(-71, "[project]/app/theme.jsx", "Missing", "{}", 8);
      __nnMountIsland(-72, "[project]/app/theme.jsx", "Throws", "{}", 8);
      __nnMountIsland(-73, "[project]/app/theme.jsx", "Generic", "{}", 8);
    } finally { console.error = error; }
    nn.check(errors.length === 3 && errors[0].startsWith("-71 true window.unrelated") &&
      errors[1] === "-72 true unrelated reference" && errors[2] === "-73 true undefined is not a function", "route errors: " + JSON.stringify(errors));
  }}];`);
});

test('inert copies cannot consume the enabled script occurrence', async (t) => {
  const { write, check } = fixture(t);
  const body = 'window.ran.push(document.currentScript.getAttribute("id"))';
  write('app/theme.jsx', `"use client";
    const text = ${JSON.stringify(body)};
    export default function Theme() {
      return <>
        <template><script id="template">{text}</script></template>
        <noscript><script id="noscript">{text}</script></noscript>
        <svg><script id="svg">{text}</script></svg>
        <script data-nscript="beforeInteractive" id="managed">{text}</script>
        <script language="" id="language">{text}</script>
        <script id="enabled">{text}</script>
      </>;
    }`);
  await check(`<template><script id="template">${body}</script></template>
    <noscript><script id="noscript">${body}</script></noscript><svg><script id="svg">${body}</script></svg>
    <script data-nscript="beforeInteractive" id="managed">${body}</script><script language="" id="language">${body}</script>
    <script id="enabled">${body}</script>`,
  `globalThis.ran = [];
    globalThis.__scenario = [{name: "copies", run: function () {
      __test.setHead(JSON.stringify({head: [{tag: "script", attrs: {id: "external", src: ""}, text: ${JSON.stringify(body)}}]}));
      __nnMountIsland(-71, "[project]/app/theme.jsx", "default", "{}", 8);
      nn.check(ran.join() === "enabled", "executed " + ran.join());
    }}];`);
});

test('a later island initializes before its own effects only, independent roots commit in mount order', async (t) => {
  const { write, check } = fixture(t);
  write('app/theme.jsx', `"use client";
    import { useLayoutEffect } from "react";
    export function Reader() {
      useLayoutEffect(() => { window.order.push(window.theme || "unset"); }, []);
      return null;
    }
    export function Writer() {
      useLayoutEffect(() => { window.order.push(window.theme); }, []);
      return <script>{'window.theme = "dark"'}</script>;
    }`);
  await check('<script>window.theme = "dark"</script>',
  `globalThis.order = [];
    globalThis.__scenario = [{name: "two roots", run: function () {
      __nnMountIsland(-71, "[project]/app/theme.jsx", "Reader", "{}", 8);
      __nnMountIsland(-72, "[project]/app/theme.jsx", "Writer", "{}", 8);
      nn.check(order.join() === "unset,dark", "layout observations " + order.join());
    }}];`);
});

for (const platform of ['ios', 'android'] as const) test(`${platform} deployment compiled before prerendering matches the embedded initializer`, async (t) => {
  const { dir, write } = fixture(t);
  write('app/page.jsx', `"use client";
    import { useEffect } from "react";
    export default function Theme() {
      useEffect(() => { window.observed = window.theme; }, []);
      return <script>{'window.theme = "dark"'}</script>;
    }`);
  write('.next/server/app/page_client-reference-manifest.js', 'globalThis.__RSC_MANIFEST={};globalThis.__RSC_MANIFEST["/page"]={"clientModules":{}};');
  write('.next/server/app-paths-manifest.json', '{"/page":"app/page.js"}');
  write('.next/app-path-routes-manifest.json', '{"/page":"/"}');
  write('.next/routes-manifest.json', '{"basePath":"","redirects":[],"rewrites":{"beforeFiles":[],"afterFiles":[],"fallback":[]}}');
  if (platform === 'android') write('next-native.config.json', '{"islands":{"loading":"lazy"}}');
  if (platform === 'ios') write('next.config.js', 'module.exports = {output:"export"};');
  const options = { projectDir: dir, key: 'init', platform };
  const { file, manifest: early } = await publishDeployment(options);
  const exported = path.join(dir, 'out/_next/static/nn');
  if (platform === 'ios') fs.cpSync(path.join(dir, '.next/static/nn'), exported, { recursive: true });
  write('.next/BUILD_ID', 'init');
  write('.next/prerender-manifest.json', '{"routes":{"/":{"dataRoute":"/index.rsc"}},"dynamicRoutes":{}}');
  write('.next/server/app/index.rsc', '0:{"b":"init","f":[]}\n');
  write('.next/server/app/index.html', '<script>window.theme = "dark"</script>');
  await publishPrerenders(options);
  const embedded = await buildBundle({ projectDir: dir, outDir: path.join(dir, 'embedded'), mode: 'release', platform });
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [name, blob] of Object.entries<string>(manifest.files)) {
    write('adopted/' + name, fs.readFileSync(path.join(dir, '.next/static/nn/b', blob), 'utf8'));
  }
  write('adopted/manifest.json', JSON.stringify(manifest));
  write('scenario.js', `globalThis.__scenario = [{name: "initializer", run: function () {
    __nnMountIsland(-71, "[project]/app/page.jsx", "default", "{}", 8);
    nn.check(window.observed === "dark", "theme observed " + window.observed);
  }}];`);
  for (const build of ['embedded', 'adopted']) {
    const run = runScenario(path.join(dir, build, 'islands.js'), path.join(dir, 'scenario.js'));
    assert.ok(run.ok, build + ': ' + run.output);
  }
  assert.deepEqual(manifest.files, embedded.manifest.files);
  assert.deepEqual(manifest.client, embedded.manifest.client);
  assert.notDeepEqual(manifest.client, early.client);
  if (platform === 'ios') {
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(exported, 'init/ios.json'), 'utf8')), manifest);
    for (const blob of Object.values<string>(manifest.files)) assert.ok(fs.existsSync(path.join(exported, 'b', blob)), blob);
  }
  write('.next/server/functions-config-manifest.json', '{"functions":{"/_middleware":{"matchers":[{"regexp":"^/$"}]}}}');
  await publishPrerenders(options);
  const protectedPage = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(protectedPage.files, early.files, 'a page behind the proxy contributes no public script evidence');
  assert.deepEqual(protectedPage.client, early.client);
});

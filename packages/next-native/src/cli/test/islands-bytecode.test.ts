// The Android dev islands as Hermes bytecode (dev/islands-bytecode.ts, companion.ts):
// one hermesc run per bundle content, the input named as the source's URL, source for other engines and after a failed
// compile, and the switch to source when a debugger attaches (the shells reload; the client's messages wait for it).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Compiler } from '../compiler.ts';
import { startCompanion, type Companion } from '../dev/companion.ts';
import { islandsBytecode } from '../dev/islands-bytecode.ts';
import { loadProject } from '../project.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-islands-bytecode-'));
fs.writeFileSync(path.join(dir, 'next-native.config.json'), JSON.stringify({ name: 'Test App', ios: { bundleId: 'dev.test' }, android: { applicationId: 'dev.test' } }));
const ENGINE = 'hermes 1.2.3';

/** A hermesc stand-in: "compiles" the named input (relative to cwd) into `HBC(<source>)`; `fail` makes it exit 1. */
const runs: { args: string[]; cwd: string }[] = [];
let fail = false;
const run = async (_cmd: string, args: string[], o: { cwd: string }) => {
  runs.push({ args, cwd: o.cwd });
  await new Promise((r) => setTimeout(r, 20));
  if (fail) throw new Error('hermesc -emit-binary… exited with 1\nnext-native://islands.js:3:1: error: invalid statement');
  const input = args.at(-1)!;
  fs.writeFileSync(args[args.indexOf('-out') + 1], `HBC(${fs.readFileSync(path.join(o.cwd, input), 'utf8')})`);
};
const warnings: string[] = [];
const bytecode = islandsBytecode({ engine: ENGINE, hermesc: async () => '/fake/hermesc', run, dir: path.join(dir, 'bytecode'), warn: (m) => warnings.push(m), note: () => {} });

test('one hermesc run per content, the input named next-native://islands.js, -O0 with debug info', async () => {
  runs.length = 0;
  const [a, b] = await Promise.all([bytecode.compile('var a = 1;'), bytecode.compile(Buffer.from('var a = 1;'))]);
  assert.equal(a?.toString(), 'HBC(var a = 1;)');
  assert.equal(a, b, 'the same compile');
  assert.equal(runs.length, 1);
  const { args, cwd } = runs[0];
  assert.equal(args.at(-1), 'next-native://islands.js', 'error frames keep the source URL (stack-frames.ts maps it)');
  for (const flag of ['-emit-binary', '-O0', '-g', '-Xes6-block-scoping', '-Xasync-generators']) assert.ok(args.includes(flag), flag);
  assert.ok(!fs.existsSync(cwd), 'the input and output are removed');
  assert.equal((await bytecode.compile('var a = 2;'))?.toString(), 'HBC(var a = 2;)');
  assert.equal(runs.length, 2);
  // the next session (a new compiler, the same directory) starts from the last session's bundle: no hermesc run
  const next = islandsBytecode({ engine: ENGINE, hermesc: async () => '/fake/hermesc', run, dir: path.join(dir, 'bytecode'), warn: () => {}, note: () => {} });
  assert.equal((await next.compile('var a = 2;'))?.toString(), 'HBC(var a = 2;)');
  assert.equal(runs.length, 2);
  const other = islandsBytecode({ engine: 'hermes 9.9.9', hermesc: async () => '/fake/hermesc', run, dir: path.join(dir, 'bytecode'), warn: () => {}, note: () => {} });
  await other.compile('var a = 2;');
  assert.equal(runs.length, 3, 'another Hermes compiles again');
});

test('a failed compile serves null (the source) and says why', async () => {
  fail = true;
  try {
    assert.equal(await bytecode.compile('var broken = 1;'), null);
    assert.match(warnings.at(-1) ?? '', /islands bytecode: .*error: invalid statement.*the shell compiles the source/);
  } finally {
    fail = false;
  }
});

test('on Windows (no `:` in file names) the input is islands.js; an input it cannot write serves the source', async () => {
  runs.length = 0;
  const win = islandsBytecode({ engine: ENGINE, hermesc: async () => '/fake/hermesc', run, dir: path.join(dir, 'bytecode-win'), warn: () => {}, note: () => {}, platform: 'win32' });
  assert.equal((await win.compile('var w = 1;'))?.toString(), 'HBC(var w = 1;)');
  assert.equal(runs[0].args.at(-1), 'islands.js', 'stack-frames.ts maps this name too');
  // a folder it cannot create (here a file is in the way): null, the shell compiles the source (was a 500)
  fs.writeFileSync(path.join(dir, 'bytecode-blocked'), '');
  const w: string[] = [];
  const blocked = islandsBytecode({ engine: ENGINE, hermesc: async () => '/fake/hermesc', run, dir: path.join(dir, 'bytecode-blocked'), warn: (m) => w.push(m), note: () => {} });
  assert.equal(await blocked.compile('var b = 1;'), null);
  assert.match(w[0] ?? '', /islands bytecode: .*the shell compiles the source/);
});

// The companion: an Android session's GET /__nn/islands.js and its /devtools/js bridge.
const compiler: Pick<Compiler, 'convertStyles' | 'cssHrefs' | 'buildIslands' | 'buildModuleMap' | 'buildRouting' | 'readServerReferences' | 'watchWebIslands' | 'webIslandsCss'> = {
  convertStyles: () => ({ table: {}, warnings: [] }),
  cssHrefs: () => [],
  buildIslands: async (o) => {
    fs.mkdirSync(path.dirname(o.outFile), { recursive: true });
    fs.writeFileSync(o.outFile, 'globalThis.islands = 1;');
    return { ok: true, bytes: 23, ms: 1, modules: ['[project]/app/x.tsx'] };
  },
  buildModuleMap: async () => ({}),
  buildRouting: () => ({ pages: [{ page: '/', segments: [], layouts: [0], loading: [] }] }),
  readServerReferences: () => ({}),
  webIslandsCss: () => '',
  watchWebIslands: () => ({ close: async () => {} }),
};

let companion: Companion;
let cdp: net.Server;
const cdpLines: string[] = [];
let device: WebSocket;
const deviceMessages: { type: string }[] = [];

before(async () => {
  // the device's CDP agent (adb forward → Hermes): one JSON message per line
  cdp = net.createServer((s) => {
    s.setEncoding('utf8');
    s.on('data', (d: string) => cdpLines.push(...d.split('\n').filter(Boolean)));
  });
  await new Promise<void>((r) => cdp.listen(0, '127.0.0.1', r));
  companion = await startCompanion({
    project: loadProject(dir), nextOrigin: 'http://localhost:9', compiler, port: 0, platform: 'android',
    islandsFile: path.join(dir, '.next-native/dev/android/islands.js'),
    jsDebugger: { port: (cdp.address() as AddressInfo).port, title: 'Test islands (Hermes)' },
    islandsBytecode: bytecode,
  });
  device = new WebSocket(`${companion.origin.replace('http', 'ws')}/__nn/ws?role=device&id=emu-1`);
  device.onmessage = (e) => deviceMessages.push(JSON.parse(e.data as string));
  await new Promise((r) => (device.onopen = r));
  device.send(JSON.stringify({ type: 'hello', device: 'sdk_gphone', os: '17', app: 'dev.test', route: '/' }));
});

after(async () => {
  device.close();
  await companion.close();
  cdp.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const islands = (engine?: string) => fetch(`${companion.origin}/__nn/islands.js${engine ? `?engine=${encodeURIComponent(engine)}` : ''}`);
const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), what);
};

test('the companion serves bytecode to the same Hermes only, and the source after a debugger attached', async () => {
  const hbc = await islands(ENGINE);
  assert.equal(hbc.headers.get('content-type'), 'application/octet-stream');
  assert.equal(await hbc.text(), 'HBC(globalThis.islands = 1;)');
  assert.equal(await (await islands()).text(), 'globalThis.islands = 1;', 'a shell that names no engine');
  assert.equal(await (await islands('hermes 0.0.1')).text(), 'globalThis.islands = 1;', 'another Hermes');

  // a debugger attaches: the shells reload their islands (as source) before its messages reach the engine
  const ws = new WebSocket(`${companion.origin.replace('http', 'ws')}/devtools/js`);
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ id: 1, method: 'Debugger.enable' }));
  await until(() => deviceMessages.some((m) => m.type === 'islands'), 'the shells are told to reload their islands');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(cdpLines, [], 'the old engine (bytecode) never gets the client');
  assert.equal(await (await islands(ENGINE)).text(), 'globalThis.islands = 1;', 'source from now on');
  device.send(JSON.stringify({ type: 'log', level: 'info', msg: 'next-native: islands reloaded in 12.5 ms' }));
  await until(() => cdpLines.length === 1, 'the bridge opens once the islands reloaded, with the message the client sent');
  assert.deepEqual(JSON.parse(cdpLines[0]), { id: 1, method: 'Debugger.enable' });
  ws.close();
});

/** A companion of its own whose hermesc waits for `release`, with a shell and its CDP agent. */
async function session() {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const slow = islandsBytecode({ engine: ENGINE, hermesc: async () => '/fake/hermesc', run: async (c, a, o) => { await gate; return run(c, a, o); }, dir: fs.mkdtempSync(path.join(dir, 'slow-')), warn: () => {}, note: () => {} });
  const lines: string[] = [];
  const agent = net.createServer((s) => { s.setEncoding('utf8'); s.on('data', (d: string) => lines.push(...d.split('\n').filter(Boolean))); });
  await new Promise<void>((r) => agent.listen(0, '127.0.0.1', r));
  const c = await startCompanion({
    project: loadProject(dir), nextOrigin: 'http://localhost:9', compiler, port: 0, platform: 'android',
    islandsFile: path.join(dir, '.next-native/dev/android/islands.js'),
    jsDebugger: { port: (agent.address() as AddressInfo).port, title: 'Test islands (Hermes)' }, islandsBytecode: slow,
  });
  const ws = `${c.origin.replace('http', 'ws')}`;
  const sockets: WebSocket[] = [];
  const open = async (url: string) => { const s = new WebSocket(ws + url); sockets.push(s); await new Promise((r) => (s.onopen = r)); return s; };
  const messages: string[] = [];
  return {
    lines, messages, release,
    get: (headers: Record<string, string> = {}) => fetch(`${c.origin}/__nn/islands.js?engine=${encodeURIComponent(ENGINE)}`, { headers }),
    shell: async () => {
      const s = await open('/__nn/ws?role=device&id=emu-2');
      s.onmessage = (e) => messages.push((JSON.parse(e.data as string) as { type: string }).type);
      s.send(JSON.stringify({ type: 'hello', device: 'sdk_gphone', os: '17', app: 'dev.test', route: '/' }));
      return s;
    },
    attach: async () => { (await open('/devtools/js')).send(JSON.stringify({ id: 1, method: 'Debugger.enable' })); },
    close: async () => { release(); for (const s of sockets) s.close(); await c.close(); agent.close(); },
  };
}

test('a debugger that attaches while hermesc still compiles the first answer: that answer is the source', async () => {
  const s = await session();
  try {
    const device = await s.shell();
    const pending = s.get(); // waits for hermesc
    await new Promise((r) => setTimeout(r, 100));
    await s.attach();
    await until(() => s.messages.includes('islands'), 'the shell is told to reload its islands');
    device.send(JSON.stringify({ type: 'log', level: 'info', msg: 'next-native: islands reloaded in 9.0 ms' })); // the old bundle's
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(s.lines, [], 'the client waits: no shell has the source yet');
    s.release();
    const first = await pending;
    assert.equal(await first.text(), 'globalThis.islands = 1;', 'the answer in flight is the source');
    // the reload it was told about finds nothing new (304): it runs the source, the client may come
    const again = await s.get({ 'If-None-Match': first.headers.get('etag')! });
    assert.equal(again.status, 304);
    await until(() => s.lines.length === 1, 'the bridge opens');
    assert.deepEqual(JSON.parse(s.lines[0]), { id: 1, method: 'Debugger.enable' });
  } finally {
    await s.close();
  }
});

test('a debugger that attaches before any shell asked: bridged at once, the islands are source from the first answer', async () => {
  const s = await session();
  try {
    s.release();
    await s.attach();
    await until(() => s.lines.length === 1, 'nobody to reload: no wait');
    assert.equal(await (await s.get()).text(), 'globalThis.islands = 1;');
  } finally {
    await s.close();
  }
});

test('a shell that got bytecode before its socket opened reloads when it says hello', async () => {
  const s = await session();
  try {
    s.release();
    assert.equal(await (await s.get()).text(), 'HBC(globalThis.islands = 1;)');
    await s.attach();
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(s.lines, [], 'that shell runs bytecode: the client waits');
    const device = await s.shell();
    await until(() => s.messages.includes('islands'), 'told to reload');
    assert.equal(await (await s.get()).text(), 'globalThis.islands = 1;');
    device.send(JSON.stringify({ type: 'log', level: 'info', msg: 'next-native: dev bundle islands updated in 80 ms (download 12)' }));
    await until(() => s.lines.length === 1, 'the bridge opens once the shell runs the source');
  } finally {
    await s.close();
  }
});

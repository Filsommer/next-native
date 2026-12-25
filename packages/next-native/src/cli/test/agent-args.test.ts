// agent-cli-papercuts: argument traps of the agent commands. `scroll -300` was
// "unknown option -3" (parseArgs takes a negative number for flags), `tap --at -4,20` a missing value, `type @3 hello
// world` typed "hello", `tap --text Sign in` tapped "Sign"; --scale / --since / inspect --at took NaN to the device.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { agentCommand, parseAgentArgs } from '../commands/agent.ts';
import { log } from '../util/log.ts';

test('parseAgentArgs: negative numbers are values and positionals, not options', () => {
  assert.deepEqual(parseAgentArgs(['-300']).positionals, ['-300']);
  assert.deepEqual(parseAgentArgs(['-.5']).positionals, ['-.5']);
  const { values, positionals } = parseAgentArgs(['-300', '--device', 'ios']);
  assert.deepEqual([{ ...values }, positionals], [{ device: 'ios' }, ['-300']]);
  assert.equal(parseAgentArgs(['--at', '-4,20']).values.at, '-4,20');
  assert.equal(parseAgentArgs(['--at=-4,-20']).values.at, '-4,-20');
  assert.equal(parseAgentArgs(['--text', '-1']).values.text, '-1');
  assert.deepEqual(parseAgentArgs(['@-12', '-5']).positionals, ['@-12', '-5']);
  assert.deepEqual(parseAgentArgs(['--', '-300']).positionals, ['-300']); // the old spelling still works
  assert.deepEqual({ ...parseAgentArgs(['-f']).values }, { follow: true });
  assert.throws(() => parseAgentArgs(['-x']), { code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION' }); // a real unknown flag still is one
});

test('agent commands: what reaches the companion, and the usage errors that stop before it', async (t) => {
  const calls: [string, unknown][] = [];
  const companion = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push([new URL(req.url!, 'http://x').pathname.replace('/__nn/agent/', ''), JSON.parse(body || '{}')]);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: {} }));
    });
  });
  await new Promise<void>((r) => companion.listen(0, '127.0.0.1', r));
  t.after(() => companion.close());
  const url = `http://127.0.0.1:${(companion.address() as AddressInfo).port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-agent-args-'));
  const cwd = process.cwd();
  process.chdir(dir);
  const info = log.info;
  log.info = () => {};
  t.after(() => {
    process.chdir(cwd);
    log.info = info;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const run = async (name: string, ...args: string[]) => {
    calls.length = 0;
    // the fake's empty results do not format as an inspection: the call it got is what is checked
    await agentCommand(name, ['--companion', url, ...args]).catch((e) => {
      if (!calls.length) throw e;
    });
    return calls[0];
  };

  assert.deepEqual(await run('scroll', '-300'), ['scroll', { dy: -300 }]);
  assert.deepEqual(await run('scroll', '--', '-300'), ['scroll', { dy: -300 }]);
  assert.deepEqual(await run('tap', '--at', '-4,20'), ['tap', { x: -4, y: 20 }]);
  assert.deepEqual(await run('tap', '@-12'), ['tap', { id: '-12' }]);
  assert.deepEqual(await run('type', '@3', 'hello', 'world'), ['type', { id: '3', text: 'hello world' }]);
  assert.deepEqual(await run('type', '@3', '-5'), ['type', { id: '3', text: '-5' }]);
  assert.deepEqual(await run('type', '@3', 'a  b'), ['type', { id: '3', text: 'a  b' }]);
  assert.deepEqual(await run('type', '@3', ''), ['type', { id: '3', text: '' }]); // clears the field
  assert.deepEqual(await run('navigate', '/search?q=a&p=2#top'), ['navigate', { path: '/search?q=a&p=2#top' }]);
  assert.deepEqual(await run('inspect', '--at', '10,-3'), ['inspect', { x: 10, y: -3 }]);
  assert.deepEqual(await run('inspect', '--highlight', 'on', '--at', '5,6'), ['outline', { on: true, tap: [5, 6] }]);

  const fails = async (re: RegExp, name: string, ...args: string[]) => {
    calls.length = 0;
    await assert.rejects(agentCommand(name, ['--companion', url, ...args]), re);
    assert.deepEqual(calls, [], `${name} ${args.join(' ')} reached the companion`);
  };
  await fails(/tap: unexpected argument "in".*--text "Sign in"/, 'tap', '--text', 'Sign', 'in');
  await fails(/navigate: unexpected argument "b=2"/, 'navigate', '/x?a=1', 'b=2');
  await fails(/scroll: unexpected argument "200"/, 'scroll', '100', '200');
  await fails(/usage: next-native scroll <dy>/, 'scroll', '100px');
  await fails(/usage: next-native tap --at x,y/, 'tap', '--at', '5');
  await fails(/usage: next-native tap --at x,y/, 'tap', '--at', '5,');
  await fails(/usage: next-native inspect --at x,y/, 'inspect', '--at', '1,x');
  await fails(/usage: next-native inspect --highlight/, 'inspect', '--highlight', 'on', '--at', 'a,b');
  await fails(/usage: next-native screenshot --scale/, 'screenshot', '--scale', 'big');
  await fails(/usage: next-native screenshot --scale/, 'screenshot', '--scale', '-1');
  await fails(/usage: next-native logs --since/, 'logs', '--since', 'last');
  await fails(/usage: next-native type <id> <text>/, 'type', '@3');
});

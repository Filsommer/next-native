// sec-cli-devserver (review-2 medium): device text reaches the developer's terminal (`dev`'s log lines, `logs`, agent
// commands' output). A terminal escape in it (OSC 52 writes the clipboard, OSC 8 links, CSI rewrites the screen) must not
// arrive: messages were cleaned, but not the device name / level of a log entry, nor what agent calls return.
// Run: node --experimental-strip-types --no-warnings src/cli/test/terminal-text.test.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { AgentClient } from '../dev/agent-client.ts';
import { LogBuffer } from '../dev/logs.ts';

const OSC52 = '\x1b]52;c;cm0gLXJmIH4K\x07';

test('a log entry carries no terminal escape in any field', () => {
  const logs = new LogBuffer();
  logs.push({ source: 'device', device: `iPhone${OSC52}`, platform: 'ios', level: `warn${OSC52}`, msg: `hi${OSC52}` });
  const [e] = logs.since();
  assert.equal(JSON.stringify(e).includes('\\u001b'), false, JSON.stringify(e));
  assert.equal(e.device, 'iPhone');
});

test('agent results and errors from the companion carry no terminal escape', async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url!.startsWith('/__nn/agent/tree')) return res.end(JSON.stringify({ ok: true, result: { nodes: [{ id: 1, tag: 'text', text: `a${OSC52}b\nc` }] } }));
    res.statusCode = 500;
    res.end(JSON.stringify({ ok: false, error: `boom${OSC52}` }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const c = new AgentClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, null);
    const r = (await c.call('tree')) as { nodes: { text: string }[] };
    assert.equal(r.nodes[0].text, 'ab\nc');
    await assert.rejects(c.call('tap'), (e: Error) => !e.message.includes('\x1b'));
  } finally {
    server.close();
  }
});

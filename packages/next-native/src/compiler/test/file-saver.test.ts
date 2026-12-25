import assert from 'node:assert/strict';
import test from 'node:test';
import { Blob, objectURLs } from '../../runtime/web/blob.js';
import saveAs from '../../runtime/shims/file-saver.js';

test('saveAs hands the named blob bytes to the native sheet and revokes the URL', () => {
  const calls: unknown[] = [];
  const g = globalThis as any;
  const before = { Blob: g.Blob, __nnWeb: g.__nnWeb };
  try {
    Object.assign(g, { Blob, __nnWeb: { randomUUID: () => 'id', blobURL() {}, revokeBlobURL() {},
      share: (value: string) => calls.push(JSON.parse(value)) } });
    saveAs(new Blob([new TextEncoder().encode('Porto 208')], { type: 'text/plain' }), 'ticket.txt');
    assert.deepEqual(calls, [{ name: 'ticket.txt', file: 'data:text/plain;base64,UG9ydG8gMjA4' }]);
    assert.equal(objectURLs.size, 0);
  } finally { Object.assign(g, before); }
});

test('a web island can hand only embedded data to the download sheet', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../../runtime/web-proxy.js', import.meta.url), 'utf8');
  const start = source.indexOf('function call(props, e)');
  const replies: boolean[] = [], files: unknown[] = [];
  const g = {
    __nn: { webReply: (_: number, __: number, ok: boolean) => replies.push(ok) },
    __nnWeb: { share: (value: string, id: number) => files.push([JSON.parse(value), id]) },
  };
  const call = new Function('g', source.slice(start, source.indexOf('\n}\n', start) + 2) + ';return call')(g);
  const pdf = 'data:application/pdf;base64,JVBERi0xLjQ+';
  for (const file of [pdf, 'file:///private', 'blob:native', 'https://other.invalid/', { file: pdf }]) {
    call({}, { target: { nnId: 1 }, callId: 1, fn: '$nnDownload', args: [file, 'receipt.pdf'] });
  }
  call({}, { target: { nnId: 1 }, callId: 1, fn: '$nnDownload', args: [pdf, ''] });
  assert.deepEqual(files, [[{ file: pdf, name: 'receipt.pdf' }, 0], [{ file: pdf, name: 'download' }, 0]]);
  assert.deepEqual(replies, [true, false, false, false, false, true]);
});

test('a detached download dispatch reads the blob before revocation and respects cancellation', { timeout: 5000 }, async () => {
  const { watchDownloads } = await import('../../runtime/webview/downloads.js');
  const g = globalThis as any;
  class Anchor extends EventTarget {
    href = URL.createObjectURL(new globalThis.Blob(['PDF>']));
    protocol = 'blob:';
    download = 'receipt.pdf';
    closest() { return this; }
    hasAttribute(key: string) { return key === 'download'; }
  }
  class Reader {
    result = '';
    onload = () => {};
    async readAsDataURL(blob: globalThis.Blob) {
      this.result = 'data:;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
      this.onload();
    }
  }
  const link = new Anchor();
  const saved: unknown[] = [];
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  const previous = { HTMLAnchorElement: g.HTMLAnchorElement, FileReader: g.FileReader, addEventListener: g.addEventListener };
  try {
    Object.assign(g, { HTMLAnchorElement: Anchor, FileReader: Reader, addEventListener() {} });
    watchDownloads(async (...args: unknown[]) => { saved.push(args); resolve(); });
    link.addEventListener('click', e => e.preventDefault(), { once: true });
    link.dispatchEvent(new Event('click', { cancelable: true }));
    link.dispatchEvent(new Event('click'));
    URL.revokeObjectURL(link.href);
    await promise;
    assert.deepEqual(saved, [['data:;base64,UERGPg==', 'receipt.pdf']]);
  } finally { Object.assign(g, previous); URL.revokeObjectURL(link.href); }
});

import assert from 'node:assert/strict';
import { createRequire, register } from 'node:module';
import { test } from 'node:test';
import React from 'react';
import { watchEmptyCommits } from '../../runtime/dev/empty-commits.js';

test('dev warns once per streak of empty renders, including commits without a mutation phase', async (t) => {
  const g = globalThis as any;
  const messages: string[] = [];
  let commits = 0, batches = 0;
  const hook = g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, inject: () => 1, onCommitFiberRoot() { commits++; },
  };
  g.__nnHostCommit = watchEmptyCommits(hook, (message: string) => messages.push(message));
  t.after(() => { delete g.__REACT_DEVTOOLS_GLOBAL_HOOK__; delete g.__nnHostCommit; });
  register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
    return next(s === 'react-reconciler/constants' ? 'react-reconciler/constants.js' : s, c);
  }`));
  const { createHostConfig } = await import('../../runtime/host-config.js');
  const host = createHostConfig({ commit() { batches++; } });
  const r = createRequire(import.meta.url)('react-reconciler')(host.config);
  r.injectIntoDevTools();
  const fail = (error: Error) => { throw error; };
  const root = r.createContainer({ rootId: -1 }, 1, null, false, null, '', fail, fail, fail, () => {});
  function Row({ value }: { value: number }) { return React.createElement('span', null, value); }
  const Stable = React.memo(Row);
  const show = (value: number, memo = false) => {
    const rows = Array.from({ length: 76 }, (_, key) => React.createElement(memo ? Stable : Row, { value, key }));
    r.updateContainerSync(rows, root, null, null);
    r.flushSyncWork();
  };
  for (let i = 0; i < 5; i++) show(i);
  assert.equal(batches, 5);
  show(4); show(4);
  assert.equal(messages.length, 0);
  show(4); show(4);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /76 × Row/);
  for (let i = 0; i < 6; i++) show(4, true);
  assert.equal(messages.length, 1);
  assert.equal(commits, 15, 'the previous DevTools hook still receives every commit');
});

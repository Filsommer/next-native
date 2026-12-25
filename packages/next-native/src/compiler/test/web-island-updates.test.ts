// A web island page's renders (src/runtime/webview/island.js latestRender): a mount or update waits for its modules
// (whenLoaded, in order); of those waiting, only the last one asked renders, with its props. islands-jump-scroll's fix
// round: a page's context reads re-send the props of every island of its module (web-proxy.js), and on base-ui's /menu
// those props reached ten of eleven pages while they still loaded their modules: each page rendered the mount's props
// and then the update's (2 renders, and the island's reveal after the second). Now one render, with the context.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../../runtime/webview/island.js', import.meta.url), 'utf8');
const start = source.indexOf('function latestRender(');

test('web island page: an update that arrives while the mount waits for its modules renders once, with its props', () => {
  assert.ok(start >= 0, 'island.js has latestRender (MAIN renders every mount and update in turn)');
  const latestRender = new Function(`${source.slice(start, source.indexOf('\n}\n', start) + 2)}; return latestRender;`)();
  // whenLoaded as island.js's: steps run in order once their modules load (here: when the test flushes)
  let steps: (() => void)[] = [];
  const whenLoaded = (_keys: string[], run: () => void) => { steps.push(run); };
  const flush = () => { const s = steps; steps = []; s.forEach((run) => run()); };
  const renders: string[] = [];
  let component = '';
  const latest = latestRender(whenLoaded, (json: string) => renders.push(component + ' ' + json));

  latest(['menu'], '{"held":["ctx"]}', () => { component = 'Menu'; });
  latest([], '{"values":[["ctx",1]]}');
  flush();
  assert.deepEqual(renders, ['Menu {"values":[["ctx",1]]}'], 'one render, the update\'s props, the mount\'s component');

  // an update after the mount rendered: renders (nothing coalesced)
  latest([], '{"values":[["ctx",2]]}');
  flush();
  assert.deepEqual(renders.slice(1), ['Menu {"values":[["ctx",2]]}']);

  // a mount whose module has no such export renders nothing
  const none: string[] = [];
  const other = latestRender(whenLoaded, (json: string) => none.push(json));
  other(['gone'], '{}', () => false);
  flush();
  assert.deepEqual(none, []);
});

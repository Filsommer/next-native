// The native scroll port owns the outside geometry. Its web content still needs the
// direct-child selector, a query container and somewhere to scroll the wider row.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// The page starts with a div. Test both a matching tag and a different tag.
for (const tag of ['div', 'nav']) test(`web island in a scrolling <${tag}> preserves ancestor selectors, roots and the query box`, { skip: !existsSync(chrome) }, async () => {
  const runtime = fileURLToPath(new URL('../../runtime/webview/island.js', import.meta.url));
  const react = createRequire(import.meta.url).resolve('react');
  const dir = mkdtempSync(join(tmpdir(), 'nn-scroll-query-'));
  try {
    const entry = join(dir, 'entry.js');
    writeFileSync(entry, `
      import { startWebIslands } from ${JSON.stringify(runtime)};
      import { createElement as h } from ${JSON.stringify(react)};
      const Row = () => h('div', { className: 'row' }, h('i'), h('i'), h('i'));
      startWebIslands({ cards: () => ({ Row }) });
    `);
    await build({ input: entry, platform: 'browser', transform: { define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' } },
      output: { file: join(dir, 'island.js'), format: 'iife' } });
    const page = `<!doctype html><style>
      body { margin: 0; width: 360px }
      .outer { container: cards / inline-size; padding: 20px; width: 75%; --card: 80cqw }
      .row { background: red; height: ${tag === 'nav' ? '100%' : '100px'}; display: grid; grid-template-columns: repeat(2, 1fr) }
      body > section > .outer > ${tag}#cards.rail > .row { background: green }
      @container cards (width < 400px) {
        .rail { overflow-x: auto; margin: 0 -12px; padding: 0 12px }
        .rail > .row { width: max-content; grid-template-columns: repeat(3, var(--card)); }
        .compact > .row { gap: 8px }
      }
    </style><body><div id="nn-island"></div><script>
    // Capture the page's actual messages to native. Use timers for frames so
    // headless Chrome also runs the follow-up layout after hiding the row.
    window.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 16);
    const result = document.body.dataset;
    window.addEventListener('error', e => result.error ||= e.message + " " + e.lineno);
    window.webkit = { messageHandlers: { nn: { postMessage(m) {
      if (m.type === 'error' || m.type === 'log') result.log = m.text || m.message;
      if (m.type === 'queries') result.answers = m.answers.join(',');
      if (m.type === 'metrics') {
        result.empty = m.empty;
        if (!m.empty) result.fills = m.fillsWidth;
      }
      if (m.type === 'rendered') check();
      if (m.type === 'holds' && m.scrollPort) result.held = document.querySelector('.rail').scrollLeft;
    } } } };
    const chain = [{tag:'section'}, {tag:'div', attrs:{class:'outer'}}, {tag:'${tag}', attrs:{id:'cards', class:'rail'}}];
    function check() {
      const row = document.querySelector('.row'), port = row.parentElement;
      const sizes = () => [port.clientWidth, row.offsetWidth, row.firstChild.offsetWidth];
      __nnWebIsland.box(120, 360);
      result.height = row.offsetHeight;
      const before = sizes();
      result.color = getComputedStyle(row).backgroundColor;
      chain[2].attrs.class += ' compact';
      __nnWebIsland.ancestors(chain);
      __nnWebIsland.overlay(JSON.stringify({ x:25, y:40, width:360, height:100, clip:[15,20,320,100] }));
      const promoted = port.getBoundingClientRect();
      const clipped = sizes();
      __nnWebIsland.overlay('null');
      __nnWebIsland.style('color:blue');
      port.scrollLeft = 300;
      result.sizes = [...before, ...clipped, promoted.x, promoted.y, ...sizes(), port.scrollLeft].join(',');
      result.text = getComputedStyle(row).color;
      // Leave time for the debounced swipe report before hiding the only root.
      setTimeout(() => { row.style.display = 'none'; }, 200);
    }
    </script><script src="island.js"></script><script>
    __nnWebIsland.mount(JSON.stringify({ module:'cards', export:'Row', props:'{"$nnRoute":null}', html:'', body:'',
      style:'color:red', ancestors:chain, queries:['.row', '.outer', '.rail', 'i'] }));
    </script>`;
    writeFileSync(join(dir, 'index.html'), page);
    const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--user-data-dir=' + join(dir, 'profile'), '--virtual-time-budget=1500', '--dump-dom', 'file://' + join(dir, 'index.html')], { encoding: 'utf8', timeout: 120000 });
    const attr = (name: string) => new RegExp('data-' + name + '="([^"]*)"').exec(r.stdout)?.[1];
    assert.equal(r.status, 0, r.error?.message ?? r.stderr);
    assert.equal(attr('error') || attr('log'), undefined);
    assert.deepEqual({ color: attr('color'), answers: attr('answers'), empty: attr('empty') },
      { color: 'rgb(0, 128, 0)', answers: '15,0,0,1', empty: 'true' }, r.error?.message);
    assert.equal(attr('height'), tag === 'nav' ? '120' : '100');
    assert.equal(attr('fills'), 'true');
    assert.equal(attr('held'), '300');
    assert.equal(attr('sizes'), '360,864,288,360,880,288,25,40,360,880,288,300');
    assert.equal(attr('text'), 'rgb(0, 0, 255)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

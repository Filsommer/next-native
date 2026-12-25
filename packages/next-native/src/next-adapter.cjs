// The Next adapter withNextNative puts in front of the host's (next.cjs; Vercel's, from NEXT_ADAPTER_PATH): Next lists a
// build's static files for the adapter, so what is published after the prerendering (the pages the app embeds) has to
// be on that list before the host's adapter reads it. Everything else is the host's adapter's. Without one there is
// none here either: an adapter changes where Next keeps its prerenders.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = async () => {
  const file = process.env.__NN_ADAPTER_PATH;
  const mod = await import(pathToFileURL(require.resolve(file)).href);
  return mod.default?.default ?? mod.default ?? mod;
};

const adapter = {
  name: 'next-native',
  /** Set by the build's publish hook (next.cjs). */
  publishPrerenders: null,
  wrap(inner) {
    // (next.config can be read again with the adapter already set to this one)
    if (inner !== __filename) process.env.__NN_ADAPTER_PATH = inner;
    return __filename;
  },
  async modifyConfig(config, ctx) {
    return (await (await load()).modifyConfig?.(config, ctx)) ?? config;
  },
  async onBuildComplete(ctx) {
    if (adapter.publishPrerenders) {
      adapter.publishPrerenders();
      const listed = new Set(ctx.outputs.staticFiles.map((f) => f.pathname));
      const dir = path.join(ctx.distDir, 'static', 'nn', 'b');
      for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        const pathname = `${ctx.config?.basePath ?? ''}/_next/static/nn/b/${name}`;
        if (!listed.has(pathname)) ctx.outputs.staticFiles.push({ type: 'STATIC_FILE', id: `static/nn/b/${name}`, pathname, filePath: path.join(dir, name) });
      }
    }
    await (await load()).onBuildComplete?.(ctx);
  },
};

module.exports = adapter;

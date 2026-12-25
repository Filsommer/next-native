#!/usr/bin/env node
// The installed CLI is JavaScript (bin/pack.mjs compiles it). A checkout
// is TypeScript run by Node's own type stripping: natively from Node 22.18, with --experimental-strip-types from 22.6
// (this file re-execs itself once with it), through bin/ts-hook.mjs when its real path is under node_modules (a pnpm
// copy of a checkout). No Node flag in the shebang: a Node without it would stop at "node: bad option" before a line
// of ours runs (error-dx-audit).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { nodeRange, supportsNode } from '../src/cli/util/node-version.js';

const compiled = new URL('../src/cli/main.js', import.meta.url);
const source = new URL('../src/cli/main.ts', import.meta.url);
const installed = fs.existsSync(fileURLToPath(compiled));
const [major, minor] = process.versions.node.split('.').map(Number);
// A checkout can still diagnose a broken install on Node 22.6–22.11.
if (installed ? !supportsNode(process.version) : major < 22 || (major === 22 && minor < 6)) {
  const need = installed ? nodeRange : '22.13+ for a source checkout';
  console.error(`next-native: Node ${need} is needed (this is ${process.version}). Run nvm install 24, reinstall the app's packages (npm install), then retry. See docs/guides/existing-app.md#node`);
  process.exit(1);
}

if (installed) {
  // a file: URL, never a path: import('C:\\…') on Windows is a URL with the scheme "c:" (ERR_UNSUPPORTED_ESM_URL_SCHEME)
  await import(compiled.href);
} else {
  const flags = ['--experimental-strip-types', '--no-warnings'];
  const hasFlag = [...process.execArgv, process.env.NODE_OPTIONS ?? ''].some((a) => a.includes(flags[0]));
  if (hasFlag || process.features.typescript || import.meta.url.includes('/node_modules/')) {
    // as --no-warnings: Node's experimental notices (type stripping, module hooks) are not the app's
    if (!process.execArgv.includes('--no-warnings')) process.removeAllListeners('warning');
    await import('./ts-hook.mjs');
    await import(source.href);
  } else {
    const child = spawn(process.execPath, [...flags, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit' });
    // Forward signals sent to this wrapper alone (Ctrl-C reaches both; the CLI tolerates repeats).
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const sig of signals) process.on(sig, () => child.kill(sig));
    child.on('exit', (code, signal) => {
      if (!signal) process.exit(code ?? 1);
      for (const sig of signals) process.removeAllListeners(sig);
      process.kill(process.pid, signal);
    });
  }
}

// Also used by bin/pack.mjs before TypeScript is compiled. On Windows .cmd shims cannot be
// spawned directly, and a shell would reinterpret paths and options as command text.
import fs from 'node:fs';
import path from 'node:path';

const entries = {
  npm: ['npm/bin/npm-cli.js'], npx: ['npm/bin/npx-cli.js'],
  pnpm: ['pnpm/pnpm.exe', 'pnpm/bin/pnpm.mjs', 'pnpm/bin/pnpm.cjs'],
  yarn: ['yarn/bin/yarn.js', '@yarnpkg/cli-dist/bin/yarn.js'], bun: ['bun/bin/bun.exe'],
};

/** @param {string} cmd @param {string[]} args @returns {[string, string[]]} */
export function packageCommand(cmd, args, env = process.env, platform = process.platform) {
  if (platform !== 'win32' || !Object.hasOwn(entries, cmd)) return [cmd, args];
  const launch = (file) => /\.exe$/i.test(file) ? [file, args] : [process.execPath, [file, ...args]];
  // A dlx/bunx caller need not be the manager chosen by --use-… (or npm for link).
  const caller = cmd === 'bun' ? env.npm_execpath?.replace(/bunx\.exe$/i, 'bun.exe') : env.npm_execpath;
  if (caller && path.isAbsolute(caller)) {
    const name = /^(npm|npx|pnpm|yarn|bun)(?:-cli|-[\d.]+)?\.(?:[cm]?js|exe)$/i.exec(path.basename(caller));
    if (name?.[1].toLowerCase() === cmd && fs.existsSync(caller)) return launch(caller);
  }

  // `corepack pnpm` and `corepack yarn` work without `corepack enable` or any PATH shim.
  if ((cmd === 'pnpm' || cmd === 'yarn') && env.COREPACK_ROOT && path.isAbsolute(env.COREPACK_ROOT)) {
    const entry = path.join(env.COREPACK_ROOT, 'dist', cmd + '.js');
    if (fs.existsSync(entry)) return launch(entry);
  }
  const dirs = (env.PATH ?? env.Path ?? '').split(';').filter(path.isAbsolute);
  for (const dir of [...dirs, path.dirname(process.execPath)]) {
    const exe = path.join(dir, cmd + '.exe');
    if (fs.existsSync(exe)) return launch(exe);
    const modules = path.basename(dir) === '.bin' ? path.dirname(dir) : path.join(dir, 'node_modules');
    for (const script of entries[cmd]) {
      const entry = path.join(modules, script);
      if (fs.existsSync(entry)) return launch(entry);
    }
    const corepack = path.join(modules, 'corepack/dist', cmd + '.js');
    if (fs.existsSync(path.join(dir, cmd + '.cmd')) && fs.existsSync(corepack)) return launch(corepack);
  }
  throw new Error(`${cmd} not found. Install ${cmd} and make sure it is on PATH.`);
}

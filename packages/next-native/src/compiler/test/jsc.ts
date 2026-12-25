// Runs an islands bundle + JS scenario in the macOS JavaScriptCore harness (test/jsc/harness.swift, compiled once
// per source hash into the OS temp dir).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const JSC_DIR = fileURLToPath(new URL('./jsc/', import.meta.url));
const WEB_NATIVES = fileURLToPath(new URL('../../../ios/Runtime/JS/Web/', import.meta.url));

export interface ScenarioResult {
  ok: boolean;
  pass: number;
  fail: string[];
  exceptions: number;
  commits: number;
  timings: Record<string, number | { mean: number; p50: number; p99: number; n: number }>;
  output: string;
}

/** The harness with the real web natives (Foundation-only files of ios/Runtime/JS/Web) and its fake platform. */
export function harnessBinary(): string {
  const sources = [path.join(JSC_DIR, 'harness.swift'), path.join(JSC_DIR, 'web-platform.swift'),
    ...fs.readdirSync(WEB_NATIVES).filter((f) => f.endsWith('.swift')).sort().map((f) => path.join(WEB_NATIVES, f))];
  const hash = createHash('sha256');
  for (const s of sources) hash.update(fs.readFileSync(s));
  const bin = path.join(os.tmpdir(), `nn-jsc-harness-${hash.digest('hex').slice(0, 12)}`);
  if (fs.existsSync(bin)) return bin;
  // top-level code is only allowed in main.swift once several files compile together
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-jsc-harness-'));
  fs.copyFileSync(sources[0], path.join(dir, 'main.swift'));
  // test files run in parallel: link into the private dir, then rename (atomic), so none runs a half-written binary
  execFileSync('swiftc', ['-O', path.join(dir, 'main.swift'), ...sources.slice(1), '-o', path.join(dir, 'harness')], { stdio: 'inherit' });
  fs.renameSync(path.join(dir, 'harness'), bin);
  fs.rmSync(dir, { recursive: true, force: true });
  return bin;
}

/** The code of an islands build: the entry and, for a split build, every chunk (in the directory named like it). */
export function bundleText(outFile: string): string {
  const dir = outFile.replace(/\.js$/, '');
  const chunks = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).sort() : [];
  return [outFile, ...chunks.map((f) => path.join(dir, f))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

/**
 * `scenarios`: file names in test/jsc/ or absolute paths, evaluated in order after helpers.js. A trailing object adds
 * to the harness's environment (e.g. NN_WEB_ORIGIN, NN_WEB_STORAGE).
 */
export function runScenario(bundle: string, ...args: [...string[], Record<string, string>] | string[]): ScenarioResult {
  const env = typeof args[args.length - 1] === 'object' ? (args.pop() as Record<string, string>) : undefined;
  const files = ['helpers.js', ...(args as string[])].map((f) => path.resolve(JSC_DIR, f));
  // NN_JSC_HARNESS (in `env` or this process's): a copy under another name (its own cookie jar,
  // ~/Library/HTTPStorages/<name>.binarycookies: a lab's cookies stay out of the jar every tree's npm test shares)
  const r = spawnSync(env?.NN_JSC_HARNESS || process.env.NN_JSC_HARNESS || harnessBinary(), [bundle, ...files, '--quiet'], { encoding: 'utf8', env: { ...process.env, ...env } });
  const output = r.stdout + r.stderr;
  const line = output.split('\n').find((l) => l.startsWith('RESULT '));
  if (!line) throw new Error(`harness crashed (exit ${r.status}):\n${output}`);
  return { ...JSON.parse(line.slice('RESULT '.length)), output };
}

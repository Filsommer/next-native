// The env files an app's package.json scripts load with dotenv-cli before next (cold-dropin-oss-apps): next-native runs
// next itself, so it gives next (the processes it starts, cli/next.ts; its own next.config load, next-config.ts) what
// `npm run <script>` would.
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

/**
 * The env files the app's package.json script `script` loads with dotenv-cli before `next <script>`, through other
 * scripts too (`"dev": "pnpm with-env next dev"`, `"with-env": "dotenv -e ../../.env --"`: create-t3-turbo and other
 * Turborepo apps keep one .env at the root). next-native runs next itself, so without them next.config's env validation
 * stopped `build` and `dev`. Only the script of the next command being run (as
 * `npm run build` loads `build`'s files, not `dev`'s), only the part of it that runs next (`next build && dotenv -e .env.x
 * -- node sitemap.js`: not .env.x); `override`: dotenv-cli's -o / --override.
 */
export function scriptEnvFiles(dir: string, script: 'dev' | 'build' | 'start'): { file: string; override: boolean }[] {
  let scripts: Record<string, unknown> = {};
  try { scripts = (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }).scripts ?? {}; } catch { return []; }
  const runsNext = new RegExp(`(?:^|[\\s/])next\\s+${script}\\b`);
  const files: { file: string; override: boolean }[] = [];
  // forwarded: the script is run with `next <script>` appended (`pnpm with-env next dev`): its last part runs next
  const visit = (name: string, forwarded: boolean, depth: number) => {
    const text = scripts[name];
    if (typeof text !== 'string' || depth > 3) return;
    const parts = text.split(/&&|\|\||;|\|/);
    parts.forEach((part, i) => {
      const next = runsNext.test(part) || (forwarded && i === parts.length - 1);
      if (!next) return;
      const at = part.search(/(?:^|[\s/])dotenv(?:-cli)?\s/);
      if (at >= 0) {
        const flags = part.slice(at).split(/\s--(?:\s|$)/)[0];
        const override = /\s(?:-o|--override)(?:\s|$)/.test(flags);
        for (const m of flags.matchAll(/\s-e\s+(\S+)/g)) files.push({ file: path.resolve(dir, m[1].replace(/^(['"])(.*)\1$/, '$2')), override });
      }
      for (const m of part.matchAll(/(?:^|\s)(?:pnpm|yarn|bun|npm)\s+(?:run\s+)?([\w:.-]+)(.*)/g)) {
        if (m[1] !== name) visit(m[1], runsNext.test(m[2]), depth + 1);
      }
    });
  };
  visit(script, false, 0);
  return files.filter((f, i) => files.findIndex((g) => g.file === f.file) === i && fs.existsSync(f.file));
}

// dotenv-expand 11's (dotenv-cli 10): $VAR, ${VAR}, ${VAR:-default}; \$ stays a dollar sign
const SUBSTITUTION = /(\\)?\$(?!\()(\{?)([\w.]+)(?::?-((?:\$\{(?:\$\{(?:\$\{[^}]*\}|[^}])*}|[^}])*}|[^}])+))?(\}?)/g;
function expand(value: string, lookup: (key: string) => string | null | undefined, depth = 0): string {
  return value.replace(SUBSTITUTION, (match, escaped: string | undefined, _open, key: string, fallback: string | undefined) => {
    if (escaped) return match.slice(1);
    const v = lookup(key);
    if (v === null) return match; // A=$A with no A set: dotenv-cli leaves it
    if (v && depth < 8) return expand(v, lookup, depth + 1);
    return fallback ? expand(fallback, lookup, depth + 1) : '';
  });
}

/**
 * The variables `next <script>` gets from the files of the app's script (scriptEnvFiles) as dotenv-cli gives them: a
 * variable already in `env` wins unless the script passes -o, the first file wins, `${VAR}` references expanded. The
 * next processes next-native starts (next.ts nextEnv) and its own in-process next.config load (withAppEnv) add them.
 */
export function scriptEnv(dir: string, script: 'dev' | 'build' | 'start', env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { file, override } of scriptEnvFiles(dir, script)) {
    const parsed = parseEnv(fs.readFileSync(file, 'utf8'));
    for (const [k, v = ''] of Object.entries(parsed)) {
      if ((k in out && !override) || (!override && env[k] !== undefined)) continue; // -o: the last file wins, as dotenv.config({ override })
      out[k] = expand(v, (key) => (key === k ? env[k] ?? null : out[key] ?? env[key] ?? parsed[key])); // A=$A: the shell's A
    }
  }
  return out;
}

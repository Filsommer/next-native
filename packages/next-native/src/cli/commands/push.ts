// next-native push <command> …: the app's own @next-native/push CLI (docs/guides/push.md: setup android|ios, check,
// android), run in the app's folder. The framework carries no push code: without the package installed it says so.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { loadProject } from '../project.ts';
import { UserError } from '../util/log.ts';

export async function push(argv: string[]): Promise<void> {
  const { dir } = loadProject();
  let manifest: string;
  try {
    manifest = createRequire(path.join(dir, 'package.json')).resolve('@next-native/push/package.json');
  } catch {
    throw new UserError('@next-native/push is not installed in this app: npm install @next-native/push, then next-native push setup ios|android (docs/guides/push.md)');
  }
  const bin = (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { bin?: Record<string, string> }).bin?.['next-native-push'];
  if (!bin) throw new UserError(`${manifest} has no next-native-push command: update @next-native/push`);
  const r = spawnSync(process.execPath, [path.join(path.dirname(manifest), bin), ...argv], { cwd: dir, stdio: 'inherit' });
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}

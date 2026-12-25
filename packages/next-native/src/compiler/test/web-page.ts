// The web islands page's JavaScript as one text (compiler/web-islands.ts): islands.js and, in release, the chunks of
// its modules (web/islands.pack).
import fs from 'node:fs';
import path from 'node:path';
import { readPack } from '../web-islands.ts';

export function webPage(outDir: string): string {
  const dir = path.join(outDir, 'web');
  const chunks = fs.existsSync(path.join(dir, 'islands.pack')) ? [...readPack(dir)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, data]) => data.toString('utf8')) : [];
  return [fs.readFileSync(path.join(dir, 'islands.js'), 'utf8'), ...chunks].join('\n');
}

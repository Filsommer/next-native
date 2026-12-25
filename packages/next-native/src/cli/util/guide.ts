import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installedPackage, PACKAGE } from '../../compiler/package-name.ts';

const pkg = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * The line a failure's fix ends with: docs/guides/existing-app.md at the section for it, as the user can open it (an
 * installed package ships it at the same place: bin/pack.mjs).
 */
export function guide(anchor: string, cwd = process.cwd(), dir = pkg): string {
  const checkout = path.join(dir, '../../docs/guides/existing-app.md');
  // an installed copy (pnpm's lives in its store): named as the app sees it
  const shipped = path.join(dir, 'docs/guides/existing-app.md');
  const file = dir.includes(`${path.sep}node_modules${path.sep}`) ? `node_modules/${installedPackage(cwd)?.name ?? PACKAGE}/docs/guides/existing-app.md`
    // a vendored copy (next-native vendor): its own docs/, inside the app
    : fs.existsSync(shipped) ? path.relative(cwd, shipped) || shipped
    : fs.existsSync(checkout) ? path.relative(cwd, checkout) || checkout : "next-native's docs/guides/existing-app.md";
  return `guide: ${file}#${anchor}`;
}

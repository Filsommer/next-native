// rolldown's native binding (@rolldown/binding-<platform>) is an optional dependency with engines `^20.19 || >=22.12`:
// npm (10, 11) SKIPS an optional dependency whose engines the installing Node misses, with an EBADENGINE warning only.
// An app installed on Node 22.9 and then run on Node 24 stops at the first rolldown import with rolldown's own
// "Cannot find native binding. npm has a bug related to optional dependencies…", which points at the wrong cause
// (init-node-and-skills: the user's first `doctor`). The lockfile still lists the binding: on npm a plain
// `npm install` with the new Node adds it (verified, npm 11.6 on Node 24.18).
import { supportsNode } from './node-version.js';
import { detectPackageManager } from '../commands/vendor.ts';

/** The binding rolldown fails to load without (its own message since 1.0). */
export const isMissingBinding = (e: unknown): boolean => /Cannot find native binding/.test(String((e as Error)?.message ?? e));

/** The one-line fix for an app in `appDir`, its package manager's variant. */
export function missingBindingFix(appDir: string, node = process.version): string {
  const pm = detectPackageManager(appDir);
  const reinstall = pm === 'npm' ? 'npm install' : `rm -rf node_modules && ${pm === 'yarn-berry' ? 'yarn' : pm} install`;
  const now = supportsNode(node)
    ? `with this Node (${node}) run \`${reinstall}\``
    : `switch to Node 24 (nvm install 24), then run \`${reinstall}\``;
  return `rolldown's native binding is not installed (${pm === 'yarn-berry' ? 'yarn' : pm} skips it, EBADENGINE, on unsupported Node versions): ${now}`;
}

/** null when rolldown loads; else the fix (init and doctor ask before anything needs it). */
export async function bindingProblem(appDir: string): Promise<string | null> {
  try {
    await import('rolldown/utils');
    return null;
  } catch (e) {
    return isMissingBinding(e) ? missingBindingFix(appDir) : null;
  }
}

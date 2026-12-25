import fs from 'node:fs';
import path from 'node:path';
import { workspacePackages } from '../../compiler/client-modules.ts';

/** `file` (relative to `root`, or absolute) by its real path when it exists inside `root`'s real path (no `..` or
 *  symlink out of it), else null. */
export function within(root: string, file: string): string | null {
  try {
    const base = fs.realpathSync(root);
    const real = fs.realpathSync(path.resolve(base, file));
    return real.startsWith(base + path.sep) ? real : null;
  } catch {
    return null;
  }
}

/** A file of the app or of a workspace package it links (its sources outside the app), by real path; else null. What
 *  the dev tools open in the editor or read for a code frame (review-2 #3). */
export function projectFile(projectDir: string, file: string): string | null {
  const abs = path.resolve(projectDir, file);
  for (const root of [projectDir, ...workspacePackages(projectDir)]) {
    const real = within(root, abs);
    if (real) return real;
  }
  return null;
}

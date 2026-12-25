import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Runs `fn` with a file path in a new private directory (mkdtemp: an unpredictable name, mode 0700), removed after. A
 * name built from the pid in a shared TMPDIR (/tmp on Linux CI, `env -i`) could be planted as a symlink first, and the
 * tool writing it (devicectl's --json-output, simctl's screenshot) would write through it (review-2).
 */
export async function withTempFile<T>(name: string, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-'));
  try {
    return await fn(path.join(dir, name));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

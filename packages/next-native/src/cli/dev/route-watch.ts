import fs from 'node:fs';
import path from 'node:path';
import { appDir, pageExtensions } from '../../compiler/routing.ts';
import { projectAt, type Project } from '../project.ts';
import { log } from '../util/log.ts';
import { islandsConfigNote, watchNative } from './native-watch.ts';

/** The running shells keep their route tables. Compare names, not timestamps: an editor's atomic save is
 * also a rename, while moving an entire folder may report only the folder. One watcher per session, including
 * the time spent building the first shell. */
export async function watchRoutes(p: Project, say = log.warn): Promise<() => void> {
  const extensions = await pageExtensions(p.dir, 'dev');
  const pages = new Set(extensions.map((ext) => 'page.' + ext));
  const snapshot = () => {
    const found: string[] = [];
    function walk(dir: string) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && !e.name.startsWith('_') && e.name !== 'node_modules') walk(path.join(dir, e.name));
        else if (e.isFile() && pages.has(e.name)) found.push(path.join(dir, e.name));
      }
    }
    const root = appDir(p.dir);
    if (fs.existsSync(root)) walk(root);
    return JSON.stringify(found.sort());
  };
  let before = snapshot();
  let config = p.config;
  const file = path.join(p.dir, 'next-native.config.json');
  const checkConfig = () => {
    try { config = islandsConfigNote(config, projectAt(p.dir).config, say); }
    catch (e) { say((e as Error).message); }
  };
  const stop = watchNative([p.dir], (files) => {
    if (files.includes(file)) checkConfig();
    if (files.some((f) => f !== file)) {
      try {
        const after = snapshot();
        if (before !== after) say('Page routes changed. Press Ctrl-C and rerun the same dev command to refresh native routing.');
        before = after;
      } catch {
        say('Could not read page routes. Press Ctrl-C and rerun the same dev command after the edit.');
      }
    }
  }, 150, (rel) => rel === 'next-native.config.json' || /^(?:src[/\\])?app(?:[/\\]|$)/.test(rel));
  checkConfig(); // also cover edits since loadProject, before the watcher was registered
  return stop;
}

// One selector language for native island overrides. Match the last node_modules (pnpm too), or the real path
// of a linked dependency. Never leak a workspace's policy into its private node_modules.
import fs from 'node:fs';
import path from 'node:path';

export function packageMatches(entry: string, name: string): boolean {
  return entry.endsWith('/*') ? name.startsWith(entry.slice(0, -1)) : name === entry || name.startsWith(entry + '/');
}

const slash = (s: string) => s.replaceAll('\\', '/');

/** Last matching selector, including its sign. Browser bindings alone accept a leading "!". */
export function moduleRules(projectDir: string, entries: readonly string[]) {
  if (!entries.length) return () => undefined;
  const root = fs.realpathSync(projectDir);
  const links = new Map<string, string>();
  const rules = entries.map((raw) => ({ raw, name: raw.replace(/^!/, '') })).reverse();
  for (const { name } of rules) {
    if (name.startsWith('./')) continue;
    const pkg = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
    for (let d = root; ; d = path.dirname(d)) {
      const modules = path.join(d, 'node_modules');
      const at = path.join(modules, pkg.replace(/\/\*$/, ''));
      if (fs.statSync(at, { throwIfNoEntry: false })?.isDirectory()) {
        const paths = pkg.endsWith('/*') ? fs.readdirSync(at).map((child) => path.join(at, child)) : [at];
        for (const p of paths) {
          if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) links.set(slash(fs.realpathSync(p)) + '/', slash(path.relative(modules, p)));
        }
        break;
      }
      if (d === path.dirname(d)) break;
    }
  }
  return (id: string) => {
    const file = slash(id.replace(/\?.*$/, ''));
    const at = file.lastIndexOf('/node_modules/');
    let pkg = at < 0 ? null : file.slice(at + 14);
    for (const [dir, name] of links) if (file.startsWith(dir) && !file.slice(dir.length).split('/').includes('node_modules')) {
      pkg = name + '/' + file.slice(dir.length);
      break;
    }
    const local = pkg === null ? slash(path.relative(file.startsWith(slash(projectDir) + '/') ? projectDir : root, file)) : '';
    for (const { name, raw } of rules) {
      if (pkg === null) {
        const path = name.replace(/^\.\//, '');
        if (path === local || (name.includes('/') && path === local.replace(/\.[cm]?[jt]sx?$/, ''))) return raw;
      } else if (!name.startsWith('./') && packageMatches(name, pkg)) return raw;
    }
  };
}

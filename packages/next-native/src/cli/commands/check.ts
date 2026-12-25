import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { requireNextApp, versionFindings } from '../link.ts';
import { nativeCode, nativeCodeLines } from '../native-code.ts';
import { loadProject, pkgDir } from '../project.ts';
import { log, style, UserError } from '../util/log.ts';
import { installedPackage } from '../../compiler/package-name.ts';

/**
 * docs/COMPAT.md as the app can open it: the installed package's copy (the tarball ships it: package.json prepack),
 * else a checkout's docs/, relative to the working directory; the repository's path when neither is there.
 */
export function compatDoc(appDir: string, pkg = pkgDir): string {
  const installed = installedPackage(appDir)?.dir;
  const file = [...(installed ? [path.join(installed, 'docs/COMPAT.md')] : []), path.join(pkg, 'docs/COMPAT.md'), path.join(pkg, '../../docs/COMPAT.md')].find((f) => fs.existsSync(f));
  return file ? path.relative(process.cwd(), file) || file : 'docs/COMPAT.md in the next-native repository';
}

/**
 * `check [dir] [--json] [--strict] [--all]`: what the app's source uses that native renders differently (compiler/
 * check.ts): per finding file:line, what is used, its native status, the consequence and the fix. No build, no network.
 * Exit code 0 unless `--strict` and something is partial or not supported.
 */
export async function check(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: 'boolean' }, strict: { type: 'boolean' }, all: { type: 'boolean' }, verbose: { type: 'boolean' } },
  });
  if (positionals.length > 1) throw new UserError('check: one directory at most (next-native check [dir])');
  const dir = positionals[0] ? path.resolve(positionals[0]) : loadProject().dir;
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new UserError(`check: ${positionals[0]} is not a directory`);
  // the check runs the app's own Tailwind, PostCSS plugins and packages: without them it would answer in part
  requireNextApp(dir, 'check', { installed: true });
  // the app's own tools (Tailwind's loader, PostCSS plugins) may print: a JSON report keeps stdout to itself
  const print = console.log;
  if (values.json) console.log = (...a: unknown[]) => console.error(...a);
  const { checkApp } = await import('../../compiler/check.ts');
  const result = await checkApp(dir, { all: values.all }).finally(() => { console.log = print; });
  // the installed Next / React first: a version next-native does not run makes the rest moot (Vela: Next 15.5.9)
  result.findings.unshift(...versionFindings(dir));
  // exact-rules: a package a curated rule names, installed outside the versions the rule was verified with
  const { verifiedRangeWarnings } = await import('../../compiler/verified.ts');
  const versionWarnings = verifiedRangeWarnings(dir);
  // the app's own native code per platform (SPEC §4.9): what the builds will register
  const native = await nativeCode(dir);
  // the routes a tap waits on (V0 item 2: a hint, never a finding: the web waits the same)
  const { tapWaitRoutes, tapWaitLines } = await import('../../compiler/tap-waits.ts');
  const tapWaits = await tapWaitRoutes(dir).catch(() => null);
  const nativeLines = nativeCodeLines(native);
  const count = (status: string) => result.findings.filter((f) => f.status === status).length;
  const summary = { unsupported: count('unsupported'), partial: count('partial'), supported: count('supported') };
  const unchecked = result.notes.filter((n) => /\bnot checked\b/.test(n) && !n.startsWith('no `next build` output')).length;
  if (values.json) {
    log.info(JSON.stringify({ v: 1, ...result, native, tapWaits, summary, versionWarnings }, null, 2));
  } else {
    const label = { unsupported: style.red('✗ not supported'), partial: style.yellow('! partial'), supported: style.green('✓ supported') };
    for (const f of result.findings) {
      log.info(`${style.bold(`${f.file}:${f.line}`)}  ${label[f.status]}  ${f.what}`);
      log.info(`    ${f.consequence}`);
      if (f.fix) log.info(style.dim(`    fix: ${f.fix}`));
      if (f.compat) log.info(style.dim(`    ${f.compat}`));
      if (f.more?.length) log.info(style.dim(`    also: ${f.more.slice(0, 6).map((m) => `${m.file}:${m.line}`).join(', ')}${f.more.length > 6 ? ` (+${f.more.length - 6})` : ''}`));
      if (values.verbose) log.info(style.dim(`    by: ${f.source}`));
    }
    for (const n of result.notes) log.info(`${style.dim('·')} ${n}`);
    for (const w of versionWarnings) log.info(`${style.yellow('!')} ${w}`);
    for (const n of nativeLines ?? []) log.info(`${style.dim('·')} native code, ${n}`);
    for (const n of native.unregistered) log.info(`${style.yellow('!')} ${n} (compiled in, replaces nothing)`);
    // layouts where a whole-screen push fits (iOS, `data-native-push="screen"`): a hint, never a finding (push-screen-hint)
    if (result.pushScreen.length) {
      log.info(`${style.cyan('›')} pushes under a layout slide inside it; a whole-screen native push (iOS) fits ${result.pushScreen.filter((h) => h.suggest).length} of these:`);
      for (const h of result.pushScreen) {
        log.info(style.dim(`  ${h.file}:${h.line} ${h.element}: ${h.suggest ? `add data-native-push="screen" to this layout's element for a whole-screen native push: ${h.reason}` : h.reason}`));
      }
    }
    const taps = tapWaitLines(tapWaits);
    if (taps) log.info(`${style.cyan('›')} taps: ${taps[0]}\n${style.dim(taps.slice(1).map((l) => `  ${l}`).join('\n'))}`);
    const { files, ms } = result;
    const none = !summary.unsupported && !summary.partial;
    // a part the check could not read is not a pass (a Yarn PnP app's CSS, an islands bundle that does not build)
    const clean = none && !unchecked;
    log.info(`${result.findings.length ? '\n' : ''}${clean ? style.green('✓') : style.cyan('›')} ${none ? `no native differences detected${unchecked ? ` in what it read; ${unchecked} part${unchecked > 1 ? 's' : ''} not checked (above)` : ''}` : `${summary.unsupported} not supported, ${summary.partial} partial`}`
      + `${summary.supported ? `, ${summary.supported} supported` : ''} in ${files.source} source files, ${files.client} client components, ${files.css} CSS files (${(ms.total / 1000).toFixed(1)} s)`
      + (none ? '' : style.dim(`\n  what each status means, and everything native supports: ${compatDoc(dir)}`)));
  }
  if (values.strict && (summary.unsupported || summary.partial || unchecked)) process.exitCode = 1;
}

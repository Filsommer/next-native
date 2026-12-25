import { parseArgs } from 'node:util';
import { appTarget } from '../ios/targets.ts';
import { loadProject } from '../project.ts';
import { allowBare, background } from '../util/args.ts';
import { log } from '../util/log.ts';
import { Timeline } from '../util/timeline.ts';
import { buildIOS, isAndroid, platformArg } from './build.ts';

/** `run ios`: build, then install (only if the shell changed) and launch on a simulator or device. */
export async function runCommand(argv: string[]): Promise<void> {
  if (isAndroid(argv)) return (await import('../android/commands.ts')).runAndroidCommand(argv.slice(1));
  const { values, positionals } = parseArgs({
    args: allowBare(argv, '--device'),
    allowPositionals: true,
    options: {
      release: { type: 'boolean' },
      sim: { type: 'string' },
      device: { type: 'string' },
      slim: { type: 'boolean' },
      headless: { type: 'boolean' },
      'skip-next-build': { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  });
  platformArg(positionals);
  const p = loadProject();
  const tl = new Timeline({ progress: values.release });
  const platform = values.device !== undefined ? 'device' : 'sim';

  // Boot / find the target while building; a device build needs the phone's UDID up front.
  const target = background(tl.step(platform === 'sim' ? 'simulator' : 'device', () => appTarget(values, p), (t) => t.label));
  const shell = await buildIOS(p, {
    config: values.release ? 'release' : 'debug',
    platform,
    skipNextBuild: !!values['skip-next-build'],
    verbose: !!values.verbose,
    deviceUdid: platform === 'device' ? (await target).udid : undefined,
  }, tl);
  const app = await target;
  await tl.step('install', () => app.install(shell), (did) => (did ? 'installed' : 'unchanged, skipped'));
  // a debug build runs its embedded bundle: an empty NN_DEV_SERVER makes the shell forget the servers of an earlier
  // `dev ios` (it reconnects to those on a launch without them), as `run android` does (forgetDevSession)
  await tl.step('launch', () => app.launch(values.release ? undefined : { NN_DEV_SERVER: '' }));
  console.log(tl.format(`next-native run ios${values.release ? ' --release' : ''}`));
  log.info(shell.app);
}

import type { Project } from '../project.ts';
import { lanAddress } from '../util/net.ts';
import { installApp, launchApp, NotInstalledError, resolveDevice } from './devicectl.ts';
import type { Platform } from './native-inputs.ts';
import type { ShellBuild } from './shell-build.ts';
import { ensureSimulator, type SimOptions, type SimTarget } from './simulators.ts';
import { readState, recordShell, updateState } from './state.ts';
import { packageStamp, stampId } from '../version.ts';

/** Where an app runs: a simulator or a physical device, behind one install/launch interface. */
export interface AppTarget {
  platform: Platform;
  label: string;
  /** Hostname the app uses to reach servers on this Mac. */
  host: string;
  /** What simctl / devicectl take: simulator UDID or CoreDevice id. */
  id: string;
  /** Hardware UDID (xcodebuild destination id); equals `id` on simulators. */
  udid: string;
  sim?: SimTarget;
  /** Installs unless the same NNNativeHash is already installed; true when it installed. */
  install(shell: ShellBuild): Promise<boolean>;
  launch(env?: Record<string, string>): Promise<void>;
}

export async function simulatorTarget(o: SimOptions, p: Project): Promise<AppTarget> {
  const { bundleId } = p.config.ios;
  const sim = await ensureSimulator(o);
  const { simctl, device } = sim;
  return {
    platform: 'sim',
    label: `${device.name}${sim.slim ? ' (slim)' : ''} · ${sim.action}`,
    host: 'localhost', // the simulator shares the host's loopback
    id: device.udid,
    udid: device.udid,
    sim,
    async install(shell) {
      const same = (await simctl.installedHash(device.udid, bundleId)) === shell.hash;
      if (!same) await simctl.install(device.udid, shell.app);
      recordShell('ios', device.udid, `${device.name} (simulator)`, bundleId, stampId(packageStamp()), p.dir);
      return !same;
    },
    async launch(env) {
      await simctl.launch(device.udid, bundleId, { env });
    },
  };
}

export async function deviceTarget(query: string | undefined, p: Project): Promise<AppTarget> {
  const { bundleId } = p.config.ios;
  const device = await resolveDevice(query);
  const key = `${device.udid}:${bundleId}`;
  let installed: ShellBuild | undefined;
  const install = async (shell: ShellBuild) => {
    await installApp(device.id, shell.app);
    updateState((s) => (s.installed[key] = shell.hash));
    recordShell('ios', device.udid, device.name, bundleId, stampId(packageStamp()), p.dir);
  };
  return {
    platform: 'device',
    label: `${device.name} (${device.model}, iOS ${device.os})`,
    host: lanAddress() ?? 'localhost',
    id: device.id,
    udid: device.udid,
    // devicectl cannot list a phone's apps (iOS 26), so the last installed hash is remembered locally.
    async install(shell) {
      installed = shell;
      if (readState().installed[key] === shell.hash) {
        recordShell('ios', device.udid, device.name, bundleId, stampId(packageStamp()), p.dir);
        return false;
      }
      await install(shell);
      return true;
    },
    async launch(env) {
      // NN_* go in as environment. Not as `-NNDevServer <url>` arguments: devicectl parses those as
      // its own short flags, and after `--` it forwards the `--` too, which breaks UserDefaults' pairs.
      const launch = () => launchApp(device.id, bundleId, { env });
      await launch().catch(async (e) => {
        if (!(e instanceof NotInstalledError && installed)) throw e;
        await install(installed); // deleted on the phone since the remembered install
        await launch();
      });
    },
  };
}

export interface TargetOptions {
  sim?: string;
  /** Physical device: an id/udid/name, or '' for the only connected one. */
  device?: string;
  headless?: boolean;
  slim?: boolean;
  remember?: boolean;
  /** `dev ios`: the app's own simulator, claimed for the session (SimOptions.app). */
  app?: SimOptions['app'];
}

export function appTarget(o: TargetOptions, p: Project): Promise<AppTarget> {
  return o.device !== undefined
    ? deviceTarget(o.device || undefined, p)
    : simulatorTarget({ udid: o.sim, headless: o.headless, slim: o.slim, remember: o.remember, app: o.app }, p);
}

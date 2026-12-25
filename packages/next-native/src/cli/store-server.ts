// The server a store artifact talks to (security-review-1201, release-hardening): `build ios --archive` and
// `build android --aab` are what goes to App Store Connect / Play, so they stop before building when the app would send
// its cookies, pages, Server Actions and OTA updates over plain HTTP. Plain HTTP to a Mac on the LAN stays for dev
// builds, `next-native preview` and a release build installed by hand (shell-build.ts atsWarning, android/build.ts
// cleartextWarning only warn there).
import type { Project } from './project.ts';
import { UserError } from './util/log.ts';

export function storeServerProblem(p: Project, platform: 'ios' | 'android', env: NodeJS.ProcessEnv = process.env): string | null {
  const store = platform === 'ios' ? 'App Store' : 'Play';
  const url = p.config.serverUrl;
  if (url && !/^https:\/\//i.test(url)) {
    return `serverUrl ${url}: an ${store} build needs an https serverUrl (plain HTTP sends cookies, pages, Server Actions and updates readable and changeable by anyone on the network${platform === 'ios' ? '; App Transport Security refuses it outside the LAN' : ''}). ` +
      `Serve the app over HTTPS and set it in next-native.config.json${env.NEXT_NATIVE_SERVER_URL ? ' (NEXT_NATIVE_SERVER_URL overrides it: unset it)' : ''}; for a LAN server use next-native preview ${platform} (docs/guides/store-release.md).`;
  }
  const hosts = platform === 'android' ? p.config.android?.cleartextHosts ?? [] : [];
  if (hosts.length) {
    return `android.cleartextHosts (${hosts.join(', ')}) lets the app talk plain HTTP to those hosts: never in a Play build. Remove it from next-native.config.json ` +
      `(next-native preview android reaches a LAN server without it; docs/guides/store-release.md).`;
  }
  // what test, bench and debuggable builds compile in (antigravity-security M1): never in a store artifact
  if (env.NN_TEST_HOOKS === '1') {
    return platform === 'ios'
      ? 'NN_TEST_HOOKS=1 builds take a server URL from launch arguments and allow local plain HTTP: never an App Store archive. Unset it.'
      : 'NN_TEST_HOOKS=1 builds compile in the test script (a launch extra from any app on the phone drives the screen and runs JS): never a Play bundle. Unset it.';
  }
  if (platform === 'android' && env.NN_DEBUGGABLE === '1') return 'NN_DEBUGGABLE=1 marks the app debuggable (run-as reads its files, a debugger attaches): never a Play bundle. Unset it.';
  if (platform === 'android' && env.NN_HERMES_VARIANT === 'debugOptimized') return 'NN_HERMES_VARIANT=debugOptimized has the Hermes debugger (CDP on loopback, open to any app on the phone): never a Play bundle. Unset it.';
  if (env.NN_DIAGNOSTICS === '1') return `NN_DIAGNOSTICS=1 keeps the bench and trace probes${platform === 'android' ? ' and makes the app profileable' : ''}: never in a store build. Unset it.`;
  if (p.config.bench) return `next-native.config.json "bench" keeps the bench and trace probes in release builds (a bench app): never in a store build. Remove it, or keep the bench in another app (docs/guides/store-release.md).`;
  return null;
}

export function requireStoreServer(p: Project, platform: 'ios' | 'android'): void {
  const problem = storeServerProblem(p, platform);
  if (problem) throw new UserError(problem);
}

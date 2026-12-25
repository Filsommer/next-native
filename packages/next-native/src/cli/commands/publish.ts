import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { nextVersion } from '../../compiler/next-config.ts';
import { nextSupport } from '../../compiler/next-version.ts';
import { versionAdvice } from '../link.ts';
import { loadProject } from '../project.ts';
import { storeSkewWarning } from '../store-next.ts';
import { log, UserError } from '../util/log.ts';

/**
 * `publish [ios] [android] [--dist-dir <dir>] [--key <key>] [--pinnable] [--record-env] [--prerenders]`: the deployment's OTA files under
 * `<distDir>/static/nn/` (compiler/ota.ts, SPEC §15), after `next build`. `withNextNative()` (@next-native/core/next) runs it
 * inside `next build` with the build id it generated; by hand it takes the deployment id (`NEXT_DEPLOYMENT_ID`,
 * next.config `deploymentId`) or `.next/BUILD_ID`. `--prerenders`: the second step, once Next has prerendered: the pages
 * the app embeds, added to what the first published (publishPrerenders); by hand both steps run when there are any.
 */
export async function publish(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { 'dist-dir': { type: 'string' }, key: { type: 'string' }, pinnable: { type: 'boolean' }, 'record-env': { type: 'boolean' },
      'config-stdin': { type: 'boolean' }, prerenders: { type: 'boolean' }, verbose: { type: 'boolean' } },
  });
  const platforms = positionals.length ? positionals : ['ios', 'android'];
  for (const p of platforms) if (p !== 'ios' && p !== 'android') throw new UserError(`publish: unknown platform ${p}`);
  const project = loadProject();
  // (the deployment installed apps will adopt; `next-native build` has stopped or was told to go on)
  const next = nextVersion(project.dir);
  if (!values.prerenders && next && nextSupport(next) !== 'ok' && process.env.NN_ALLOW_UNSUPPORTED_NEXT !== '1') log.warn(`next-native publish: ${versionAdvice(project.dir)}`);
  // (installed store apps do not adopt a deployment of a Next their binary does not read: store-next.ts)
  const skew = values.prerenders ? null : storeSkewWarning(project.dir, next || null);
  if (skew) log.warn(`next-native publish: ${skew}`);
  const { publishDeployment, publishPrerenders } = await import('../../compiler/ota.ts');
  const prerenders = async (platform: 'ios' | 'android') => {
    const r = await publishPrerenders({ projectDir: project.dir, distDir: values['dist-dir'], platform, key: values.key });
    log.info(`next-native: published the ${platform} app's pages of ${r.key}: ${r.pages} pages (${Math.round(r.bytes / 1024)} KB), ${r.written} new`
      + (r.proxied ? `; ${r.proxied} the proxy runs on left out (their blobs would be public; the app asks the server for them)` : ''));
  };
  if (values.prerenders) {
    for (const platform of platforms as ('ios' | 'android')[]) await prerenders(platform);
    return;
  }
  // `--record-env` (withNextNative, inside next build): the public env values next build inlined, which later native
  // builds of this output take (next-config.ts recordBuildEnv; the build id it generated, none with a deploymentId)
  if (values['record-env']) {
    const { nextDir, recordBuildEnv } = await import('../../compiler/next-config.ts');
    const config = values['config-stdin'] ? JSON.parse(fs.readFileSync(0, 'utf8')) : undefined;
    await recordBuildEnv(project.dir, values['dist-dir'] ? path.resolve(project.dir, values['dist-dir']) : nextDir(project.dir), process.env.__NN_BUILD_ID, config);
  }
  for (const platform of platforms as ('ios' | 'android')[]) {
    const r = await publishDeployment({ projectDir: project.dir, distDir: values['dist-dir'], platform, key: values.key, pinnable: values.pinnable });
    log.info(`next-native: published the ${platform} deployment ${r.manifest.deployment}${r.manifest.pinnable ? ' (pinnable)' : ''}: ` +
      `${r.blobs} files, ${r.written} new, ${r.signedBy.length ? `signed by ${r.signedBy.join(', ')}` : 'not signed'}, in ${Math.round(r.ms)} ms → ${path.relative(project.dir, r.file)}`);
    if (!values['dist-dir']) await prerenders(platform); // (by hand, after next build; inside it Next has not prerendered)
  }
}

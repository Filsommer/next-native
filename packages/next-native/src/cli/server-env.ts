// `next-native build`: the NEXT_PUBLIC_* values the binary embeds against the server's latest deployment (SPEC §15).
// The islands inline them as `next build` on this machine loaded them (`.env.production.local` > `.env.local` >
// `.env.production` > `.env`, as Next), and keep them until the app adopts the server's deployment: a `.env.local` with a
// local API URL ships in the binary while the server's deployment has its production one. Both manifests carry each
// value's hash (compiler/ota.ts publicEnvHashes); this names those that differ. Best effort: an unreachable server, an
// unpublished or older deployment say nothing. And (device-run-friction) a server that runs another deployment than the
// one the binary embeds: a local `next start` keeps serving the build it started with, so after a `next build` it runs
// the older one and the app shows "could not adopt" (an older build of the same app, or one another runtime published).
import fs from 'node:fs';
import path from 'node:path';
import type { Manifest } from '../compiler/bundle.ts';
import { appFetch, basePath, serverPath } from '../compiler/next-config.ts';
import { binaryNext } from '../compiler/next-version.ts';
import type { PublishedManifest } from '../compiler/ota.ts';
import { fetchRsc } from './next.ts';
import { UserError } from './util/log.ts';

/** The deployment `serverUrl` runs, as the shells ask (the latest check): its key, null when it names none. */
export async function latestKey(serverUrl: string, route: string, signal: AbortSignal): Promise<string | null> {
  const res = await fetchRsc(serverUrl, route, { signal, headers: { 'Next-Router-Prefetch': '1', 'Next-Router-Segment-Prefetch': '/_tree' } });
  const text = await res.text();
  const key = res.headers.get('x-nextjs-deployment-id') || /"b":"([^"]+)"/.exec(text.slice(0, 4096))?.[1];
  return key && /^[A-Za-z0-9_-]{1,64}$/.test(key) ? key : null;
}

/**
 * `build --server-deployment` (SPEC §15.2): the release bundle in `dir` gets the deployment the server runs in place of
 * this machine's build of it: its client files, style table and pages (the blobs and the manifest it published), so a
 * fresh install runs production's deployment from its first launch, pages built in, and adopts nothing. What is the
 * app's stays as built here: native code, config, route table, `public/` files (which must be the deployment's).
 */
export async function embedServerDeployment(o: { projectDir: string; dir: string; serverUrl: string | null | undefined; initialRoute: string;
  platform: 'ios' | 'android'; manifest: Manifest }): Promise<{ key: string; files: number; pages: number; bytes: number }> {
  if (!o.serverUrl || !/^https?:/.test(o.serverUrl)) throw new UserError('--server-deployment needs "serverUrl" (next-native.config.json or NEXT_NATIVE_SERVER_URL)');
  const [{ writePayload }, { NN_ABI, blobName, filesTable }] = await Promise.all([import('../compiler/bundle.ts'), import('../compiler/ota.ts')]);
  const server = o.serverUrl, base = await basePath(o.projectDir, 'release').catch(() => null);
  const get = async (p: string) => {
    const res = await appFetch(new URL(serverPath(p, base), server), { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new UserError(`--server-deployment: GET ${p} from ${server}: HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const key = await latestKey(server, serverPath(o.initialRoute, base), AbortSignal.timeout(15_000));
  if (!key) throw new UserError(`--server-deployment: ${server} names no deployment`);
  const file = await get(`/_next/static/nn/${key}/${o.platform}.json`);
  // the server's deployment becomes the binary's own (no device check after this): signed by a key the app trusts
  const { splitSigned, verifyManifest } = await import('../compiler/ota-signing.ts');
  const trusted = o.manifest.signing?.keys ?? [];
  if (trusted.length && !verifyManifest(file, trusted).length) {
    throw new UserError(`--server-deployment: ${server}'s deployment ${key} is not signed with a key of updates.publicKeys: deploy it with NN_OTA_SIGNING_KEY set (docs/guides/ota-signing.md)`);
  }
  const theirs = JSON.parse(splitSigned(file).payload) as PublishedManifest;
  if (theirs.deployment !== key || !theirs.prerenders) throw new UserError(`--server-deployment: ${server}'s deployment ${key} published no pages for the app: deploy it with this next-native first`);
  if (theirs.runtime.abi !== NN_ABI) throw new UserError(`--server-deployment: ${server}'s deployment ${key} is for runtime ABI ${theirs.runtime.abi}, this next-native is ${NN_ABI}`);
  if (theirs.publicHash !== o.manifest.publicHash) throw new UserError(`--server-deployment: public/ here is not the one of ${server}'s deployment ${key}: build from the commit it was deployed from`);
  const pages = Object.entries(theirs.prerenders);
  // (checked before the bundle changes) blob → bytes, several at a time
  const blobs = new Map<string, Buffer>(), names = [...new Set([...Object.values(theirs.files), ...pages.map(([, b]) => b)])];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let name = names.pop(); name; name = names.pop()) {
      const data = await get(`/_next/static/nn/b/${name}`);
      if (blobName(data, name) !== name) throw new UserError(`--server-deployment: ${name} from ${server}: content does not match its name`);
      blobs.set(name, data);
    }
  }));
  const write = (rel: string, data: Buffer) => {
    const dest = path.resolve(o.dir, rel);
    if (path.relative(o.dir, dest).startsWith('..')) throw new UserError(`--server-deployment: ${rel} is outside the bundle`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    return dest;
  };
  for (const rel of Object.keys(filesTable(o.dir))) fs.rmSync(path.join(o.dir, rel));
  fs.rmSync(path.join(o.dir, 'routes'), { recursive: true, force: true });
  for (const [rel, blob] of Object.entries(theirs.files)) write(rel, blobs.get(blob)!);
  const routes: Record<string, string> = {};
  for (const [route, blob] of pages) {
    const rel = `routes${route === '/' ? '/index' : route}.rsc`;
    const tmp = write(`${rel}.raw`, blobs.get(blob)!);
    routes[route] = path.relative(o.dir, await writePayload(tmp, path.join(o.dir, rel), false, o.platform));
    fs.rmSync(tmp);
  }
  // the route table is the app's (with the server-only rules the public manifest leaves out); what the published one
  // has beyond the app's own fields is the deployment's
  const { serverUrl, app, routing, bench, launchSnapshot, prefetch, staticExport, basePath: below, signing } = o.manifest;
  for (const p of routing.pages) if (p.loadingState && !routes[p.loadingState.from]) delete p.loadingState;
  // (`seq` stays: the app never adopts a deployment older than the one it embeds)
  // (the Next releases it reads: its own deployment is the server's)
  const manifest: Manifest = { ...theirs, routes, routing, serverUrl, app, bench, launchSnapshot, prefetch, staticExport, basePath: below, signing,
    nextSupported: binaryNext(theirs.next) };
  fs.writeFileSync(path.join(o.dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  Object.assign(o.manifest, manifest);
  return { key, files: Object.keys(theirs.files).length, pages: pages.length, bytes: pages.reduce((n, [, b]) => n + blobs.get(b)!.length, 0) };
}

/** The warning naming the public env values the server's latest deployment has otherwise (and, given `deployment`, the
 *  binary's deployment key, a server running another one), or null. */
export async function serverEnvWarning(o: { projectDir: string; serverUrl: string | null | undefined; initialRoute: string; platform: 'ios' | 'android';
  embedded: Record<string, string> | undefined; deployment?: string | null; timeoutMs?: number }): Promise<string | null> {
  if (!o.serverUrl || !/^https?:/.test(o.serverUrl) || (!o.embedded && !o.deployment)) return null;
  const signal = AbortSignal.timeout(o.timeoutMs ?? 4000);
  try {
    const base = await basePath(o.projectDir, 'release').catch(() => null);
    const key = await latestKey(o.serverUrl, serverPath(o.initialRoute, base), signal);
    if (!key) return null;
    const skew = !o.deployment || key === o.deployment ? null : key === 'development'
      ? `the server at ${o.serverUrl} runs next dev: a release build renders only a production deployment (next build && next start)`
      : `the server at ${o.serverUrl} runs deployment ${key}, this build ${o.deployment}: a next start keeps serving the build it started with, so restart it after next build (else the app adopts ${key} at launch, or shows "could not adopt" when ${key} was published without withNextNative or for another runtime)`;
    if (!o.embedded) return skew;
    const m = await appFetch(new URL(serverPath(`/_next/static/nn/${key}/${o.platform}.json`, base), o.serverUrl), { signal });
    if (!m.ok) return skew;
    const theirs = ((await m.json()) as { publicEnv?: Record<string, string> }).publicEnv;
    if (!theirs) return skew; // a deployment published before the hashes
    const names = [...new Set([...Object.keys(o.embedded), ...Object.keys(theirs)])].filter((n) => o.embedded![n] !== theirs[n]).sort();
    if (!names.length) return skew;
    const what = names.map((n) => `${n}${!(n in theirs) ? ' (only here)' : !(n in o.embedded!) ? ' (only on the server)' : ''}`);
    return `the app embeds other values than the server's deployment ${key} for ${what.join(', ')}: its first launches use these until it adopts that deployment (SPEC §15). They come from this machine's environment and .env files (.env.production.local > .env.local > .env.production > .env, as next build reads them): build with the server's values, or with --server-deployment to embed the deployment itself${skew ? `; and ${skew}` : ''}`;
  } catch {
    return null;
  }
}

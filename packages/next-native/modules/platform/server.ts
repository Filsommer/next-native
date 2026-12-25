// `@next-native/core/platform/server` (docs/guides/web-and-app.md, SPEC §10.0): which client sent a request, on the
// SERVER (proxy.ts, route handlers, server components, Server Actions, logs, spans, analytics). The app sends
//
//   X-Next-Native: ios; app=1.2.0; build=42; os=26.4; kind=tablet        (Android: `android; …; os=16`)
//
// on every request to its server: pages, Flight / RSC, prefetches, Server Actions, route handlers (islands' fetch()),
// images, captions, WebSockets, the OTA checks and downloads, web islands' requests (iOS NNRuntime.appHeader, Android
// NNRuntime.appHeader). The app's version / build and the OS's version: no user or device identifier. Its User-Agent
// ends `NextNative <bundle id>/<version>` on every request, other origins' included.
//
// NOT authentication: any client can send the header (curl). Use it to route (the app's entry, app-only pages), to
// shape a page, to label logs and metrics; never to grant anything (a purchase, an admin page, skipping a check).
//
// No dependencies, no Next imports: it runs in proxy.ts, in Node and in edge runtimes alike.

import type { Device } from './device.ts';
export type { Device, DeviceKind, DevicePosture } from './device.ts';

/** The request header the app sends (lower case, as `Headers.get` takes it). */
export const NATIVE_HEADER = 'x-next-native';

export type RequestPlatform = 'web' | 'ios' | 'android';

/** What the app's header says. Values are the app's own (its version and build, the OS's version), each at most 32
 *  characters of `A-Z a-z 0-9 . - _ +`; null when the header lacks it or sent something else. */
export interface NativeRequestInfo {
  platform: 'ios' | 'android';
  /** The app's version: next-native.config.json `version` (CFBundleShortVersionString / versionName). */
  app: string | null;
  /** The binary's build number: CFBundleVersion / versionCode. */
  build: string | null;
  /** The OS's version: `26.4`, `16`. */
  os: string | null;
}

/** Anything that carries request headers: `await headers()`, a `Request` / `NextRequest`, a `Headers`, Node's
 *  `IncomingMessage` (`req.headers` object), or a plain record. */
export type HeaderSource =
  | { get(name: string): string | null | undefined }
  | { headers: { get(name: string): string | null | undefined } | Record<string, string | string[] | undefined> }
  | Record<string, string | string[] | undefined>;

const VALUE = /^[A-Za-z0-9.\-_+]{1,32}$/;

function read(source: HeaderSource | null | undefined): string | null {
  if (!source) return null;
  const s = source as { get?: unknown; headers?: unknown };
  if (typeof s.get === 'function') return (s.get as (n: string) => string | null | undefined).call(source, NATIVE_HEADER) ?? null;
  if (s.headers && typeof s.headers === 'object') return read(s.headers as HeaderSource);
  const record = source as Record<string, string | string[] | undefined>;
  const key = Object.keys(record).find((k) => k.toLowerCase() === NATIVE_HEADER);
  const v = key === undefined ? undefined : record[key];
  return Array.isArray(v) ? v[0] ?? null : v ?? null;
}

/** Parses an `X-Next-Native` value; null when it is not the app's (absent, or a platform other than ios / android). */
export function parseNativeHeader(value: string | null | undefined): NativeRequestInfo | null {
  return parseFields(value);
}

function parseFields(value: string | null | undefined, hints?: Map<string, string>): NativeRequestInfo | null {
  if (!value || value.length > 256) return null;
  const [head, ...rest] = value.split(';').map((p) => p.trim());
  const platform = head.toLowerCase();
  if (platform !== 'ios' && platform !== 'android') return null;
  const info: NativeRequestInfo = { platform, app: null, build: null, os: null };
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase(), v = part.slice(eq + 1).trim();
    if (!VALUE.test(v)) continue;
    if (key === 'app' || key === 'build' || key === 'os') info[key] = v;
    else if (key === 'kind' || key === 'model' || key === 'posture') hints?.set(key, v);
  }
  return info;
}

/**
 * The app that sent this request, or null for a browser (or any other client).
 *
 *     import { headers } from 'next/headers';
 *     const app = nativeRequestInfo(await headers()); // { platform: 'ios', app: '1.2.0', build: '42', os: '26.4' }
 *
 *     export function proxy(request: NextRequest) { if (isNativeRequest(request)) … }
 */
export function nativeRequestInfo(source: HeaderSource | null | undefined): NativeRequestInfo | null {
  return parseNativeHeader(read(source));
}

/**
 * Device hints at request time, e.g. requestDevice(await headers()). Untrusted, like requestPlatform.
 * Missing native hints mean an unknown device. Ordinary browsers always get web.
 */
export function requestDevice(source: HeaderSource | null | undefined): Device {
  const hints = new Map<string, string>();
  const info = parseFields(read(source), hints);
  if (!info) return { kind: 'web' };
  const kind = hints.get('kind');
  if (kind === 'phone' || kind === 'tablet' || kind === 'desktop') return { kind };
  if (kind !== 'foldable') return { kind: 'unknown' };
  const posture = hints.get('posture');
  return {
    kind,
    ...(info.platform === 'ios' && hints.get('model') === 'iphone-duo' && { model: 'iphone-duo' }),
    ...(posture === 'open' || posture === 'partially-open' || posture === 'closed' ? { posture } : {}),
  };
}

/** true for a request from the app (iOS or Android). */
export function isNativeRequest(source: HeaderSource | null | undefined): boolean {
  return nativeRequestInfo(source) !== null;
}

/** `'ios'`, `'android'` or `'web'`: the label for logs, metrics and analytics. */
export function requestPlatform(source: HeaderSource | null | undefined): RequestPlatform {
  return nativeRequestInfo(source)?.platform ?? 'web';
}

/**
 * Adds `Vary: X-Next-Native` to a response whose content depends on the header (a page or a redirect that differs
 * between the web and the app), so a shared cache (a CDN) keeps one copy per kind instead of serving the web's to the
 * app. Returns the response. Responses that read the header through `headers()` are dynamic: Next already marks them
 * `private, no-store`, and need no Vary.
 */
export function varyOnNative<R extends { headers: { get(name: string): string | null; set(name: string, value: string): void } }>(response: R): R {
  const vary = response.headers.get('vary');
  if (!vary || !vary.split(',').some((v) => v.trim().toLowerCase() === NATIVE_HEADER || v.trim() === '*')) {
    response.headers.set('vary', vary ? `${vary}, X-Next-Native` : 'X-Next-Native');
  }
  return response;
}

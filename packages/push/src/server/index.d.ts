// @next-native/push/server
export interface PushNotification {
  title?: string;
  body?: string;
  /** iOS only (Android has no subtitle line) */
  subtitle?: string;
  /** the URL a tap opens: a path (/orders/42), a URL of the app's server, or of its scheme */
  navigate?: string;
  /** the app icon's badge (0 clears it); `app_badge` (Declarative Web Push's name) works too */
  badge?: number;
  app_badge?: number;
  /** no sound (iOS; on Android the channel decides) */
  silent?: boolean;
  /** a sound file in the app bundle (default: "default"; iOS) */
  sound?: string;
  /** replaces an earlier notification with the same tag (apns-collapse-id, ≤ 64 bytes) */
  tag?: string;
  /** seconds APNs keeps it for an offline device (0: now or never) */
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  /** iOS only */
  threadId?: string;
  /** iOS only */
  category?: string;
  /** any JSON, given to the app as `data` */
  data?: unknown;
  /** apns-id (a UUID) */
  id?: string;
}

export interface StoredSubscription {
  userId: string;
  platform: 'ios' | 'android';
  kind: 'apns' | 'fcm';
  token: string;
  /** iOS: the bundle id; Android: the application id */
  topic: string;
  environment: 'sandbox' | 'production';
  createdAt: Date;
  lastSeenAt: Date;
}

/** Bring your own database: one row per (kind, token). */
export interface PushStore {
  /** Advance lastSeenAt by at least 1 ms per token, even on ties. Return that same millisecond from list. */
  upsert(sub: StoredSubscription): Promise<void>;
  list(target: { userId: string }): Promise<StoredSubscription[]>;
  /** Delete atomically only if lastSeenAt <= at and the owner still matches userId when supplied. */
  invalidate(kind: string, token: string, at: Date, userId?: string): Promise<void>;
  /** remove it (only the user's own when userId is given) */
  remove(kind: string, token: string, userId?: string): Promise<void>;
}

export interface ApnsKey { keyId: string; key: string }

export interface PushOptions {
  /** the APNs auth key; without it the routes still store subscriptions and sends answer NoKeyForEnvironment */
  /** topic: the app's bundle id(s) (default: ios.bundleId of next-native.config.json, from withNextNative); a
   *  subscription of another topic is refused */
  apns?: { teamId: string; topic?: string | string[]; origins?: { sandbox?: string; production?: string } } & (
    | ApnsKey
    | { keys: { sandbox?: ApnsKey; production?: ApnsKey } });
  /** FCM (Android): the Firebase service account key (its JSON text, the parsed object, or the text base64-encoded);
   *  without it the routes still store Android subscriptions and sends answer NoServiceAccount */
  fcm?: { serviceAccount: string | object; projectId?: string; /** default: android.applicationId (withNextNative) */ applicationId?: string | string[]; origin?: string; tokenUri?: string };
  store?: PushStore;
  /** who owns a subscription posted to the routes; null → 401 */
  /** other origins whose pages may post to the routes (a web app on another domain); default none */
  allowedOrigins?: string[];
  /** subscriptions kept per user (the routes and subscribe()); past it the ones seen longest ago are removed. Default 25 */
  maxSubscriptionsPerUser?: number;
  identify?: (request: Request) => Promise<string | null | undefined> | string | null | undefined;
  retry?: { retries?: number; baseMs?: number; maxMs?: number };
  concurrency?: number;
  timeoutMs?: number;
  pingIdleMs?: number;
  now?: () => number;
}

export interface SendResult {
  endpoint: string;
  userId?: string;
  ok: boolean;
  status?: number;
  reason?: string;
  /** the token was dead (410 / BadDeviceToken) and is removed from the store */
  invalid?: boolean;
  /** worth sending again later (429, 5xx, network) */
  retry?: boolean;
  apnsId?: string;
  /** FCM's message name (projects/<id>/messages/<id>) */
  messageId?: string;
  /** seconds FCM asked to wait (429 with a Retry-After beyond retry.maxMs) */
  retryAfter?: number;
  attempts: number;
  error?: string;
}

export type SendTarget = { userId: string } | string | { endpoint: string } | StoredSubscription | SendTarget[];

export interface Push {
  store: PushStore;
  send(target: SendTarget, notification: PushNotification): Promise<SendResult[]>;
  subscribe(userId: string, subscription: { endpoint: string }): Promise<void>;
  unsubscribe(userId: string | null, subscription: { endpoint: string }): Promise<void>;
  routes(): { POST: (request: Request) => Promise<Response>; DELETE: (request: Request) => Promise<Response> };
  check(): { ok: boolean; env: string; text: string }[];
  close(): void;
  stats(): Record<string, { connects: number }>;
}

export declare function createPush(options: PushOptions): Push;
export declare function memoryStore(): PushStore & { rows: Map<string, StoredSubscription> };
/** Rows in a SQLite file through Node's built-in node:sqlite (Node 22.13+ / 23.4+): for a server whose disk stays
 *  (next start, a VPS, a Docker volume). Throws on Vercel / Netlify / AWS Lambda / Cloudflare Workers unless allowEphemeral,
 *  and for a file inside .next (output: 'standalone' runs from .next/standalone: pass an absolute path outside it). */
export declare function sqliteStore(path: string, options?: { allowEphemeral?: boolean }): PushStore & { close(): void };
export declare function apnsRequest(n: PushNotification, topic: string): { body: string; headers: Record<string, string> };
export declare function fcmMessage(n: PushNotification, token: string): Record<string, unknown>;
export declare function parseEndpoint(endpoint: string): { kind: 'apns' | 'fcm'; token: string; topic: string; environment: 'sandbox' | 'production'; project?: string };
export declare function formatEndpoint(e: { kind?: 'apns' | 'fcm'; token: string; topic: string; environment: string; project?: string }): string;
export declare function loadServiceAccount(v: unknown): { projectId: string; clientEmail: string; keyId?: string; tokenUri: string };

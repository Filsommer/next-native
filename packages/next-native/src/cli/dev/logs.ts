export interface LogEntry {
  /** Increasing sequence number; pass the last one seen as `since` to get only newer entries. */
  seq: number;
  time: string;
  /** `device` (the shell's log messages: the app's console and its native log, with the device name) or `next`
   *  (next dev's output and the session's notices about it). */
  source: 'device' | 'next';
  device?: string;
  /** Which shells the device line came from (`ios` / `android`); next dev's lines have none (`web`). */
  platform?: 'ios' | 'android';
  level: string;
  msg: string;
}

/** The last `capacity` log lines of a dev session, for agents (`GET /__nn/logs`, MCP `logs`). */
export class LogBuffer {
  private entries: LogEntry[] = [];
  private seq = 0;
  private readonly capacity: number;

  constructor(capacity = 1000) {
    this.capacity = capacity;
  }

  push(e: Omit<LogEntry, 'seq' | 'time'>): void {
    // ANSI colors and spinners from next dev are noise for agents; device text must not carry terminal escapes
    this.entries.push({ seq: ++this.seq, time: new Date().toISOString(), ...plainValues(e) });
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
  }

  /** Without `seq`: the newest `limit` lines. With it: the oldest `limit` lines after it, so the cursor misses none. */
  since(seq = 0, limit = 200): LogEntry[] {
    const newer = this.entries.filter((e) => e.seq > seq);
    return seq > 0 ? newer.slice(0, limit) : newer.slice(-limit);
  }
}

/**
 * `s` without terminal escape sequences (CSI such as colors, OSC such as window titles, hyperlinks or OSC 52 clipboard
 * writes) and other control characters but tab and newline: text from devices is printed to the developer's terminal.
 */
export function plainText(s: string): string {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]?|\x9b[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
}

/** `value` with plainText applied to every string in it (device data: log entries, agent results). */
export function plainValues<T>(value: T): T {
  if (typeof value === 'string') return plainText(value) as T;
  if (Array.isArray(value)) return value.map(plainValues) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [plainText(k), plainValues(v)])) as T;
  return value;
}

/**
 * Whether a log entry belongs to `which`: `ios` / `android` (the devices of that platform), `web` (next dev: server
 * output, browser requests' errors), else a device name (a case-insensitive substring) or id. `logs --follow --device`.
 */
export function matchesTarget(e: Pick<LogEntry, 'source' | 'device' | 'platform'>, which?: string): boolean {
  if (!which) return true;
  const w = which.toLowerCase();
  if (w === 'web' || w === 'next') return e.source === 'next';
  if (w === 'ios' || w === 'android') return e.source === 'device' && e.platform === w;
  return e.source === 'device' && !!e.device?.toLowerCase().includes(w);
}

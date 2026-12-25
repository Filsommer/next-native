import { EventEmitter } from 'node:events';
import type { TapWaitReport } from '../../compiler/tap-waits.ts';
import type { WebSocketConnection } from './ws.ts';

/** Server → device messages (SPEC §4.5). */
export type ServerMessage =
  | { type: 'styles' }
  | { type: 'islands' }
  | { type: 'islands-patch'; modules: string[]; code: string; url?: string }
  | { type: 'islands-error'; message: string }
  | { type: 'web'; modules?: string[]; changed?: string[]; css?: true } // the web islands page changed (SPEC §12); `modules`: only these are new; `changed`: a save changed these of its modules; `css`: only its CSS
  // the web islands page is being built again for these client modules (a route's first compile: new web islands, or
  // client modules their server children use); [] once that build ended. A held push naming one waits (island-page-white-flash)
  | { type: 'web-pending'; modules: string[] }
  | { type: 'reload' }
  | { type: 'navigate'; path: string }
  // a hint in the dev button's panel (badge only, never an error): `key` replaces the earlier one (a tap that waited)
  | { type: 'hint'; key: string; title: string; message: string }
  | { type: 'agent'; reqId: string; method: string; params: unknown };

/** Device → server messages. */
type DeviceMessage =
  | { type: 'hello'; device?: string; os?: string; app?: string; route?: string; native?: string }
  | { type: 'log'; level?: string; msg?: string }
  | { type: 'agent-result'; reqId: string; ok: boolean; result?: unknown; error?: string }
  // dev shells: a route request to next dev was sent or answered (`route`); `waiting`: requests still wait for their
  // answer's headers (dev/prewarm.ts holds off meanwhile)
  | { type: 'route-fetch'; route?: string; waiting?: boolean }
  // dev shells: a link on a screen (what a release build would prefetch), once per session: prewarmed first
  | { type: 'link'; route?: string }
  // dev shells: a navigation showed nothing for `ms` (held with nothing to show, next dev not compiling meanwhile):
  // the route's page pattern and segments (route table), the depth it swapped at (dev/tap-hints: V0 item 2)
  | { type: 'tap-wait'; route?: string; page?: string; segments?: string[]; depth?: number; ms?: number }
  | InspectorEvent;

/** The inspector's device events (SPEC §13): the page changed (`document`: another page), the user picked a node in
 *  the app, asked to open a source location in the editor, or to copy a prompt about a node (copy-element.ts). */
export type InspectorEvent =
  | { type: 'dom-changed'; document?: boolean; route?: string }
  | { type: 'inspect-node'; nodeId: number }
  | { type: 'copy-element'; nodeId: number }
  | { type: 'open-editor'; file: string; line?: number; column?: number };

export interface DeviceInfo {
  id: string;
  device?: string;
  os?: string;
  app?: string;
  route?: string;
  /** Android dev shells: the hash of the app's Kotlin the shell was built with (NNGenerated.kt), to tell a relaunch
   *  with a native edit from the one before it. */
  native?: string;
  connectedAt: string;
}

/** An agent call that failed for a reason with an HTTP meaning (404 no device, 504 timeout, 502 device error). */
export class AgentError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface Pending {
  deviceId: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/** Connected dev shells: broadcasts reload messages and relays agent requests (SPEC §4.10). */
export class DeviceHub extends EventEmitter<{ hello: [DeviceInfo]; log: [DeviceInfo, string, string]; gone: [DeviceInfo]; inspector: [DeviceInfo, InspectorEvent]; 'route-fetch': [DeviceInfo, string, boolean]; link: [DeviceInfo, string]; 'tap-wait': [DeviceInfo, TapWaitReport] }> {
  private devices = new Map<string, { info: DeviceInfo; ws: WebSocketConnection }>();
  private pending = new Map<string, Pending>();
  private seq = 0;
  /** How `dev` launched its shells (their CLI environment): `reload` relaunches them when none is connected. */
  readonly launchers: (() => Promise<unknown>)[] = [];

  /** Launches the session's shells again (a shell closed, or relaunched before the shell remembered its servers) and
   *  waits for the first hello; the devices that said hello by then. */
  async relaunch(timeoutMs = 60_000): Promise<DeviceInfo[]> {
    let timer: NodeJS.Timeout | undefined;
    let listener: (() => void) | undefined;
    const hello = new Promise<void>((resolve) => {
      listener = resolve;
      timer = setTimeout(resolve, timeoutMs);
      this.once('hello', listener);
    });
    try {
      await Promise.all(this.launchers.map((launch) => launch()));
      await hello;
    } finally {
      clearTimeout(timer);
      if (listener) this.off('hello', listener);
    }
    return this.list();
  }

  attach(id: string, ws: WebSocketConnection): void {
    this.devices.get(id)?.ws.close(); // a relaunched shell replaces its previous connection
    const entry = { info: { id, connectedAt: new Date().toISOString() } as DeviceInfo, ws };
    this.devices.set(id, entry);
    ws.on('message', (raw) => this.receive(entry.info, raw));
    ws.on('close', () => {
      if (this.devices.get(id) !== entry) return;
      this.devices.delete(id);
      for (const [reqId, p] of this.pending) {
        if (p.deviceId === id) this.settle(reqId, () => p.reject(new AgentError(502, `device ${id} disconnected`)));
      }
      this.emit('gone', entry.info);
    });
  }

  close(): void {
    for (const { ws } of this.devices.values()) ws.close(1001);
  }

  list(): DeviceInfo[] {
    return [...this.devices.values()].map((d) => d.info);
  }

  broadcast(msg: ServerMessage): number {
    for (const { ws } of this.devices.values()) ws.send(msg);
    return this.devices.size;
  }

  /** Sends `msg` to one device; false when it is not connected. */
  send(deviceId: string, msg: ServerMessage): boolean {
    const d = this.devices.get(deviceId);
    d?.ws.send(msg);
    return !!d;
  }

  /** Sends an agent request to one device (default: the most recently connected) and awaits its result. */
  call(method: string, params: unknown, deviceId?: string, timeoutMs = 15_000): Promise<unknown> {
    const target = deviceId ? this.devices.get(deviceId) : [...this.devices.values()].at(-1);
    if (!target) {
      return Promise.reject(new AgentError(404, deviceId ? `device ${deviceId} is not connected` : 'no device connected'));
    }
    const reqId = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settle(reqId, () => reject(new AgentError(504, `${method}: no answer within ${timeoutMs} ms`))), timeoutMs);
      this.pending.set(reqId, { deviceId: target.info.id, resolve, reject, timer });
      target.ws.send({ type: 'agent', reqId, method, params });
    });
  }

  private settle(reqId: string, fn: () => void): void {
    const p = this.pending.get(reqId);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(reqId);
    fn();
  }

  private receive(info: DeviceInfo, raw: string): void {
    let msg: DeviceMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'hello':
        Object.assign(info, { device: msg.device, os: msg.os, app: msg.app, route: msg.route, native: msg.native });
        this.emit('hello', info);
        break;
      case 'log':
        this.emit('log', info, msg.level ?? 'info', msg.msg ?? '');
        break;
      case 'agent-result': {
        const p = this.pending.get(msg.reqId);
        if (!p) break;
        this.settle(msg.reqId, () => (msg.ok ? p.resolve(msg.result) : p.reject(new AgentError(502, msg.error ?? 'agent call failed'))));
        break;
      }
      case 'route-fetch':
        this.emit('route-fetch', info, typeof msg.route === 'string' ? msg.route : '/', msg.waiting === true);
        break;
      case 'link':
        if (typeof msg.route === 'string') this.emit('link', info, msg.route);
        break;
      case 'tap-wait':
        if (typeof msg.route === 'string' && typeof msg.ms === 'number') {
          this.emit('tap-wait', info, { route: msg.route, ms: msg.ms, depth: typeof msg.depth === 'number' ? msg.depth : undefined,
            page: typeof msg.page === 'string' ? msg.page : undefined,
            segments: Array.isArray(msg.segments) && msg.segments.every((x) => typeof x === 'string') ? msg.segments : undefined });
        }
        break;
      case 'dom-changed':
      case 'inspect-node':
      case 'open-editor':
      case 'copy-element':
        this.emit('inspector', info, msg);
        break;
    }
  }
}

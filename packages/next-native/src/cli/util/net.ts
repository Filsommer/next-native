import { execFileSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import { UserError } from './log.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function isPortOpen(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });
}

/** Polls a TCP port (default every 15 ms) until something accepts connections. */
export async function waitForPort(port: number, timeoutMs: number, isAlive: () => boolean = () => true): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await isPortOpen(port))) {
    if (!isAlive()) throw new Error(`process exited before listening on port ${port}`);
    if (Date.now() > deadline) throw new Error(`nothing listening on port ${port} after ${timeoutMs} ms`);
    await sleep(15);
  }
}

/** Prefer Wi-Fi/Ethernet, skipping link-local USB tunnels and bridges. */
function lanAddresses(): string[] {
  const candidates = Object.entries(os.networkInterfaces())
    .flatMap(([name, addrs]) => (addrs ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
  const lan = candidates.filter((a) => a.name.startsWith('en'));
  return (lan.length ? lan : candidates.slice(0, 1)).map((a) => a.address);
}

export function lanAddress(): string | null {
  return lanAddresses()[0] ?? null;
}

function bonjourName(): string | null {
  try {
    const name = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', stdio: 'pipe', timeout: 1000 }).trim();
    return name ? name.toLowerCase() + '.local' : null;
  } catch { return null; }
}

/** CoreDevice's USB tunnel doesn't tell us the phone's Wi-Fi subnet. With multiple LAN addresses,
 * let iOS resolve the Mac's Bonjour name on the link it actually shares with the Mac. */
export function iphoneHost(phone: boolean, override?: string, localName = bonjourName): string | undefined {
  if (override !== undefined) {
    if (!phone) throw new UserError('--host requires ios --device (Android uses adb reverse)');
    if (!/^[a-z0-9][a-z0-9.-]*$/i.test(override) || !URL.canParse('http://' + override)) {
      throw new UserError('--host needs a hostname or IPv4 address without a scheme, port or path');
    }
    return new URL('http://' + override).hostname;
  }
  if (!phone) return undefined;
  const addresses = lanAddresses();
  const host = (addresses.length > 1 ? localName() : null) ?? addresses[0];
  if (!host) throw new UserError('no LAN address: connect this Mac to Wi-Fi or Ethernet, or pass --host');
  return host;
}

/** Whether a server on this Mac's `port` answers on its LAN address (what an iPhone reaches), null without one. Asked
 *  of the socket, not of next dev's lock: a plain `next dev` writes "hostname":"localhost" there while listening on all
 *  interfaces. */
export async function answersOnLan(port: number, host?: string): Promise<boolean | null> {
  // The Mac can resolve its own Bonjour name to loopback. Probe a LAN IP even in that case.
  const addresses = lanAddresses();
  const lan = host && net.isIPv4(host) ? addresses.find((a) => a === host) : addresses[0];
  return lan ? isPortOpen(port, lan) : null;
}

/** The first port from `start` up that nothing on this Mac listens on (127.0.0.1) and that a server can bind. */
export async function freePort(start: number, limit = 50): Promise<number> {
  for (let port = start; port < start + limit; port++) {
    if (await isPortOpen(port)) continue;
    const ok = await new Promise<boolean>((resolve) => {
      const s = net.createServer();
      s.once('error', () => resolve(false));
      s.listen(port, () => s.close(() => resolve(true)));
    });
    if (ok) return port;
  }
  throw new Error(`no free port in ${start}-${start + limit - 1}`);
}

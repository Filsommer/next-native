import net from 'node:net';
import os from 'node:os';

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

/**
 * The Mac's LAN IPv4 address, for physical devices that cannot reach the host's loopback: Wi-Fi /
 * Ethernet (`en*`) first, never link-local 169.254.x (the USB tunnel to a phone, Thunderbolt
 * bridges) since the app's traffic does not go through those.
 */
export function lanAddress(): string | null {
  const candidates = Object.entries(os.networkInterfaces())
    .flatMap(([name, addrs]) => (addrs ?? []).map((a) => ({ name, ...a })))
    .filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
  return (candidates.find((a) => a.name.startsWith('en')) ?? candidates[0])?.address ?? null;
}

/** Whether a server on this Mac's `port` answers on its LAN address (what an iPhone reaches), null without one. Asked
 *  of the socket, not of next dev's lock: a plain `next dev` writes "hostname":"localhost" there while listening on all
 *  interfaces. */
export async function answersOnLan(port: number): Promise<boolean | null> {
  const lan = lanAddress();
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

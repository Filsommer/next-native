import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { nnHome } from '../project.ts';
import type { SimDevice } from './simctl.ts';

/**
 * Which simulator a `dev ios` session runs on: every session claims its simulator
 * in `~/.next-native/sims/<udid>` (its pid), and a session without `--sim` never takes a simulator another live
 * session (any app) has claimed. A claim whose process is gone (or whose pid now belongs to a later process) is free.
 */
export interface SimClaim {
  pid: number;
  /** The process's start (ms since 1970): a pid reused by a later process does not hold the claim. */
  started: number;
  app: string;
}

const claimsDir = () => path.join(nnHome, 'sims');
const claimFile = (udid: string) => path.join(claimsDir(), udid);
const processStart = () => Math.round(Date.now() - process.uptime() * 1000);

export function readClaim(udid: string): SimClaim | undefined {
  try {
    return JSON.parse(fs.readFileSync(claimFile(udid), 'utf8')) as SimClaim;
  } catch {
    return undefined;
  }
}

/** The process holding `c` still runs: the pid is alive and started when the claim says (ps: 1 s resolution). */
export function claimLive(c: SimClaim): boolean {
  if (c.pid === process.pid) return Math.abs(c.started - processStart()) < 2000;
  try {
    process.kill(c.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  try {
    const lstart = Date.parse(execFileSync('ps', ['-o', 'lstart=', '-p', String(c.pid)], { encoding: 'utf8' }).trim());
    return Number.isNaN(lstart) || Math.abs(lstart - c.started) < 3000;
  } catch {
    return false; // ps lists no such process
  }
}

/** The live claim of another session on `udid`, if any. */
export function otherClaim(udid: string): SimClaim | undefined {
  const c = readClaim(udid);
  return c && c.pid !== process.pid && claimLive(c) ? c : undefined;
}

/** Claims `udid` for this process; the returned function releases it (only while it is still this process's). */
export function claimSim(udid: string, app: string): () => void {
  fs.mkdirSync(claimsDir(), { recursive: true });
  fs.writeFileSync(claimFile(udid), JSON.stringify({ pid: process.pid, started: processStart(), app } satisfies SimClaim) + '\n');
  return () => {
    if (readClaim(udid)?.pid === process.pid) fs.rmSync(claimFile(udid), { force: true });
  };
}

/** The simulator `dev ios` creates for an app: named after it, so its Simulator window says whose it is. */
export const appSimName = (appName: string) => `next-native · ${appName}`;

export interface DevSimChoice {
  /** The simulator to use; none: create one named `create`. */
  device?: SimDevice;
  create?: string;
  /** Why the remembered simulator was not used (gone, or claimed by another session). */
  note?: string;
}

/**
 * `dev ios` without `--sim`: the simulator this app used last (`remembered`), else one named after the app, else a new
 * one with that name (` 2`, ` 3`… when a same-named one is another session's). Never one `claimed` by another live
 * session.
 */
export function chooseDevSim(devices: SimDevice[], o: { remembered?: string; appName: string; claimed: (udid: string) => SimClaim | undefined }): DevSimChoice {
  const usable = devices.filter((d) => d.isAvailable && d.runtime.includes('.iOS-'));
  let note: string | undefined;
  if (o.remembered) {
    const last = usable.find((d) => d.udid === o.remembered);
    const c = last && o.claimed(last.udid);
    if (last && !c) return { device: last };
    note = last
      ? `${last.name} (${last.udid}), this app's last simulator, is in use by another next-native dev session (pid ${c!.pid}, ${c!.app})`
      : `this app's last simulator (${o.remembered}) no longer exists`;
  }
  const base = appSimName(o.appName);
  const named = (n: string) => n === base || (n.startsWith(`${base} `) && /^\d+$/.test(n.slice(base.length + 1)));
  const mine = usable.filter((d) => named(d.name) && !o.claimed(d.udid))
    .sort((a, b) => Number(b.state === 'Booted') - Number(a.state === 'Booted') || a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (mine[0]) return { device: mine[0], note };
  const taken = new Set(devices.map((d) => d.name));
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
  return { create: name, note };
}

/** `<app>/.next-native/simulator.json`: the simulator `dev ios` used last for this app. */
export function rememberedSim(out: string): string | undefined {
  try {
    return (JSON.parse(fs.readFileSync(path.join(out, 'simulator.json'), 'utf8')) as { udid?: string }).udid;
  } catch {
    return undefined;
  }
}

export function rememberSim(out: string, device: SimDevice): void {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'simulator.json'), JSON.stringify({ udid: device.udid, name: device.name }, null, 2) + '\n');
}

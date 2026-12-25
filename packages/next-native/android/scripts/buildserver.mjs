// The persistent compile JVM (buildserver/NNBuildServer.java): `startBuildServer`
// compiles the server once into the cache (javac against the toolchain's kotlin-compiler.jar and d8.jar), starts it and
// warms kotlinc up; `buildServerRun` sends it one kotlinc or d8 call. build-direct.mjs uses it for every kotlinc and d8
// step when NN_BUILD_SERVER=<port>:<token> is set, which `next-native dev android` does for its app-Kotlin rebuilds. The
// server runs only requests that start with its token (random per server, given in its environment: not on a command
// line ps shows): any local process may connect to 127.0.0.1, and kotlinc / d8 write files where they are told.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renameInPlace, tool } from './toolchain.mjs';

const SOURCE = fileURLToPath(new URL('./buildserver/NNBuildServer.java', import.meta.url));

/** kotlinc's home (`…/kotlinc`) and its compiler jar, from the toolchain's `kotlinc` script. */
function kotlinHome(tc) {
  const home = path.resolve(path.dirname(tc.kotlinc), '..');
  return { home, jar: path.join(home, 'lib/kotlin-compiler.jar') };
}

/** Compiles NNBuildServer.java once per source and toolchain into `cacheDir`; the classes directory. */
function compileServer(tc, cacheDir, run) {
  const { jar } = kotlinHome(tc);
  const key = crypto.createHash('sha256').update(fs.readFileSync(SOURCE)).update(jar).update(String(fs.statSync(jar).size))
    .update(tc.d8jar).update(String(fs.statSync(tc.d8jar).size)).digest('hex').slice(0, 16);
  const dir = path.join(cacheDir, `buildserver-${key}`);
  if (fs.existsSync(path.join(dir, 'NNBuildServer.class'))) {
    try { fs.utimesSync(dir, new Date(), new Date()); } catch {} // last use, for the CLI's cache size cap (src/cli/util/cache.ts)
    return Promise.resolve(dir);
  }
  const tmp = fs.mkdtempSync(path.join(cacheDir, 'buildserver-tmp-'));
  return run(tool(path.join(tc.javaHome, 'bin/javac')), ['-nowarn', '-cp', [jar, tc.d8jar].join(path.delimiter), '-d', tmp, SOURCE]).then(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    renameInPlace(tmp, dir);
    return dir;
  });
}

/**
 * Starts the build server; resolves once it listens (and, with `warm`, once kotlinc compiled a one-line file in it;
 * `warm()` does that later). The server exits with this process (its stdin is our pipe). `{port, warmMs, warm(), stop()}`.
 */
export async function startBuildServer(tc, { cacheDir, run, heap = '1536m', warm = true }) {
  const classes = await compileServer(tc, cacheDir, run);
  const { home, jar } = kotlinHome(tc);
  const token = crypto.randomBytes(24).toString('hex');
  const child = spawn(tc.java, [`-Xmx${heap}`, '-XX:+UseParallelGC', '-Xss8m', `-Dnn.kotlinHome=${home}`, '-cp', [jar, tc.d8jar, classes].join(path.delimiter), 'NNBuildServer'],
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NN_BUILD_SERVER_TOKEN: token } });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
      const m = /NN_BUILD_SERVER (\d+)/.exec(out);
      if (m) resolve(Number(m[1]));
    });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => reject(new Error(`build server exited (${code}): ${err.slice(-500)}`)));
    child.on('error', reject);
  });
  child.unref();
  child.stdout.unref?.();
  child.stderr.unref?.();
  const server = {
    port,
    /** what NN_BUILD_SERVER and buildServerRun take */
    address: `${port}:${token}`,
    warmMs: null,
    stop: () => { child.stdin.end(); child.kill(); },
    /** The first in-process compile pays for class loading and the JIT: a one-line file, so the developer's first
     *  edit does not (a shell build through the server warms it up as well). */
    async warm() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nn-buildserver-warm-'));
      try {
        fs.writeFileSync(path.join(dir, 'Warm.kt'), 'package nn.warm\nobject Warm { fun f(x: Int) = listOf(x).map { it + 1 } }\n');
        const t0 = performance.now();
        const r = await buildServerRun(server.address, 'kotlinc', [path.join(dir, 'Warm.kt'), '-d', path.join(dir, 'out.jar'), '-no-reflect', '-jvm-target', '11', '-nowarn']);
        server.warmMs = Math.round(performance.now() - t0);
        if (r.code !== 0) throw new Error(`build server warm-up failed: ${r.output.slice(-500)}`);
        return server.warmMs;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
  if (warm) await server.warm();
  return server;
}

/** One tool call on the server at `address` (`<port>:<token>`): `{code, output, ms}` (ms: the server's own time). */
export function buildServerRun(address, tool, args) {
  const [port, token] = String(address).split(':');
  // one line per argument: a line break would make it several (a flag the caller did not pass)
  if ([tool, ...args].some((a) => /[\r\n]/.test(a))) return Promise.reject(new Error(`build server: ${tool}: an argument with a line break (${JSON.stringify([tool, ...args].find((a) => /[\r\n]/.test(a)))})`));
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port: Number(port), host: '127.0.0.1' });
    const chunks = [];
    socket.on('connect', () => socket.write([token ?? '', tool, ...args, '', ''].join('\n')));
    socket.on('data', (d) => chunks.push(d));
    socket.on('error', reject);
    socket.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const nl = text.indexOf('\n');
      if (nl < 0) return reject(new Error(`build server: no answer to ${tool}`));
      const output = text.slice(nl + 1);
      const ms = Number(/NN_BUILD_SERVER_MS (\d+)/.exec(output)?.[1] ?? NaN);
      resolve({ code: Number(text.slice(0, nl)), output: output.replace(/NN_BUILD_SERVER_MS \d+\n?$/, ''), ms });
    });
  });
}

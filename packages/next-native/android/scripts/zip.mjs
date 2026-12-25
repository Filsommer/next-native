// zip / unzip in Node for hosts without Info-ZIP (Windows ships neither; macOS and most Linux have both and keep using
// them: build-direct.mjs `zipTool`). Only what the Android build asks of them: `zip -X -D -r` (files only, no extra
// fields; stored or deflated at a level; `-i` / `-x` patterns) appended to an existing archive, and `unzip -o [-x]`
// into a folder or one entry's bytes. Patterns match like Info-ZIP's: `*` also crosses `/`. No zip64 (an APK's limit).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const glob = (pats) => pats?.length ? new RegExp(`^(?:${pats.map((p) => p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('|')})$`) : null;

/** The central directory of `buf`: entries `{ name, method, crc, csize, size, offset, raw }` (raw: its record). */
function entries(buf, label) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error(`${label}: not a zip file`);
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error(`${label}: zip64 archives are not supported`);
  const out = [];
  for (let i = 0, p = cdOffset; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`${label}: bad central directory`);
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), c = buf.readUInt16LE(p + 32);
    out.push({ name: buf.toString('utf8', p + 46, p + 46 + n), method: buf.readUInt16LE(p + 10), crc: buf.readUInt32LE(p + 16),
      csize: buf.readUInt32LE(p + 20), size: buf.readUInt32LE(p + 24), offset: buf.readUInt32LE(p + 42), raw: buf.subarray(p, p + 46 + n + x + c) });
    p += 46 + n + x + c;
  }
  return { list: out, cdOffset };
}

function data(buf, e) {
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const bytes = buf.subarray(start, start + e.csize);
  if (e.method === 0) return bytes;
  if (e.method === 8) return zlib.inflateRawSync(bytes);
  throw new Error(`${e.name}: compression method ${e.method} is not supported`);
}

/** `unzip -q -o file -d outDir [patterns] [-x exclude…]`: every file entry (directories implied).
 *  @param {string} file @param {string} outDir @param {{ include?: string[] | null, exclude?: string[] | null }} [o] */
export function unzipTo(file, outDir, { include = null, exclude = null } = {}) {
  const buf = fs.readFileSync(file);
  const inc = glob(include), exc = glob(exclude);
  for (const e of entries(buf, file).list) {
    if (e.name.endsWith('/') || (inc && !inc.test(e.name)) || (exc && exc.test(e.name))) continue;
    if (e.name.split(/[\\/]/).includes('..') || path.isAbsolute(e.name) || /^[A-Za-z]:/.test(e.name)) throw new Error(`${file}: entry ${e.name} leaves the folder`);
    const to = path.join(outDir, e.name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data(buf, e));
  }
}

/** `unzip -p file name`: one entry's bytes. @param {string} file @param {string} name @returns {Buffer} */
export function unzipEntry(file, name) {
  const buf = fs.readFileSync(file);
  const e = entries(buf, file).list.find((x) => x.name === name);
  if (!e) throw new Error(`${file}: no ${name}`);
  return data(buf, e);
}

/** Files under `cwd/rel` (symlinks and junctions followed, as zip -r does), as `/` paths relative to `cwd`. */
function walk(cwd, rel, out = []) {
  const st = fs.statSync(path.join(cwd, rel));
  if (!st.isDirectory()) out.push(rel.split(path.sep).join('/'));
  else for (const d of fs.readdirSync(path.join(cwd, rel)).sort()) walk(cwd, path.join(rel, d), out);
  return out;
}

/**
 * `zip -q -X -D -<level> -r zipFile <paths…> [-i include…] [-x exclude…]` run in `cwd`: adds (or replaces) the files, the
 * archive created when missing. Returns how many files it added (Info-ZIP exits 12 for none).
 * @param {string} zipFile @param {string} cwd @param {string[]} paths
 * @param {{ level?: number, include?: string[] | null, exclude?: string[] | null }} [o]
 */
export function zipAdd(zipFile, cwd, paths, { level = 6, include = null, exclude = null } = {}) {
  const inc = glob(include), exc = glob(exclude);
  const names = paths.flatMap((p) => walk(cwd, p)).filter((n) => (!inc || inc.test(n)) && !(exc && exc.test(n)));
  const old = fs.existsSync(zipFile) ? fs.readFileSync(zipFile) : null;
  const { list, cdOffset } = old ? entries(old, zipFile) : { list: [], cdOffset: 0 };
  const adding = new Set(names);
  const parts = [old ? old.subarray(0, cdOffset) : Buffer.alloc(0)];
  let offset = cdOffset;
  const central = list.filter((e) => !adding.has(e.name)).map((e) => e.raw);
  for (const name of names) {
    const bytes = fs.readFileSync(path.join(cwd, name));
    const crc = zlib.crc32(bytes);
    let method = 0, body = bytes;
    if (level > 0) {
      const d = zlib.deflateRawSync(bytes, { level });
      if (d.length < bytes.length) { method = 8; body = d; }
    }
    const n = Buffer.from(name, 'utf8');
    const flags = /[^\x20-\x7e]/.test(name) ? 0x0800 : 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(method ? 20 : 10, 4); head.writeUInt16LE(flags, 6); head.writeUInt16LE(method, 8);
    head.writeUInt16LE(0, 10); head.writeUInt16LE(0x21, 12); // 1980-01-01 00:00: no host times in the archive
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(bytes.length, 22); head.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); head.copy(cd, 6, 4, 30); cd.writeUInt32LE(offset, 42);
    if (offset + head.length + n.length + body.length > 0xffffffff) throw new Error(`${zipFile}: over 4 GB (zip64 is not supported)`);
    parts.push(head, n, body);
    central.push(Buffer.concat([cd, n]));
    offset += head.length + n.length + body.length;
  }
  if (central.length > 0xfffe) throw new Error(`${zipFile}: too many entries (zip64 is not supported)`);
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(zipFile, Buffer.concat([...parts, cd, end]));
  return names.length;
}

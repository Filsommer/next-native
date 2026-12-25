// A kotlinc jar is checked before build-direct.mjs publishes it into the shared cache, and again when a build takes it
// from there. kotlinc has written a complete but empty class under load: a
// 90-byte `NNGridCpp$Companion.class` (this/super only: no fields, no methods, no attributes) where a fresh compile
// has 31,874 bytes; the APK built from it died at launch with NoSuchMethodError. Such a class parses, so the check is
// the shape every class kotlinc emits has: it parses to its last byte, carries at least one attribute (SourceFile) and
// kotlin's @Metadata. Also caught: a truncated or unreadable jar, a jar without classes, a missing expected class.
//
//   node jar-check.mjs <jar>…                 exit 1 and one line per bad jar
//   node jar-check.mjs --cache <dir> [--move <dir>]   every kt-*.jar in a cache dir (bad ones moved away with --move)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

/** The entries of a zip file: [{name, data}] (stored or deflated). Throws on a truncated or malformed zip. */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end of central directory (truncated jar)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  /** @type {{name: string, data: Buffer}[]} */
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`bad central directory entry ${n}`);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header: ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    if (raw.length !== csize) throw new Error(`truncated entry: ${name}`);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error(`unknown compression ${method}: ${name}`);
    if (data.length !== usize) throw new Error(`size mismatch: ${name}`);
    entries.push({ name, data });
  }
  return entries;
}

const CP_SIZE = { 3: 4, 4: 4, 5: 8, 6: 8, 7: 2, 8: 2, 9: 4, 10: 4, 11: 4, 12: 4, 15: 3, 16: 2, 17: 4, 18: 4, 19: 2, 20: 2 };

/** Why a class file is not one kotlinc writes, or null: it must parse to its last byte, have an attribute and @Metadata. */
export function classProblem(b) {
  try {
    if (b.length < 10 || b.readUInt32BE(0) !== 0xcafebabe) return 'no class magic';
    const cpCount = b.readUInt16BE(8);
    let p = 10;
    let metadata = false;
    for (let i = 1; i < cpCount; i++) {
      const tag = b[p];
      if (tag === 1) {
        const len = b.readUInt16BE(p + 1);
        if (b.toString('latin1', p + 3, p + 3 + len) === 'Lkotlin/Metadata;') metadata = true;
        p += 3 + len;
      } else if (CP_SIZE[tag]) {
        p += 1 + CP_SIZE[tag];
        if (tag === 5 || tag === 6) i++;
      } else return `bad constant pool tag ${tag}`;
    }
    p += 6; // access, this, super
    p += 2 + 2 * b.readUInt16BE(p); // interfaces
    const attributes = () => {
      const n = b.readUInt16BE(p);
      p += 2;
      for (let i = 0; i < n; i++) p += 6 + b.readUInt32BE(p + 2);
      return n;
    };
    for (let members = 0; members < 2; members++) { // fields, methods
      const n = b.readUInt16BE(p);
      p += 2;
      for (let i = 0; i < n; i++) { p += 6; attributes(); }
    }
    const classAttributes = attributes();
    if (p !== b.length) return `${b.length - p} bytes left after the class (truncated or corrupt)`;
    if (!classAttributes) return 'no attributes (an empty class, not kotlinc output)';
    if (!metadata) return 'no kotlin @Metadata';
    return null;
  } catch (e) {
    return `truncated (${e.code ?? e.message})`;
  }
}

/**
 * The problems of a kotlinc jar (empty when it is good); `expect`: class names (dev/x/Y) it must contain.
 * @param {string} file
 * @param {{expect?: string[]}} [options]
 * @returns {string[]}
 */
export function checkJar(file, { expect = [] } = {}) {
  let entries;
  try {
    entries = readZip(fs.readFileSync(file));
  } catch (e) {
    return [`${path.basename(file)}: ${e.message}`];
  }
  const classes = entries.filter((e) => e.name.endsWith('.class'));
  /** @type {string[]} */
  const problems = [];
  if (!classes.length) problems.push('no classes');
  for (const c of classes) {
    const why = classProblem(c.data);
    if (why) problems.push(`${c.name} (${c.data.length} bytes): ${why}`);
  }
  const names = new Set(classes.map((c) => c.name.slice(0, -'.class'.length)));
  for (const e of expect) if (!names.has(e)) problems.push(`missing ${e}.class`);
  return problems;
}

/**
 * The classes kotlinc must write for `sources`: each file's package + every top-level class/object/interface name
 * (nested and file-facade classes are not listed). A quick text scan; enough to catch a jar that lacks a whole class.
 */
export function expectedClasses(sources) {
  /** @type {string[]} */
  const out = [];
  for (const f of sources) {
    const text = fs.readFileSync(f, 'utf8');
    const pkg = /^\s*package\s+([\w.]+)/m.exec(text)?.[1]?.replace(/\./g, '/');
    const re = /^(?:(?:public|internal|private|abstract|open|sealed|data|enum|annotation|value|inline|fun|final)\s+)*(?:class|object|interface)\s+(\w+)/gm;
    for (let m; (m = re.exec(text));) out.push(pkg ? `${pkg}/${m[1]}` : m[1]);
  }
  return out;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = (flag) => { const i = args.indexOf(flag); return i < 0 ? null : args.splice(i, 2)[1]; };
  const cache = at('--cache');
  const move = at('--move');
  const jars = cache ? fs.readdirSync(cache).filter((f) => /^kt-.*-[0-9a-f]{16}\.jar$/.test(f)).map((f) => path.join(cache, f)) : args;
  let bad = 0;
  for (const j of jars) {
    const problems = checkJar(j);
    if (!problems.length) continue;
    bad++;
    console.log(`BAD ${j}: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` (+${problems.length - 3})` : ''}`);
    if (move) { fs.mkdirSync(move, { recursive: true }); fs.renameSync(j, path.join(move, path.basename(j))); }
  }
  console.log(`${jars.length} jars checked, ${bad} bad`);
  process.exit(bad ? 1 : 0);
}

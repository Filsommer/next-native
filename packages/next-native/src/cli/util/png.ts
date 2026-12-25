import zlib from 'node:zlib';

/** 8-bit pixels, rows top-down, RGB or RGBA (not premultiplied). */
export interface Pixels { width: number; height: number; channels: 3 | 4; data: Buffer }

/** An 8-bit RGB / RGBA PNG, not interlaced (what `adb screencap`, `simctl io screenshot` and most icons are), decoded;
 *  null for any other kind (palette, grey, 16-bit, interlaced). */
export function decodePng(png: Buffer): Pixels | null {
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47) return null;
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), depth = png[24], type = png[25], interlace = png[28];
  const channels = type === 6 ? 4 : type === 2 ? 3 : 0;
  if (depth !== 8 || !channels || interlace) return null;
  // the IDAT data, unfiltered (filters 0–4, PNG §9)
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at), kind = png.toString('latin1', at + 4, at + 8);
    if (kind === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = w * channels, px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[row + x - channels] : 0, b = y ? px[row - stride + x] : 0, c = x >= channels && y ? px[row - stride + x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
      px[row + x] = (raw[src + x] + pred) & 255;
    }
  }
  return { width: w, height: h, channels, data: px };
}

/** Pixels as a PNG (filter 0 rows, zlib's default level). */
export function encodePng(p: Pixels): Buffer {
  const stride = p.width * p.channels, rows = Buffer.alloc((stride + 1) * p.height);
  for (let y = 0; y < p.height; y++) p.data.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (kind: string, data: Buffer) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(kind, 'latin1'), data]);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(p.width, 0);
  ihdr.writeUInt32BE(p.height, 4);
  ihdr.set([8, p.channels === 4 ? 6 : 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * An 8-bit RGB / RGBA PNG scaled down to `width` pixels by area averaging (colour weighted by alpha, so transparent
 * pixels' colour does not fringe an icon's edge); other PNGs and widths not below the image's are returned as they are.
 * For the platform captures of `screenshot --scale` and the Android launcher icon off macOS (no image tool on Linux hosts).
 */
export function scalePng(png: Buffer, width: number): Buffer {
  const d = decodePng(png);
  if (!d || !(width > 0) || Math.round(width) >= d.width) return png;
  const { width: w, height: h, channels, data: px } = d, stride = w * channels;
  // area average: each output pixel is the mean of the source pixels its square covers
  const ow = Math.round(width), oh = Math.max(1, Math.round((h * ow) / w)), sx = w / ow, sy = h / oh;
  const out = Buffer.alloc(ow * channels * oh);
  for (let y = 0; y < oh; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < ow; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx)), n = (y1 - y0) * (x1 - x0);
      let alpha = 0;
      if (channels === 4) for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) alpha += px[yy * stride + xx * 4 + 3];
      for (let ch = 0; ch < channels; ch++) {
        let sum = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
          const at = yy * stride + xx * channels;
          sum += channels === 4 && ch < 3 ? px[at + ch] * px[at + 3] : px[at + ch];
        }
        out[(y * ow + x) * channels + ch] = Math.round(channels === 4 && ch < 3 ? (alpha ? sum / alpha : 0) : sum / n);
      }
    }
  }
  return encodePng({ width: ow, height: oh, channels, data: out });
}

/**
 * Pixel size from an image's header: PNG, JPEG (its SOF marker), GIF, WebP (VP8, VP8L, VP8X); null for anything else
 * (HEIC, AVIF, TIFF…). What sips reports as pixelWidth / pixelHeight, without sips (Linux and Windows hosts).
 */
export function imageSizeOf(b: Buffer): { width: number; height: number } | null {
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR') return ok(b.readUInt32BE(16), b.readUInt32BE(20));
  if (b.length >= 10 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return ok(b.readUInt16LE(6), b.readUInt16LE(8));
  if (b.length >= 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    if (kind === 'VP8L' && b[20] === 0x2f) {
      const bits = b.readUInt32LE(21);
      return ok((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (kind === 'VP8X') return ok(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
    return null;
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    // markers until a start-of-frame (SOF0-15 but DHT c4, JPG c8, DAC cc): its height and width
    for (let at = 2; at + 9 < b.length; ) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1];
      if (marker === 0xff) { at++; continue; }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return ok(b.readUInt16BE(at + 7), b.readUInt16BE(at + 5));
      at += 2 + b.readUInt16BE(at + 2);
    }
  }
  return null;
}

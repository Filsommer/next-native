// What a test needs of the host: iOS's tools (Xcode, plutil, sips, ditto) exist on macOS only; the Android side and the
// rest run on Linux too.
import { encodePng } from '../util/png.ts';

/** `{ skip: macOnly }`: the reason on Linux / Windows, false on macOS. */
export const macOnly: string | false = process.platform !== 'darwin' && 'macOS only (Xcode, plutil, sips, ditto)';

/** A w × h PNG of one RGBA colour (no image tool needed). */
export function solidPng(w: number, h = w, rgba: [number, number, number, number] = [255, 255, 255, 255]): Buffer {
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  return encodePng({ width: w, height: h, channels: 4, data });
}

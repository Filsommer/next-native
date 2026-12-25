// Islands implementation: the `Image` module (ios/ImageModule.swift, android/ImageModule.kt) reads the Blob through an
// object URL (a picked file's own copy, or the Blob's bytes written once), writes the result to the runtime's file
// cache and answers its path; the bytes come back through `__nnWeb.readFile` (no base64) and the file is deleted.
import { resolveOptions, type ResizeImageOptions } from './types';

interface Bridge {
  __nnModules: { call(module: string, method: string, ...args: unknown[]): Promise<unknown> };
  __nnWeb: { readFile(path: string): Uint8Array<ArrayBuffer> };
}
const g = globalThis as unknown as Bridge;

export async function resizeImage(image: Blob, options?: ResizeImageOptions): Promise<Blob> {
  // only the bounds given: a binary older than maxWidth / maxHeight reads maxSide or its own default 1600
  const o = resolveOptions(options);
  const url = URL.createObjectURL(image);
  try {
    const out = await g.__nnModules.call('Image', 'resize', url, o) as { path: string; type: string };
    const bytes = g.__nnWeb.readFile(out.path);
    g.__nnModules.call('Image', 'delete', out.path).catch(() => {});
    return new Blob([bytes], { type: out.type });
  } finally {
    URL.revokeObjectURL(url);
  }
}

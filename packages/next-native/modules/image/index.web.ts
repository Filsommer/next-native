// Web implementation: createImageBitmap (EXIF orientation applied: `imageOrientation: 'from-image'`, the default) at
// the target size with `resizeQuality: 'high'`, drawn on a canvas and encoded with toBlob. Nothing is copied from the
// file (a canvas has no metadata).
import { fitSize, resolveOptions, type ResizeImageOptions } from './types';

const encode = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

export async function resizeImage(image: Blob, options?: ResizeImageOptions): Promise<Blob> {
  const { type, quality, ...bounds } = resolveOptions(options);
  const full = await createImageBitmap(image).catch(() => {
    throw Object.assign(new Error('resizeImage: the picture cannot be decoded'), { code: 'E_DECODE' });
  });
  const [width, height] = fitSize(full.width, full.height, bounds);
  let bitmap = full;
  if (width !== full.width || height !== full.height) {
    // Chrome and Firefox scale here with a better filter than drawImage's; Safari ignores the options (drawImage scales)
    bitmap = await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' }).catch(() => full);
    if (bitmap !== full) full.close();
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  let blob = await encode(canvas, type, quality);
  // a browser that cannot write `type` answers PNG (Safari's WebP): a JPEG instead, as natively
  if (blob && blob.type !== type) blob = await encode(canvas, 'image/jpeg', quality);
  if (!blob) throw Object.assign(new Error('resizeImage: the picture cannot be encoded'), { code: 'E_ENCODE' });
  return blob;
}

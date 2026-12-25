// `@next-native/core/image`: shrink a photo before uploading it, without a canvas (SPEC §4.9). TypeScript resolves the
// package's "types" condition to this file; bundles get index.native.ts (islands, condition "next-native": ImageIO on
// iOS, ImageDecoder + Bitmap.compress on Android; the component stays native) or index.web.ts (Next's web build:
// createImageBitmap + a canvas).

export type ResizeImageType = 'image/jpeg' | 'image/webp' | 'image/png';

export interface ResizeImageOptions {
  /** the longest side of the result in px, a whole number (a fraction is cut: 1000.6 → 1000, on every platform); a
   *  smaller picture keeps its size (never upscaled). Default 1600 when neither `maxWidth` nor `maxHeight` is given. */
  maxSide?: number;
  /** the result's width at most, in px (whole, as maxSide): what expo-image-manipulator's `resize: { width }` does for
   *  a picture wider than that (a portrait photo at maxWidth 1280 is 1280 × 1707; maxSide 1280 would give 960 × 1280).
   *  Never upscaled; with `maxSide` / `maxHeight` the tightest bound wins. */
  maxWidth?: number;
  /** the result's height at most, in px; as `maxWidth`. */
  maxHeight?: number;
  /** the format asked for. Default `image/jpeg`. Where it cannot be written (WebP on iOS and in Safari) the result is
   *  a JPEG: read the Blob's `type`. */
  type?: ResizeImageType;
  /** 0…1 for JPEG and WebP (as canvas.toBlob's). Default 0.85. */
  quality?: number;
}

/** Decodes `image` (a picked File, a fetched Blob: JPEG, PNG, HEIC, AVIF, WebP… whatever the platform decodes), applies
 *  its EXIF orientation, scales it down to fit `maxSide` / `maxWidth` / `maxHeight` and encodes it again. The result
 *  carries no metadata (no EXIF, no GPS, no orientation tag; iOS and Android embed the picture's colour profile when
 *  it is not sRGB, the web converts to sRGB). Rejects with `E_DECODE` when the platform cannot decode it. */
export declare function resizeImage(image: Blob, options?: ResizeImageOptions): Promise<Blob>;

export const DEFAULT_OPTIONS = { maxSide: 1600, type: 'image/jpeg', quality: 0.85 } as const;

/** The bounds of the result in whole px; an absent one does not limit. */
export type FitBounds = Pick<ResizeImageOptions, 'maxSide' | 'maxWidth' | 'maxHeight'>;
export type ResolvedOptions = FitBounds & Required<Pick<ResizeImageOptions, 'type' | 'quality'>>;

/** The options both implementations use. The bounds become whole numbers here, once: the native modules read them as
 *  integers (NSNumber.intValue, Double.toInt()), so a fraction the web's fitSize kept gave a 1 px wider web result.
 *  maxSide defaults to 1600 only when no bound is given (`{ maxWidth: 1280 }` alone is not also cut to 1600). */
export function resolveOptions(options?: ResizeImageOptions): ResolvedOptions {
  const { maxSide, maxWidth, maxHeight, type = DEFAULT_OPTIONS.type, quality = DEFAULT_OPTIONS.quality } = options ?? {};
  const bounds = maxWidth == null && maxHeight == null ? { maxSide: maxSide ?? DEFAULT_OPTIONS.maxSide } : { maxSide, maxWidth, maxHeight };
  const o: ResolvedOptions = { type, quality };
  for (const [k, v] of Object.entries(bounds)) if (v != null) o[k as keyof FitBounds] = Math.max(1, Math.floor(v)); // absent keys stay absent
  return o;
}

/** The target size: the largest that fits every bound (`maxSide` the longest side, `maxWidth`, `maxHeight`), the side
 *  the tightest bound sets exact and the other rounded, never upscaled, at least 1 px. Whole-number bounds are never
 *  exceeded by the rounding. Both native twins compute the same (ios/ImageModule.swift, android/ImageModule.kt). */
export function fitSize(width: number, height: number, { maxSide, maxWidth, maxHeight }: FitBounds): [number, number] {
  const k = Math.min(1, maxSide == null ? 1 : maxSide / Math.max(width, height),
    maxWidth == null ? 1 : maxWidth / width, maxHeight == null ? 1 : maxHeight / height);
  return [Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k))];
}

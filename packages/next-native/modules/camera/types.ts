// `@next-native/core/camera`. TypeScript resolves the package's "types" condition to this file; bundles get
// index.native.ts (islands, condition "next-native") or index.web.ts (Next's web build).

export interface Photo {
  /** iOS / Android: file:// URL of a downsampled JPEG in the app's cache directory (`fetch(uri).then((r) => r.blob())`
   *  reads it: fetch loads file: URLs there only); web: blob: object URL */
  uri: string;
  width: number;
  height: number;
  source: 'camera' | 'library';
}

export interface TakePhotoOptions {
  /** open the photo library when no camera is available (simulator, desktop browser). Default true. */
  fallbackToLibrary?: boolean;
  /** longest side in px after downsampling (native only). Default 1024. */
  maxSize?: number;
}

export interface CameraModule {
  isAvailable(): Promise<boolean>;
  /** resolves null when the user cancels */
  takePhoto(options?: TakePhotoOptions): Promise<Photo | null>;
}

export declare const Camera: CameraModule;

export const DEFAULT_OPTIONS: Required<TakePhotoOptions> = { fallbackToLibrary: true, maxSize: 1024 };

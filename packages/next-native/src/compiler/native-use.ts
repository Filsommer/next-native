// What a release build compiles in of the native code every app would otherwise get (binary-size-pass): the framework's
// modules the app's client code calls, and the camera. Read from the release bundle (after tree shaking: an import no
// component uses counts for nothing), so it is what this binary's first deployment runs. A later deployment that starts to
// call a module left out gets E_NO_MODULE / hasNative() false, as with any native module newer than the binary (SPEC §15.4).
// Dev and debug builds compile everything in: adding an import needs no new shell.
import fs from 'node:fs';
import path from 'node:path';
import { appSources } from './client-modules.ts';
import { nativePackages } from './native-packages.ts';
import { readPack } from './web-islands.ts';
import { BARCODE_MARK } from './web-apis.ts';

export interface NativeUse {
  /** the JS names ("Camera", "SecureStore"…) of the modules the client code calls, as a test */
  calls(module: string): boolean;
  /** the app can open the camera: the Camera module, a file input (its `capture`; a web view's file menu offers the camera),
   *  an iframe, or the app's own / its packages' Swift */
  camera: boolean;
  /** the islands bundle's code names BarcodeDetector (web/barcode.js kept with its mark: web-apis.ts): an Android
   *  release links its decoder (cli/android/barcode.ts) */
  barcode: boolean;
  /** the client code calls @next-native/core/app-store's requestReview (the AppStore module and the method's name, kept
   *  only when the export is used): an Android release links Play In-App Review (cli/android/play-review.ts) */
  review: boolean;
}

/** web/barcode.js' decoderMark: in its chunk when that was kept for code naming BarcodeDetector (not the pruned stub,
 *  nor a chunk kept for ImageBitmap alone: web-apis.ts) */
export { BARCODE_MARK } from './web-apis.ts';

// any quote, a minifier picks them; `type: "file"` / `type="file"` / setAttribute("type", "file")
const FILE_INPUT = /\btype["'`]?\s*[:=,]\s*\{?\s*\\?["'`]file\\?["'`]/;
// jsx("iframe", …), ["$","iframe"…, <iframe, createElement("iframe")
const IFRAME = /<iframe\b|\(\s*["'`]iframe["'`]|"\$","iframe"/i;
const CAMERA_SWIFT = /\bAVCapture|\bUIImagePicker|\bPHPhotoLibrary|\bVNDocumentCamera|\bDataScannerViewController/;

const files = (dir: string, ext: RegExp) => (fs.existsSync(dir)
  ? (fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }) as string[]).filter((f) => ext.test(f)).map((f) => path.join(dir, f)) : []);

export function nativeUse(projectDir: string, bundleDir: string): NativeUse {
  const read = (f: string) => fs.readFileSync(f, 'utf8');
  // the web islands' chunks: a release bundle has them in no .js file, only in web/islands.pack (zlib blocks; web-islands.ts packChunks)
  const web = path.join(bundleDir, 'web');
  const packed = fs.existsSync(path.join(web, 'islands.pack')) ? [...readPack(web).values()].map(String) : [];
  const client = [...files(bundleDir, /\.(m?js|html)$/).map(read), ...packed];
  // `.call("Camera", …)`, callNative("Camera", …); not createLucideIcon("Camera", [...])
  const calls = (m: string) => { const re = new RegExp(`\\(\\s*(["'\`])${m}\\1\\s*,(?!\\s*\\[)`); return client.some((c) => re.test(c)); };
  // server components' markup is not in the bundle's JS: the app's own sources too
  const all = () => [...client, ...appSources(projectDir).map(read)];
  const swift = () => [path.join(projectDir, 'native', 'ios'), ...nativePackages(projectDir).flatMap((k) => (k.ios.sources ? [k.ios.sources] : []))]
    .flatMap((d) => files(d, /\.swift$/)).map(read);
  const review = calls('AppStore') && client.some((c) => /(["'`])requestReview\1/.test(c));
  return { calls, review, barcode: client.some((c) => c.includes(BARCODE_MARK)), camera: calls('Camera') || all().some((c) => FILE_INPUT.test(c) || IFRAME.test(c)) || swift().some((c) => CAMERA_SWIFT.test(c)) };
}

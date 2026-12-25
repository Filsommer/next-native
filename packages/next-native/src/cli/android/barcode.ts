// BarcodeDetector on Android (src/runtime/web/barcode.js): the framework has no barcode
// decoder, so ZXing's core (pure Java, no dependencies; pinned and checksummed, downloaded once into the shared Android
// cache: artifacts.ts) and its wrapper android/barcode/*.kt join the shell of a debug build (a debug shell has every
// framework module: adding the API needs no new shell) and of a release whose islands bundle kept BarcodeDetector
// (compiler/native-use.ts `barcode`: the web-API pruning left its chunk in). Elsewhere the runtime finds no decoder:
// getSupportedFormats() is [] and detect() rejects NotSupportedError (js/NNBarcode.kt).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nnHome, pkgDir } from '../project.ts';
import { fetchArtifacts } from './artifacts.ts';

/** name → [url, sha256] (Maven Central's com.google.zxing:core, its only dependencies test-scoped) */
export const ZXING_ARTIFACTS: Record<string, [string, string]> = {
  'zxing-core-3.5.4.jar': ['https://repo1.maven.org/maven2/com/google/zxing/core/3.5.4/core-3.5.4.jar', '71de5d89341b5fcf5dd89da7f44e84d825d0e084cdf3ec77c9abe26b0f0ceb13'],
};
export const BARCODE_KOTLIN = ['NNBarcodeDetector.kt', 'NNBarcodeZXing.kt'].map((f) => path.join(pkgDir, 'android/barcode', f));
export const BARCODE_RULES = path.join(pkgDir, 'android/barcode/proguard-rules.pro');
/** The shell's hash inputs for the decoder (its Kotlin counts as extra Kotlin when linked). */
export const BARCODE_HASH_FILES = [fileURLToPath(import.meta.url), BARCODE_RULES];

export interface BarcodeAndroid { kotlin: string[]; jars: string[]; rules: string[] }

/** Whether a shell links the decoder: every debug shell; a release when its bundle kept BarcodeDetector (no bundle read:
 *  every module, as native-use.ts). */
export const linksBarcode = (config: 'debug' | 'release', use: { barcode: boolean } | undefined) => config !== 'release' || !use || use.barcode;

export async function barcodeAndroid(cacheDir = process.env.NN_CACHE_DIR ?? path.join(nnHome, 'cache', 'android')): Promise<BarcodeAndroid> {
  const artifacts = Object.entries(ZXING_ARTIFACTS).map(([name, [url, sha256]]) => ({ name, url, sha256 }));
  const jars = await fetchArtifacts(artifacts, path.join(cacheDir, 'zxing'), 'BarcodeDetector');
  return { kotlin: BARCODE_KOTLIN, jars, rules: [BARCODE_RULES] };
}

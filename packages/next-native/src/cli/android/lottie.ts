// Lottie on Android (SPEC §4.12, §4.9.3): lottie-android's LottieDrawable, linked into the shell only for an app whose
// splash.animation is a Lottie JSON (its player android/splash/NNSplashLottie.kt) or that depends on a Lottie engine
// (the component player android/lottie/NNLottieView.kt; ../lottie.ts). The pinned artifacts
// (checksummed) are downloaded once into the shared Android cache (artifacts.ts); R8 keeps what LottieDrawable uses (no AppCompat: the
// player is no LottieAnimationView).
import path from 'node:path';
import { nnHome, pkgDir } from '../project.ts';
import { fetchArtifacts } from './artifacts.ts';
import type { LottieUse } from '../lottie.ts';

export interface LottieAndroid { kotlin: string[]; jars: string[]; rules: string[] }

const MAVEN = 'https://repo1.maven.org/maven2', GOOGLE = 'https://dl.google.com/android/maven2';
/** name → [url, sha256]; `.aar`s give their classes.jar */
export const LOTTIE_ARTIFACTS: Record<string, [string, string]> = {
  'lottie-6.7.1.aar': [`${MAVEN}/com/airbnb/android/lottie/6.7.1/lottie-6.7.1.aar`, '4423cb34732018f0ef7262fdf6c4ae0b5aaea0ec05f55c3eef7e90cb100f1da9'],
  'okio-1.17.6.jar': [`${MAVEN}/com/squareup/okio/okio/1.17.6/okio-1.17.6.jar`, '8e88b055523cc80613dfb844d598740e10ada62f4bd98304cdd140c5854cc3b6'],
  'collection-1.1.0.jar': [`${GOOGLE}/androidx/collection/collection/1.1.0/collection-1.1.0.jar`, '632a0e5407461de774409352940e292a291037724207a787820c77daf7d33b72'],
  'core-1.9.0.aar': [`${GOOGLE}/androidx/core/core/1.9.0/core-1.9.0.aar`, '8bda3ee3a88887d54f6679fb6b6cd788629f73234ac91c8bbed924e721ec85b8'],
};
export const LOTTIE_PLAYER = path.join(pkgDir, 'android/splash/NNSplashLottie.kt');
export const LOTTIE_RULES = path.join(pkgDir, 'android/splash/proguard-rules.pro');
export const LOTTIE_COMPONENT = path.join(pkgDir, 'android/lottie/NNLottieView.kt');
export const LOTTIE_COMPONENT_RULES = path.join(pkgDir, 'android/lottie/proguard-rules.pro');
/** The players `use` compiles in, and their R8 rules. */
export const lottieFiles = (use: LottieUse) => ({
  kotlin: [...(use.splash ? [LOTTIE_PLAYER] : []), ...(use.component ? [LOTTIE_COMPONENT] : [])],
  rules: [...(use.splash ? [LOTTIE_RULES] : []), ...(use.component ? [LOTTIE_COMPONENT_RULES] : [])],
});

export async function lottieAndroid(cacheDir = process.env.NN_CACHE_DIR ?? path.join(nnHome, 'cache', 'android'), use: LottieUse = { splash: true, component: false }): Promise<LottieAndroid> {
  const artifacts = Object.entries(LOTTIE_ARTIFACTS).map(([name, [url, sha256]]) => ({ name, url, sha256 }));
  const jars = await fetchArtifacts(artifacts, path.join(cacheDir, 'lottie-android'), 'lottie');
  return { ...lottieFiles(use), jars };
}

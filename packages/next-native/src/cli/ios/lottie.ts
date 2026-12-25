// Lottie on iOS (SPEC §4.12, §4.9.3): lottie-ios built once per platform as a static library (ios/scripts/build-lottie.sh:
// the pinned release's sources, cached in the shared iOS cache), linked into the shell only for an app whose
// splash.animation is a Lottie JSON (its player ios/Splash/NNSplashLottie.swift) or that depends on a Lottie engine
// (the component player ios/Lottie/NNLottieView.swift; ../lottie.ts).
import path from 'node:path';
import { pkgDir } from '../project.ts';
import { output } from '../util/exec.ts';
import type { LottieUse } from '../lottie.ts';
import type { Platform } from './native-inputs.ts';

export interface LottieLink { swift: string[]; link: string[]; includes: string[]; lib: string }

export const LOTTIE_SCRIPT = path.join(pkgDir, 'ios/scripts/build-lottie.sh');
export const LOTTIE_PLAYER = path.join(pkgDir, 'ios/Splash/NNSplashLottie.swift');
export const LOTTIE_COMPONENT = path.join(pkgDir, 'ios/Lottie/NNLottieView.swift');
/** The players `use` compiles in. */
export const lottiePlayers = (use: LottieUse) => [...(use.splash ? [LOTTIE_PLAYER] : []), ...(use.component ? [LOTTIE_COMPONENT] : [])];

export async function lottieIos(platform: Platform, cacheDir: string, minIOS: string, use: LottieUse = { splash: true, component: false }): Promise<LottieLink> {
  const dir = (await output('bash', [LOTTIE_SCRIPT, platform, minIOS], { env: { ...process.env, NN_CACHE_DIR: cacheDir } })).split('\n').pop()!.trim();
  const lib = path.join(dir, 'libLottie.a');
  return { swift: lottiePlayers(use), link: [lib, '-I', dir], includes: [dir], lib };
}

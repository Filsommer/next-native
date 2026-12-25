// Lottie in an app's shell (SPEC §4.9.3, §4.12): the splash's intro (splash.animation, a Lottie JSON) and the component
// players (lottie-web / @lottiefiles/dotlottie-web, through lottie-react, @lottiefiles/dotlottie-react or directly: the
// islands bundle's shims draw on next-native's native player, src/runtime/shims/lottie-player.js). Either links
// lottie-ios / lottie-android (ios/lottie.ts, android/lottie.ts) with the players it needs; an app with neither links
// neither (an SDK only in the apps that use it).
import fs from 'node:fs';
import path from 'node:path';

/** The packages whose player API the islands bundle maps to the native player (islands.ts PACKAGE_SHIMS). */
export const LOTTIE_ENGINES = ['lottie-web', '@lottiefiles/dotlottie-web'];

export interface LottieUse { splash: boolean; component: boolean }

/** The package `name` as `dir` resolves it (node_modules up the tree): its real folder and package.json, else null. */
function resolvePackage(dir: string, name: string): { dir: string; json: Record<string, any> } | null {
  for (let d = dir; ; d = path.dirname(d)) {
    const f = path.join(d, 'node_modules', name, 'package.json');
    if (fs.existsSync(f)) try { return { dir: fs.realpathSync(path.dirname(f)), json: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch { return null; }
    if (path.dirname(d) === d) return null;
  }
}

/** The app's direct dependency (package.json `dependencies`) that is a Lottie engine or depends on one at any depth
 *  (lottie-react, @lottiefiles/dotlottie-react, react-lottie, a workspace package `@acme/ui` -> lottie-react…: the
 *  islands bundle swaps every engine module, wherever imported, for its shim): its name, else null. */
export function lottieDependency(appDir: string): string | null {
  let text: string, deps: Record<string, string>;
  try { text = fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'); deps = JSON.parse(text).dependencies ?? {}; } catch { return null; }
  const key = `${path.resolve(appDir)}\0${text}`; // (one walk per build: the shell's hash and its inputs ask again)
  if (!walked.has(key)) walked.set(key, walk(appDir, deps));
  return walked.get(key)!;
}
const walked = new Map<string, string | null>();

function walk(appDir: string, deps: Record<string, string>): string | null {
  const seen = new Set<string>(); // real package folders walked (a dependency graph, not a tree: workspaces, cycles)
  const uses = (from: string, name: string): boolean => {
    const pkg = resolvePackage(from, name);
    if (LOTTIE_ENGINES.includes(name)) return from === appDir || pkg !== null; // (a missing optional peer is no use)
    if (!pkg || seen.has(pkg.dir)) return false;
    seen.add(pkg.dir);
    const j = pkg.json;
    return Object.keys({ ...j.dependencies, ...j.optionalDependencies, ...j.peerDependencies }).some((d) => uses(pkg.dir, d));
  };
  for (const name of Object.keys(deps).sort()) if (uses(appDir, name)) return name;
  return null;
}

/** What of Lottie the shell links: the splash's player, the component player (both: one library). */
export function lottieUse(appDir: string, splashIsLottie: boolean): LottieUse | null {
  const use = { splash: splashIsLottie, component: lottieDependency(appDir) !== null };
  return use.splash || use.component ? use : null;
}

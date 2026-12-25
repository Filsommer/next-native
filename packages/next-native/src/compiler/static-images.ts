// Static image imports in client code (both islands bundles): `import logo from './logo.png'` is, in Next, the module
// next-image-loader makes: `{ src: '<assetPrefix>/_next/static/media/<name>.<hash>.<ext>', width, height, blurDataURL,
// blurWidth, blurHeight }`, with the file emitted into the build. The islands bundles get the same object: `src` is the
// file Next emitted (webpack and Turbopack both write `static/media/<name>.<hash>.<ext>`, bytes unchanged: found by name
// and content), the size and the blur placeholder come from the app's own Next (get-image-size, the loader's blur.js).
// A file Next has not emitted (next dev compiles lazily) becomes a data: URL, which both twins' image sources load.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { nextConfig } from './next-config.ts';

/** next-image-loader's extensions (Next's `imageExtensions` + svg / ico / bmp handled by its rule) */
export const STATIC_IMAGE = /\.(png|jpe?g|gif|webp|avif|ico|bmp|svg)$/i;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', svg: 'image/svg+xml' };

/** The file Next emitted for `file` under `<distDir>[/dev]/static[/immutable]/media` (same name stem and extension, same
 *  bytes): its path below static/. `immutable`: Turbopack's content-hashed assets where the host supports them (Vercel). */
export function emittedMedia(distDir: string, file: string, content: Buffer): string | null {
  const ext = path.extname(file); const stem = path.basename(file, ext);
  const pattern = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.[A-Za-z0-9_-]+${ext.replace('.', '\\.')}$`);
  for (const [root, media] of [['static', 'media'], ['static', 'immutable/media'], ['dev/static', 'media']]) {
    const dir = path.join(distDir, root, media);
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const n of names) {
      if (!pattern.test(n)) continue;
      const f = path.join(dir, n);
      if (fs.statSync(f).size === content.length && fs.readFileSync(f).equals(content)) return `${media}/${n}`;
    }
  }
  return null;
}

export function staticImages(projectDir: string, mode: 'release' | 'dev'): RolldownPlugin {
  const app = createRequire(path.join(projectDir, 'package.json'));
  let conf: Promise<{ dist: string; assetPrefix: string; basePath: string }> | undefined;
  return {
    name: 'nn-static-images',
    load: {
      filter: { id: { include: STATIC_IMAGE } },
      async handler(id) {
        conf ??= nextConfig(projectDir, mode).then((c) => c, () => ({} as Awaited<ReturnType<typeof nextConfig>>)).then((c) => ({
          dist: process.env.NN_DIST_DIR ?? path.resolve(projectDir, c.distDir ?? '.next'),
          assetPrefix: ((c as { assetPrefix?: string }).assetPrefix ?? '').replace(/\/$/, ''),
          basePath: (c as { basePath?: string }).basePath ?? '',
        }));
        const { dist, assetPrefix, basePath } = await conf;
        const content = fs.readFileSync(id);
        const ext = path.extname(id).slice(1).toLowerCase();
        const { getImageSize } = app('next/dist/server/image-optimizer/get-image-size') as { getImageSize(b: Buffer): Promise<{ width: number; height: number }> };
        const size = await getImageSize(content);
        const name = emittedMedia(dist, id, content);
        let src: string;
        let blur: { dataURL?: string; width: number; height: number } = { width: 0, height: 0 };
        if (name) {
          src = `${assetPrefix}/_next/static/${name}`;
          try {
            const { getBlurImage } = app('next/dist/build/webpack/loaders/next-image-loader/blur') as { getBlurImage(c: Buffer, e: string, s: object, o: object): Promise<{ dataURL?: string; width: number; height: number }> };
            blur = await getBlurImage(content, ext === 'jpg' ? 'jpeg' : ext, size, { basePath, outputPath: src, isDev: mode === 'dev' });
          } catch { /* no blur placeholder (sharp missing): Next's own loader would fail the build there */ }
        } else {
          this.warn(`${path.relative(projectDir, id)}: not in Next's build output (static/media); inlined as a data: URL`);
          src = `data:${MIME[ext] ?? 'application/octet-stream'};base64,${content.toString('base64')}`;
        }
        const data = { src, height: size.height, width: size.width, blurDataURL: blur.dataURL, blurWidth: blur.width, blurHeight: blur.height };
        return { code: `export default ${JSON.stringify(data)};`, moduleType: 'js' };
      },
    },
  };
}

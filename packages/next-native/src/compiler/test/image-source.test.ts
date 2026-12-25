// next/image vectors (test-fixtures/image-source.json) for the native ports (NNImageSource.swift / .kt): their
// nextImage outputs are Next's own getImgProps for the default loader, so the ports cannot drift from Next.
// Run: node --experimental-strip-types --no-warnings src/compiler/test/image-source.test.ts (NN_UPDATE_VECTORS=1 rewrites)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const FILE = fileURLToPath(new URL('../test-fixtures/image-source.json', import.meta.url));
const require = createRequire(fileURLToPath(new URL('../../../../../package.json', import.meta.url)));
const { getImgProps } = require('next/dist/shared/lib/get-img-props');
const defaultLoader = require('next/dist/shared/lib/image-loader').default;

interface Config { deviceSizes: number[]; imageSizes: number[]; path: string; loader: string; unoptimized: boolean; qualities: number[] | null; dangerouslyAllowSVG: boolean }
interface Vectors { config: Config; nextImage: { props: Record<string, unknown>; config?: Partial<Config>; out?: object }[] }

test("next/image vectors: Next's getImgProps for the default loader", () => {
  const vectors: Vectors = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  for (const v of vectors.nextImage) {
    const c = { ...vectors.config, ...v.config };
    const deviceSizes = [...c.deviceSizes].sort((a, b) => a - b);
    const imgConf = { ...c, deviceSizes, allSizes: [...deviceSizes, ...c.imageSizes].sort((a, b) => a - b), qualities: c.qualities ?? undefined };
    const { props } = getImgProps(v.props, { defaultLoader, imgConf, showAltText: false, blurComplete: false });
    const out = { src: props.src, srcSet: props.srcSet ?? null, sizes: props.sizes ?? null };
    if (process.env.NN_UPDATE_VECTORS) v.out = out;
    else assert.deepEqual(v.out, out, JSON.stringify(v.props));
  }
  if (process.env.NN_UPDATE_VECTORS) fs.writeFileSync(FILE, JSON.stringify(vectors, null, 2) + '\n');
});

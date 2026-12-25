// next/image in client code (both islands bundles): the shim (runtime/shims/next-image.js) imports
// `next-native:image-props`, Next's own getImageProps rebuilt over the app's `next` (get-img-props, image-config and
// image-loader exist in every 16.x; image-external-get-image-props only since 16.4.x), with the app's images config
// (`process.env.__NEXT_IMAGE_OPTS`, next-config.ts clientEnv). Its loader is `next/dist/shared/lib/image-loader`; with
// next.config `images.loaderFile` Next aliases that module to the app's loader file, and so does this plugin.
import { createRequire } from 'node:module';
import path from 'node:path';
import type { RolldownPlugin } from 'rolldown';
import { nextConfig } from './next-config.ts';

const PROPS = 'next-native:image-props';
const LOADER = /^next\/dist\/(?:esm\/)?shared\/lib\/image-loader(?:\.js)?$/;

export function nextImageLoader(projectDir: string, mode: 'release' | 'dev'): RolldownPlugin {
  const app = createRequire(path.join(projectDir, 'package.json'));
  let file: Promise<string | null> | undefined;
  return {
    name: 'nn-next-image',
    resolveId: {
      filter: { id: /^next-native:image-props$|image-loader/ },
      async handler(id) {
        if (id === PROPS) return '\0' + PROPS;
        if (!LOADER.test(id)) return null;
        file ??= nextConfig(projectDir, mode).then((c) => (c.images?.loaderFile ? path.resolve(projectDir, c.images.loaderFile) : null), () => null);
        return (await file) ?? app.resolve('next/dist/shared/lib/image-loader');
      },
    },
    load: {
      filter: { id: /^\0next-native:image-props$/ },
      handler: () => [
        `import { getImgProps } from ${JSON.stringify(app.resolve('next/dist/shared/lib/get-img-props'))};`,
        `import { imageConfigDefault } from ${JSON.stringify(app.resolve('next/dist/shared/lib/image-config'))};`,
        'import * as loader from "next/dist/shared/lib/image-loader";',
        'const opts = { ...imageConfigDefault, ...process.env.__NEXT_IMAGE_OPTS };',
        'const deviceSizes = [...opts.deviceSizes].sort((a, b) => a - b);',
        'const imgConf = { ...opts, deviceSizes, allSizes: [...deviceSizes, ...opts.imageSizes].sort((a, b) => a - b),',
        '  qualities: opts.qualities ? [...opts.qualities].sort((a, b) => a - b) : undefined };',
        'const defaultLoader = loader.default ?? loader;',
        'export function getImageProps(imgProps) {',
        '  const { props } = getImgProps(imgProps, { defaultLoader, imgConf });',
        '  for (const k of Object.keys(props)) if (props[k] === undefined) delete props[k];',
        '  return { props };',
        '}',
      ].join('\n'),
    },
  };
}

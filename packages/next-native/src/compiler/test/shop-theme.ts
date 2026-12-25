// root-media-custom-properties: the Shop's theme as Tailwind compiles examples/shop/app/globals.css (its tokens on
// `:root` under `@custom-variant dark`: a media block and a `:where(.dark, .dark *)` block) for a few of its token
// classes. write-overlay-fixture.ts writes it to test-fixtures/styles/shop-theme.css (then ios/Tests/Style/fixtures/
// shop-theme.json, which the DOM suite's root-media-custom-properties block and android/tests/host-dom/ShopDark.kt read);
// styles.test.ts checks the committed CSS is what the Shop's globals.css compiles to now.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url));
const GLOBALS = path.join(REPO, 'examples/shop/app/globals.css');
/** token classes of the Shop's screens (cards, muted text, buttons, inputs) beside `body`'s base layer */
export const SHOP_CANDIDATES = ['bg-background', 'text-foreground', 'bg-card', 'text-card-foreground', 'text-muted-foreground', 'bg-muted',
  'bg-primary', 'text-primary-foreground', 'border', 'border-border', 'dark:bg-input/30'];

export async function shopThemeCss(): Promise<string> {
  const require = createRequire(GLOBALS);
  const { compile } = await import('tailwindcss');
  // `tw-animate-css` exports its sheet under the "style" condition only: its folder's dist/ file
  const pkg = (name: string) => require.resolve.paths(name)!.map((d) => path.join(d, name)).find((d) => fs.existsSync(d))!;
  const file = (id: string) => (id === 'tailwindcss' ? require.resolve('tailwindcss/index.css')
    : id === '@next-native/core/tailwind.css' ? path.join(REPO, 'packages/next-native/tailwind.css')
    : id === 'tw-animate-css' ? path.join(pkg(id), 'dist/tw-animate.css') : require.resolve(id));
  const compiler = await compile(fs.readFileSync(GLOBALS, 'utf8'), {
    base: path.dirname(GLOBALS),
    loadStylesheet: async (id: string) => { const p = file(id); return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') }; },
  });
  return compiler.build(SHOP_CANDIDATES);
}

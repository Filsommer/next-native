// wawoff2 (Google's woff2 compiled to WebAssembly) ships no types; bundle.ts uses its decoder for Android fonts.
declare module 'wawoff2' {
  const wawoff2: {
    compress(ttf: Uint8Array): Promise<Uint8Array>;
    decompress(woff2: Uint8Array): Promise<Uint8Array>;
  };
  export default wawoff2;
}

import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { withNextNative } from "@next-native/core/next";

// The standalone Workers setup in docs/guides/hosting.md uses a read-only asset cache.
const cloudflare = existsSync(path.join(__dirname, "open-next.config.ts")) && existsSync(path.join(__dirname, "wrangler.jsonc"));

const nextConfig: NextConfig = {
  env: { SHOP_CLOUDFLARE: cloudflare ? "1" : "0" },
  cacheComponents: true,
  reactCompiler: true,
  partialPrefetching: true,
  // Turbopack's root is the npm workspace root, where node_modules (next itself) and packages/next-native live; pinned
  // so module ids stay "[project]/examples/shop/…", which the native module map relies on (as).
  turbopack: { root: path.join(__dirname, "../..") },
};

// withNextNative: `transpilePackages: ["next-native"]` (it ships TypeScript sources), and every `next build` publishes the
// deployment's OTA files for installed apps (SPEC §15)
export default withNextNative(nextConfig);

import path from "node:path";
import type { NextConfig } from "next";
import { withNextNative } from "@next-native/core/next";

// A plain Next.js app: Go opens it through `next-native go` (scripts/host.sh), browsers open the same pages.
const nextConfig: NextConfig = {
  // packages/next-native, where this folder lives (next dev runs here: cwd; Next's compiled config has another
  // __dirname): it holds @next-native/core (file:../..) and its tailwind.css too
  turbopack: { root: path.resolve(process.cwd(), "../..") },
  // /source/[id] reads the showcase's own files (lib/entries.ts `files`)
  outputFileTracingIncludes: { "/source/[id]": ["./app/**/*", "./components/**/*", "./lib/**/*"] },
};

// withNextNative: as `next-native init` sets an app up (its deployments on `next build`)
export default withNextNative(nextConfig);

import path from "node:path";
import type { NextConfig } from "next";
import { withNextNative } from "@next-native/core/next";

const nextConfig: NextConfig = {
  // no Node server: `next build` writes the whole site to out/ (HTML for browsers, .txt payloads for the app), which any
  // static host serves; the store app bakes every page in and fetches only data
  output: "export",
  // the npm workspace root, where node_modules and packages/next-native live (as examples/shop)
  turbopack: { root: path.join(__dirname, "../..") },
};

// withNextNative: every `next build` also publishes the client code installed apps update to (OTA), here into out/
export default withNextNative(nextConfig);

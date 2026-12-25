//'s lab: shaped like Edge (every route dynamic and cookie-gated, a web manifest with
// background_color #0d0d0d and an icon, no loading.tsx). Resolves next, react and next-native from the repository.
import path from "node:path";
import type { NextConfig } from "next";
import { withNextNative } from "@next-native/core/next";

export default withNextNative({
  turbopack: { root: path.join(__dirname, "../../../..") },
  experimental: { agentUpgrade: false },
} as NextConfig);

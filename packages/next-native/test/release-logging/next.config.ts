// scripts/release-logging-check.sh's app: resolves next, react and next-native from the repository's node_modules
import path from "node:path";
import type { NextConfig } from "next";
import { withNextNative } from "@next-native/core/next";

export default withNextNative({
  turbopack: { root: path.join(__dirname, "../../../..") },
  // no agent security nudge stopping the check's `next build` (docs: experimental.agentUpgrade)
  experimental: { agentUpgrade: false },
} as NextConfig);

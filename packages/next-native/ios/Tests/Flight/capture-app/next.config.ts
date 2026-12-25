import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Turbopack's root is the repository (node_modules with next lives there), as.
  turbopack: { root: path.join(__dirname, "../../../../../..") },
  // no AGENTS.md / CLAUDE.md from `next dev` / `next build` in this test app (Next 16.5 writes its upgrade block unless
  // agentUpgrade is off too)
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;

import type { NextConfig } from "next";
import path from "node:path";

const monorepoRoot = path.join(__dirname, "../..");

const nextConfig: NextConfig = {
  transpilePackages: ["@releasedesk/core", "@releasedesk/lead"],
  serverExternalPackages: [],
  // Keep workspace packages resolving from the monorepo root.
  outputFileTracingRoot: monorepoRoot,
  // Dev is bound on 0.0.0.0. Allow the loopback host agents open in a browser.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;

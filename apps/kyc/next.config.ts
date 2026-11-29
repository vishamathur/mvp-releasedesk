import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Dev is bound on 0.0.0.0. Allow the loopback host agents open in a browser.
  allowedDevOrigins: ["127.0.0.1"],
};

export default nextConfig;

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@passport402/sdk"],
  serverExternalPackages: ["pg"],
  poweredByHeader: false,
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;

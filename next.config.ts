import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["@resvg/resvg-wasm"],
  outputFileTracingIncludes: {
    "/api/**": ["./node_modules/@resvg/resvg-wasm/index_bg.wasm"],
  },
  experimental: {},
};

export default nextConfig;

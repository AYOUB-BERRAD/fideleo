import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Next's CLI capture loses tsc stdout under Node 24.19.0 in this environment.
  experimental: { useTypeScriptCli: false },
};

export default nextConfig;

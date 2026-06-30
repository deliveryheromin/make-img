import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // sharp / @resvg/resvg-js 는 native binary 이므로 서버 번들에 포함시키지 않고
  // Node 런타임에서 require 하도록 external 처리한다.
  serverExternalPackages: ["sharp", "@resvg/resvg-js"],
};

export default nextConfig;

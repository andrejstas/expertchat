/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // libheif (wasm) breaks when bundled; load it from node_modules at runtime.
  serverExternalPackages: ["heic-convert"],
  experimental: { serverActions: { bodySizeLimit: "2mb" } },
};

export default nextConfig;

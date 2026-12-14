import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8"));

/** @type {import('next').NextConfig} */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  env: { APP_VERSION: version },
  // libheif (wasm) breaks when bundled; load it from node_modules at runtime.
  serverExternalPackages: ["heic-convert"],
  experimental: { serverActions: { bodySizeLimit: "2mb" } },
};

export default nextConfig;

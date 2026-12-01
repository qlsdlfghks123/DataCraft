import type { NextConfig } from "next";

/**
 * The site is a static export served by GitHub Pages (ADR-038). Pages serves
 * a project site under /<repo>, so the deploy workflow passes that prefix as
 * SITE_BASE_PATH (from actions/configure-pages). Locally it is empty.
 */
const basePath = process.env.SITE_BASE_PATH ?? "";

const nextConfig: NextConfig = {
  output: "export",
  basePath,
  trailingSlash: true,
  poweredByHeader: false,
  images: { unoptimized: true },
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

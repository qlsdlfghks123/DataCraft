import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Address of the API service as seen from the Next.js server. The browser
 * never talks to it directly; it only calls same-origin `/backend/*`.
 * Rewrites are resolved at build time, so this is read during `next build`.
 */
const apiInternalUrl = (
  process.env.API_INTERNAL_URL ?? "http://127.0.0.1:8000"
).replace(/\/+$/, "");

/**
 * `connect-src 'self'` (and the other `'self'` sources) make the browser
 * refuse any request to another origin, which enforces the "no outbound
 * requests" rule even if a dependency tried to phone home.
 * Next.js needs inline scripts for hydration data; `unsafe-eval` is only
 * required by the development runtime.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? " ws://localhost:* ws://127.0.0.1:*" : ""}`,
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The Docker image sets NEXT_OUTPUT=standalone. It stays off for local
  // Windows builds, where standalone output needs symlink privileges.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // The desktop runtime (ADR-036) builds into its own folder so that a build
  // for it never replaces the one `next dev` or the Docker image uses.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  experimental: {
    // Uploads and imports can take longer than the 30 s proxy default.
    proxyTimeout: 300_000,
    // The rewrite proxy buffers request bodies and silently truncates them at
    // 10 MB by default, which stalls larger uploads. This must stay above the
    // largest upload the API accepts (100 MiB Parquet plus multipart framing);
    // the API still enforces the real per-format limits.
    proxyClientMaxBodySize: "128mb",
  },
  async rewrites() {
    return [
      {
        source: "/backend/:path*",
        destination: `${apiInternalUrl}/api/v1/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;

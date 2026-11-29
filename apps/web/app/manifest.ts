import type { MetadataRoute } from "next";

import { COLOR_TOKENS } from "@/lib/design/tokens";

/**
 * Makes the app installable as its own window (ADR-034). Installed, the
 * window can hide the operating system's title bar ("window controls
 * overlay"): the app then draws its own title bar (components/title-bar.tsx)
 * and Edge keeps only the minimize, maximize and close buttons on top of it.
 * The `id` decides the installed app's id, which scripts/open-app.ps1
 * computes to open the installed window; keep it "/".
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "DataCraft Studio",
    short_name: "DataCraft",
    description: "로컬 데이터 분석 작업 공간",
    lang: "ko",
    start_url: "/",
    scope: "/",
    display: "standalone",
    display_override: ["window-controls-overlay"],
    background_color: COLOR_TOKENS.background.hex,
    theme_color: COLOR_TOKENS.sidebar.hex,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

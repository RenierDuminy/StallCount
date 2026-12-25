import { execSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

// Identify the build so a running client can be matched against a deployment.
// On Vercel the SHA comes from the environment; locally it comes from git.
// Neither is guaranteed (shallow clone, no git, tarball), hence the fallback.
function resolveCommitSha() {
  if (process.env.VERCEL_GIT_COMMIT_SHA) {
    return process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7);
  }
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

const COMMIT_SHA = resolveCommitSha();

// Broadcast overlays (OBS browser sources) are standalone pages, not React
// routes: they need a transparent body and no app shell. Each overlays/*.html
// becomes its own entry, served at /overlays/<name>.html.
const OVERLAY_ENTRIES = Object.fromEntries([
  ["overlayDebug", fileURLToPath(new URL("./overlay-debug.html", import.meta.url))],
  ...readdirSync(new URL("./overlays/", import.meta.url))
    .filter((file) => file.endsWith(".html"))
    .map((file) => [
      `overlay-${file.replace(/\.html$/, "")}`,
      fileURLToPath(new URL(`./overlays/${file}`, import.meta.url)),
    ]),
]);
const OVERLAY_PRECACHE_IGNORES = ["overlays/**", "overlay-debug.html", "assets/*[oO]verlay*"];

// Stamp the SHA into index.html so a client can fetch it uncached and compare
// it against its own build -- see checkBuildFreshness() in buildInfo.js.
function buildShaPlugin() {
  return {
    name: "stallcount-build-sha",
    transformIndexHtml(html) {
      return html.replace(
        /<meta name="build-sha" content="[^"]*" \/>/,
        `<meta name="build-sha" content="${COMMIT_SHA}" />`,
      );
    },
  };
}

// The page loading animation (src/components/pageLoading.css and
// pageLoadingFigure.svg) is also inlined into index.html, so it can show on the
// first load before any JavaScript arrives. Read on every transform, so edits
// show in the dev server too. Pages without the placeholders are untouched.
function inlinePageLoaderPlugin() {
  const read = (file) => readFileSync(new URL(`./src/components/${file}`, import.meta.url), "utf8").trim();
  return {
    name: "stallcount-inline-page-loader",
    transformIndexHtml(html) {
      if (!html.includes("<!-- page-loader:")) return html;
      return html
        .replace("<!-- page-loader:css -->", () => `<style>${read("pageLoading.css")}</style>`)
        .replace("<!-- page-loader:figure -->", () => read("pageLoadingFigure.svg"));
    },
  };
}

export default defineConfig({
  define: {
    __BUILD_SHA__: JSON.stringify(COMMIT_SHA),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    react(),
    tailwindcss(),
    buildShaPlugin(),
    inlinePageLoaderPlugin(),
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.js",
      // "prompt", not "autoUpdate": appUpdater.js handles activation itself via
      // onNeedRefresh so the reload can be deferred during a live match.
      // "autoUpdate" would add a second, competing reload path.
      registerType: "prompt",
      includeAssets: [
        "favicon.svg",
        "robots.txt",
        "sitemap.xml",
        "assets/stallcount-logo.svg",
        "assets/stallcount-logo.png",
      ],
      manifest: {
        name: "StallCount",
        short_name: "StallCount",
        start_url: "/",
        display: "standalone",
        background_color: "#0a1916",
        theme_color: "#17421f",
        description:
          "Supabase-backed score keeping with offline resilience and realtime sync.",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
      devOptions: {
        enabled: true,
        suppressWarnings: true,
      },
      // The broadcast overlay pages are only ever opened by a handful of
      // streaming operators, so keep them out of every user's precache.
      injectManifest: {
        globIgnores: OVERLAY_PRECACHE_IGNORES,
      },
    }),
  ],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        ...OVERLAY_ENTRIES,
      },
    },
  },
});

import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const sourceRoot = fileURLToPath(new URL("./src/client", import.meta.url));
const appVersion = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version as string;

export default defineConfig({
  root: sourceRoot,
  resolve: { alias: { "@": sourceRoot } },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "prompt",
      filename: `sw-${appVersion}.js`,
      injectRegister: "inline",
      workbox: {
        navigateFallbackDenylist: [/^\/api(?:\/|$)/],
      },
      manifest: {
        name: "HaNix Portal",
        short_name: "HaNix",
        description: "A secure workspace and control surface for HaNix.",
        start_url: "/",
        display: "standalone",
        background_color: "#0d0d0d",
        theme_color: "#0d0d0d",
        icons: [{ src: "/favicon.svg", sizes: "any", type: "image/svg+xml" }]
      },
      devOptions: { enabled: false }
    })
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:28761",
      "/health": "http://127.0.0.1:28761"
    }
  },
  build: { outDir: "../../dist/client", emptyOutDir: true }
});

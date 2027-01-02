import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const IM_PROXY_TARGET = process.env.VITE_IM_PROXY_TARGET ?? "http://127.0.0.1:8021";

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "retain-previous-crewden-assets",
    apply: "build",
    generateBundle(_, bundle) {
      // Release builders supply the supported previous frontend dist, never an old index.html.
      const previous = process.env.IM_PREVIOUS_FRONTEND_DIST_DIR;
      if (!previous) return;
      for (const entry of readdirSync(join(previous, "assets"), {withFileTypes:true})) {
        if (!entry.isFile() || !/^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:m?js|css|woff2?|ttf|svg|png|webp|jpe?g)$/.test(entry.name)) continue;
        const fileName = "assets/" + entry.name;
        if (!(fileName in bundle)) this.emitFile({type:"asset",fileName,source:readFileSync(join(previous,fileName))});
      }
    },
  }, {
    name: "keep-card-icons-eager",
    apply: "build",
    async moduleParsed(card) {
      if (!card.id.endsWith("/chat/interactive/interactive-card.tsx")) return;
      // Lucide marks its modules side-effect-free. Keep only the card's explicit eager imports.
      for (const id of card.importedIds) {
        if (id.includes("/lucide-react/dist/esm/icons/")) {
          const icon = await this.load({ id });
          icon.moduleSideEffects = true;
        }
      }
    },
  }],
  // The published ThemeProvider entry uses extensionless relative imports that Vite resolves for SSR.
  ssr: { noExternal: [/^@openuidev\/react-ui\/ThemeProvider$/, /\/@openuidev\/react-ui\/dist\/components\/ThemeProvider\//] },
  server: {
    proxy: {
      "/im": {
        target: IM_PROXY_TARGET,
        changeOrigin: true,
        // Preserve browser Origin: IM checks the explicit dev-origin allowlist.
        ws: true
      },
      "/trajectory": {
        target: IM_PROXY_TARGET,
        changeOrigin: true
      },
      "/media": {
        target: IM_PROXY_TARGET,
        changeOrigin: true
      }
    }
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts"
  }
});

import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const IM_PROXY_TARGET = process.env.VITE_IM_PROXY_TARGET ?? "http://127.0.0.1:8021";

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: "preload-chat-entry",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const index = bundle["index.html"];
        const chat = Object.values(bundle).find(file => file.type === "chunk" &&
          file.moduleIds.some(id => id.endsWith("/features/chat/chat-workspace-page.tsx")));
        if (!index || index.type !== "asset" || typeof index.source !== "string" || !chat) return;
        const html = index.source;
        const seen = new Set<string>();
        const links: string[] = [];
        // Only static dependencies are needed to display the route. Keep editors and dialogs lazy.
        function preload(file: string) {
          if (seen.has(file) || html.includes(`"/${file}"`)) return;
          seen.add(file);
          const chunk = bundle[file];
          if (chunk?.type === "chunk") {
            links.push(`<link rel="modulepreload" crossorigin href="/${file}">`);
            for (const dep of chunk.imports) preload(dep);
            for (const css of chunk.viteMetadata?.importedCss ?? []) preload(css);
          } else if (file.endsWith(".css")) {
            links.push(`<link rel="preload" as="style" crossorigin href="/${file}">`);
          }
        }
        preload(chat.fileName);
        this.emitFile({type:"asset",fileName:"chat-entry.html",source:html.replace("</head>", links.join("\n") + "\n</head>")});
      }
    }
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
      }
    }
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts"
  }
});

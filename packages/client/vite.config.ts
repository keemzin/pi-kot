import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: resolve(__dirname),
  resolve: {
    dedupe: [
      "@codemirror/state",
      "@codemirror/view",
      "@codemirror/language",
      "@codemirror/commands",
      "@codemirror/search",
      "@codemirror/lint",
      "@codemirror/autocomplete",
    ],
  },
  plugins: [react()],
  server: {
    host: process.env.HOST || "0.0.0.0",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        // Proxy API/SSE/WS requests to the pi-kot backend
        target: `http://localhost:${process.env.VITE_API_PORT ?? "3332"}`,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("katex")) return "vendor-katex";
          if (id.includes("@codemirror") || id.includes("codemirror")) return "vendor-codemirror";
          if (id.includes("@xterm") || id.includes("xterm")) return "vendor-xterm";
          if (id.includes("react-markdown") || id.includes("rehype-") || id.includes("remark-")) return "vendor-markdown";
          if (id.includes("lucide-react")) return "vendor-icons";
          if (id.includes("prism-react-renderer")) return "vendor-prism";
          if (id.includes("mermaid") || id.includes("d3-") || id.includes("dagre-d3") || id.includes("cytoscape") || id.includes("khroma")) return "vendor-mermaid";
        },
      },
    },
  },
});

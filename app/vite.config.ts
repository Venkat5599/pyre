import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      output: {
        // Big libraries in their own long-cached files, so an app change does not re-download them.
        advancedChunks: {
          groups: [
            { name: "stellar", test: /node_modules[\\/](@stellar|@noble|base32|buffer|bignumber|sha\.js|tweetnacl|axios|urijs|eventsource)/ },
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler|@base-ui|@floating-ui|use-sync-external-store|tabbable)/ },
          ],
        },
      },
    },
  },
  define: { global: "globalThis" },
  server: { proxy: { "/api": "http://localhost:8799" } },
});

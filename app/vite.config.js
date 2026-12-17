import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: { input: { main: resolve("index.html"), check: resolve("check.html") } },
  },
  define: { global: "globalThis" },
});

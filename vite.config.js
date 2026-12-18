import { defineConfig } from "vite";

export default defineConfig({
  // Relative base so the build works from any GitHub Pages subpath
  // (https://<user>.github.io/<repo>/) without hardcoding the repo name.
  base: "./",
  server: { port: 5173, strictPort: true },
  build: { chunkSizeWarningLimit: 700 },
});

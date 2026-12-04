import { defineConfig } from "vite";

// The project's own `assets/` folder is served as-is, so the demo reads the real project files.
export default defineConfig({
  publicDir: "../../projects/storage-demo",
  server: { port: 4175, strictPort: true },
  preview: { port: 4175, strictPort: true },
});

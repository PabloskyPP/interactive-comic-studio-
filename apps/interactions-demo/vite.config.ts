import { defineConfig } from "vite";

// The project's own `assets/` folder is served as-is, so the demo reads the real project files.
export default defineConfig({
  publicDir: "../../projects/interactions-demo",
  preview: { port: 4173, strictPort: true },
});

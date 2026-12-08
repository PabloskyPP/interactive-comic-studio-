import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "../../projects/audio-demo",
  server: { port: 4176, strictPort: true },
  preview: { port: 4176, strictPort: true },
});

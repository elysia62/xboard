import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: {
    strictPort: true,
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "^/admin(?:/|$)": { target: "http://127.0.0.1:5174", ws: true },
    },
  },
  worker: { format: "es" },
  build: { target: "es2022" },
});

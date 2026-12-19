import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import wyw from "@wyw-in-js/vite";

export default defineConfig(({ mode }) => ({
  plugins: [wyw({ include: ["**/*.{ts,tsx}"] }), react()],
  test: {
    fsModuleCache: false,
  },
  server: {
    port: mode === "worker" ? 8787 : 5173,
    strictPort: mode === "worker",
    proxy: mode === "worker" ? { "/api": "http://127.0.0.1:8788" } : undefined,
  },
}));

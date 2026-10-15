/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const BRIDGE = process.env.ARGUS_BRIDGE_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": BRIDGE,
      "/events": { target: BRIDGE, headers: { "cache-control": "no-cache" } },
    },
  },
  build: { target: "es2022", sourcemap: true },
  test: { name: "web", environment: "node", include: ["src/**/*.test.ts"] },
});

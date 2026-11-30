import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * 只做一件事：把 apps/web 的 TSX/Token CSS 打成静态资源。
 * 不代理任何后端：真实接口地址由 VITE_API_BASE 决定（见 src/lib/api/index.ts）。
 */
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: false },
  preview: { port: 4173 },
  build: { target: "es2022", outDir: "dist" },
});

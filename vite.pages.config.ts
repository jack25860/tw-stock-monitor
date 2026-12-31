import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// GitHub Pages 用的建置設定：同一個 client 原始碼，但
//   • base 是專案頁面路徑 /tw-stock-monitor/
//   • 進入點是 index.pages.html（main.pages.tsx）
//   • `@/_core/trpc` 換成靜態資料層 client/src/static/trpc-shim.ts（瀏覽器直連證交所公開端點）
// 產出在 dist-pages/，由 .github/workflows/pages.yml 部署。
export default defineConfig({
  base: "/tw-stock-monitor/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: /^@\/_core\/trpc$/,
        replacement: path.resolve(import.meta.dirname, "client/src/static/trpc-shim.ts"),
      },
      { find: "@", replacement: path.resolve(import.meta.dirname, "client/src") },
      { find: "@shared", replacement: path.resolve(import.meta.dirname, "shared") },
    ],
  },
  root: path.resolve(import.meta.dirname, "client"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist-pages"),
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, "client/index.pages.html"),
    },
  },
});

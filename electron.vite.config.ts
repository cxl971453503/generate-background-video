import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  main: {
    build: {
      // 由 electron-vite 内建配置将 Node 依赖标记为 external。
      externalizeDeps: true,
      rollupOptions: { input: resolve(root, "src/main/index.ts") },
    },
  },
  preload: {
    build: {
      // 沙箱 preload 编译为单个 CommonJS 文件，供 Electron 加载。
      externalizeDeps: true,
      rollupOptions: {
        input: resolve(root, "src/preload/index.ts"),
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    root: resolve(root, "src/renderer"),
    plugins: [react()],
  },
});

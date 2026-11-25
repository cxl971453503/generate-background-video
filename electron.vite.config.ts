import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

const root = fileURLToPath(new URL(".", import.meta.url));

const rendererCsp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  // 资源服务器在回环地址使用动态端口，简谱和音频通过 IPC 返回 data URL。
  "img-src 'self' data: http://127.0.0.1:*",
  "media-src data: http://127.0.0.1:*",
  "connect-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export default defineConfig(({ command }) => ({
  main: {
    define: { __ALLOW_DEV_RENDERER__: JSON.stringify(command === "serve") },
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
    server: { host: "127.0.0.1" },
    plugins: [
      react(),
      {
        name: "renderer-production-csp",
        apply: "build",
        transformIndexHtml() {
          return [
            {
              tag: "meta",
              attrs: {
                "http-equiv": "Content-Security-Policy",
                content: rendererCsp,
              },
              injectTo: "head-prepend",
            },
          ];
        },
      },
    ],
  },
}));

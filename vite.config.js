import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));
const occtDist = path.join(root, "node_modules", "occt-import-js", "dist");
const occtFiles = new Map([
  ["/occt-import-js.js", "occt-import-js.js"],
  ["/occt-import-js.wasm", "occt-import-js.wasm"],
]);

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
  plugins: [{
    name: "open-cascade-runtime-assets",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url, "http://localhost").pathname;
        const fileName = occtFiles.get(pathname);
        if (!fileName) return next();
        const filePath = path.join(occtDist, fileName);
        if (!existsSync(filePath)) return next();
        response.setHeader("Content-Type", fileName.endsWith(".wasm") ? "application/wasm" : "text/javascript");
        response.end(readFileSync(filePath));
      });
    },
    closeBundle() {
      mkdirSync(path.join(root, "dist"), { recursive: true });
      for (const fileName of [...occtFiles.values(), "license.occt-import-js.txt", "license.occt.txt"]) {
        const source = path.join(occtDist, fileName);
        if (!existsSync(source)) {
          throw new Error(`Arquivo do importador OpenCascade não encontrado: ${fileName}`);
        }
        copyFileSync(source, path.join(root, "dist", fileName));
      }
    },
  }],
});

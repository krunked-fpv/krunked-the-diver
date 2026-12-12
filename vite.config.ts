import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

/** Dev-only static bridge exposing gitignored `.diver-assets/custom-pack/` for local hot-swap testing. */
function localCustomPackDevPlugin(): Plugin {
  const mountPrefix = "/@diver-assets/custom-pack/";
  return {
    name: "krunked-local-custom-pack-dev",
    apply: "serve",
    configureServer(server) {
      const baseDir = path.resolve(process.cwd(), ".diver-assets", "custom-pack");
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url?.split("?")[0];
        if (!rawUrl || !rawUrl.startsWith(mountPrefix)) {
          next();
          return;
        }
        const rel = decodeURIComponent(rawUrl.slice(mountPrefix.length));
        const resolved = path.resolve(baseDir, rel);
        if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        const ext = path.extname(resolved).toLowerCase();
        res.setHeader("Content-Type", MIME_BY_EXT[ext] ?? "application/octet-stream");
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [localCustomPackDevPlugin()],
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          if (normalized.includes("/node_modules/three/")) {
            if (normalized.includes("three.core")) return "vendor-three-core";
            return "vendor-three";
          }
          if (normalized.includes("/src/render/")) return "engine-render";
          if (normalized.includes("/src/sim/") || normalized.includes("/src/data/")) return "game-sim";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});

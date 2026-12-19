import path from "node:path";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The desktop shell serves these files locally. Omit optional artwork when
// building a clean checkout, without making a request for a missing image.
const brandDir = path.resolve(__dirname, "../web/static/model-brands");
const modelMarks: string[] = [];
for (const inventory of ["SHA256SUMS", "LOCAL-SHA256SUMS"]) {
  const lines = readFileSync(path.join(brandDir, inventory), "utf8").trim().split(/\r?\n/);
  for (const line of lines) {
    const [digest, filename] = line.split(/\s+/);
    const file = path.join(brandDir, filename);
    if (!existsSync(file) && inventory === "LOCAL-SHA256SUMS") continue;
    if (createHash("sha256").update(readFileSync(file)).digest("hex") !== digest) {
      throw new Error(`Unexpected model artwork: ${filename}`);
    }
    modelMarks.push(filename);
  }
}

export default defineConfig({
  base: "/app/",
  define: { __MODEL_MARKS__: JSON.stringify(modelMarks) },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "../web/app"),
    emptyOutDir: false,
    assetsInlineLimit: 0,
    manifest: "manifest.json",
    sourcemap: false,
    rollupOptions: {
      input: path.resolve(__dirname, "index.html"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: true,
    css: false,
  },
});

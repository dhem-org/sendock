import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    {
      name: "sendock-license-notices",
      apply: "build",
      generateBundle() {
        // Vite lists dependencies, but not our license or copied components.
        for (const [fileName, path] of Object.entries({
          "LICENSE.txt": "../../LICENSE",
          "SHADCN-LICENSE.txt": "SHADCN-LICENSE.md",
        }))
          this.emitFile({
            type: "asset",
            fileName,
            source: readFileSync(new URL(path, import.meta.url)),
          });
      },
    },
  ],
  build: {
    license: { fileName: "dependencies.md" },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /\/node_modules\/(?:react|react-dom|scheduler)\// },
            { name: "validation", test: /\/node_modules\/zod\// },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    proxy: { "/config.json": "http://127.0.0.1:3000" },
  },
});

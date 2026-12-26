import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web", import.meta.url)),
    },
  },
  test: {
    include: [
      "packages/**/src/__tests__/**/*.test.ts",
      "apps/**/__tests__/**/*.test.ts",
      "scripts/__tests__/**/*.test.ts",
    ],
    environment: "node",
  },
});

import path from "node:path";
import { defineConfig } from "vitest/config";

// Separate from vite.config.ts on purpose: vitest 2.x pins its own vite copy,
// so sharing one config file makes the two Plugin types collide under tsc.
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  test: {
    environment: "jsdom",
    globals: true,
    // node:test files of the standalone prototypes (run them with `node --test`); vitest finds no suite in them.
    exclude: ["**/node_modules/**", "src/prototypes/**/*.test.mjs"],
  },
});

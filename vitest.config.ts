import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  test: {
    include: mode === "integration" ? ["test/**/*.integration.ts"] : ["test/**/*.test.ts"],
  },
}));

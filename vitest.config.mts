import path from "node:path";
import { defineConfig } from "vitest/config";
import { INTEGRATION_ENV, UNIT_ENV } from "./tests/setup/env";

const alias = {
  "@": path.resolve(__dirname, "src"),
  "server-only": path.resolve(__dirname, "tests/setup/empty.ts"),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
          env: UNIT_ENV,
          globalSetup: ["tests/setup/unit-global.ts"],
          fileParallelism: false, // one shared database
          testTimeout: 20_000,
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          env: INTEGRATION_ENV,
          globalSetup: ["tests/setup/integration-global.ts"],
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"] } },
      {
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: ["tests/integration/postgres.ts"],
          // Generous, because these tests ask what happens and not how fast.
          testTimeout: 60_000,
          hookTimeout: 60_000,
        },
      },
      { plugins: [react()], test: { name: "web", include: ["web/src/**/*.test.tsx"], environment: "happy-dom" } },
    ],
  },
});

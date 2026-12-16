import { defineConfig } from "vitest/config";

// Playwright owns e2e/; vitest runs only the unit and integration tests.
export default defineConfig({ test: { include: ["tests/**/*.test.ts"] } });

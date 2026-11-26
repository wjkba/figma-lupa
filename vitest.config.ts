import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["node_modules", "dist"],
    // Tests never ask npm for updates or print update notices.
    env: { LUPA_NO_UPDATE_CHECK: "1" },
  },
});

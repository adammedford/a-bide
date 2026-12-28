import { defineConfig } from "vitest/config";
import { abide } from "a-bide/vite";

export default defineConfig({
  plugins: [abide()],
  test: {
    include: ["test/dogfood/**/*.test.ts"],
  },
});

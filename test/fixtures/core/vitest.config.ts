import { abide } from "a-bide/vite";

export default {
  plugins: [abide()],
  test: {
    globals: true,
    include: ["test/**/*.test.ts"],
  },
};

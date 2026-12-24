import { gui } from "@zinn-dev/opencode-plugin-legacy-gui/gui/vite";
import { defineConfig } from "vite";

/**
 * The GUI files carry a `@jsxImportSource solid-js` pragma for the repo typecheck.
 * esbuild rejects that pragma under `jsx: preserve`, so the GUI tsconfig uses react-jsx.
 * The Solid Vite plugin has already transformed the JSX.
 * The inline tsconfig also keeps esbuild from resolving the package-root tsconfig,
 * which extends a repository file that a packed copy does not contain.
 */
export default defineConfig({
  esbuild: {
    tsconfigRaw: JSON.stringify({ compilerOptions: { jsx: "react-jsx" } }),
  },
  // The build points ZINN_GUI_OUT_FILE at a staging file so dist is replaced atomically.
  plugins: [
    gui({
      entry: "pkg/gui/index.tsx",
      outFile: process.env.ZINN_GUI_OUT_FILE ?? "dist/gui-experimental.cjs",
    }),
  ],
  build: { emptyOutDir: false },
});

import { defineConfig, globalIgnores } from "eslint/config";
import css from "@eslint/css";
import obsidianmd from "eslint-plugin-obsidianmd";

// Obsidian's own rules, the ones its community directory review applies.
// Run from the repo root so manifest.json, package.json and LICENSE are checked too.
export default defineConfig([
  // Build output, the Node build script and the Node test suite are not plugin code.
  globalIgnores(["node_modules", "dist", "main.js", "esbuild.config.mjs", "test"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mjs"],
        },
      },
    },
  },
  // styles.css ships to users, and the directory review lints it: a parse error such as an
  // unclosed block fails the review.
  {
    files: ["**/*.css"],
    plugins: { css },
    language: "css/css",
    extends: ["css/recommended"],
    rules: {
      // Obsidian's theme variables (--text-muted and so on) are defined by the app, not here.
      "css/no-invalid-properties": ["error", { allowUnknownVariables: true }],
    },
  },
]);

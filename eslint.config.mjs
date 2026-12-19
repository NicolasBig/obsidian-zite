import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

// Obsidian's ESLint rules (eslint-plugin-obsidianmd), the plugin its directory review uses.
// Run from the repo root so manifest.json, package.json and LICENSE are checked too.
export default defineConfig([
  // Build output, the Node build script, the test suites and their config are not plugin code.
  globalIgnores(["node_modules", "dist", "main.js", "esbuild.config.mjs", "test", "wdio.conf.mts", ".obsidian-cache"]),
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
]);

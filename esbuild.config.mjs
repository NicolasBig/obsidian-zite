import esbuild from "esbuild";
import { builtinModules } from "node:module";
import { copyFileSync, mkdirSync, watch } from "node:fs";

// dist/ is a complete plugin folder: the bundle plus copies of these files.
// The originals stay at the repo root, where Obsidian's community listing reads manifest.json.
const outdir = "dist";
const staticFiles = ["manifest.json", "styles.css"];

function copyStatic(file) {
  mkdirSync(outdir, { recursive: true });
  try {
    copyFileSync(file, `${outdir}/${file}`);
    return true;
  } catch (err) {
    if (err.code === "ENOENT") return false; // mid-save or mid-checkout; the next event copies it
    throw err;
  }
}

const prod = process.argv[2] === "production";

const ctx = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  // MIT asks that the notice travel with every copy, and the release ships main.js alone.
  banner: { js: "/*! Zite+, a fork of Zite. Zite: MIT License, Copyright (c) 2026 Jonathan Chen. Changes: MITNC-1.0, Copyright (c) 2026 Nicolas Bigot. See LICENSE: https://github.com/NicolasBig/obsidian-zite */" },
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtinModules,
  ],
  format: "cjs",
  target: "es2020",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: `${outdir}/main.js`,
});

staticFiles.forEach(copyStatic);

if (prod) {
  await ctx.rebuild();
  process.exit(0);
} else {
  await ctx.watch();
  // Neither file is part of the bundle, so esbuild does not watch them. Watch the
  // folder, not the files: a rename-based save replaces the file and ends a per-file watch.
  watch(".", (_event, name) => {
    if (staticFiles.includes(name) && copyStatic(name)) console.log(`copied ${name} to ${outdir}/`);
  });
}

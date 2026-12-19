# Contributing

Bug reports and pull requests are welcome at [github.com/jowch/Zite](https://github.com/jowch/Zite).

## Build from source

You need Node.js 22.6 or later.

```bash
npm install
npm run dev     # rebuilds dist/ on change
npm test        # unit tests
npm run lint    # Obsidian's own lint rules, as its plugin review applies them, plus a CSS check of styles.css
```

Link or copy `dist/` to `<vault>/.obsidian/plugins/zite/` to try a build.

## Releasing

To release, set the new version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, move the CHANGELOG's Unreleased entries under it, and push a tag with exactly that version (such as `0.1.0`, without a `v`). The release workflow builds the plugin, records a signed build provenance attestation for `main.js`, `manifest.json` and `styles.css` (as Obsidian's sample plugin does), and creates a draft GitHub release with those three files; publish the draft to make it installable. Anyone can check that a downloaded file was built by this workflow from this repository with `gh attestation verify main.js --repo jowch/Zite`.

## Changelog

Each pull request that changes what users see or do adds a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md), written for users.

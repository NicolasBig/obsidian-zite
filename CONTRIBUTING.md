# Contributing

Bug reports and pull requests are welcome at [github.com/jowch/Zite](https://github.com/jowch/Zite).

## Build from source

You need Node.js 22.6 or later.

```bash
npm install
npm run dev       # rebuilds dist/ on change
npm test          # unit tests
npm run lint      # Obsidian's ESLint rules (eslint-plugin-obsidianmd), the plugin its review uses
npm run lint:css  # Obsidian's Stylelint config for styles.css (stylelint-config-obsidianmd); warnings fail too
```

`.stylelintrc.json` checks browser support against Electron 37 and later, older than Obsidian's own default, because the directory review checks against an older Obsidian (1.11.4). It allows `css-text-indent`: caniuse calls it partial only because of the `hanging` and `each-line` keywords, which `styles.css` doesn't use. The negative `text-indent` gives author-date bibliographies their hanging indent, and the directory review still lists it as a warning.

Link or copy `dist/` to `<vault>/.obsidian/plugins/zite/` to try a build.

## Releasing

To release, set the new version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, move the CHANGELOG's Unreleased entries under it, and push a tag with exactly that version (such as `0.1.0`, without a `v`). The release workflow builds the plugin, records a signed build provenance attestation for `main.js`, `manifest.json` and `styles.css` (as Obsidian's sample plugin does), and creates a draft GitHub release with those three files; publish the draft to make it installable. Anyone can check that a downloaded file was built by this workflow from this repository with `gh attestation verify main.js --repo jowch/Zite`.

## Changelog

Each pull request that changes what users see or do adds a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md), written for users.

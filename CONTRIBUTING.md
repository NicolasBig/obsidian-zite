# Contributing

Bug reports and pull requests are welcome at [github.com/jowch/Zite](https://github.com/jowch/Zite).

## Build from source

You need Node.js 22.6 or later.

```bash
npm install
npm run dev       # rebuilds dist/ on change
npm test          # unit tests
npm run test:e2e  # end-to-end tests in Obsidian (see below)
npm run lint      # Obsidian's ESLint rules (eslint-plugin-obsidianmd), the plugin its review uses
npm run lint:css  # Obsidian's Stylelint config for styles.css (stylelint-config-obsidianmd); warnings fail too
```

`.stylelintrc.json` checks browser support against Electron 37 and later, older than Obsidian's own default, because the directory review checks against an older Obsidian (1.11.4). It allows `css-text-indent`: caniuse calls it partial only because of the `hanging` and `each-line` keywords, which `styles.css` doesn't use. The negative `text-indent` gives author-date bibliographies their hanging indent, and the directory review still lists it as a warning.

Link or copy `dist/` to `<vault>/.obsidian/plugins/zite/` to try a build.

## End-to-end tests

`npm run test:e2e` runs Zite in a real Obsidian, using [wdio-obsidian-service](https://github.com/jesse-r-s-hines/wdio-obsidian-service), against a fake Zotero. Build first (`npm run build`): the tests load `dist/`. The first run downloads Obsidian into `.obsidian-cache/`. CI runs them on two versions: the `minAppVersion` from `manifest.json` on the oldest installer that runs it, and the latest release. Set `OBSIDIAN_VERSIONS` to try others, such as `OBSIDIAN_VERSIONS=latest-beta/latest`. CI's `e2e-beta` job runs the current beta on every push and weekly, once the `OBSIDIAN_EMAIL` and `OBSIDIAN_PASSWORD` secrets hold an Obsidian Insiders account with two-factor sign-in off. A beta failure doesn't block merging. On Linux without a display, wrap the command in `xvfb-run -a`.

- **The fake Zotero** (`test/e2e/fake-zotero.ts`) answers on Zotero's port, 23119, in the shapes Zotero 10's local API uses, from the library in `test/e2e/fixtures.ts`. That library holds a few well-known papers, a group library, two highlights and 3,000 generated items. Its formatting is a simplified Nature and APA, not real CSL. When Zite starts relying on more of Zotero's API, add it there, and check the shape against Zotero's `server_localAPI.js`. Tests can read its request log and take it offline.
- **The notes** the tests open are in `test/e2e/vault/`. Each test puts the vault, the fake Zotero and Zite's caches back first.
- **Performance** (`test/e2e/specs/performance.e2e.ts`) mostly counts things that don't depend on the machine: requests to Zotero, and citations redrawn while typing. Timings have budgets several times what CI needs, so only a large slowdown fails them. CI lists each timing in the job summary.
- **Not covered:** the real Zotero app, and pasting into Google Docs or Word. Those still need a manual check.

## Releasing

To release, set the new version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, move the CHANGELOG's Unreleased entries under it, and push a tag with exactly that version (such as `0.1.0`, without a `v`). The release workflow builds the plugin, records a signed build provenance attestation for `main.js`, `manifest.json` and `styles.css` (as Obsidian's sample plugin does), and creates a draft GitHub release with those three files; publish the draft to make it installable. Anyone can check that a downloaded file was built by this workflow from this repository with `gh attestation verify main.js --repo jowch/Zite`.

## Changelog

Each pull request that changes what users see or do adds a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md), written for users.

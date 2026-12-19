# Contributing

Bug reports and pull requests are welcome at [github.com/jowch/Zite](https://github.com/jowch/Zite).

## Build from source

You need Node.js 22.6 or later.

```bash
npm install
npm run dev     # rebuilds dist/ on change
npm test        # unit tests
npm run lint    # Obsidian's own lint rules, as its plugin review applies them
```

Link or copy `dist/` to `<vault>/.obsidian/plugins/zite/` to try a build.

## Releasing

To release, set the new version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, move the CHANGELOG's Unreleased entries under it, and push a tag with exactly that version (such as `0.1.0`, without a `v`). The release workflow builds the plugin and creates a draft GitHub release with `main.js`, `manifest.json` and `styles.css`; publish the draft to make it installable.

## Changelog

Each pull request that changes what users see or do adds a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md), written for users.

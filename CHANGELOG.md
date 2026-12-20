# Changelog

All notable changes to Zite are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each pull request that changes what users see or do adds a line under **Unreleased**, written for users rather than as a commit summary.

## [Unreleased]

### Added

- Zite can read your synced library from zotero.org when the Zotero app isn't running. Add a read-only Zotero API key in the new **Zotero connection** settings; Obsidian keeps it in its secret storage. "Zotero web" shows in the status bar while Zite reads from the web, and it goes back to the app once it's open. **Read Zotero from** can also be set to the app only or the web only. ([#34])
- **Sign in with Zotero** in Zite's settings creates that read-only key for you: approve Zite on zotero.org and the browser hands the key back to Obsidian, with nothing to copy or paste. ([#36])
- Both pickers search a copy of your libraries kept on this device, so results show as you type even with a big library or while Zotero is closed, and a restart doesn't load everything again. Zite fills it from the Zotero app in seconds (from zotero.org if the app has never run), then fetches only what changed. Highlight search now also matches the highlight's tags and the paper's title, authors and journal. **Reload citations from Zotero** clears and refills it. ([#39])

### Fixed

- The **Copy key** button on bibliography entries no longer uses the CSS `all` property, which Obsidian's directory review disallows. It looks the same as before. ([#31])
- Reading view no longer shows a second **References** list. One could be left behind after updating or reloading Zite, after a change to the citation display, or after editing near the end of a note, and switching from live preview back to reading view could still show "(loading…)". ([#33])
- Live preview no longer keeps showing "(loading…)" in the bibliography after you switch to it from reading view. A reference that finished loading while reading view was showing didn't reach live preview. ([#37])

## [0.1.1] - 2026-12-19

### Fixed

- Words that Zotero marks as small caps in a title now show in small caps in the Cite picker. A missing brace in `styles.css` broke that style, and Obsidian's directory review flagged the stylesheet as invalid. ([#30])

## [0.1.0] - 2026-12-19

The first release.

### Added

- **Cite (insert citation)** command: search your personal and group Zotero libraries and insert a citation as a readable Markdown link, such as `[Lee, Nat Commun, 2019](zotero://select/library/items/UJJS8NPL)`. Nothing else is written to the note. ([#1])
- The picker searches an in-memory index of your libraries, loaded once in the background and refreshed each time the picker opens, so results appear as you type. Words match in any order across title, authors, journal and year. ([#4])
- By default, citations render as numbers in reading view and live preview, numbered by first appearance, with the formatted reference on hover and a link that selects the item in Zotero. Adjacent links form one citation, such as `[1, 2]`, and runs of three or more collapse to a range, such as `[1–3]`. ([#1])
- A bibliography at the bottom of each note, under a heading you can set (References by default), rendered only, never written to the file. ([#1])
- Bibliography entries link to the **Article** (its DOI, or its web URL when it has no DOI) and to the item in **Zotero**. Hovering the Article link shows the full DOI or URL. ([#8])
- **Citation display** setting: brackets `[1]`, parentheses `(1)`, superscript ¹, or the citation style's own in-text form, including author-date styles such as `(Lee et al., 2019)`. Author-date styles get an unnumbered bibliography, sorted alphabetically. ([#10])
- **Citation style** setting: a list of common styles, or **Custom…** for any style ID from zotero.org/styles. The default is Nature. ([#1], [#10])
- **Copy with citations** command: copies the note so it pastes anywhere in a Google Doc, new or existing, in Chrome or Safari, with live Zotero citations. The same copy pastes into a Word document, where each citation arrives as a Zotero field (tested on macOS). Headings, bold, italics, code, links, lists and quotes come through as Docs formatting. Choose Zotero → Refresh afterwards, in either app, to format and number the citations. In Google Docs it relies on Google Docs' undocumented clipboard format; the two transfer-format commands remain as fallbacks. ([#14], [#16], [#18])
- **Export to Google Docs** command: writes `<note> (Google Docs).html`, in Zotero's transfer format, next to the note. Upload it to Google Drive, open it in Google Docs and choose Zotero → Refresh to get live Zotero citations and a bibliography. ([#1])
- **Copy for Google Docs (Zotero transfer)** command: puts the same transfer document on the clipboard, to paste into a new, empty Google Doc. ([#13])
- **Include bibliography in export** setting (on by default), to export only the citations. ([#12])
- **Copy Zotero item key** command and right-click menu item, to cite the same item in a Google Doc or Word file that already uses Zotero by pasting the key into Zotero → Add/Edit Citation. ([#9])
- A **Copy key** button on each bibliography entry. ([#11])
- A "Zotero offline" status bar indicator, shown only while Zotero can't be reached. The plugin checks again in the background with a growing delay, and when Zotero comes back it reloads only the citations that failed. ([#6])
- Requests that Zotero doesn't answer, which can happen just after it starts, time out and are retried, so citations come back on their own after a Zotero restart. ([#7])
- **Reload citations from Zotero** command. ([#1])
- Citations of Zotero highlights and other annotations. **Cite highlight**, or Tab in the Cite picker, searches the text and comments of your annotations. The citation cites the annotation's item, so numbering, the bibliography and exports treat it like any other citation of that item. Hovering shows the highlighted text, its comment and page, or the image for an image annotation; clicking opens the PDF in Zotero at the highlight. ([#20])
- **Page numbers from highlights** setting (off by default): citations of highlights show the page in the note and pass it to Zotero in Copy with citations and the Google Docs export. ([#20])
- Zite's settings now appear in the search box of Obsidian's Settings window. ([#22])
- **Show image highlights** setting (on by default): turn it off and the plugin reads no files outside your vault. ([#23])
- Release files carry a signed build provenance attestation, so you can check that a downloaded `main.js`, `manifest.json` or `styles.css` was built by GitHub Actions from this repository: `gh attestation verify main.js --repo jowch/Zite`. ([#26])

### Changed

These matter only if you installed a development build.

- The plugin is now called Zite (formerly Obstero, Zotsidian, then Simple Zotero), with plugin ID `zite`, and the repository moved to github.com/jowch/Zite. Obsidian's directory doesn't allow names with parts of "Obsidian" in them. Move the plugin to `.obsidian/plugins/zite/`, and copy `data.json` from the old plugin folder to keep your settings. CSS classes now start with `zite-` instead of `simple-zotero-` (or `zotsidian-`), so update any CSS snippet that styles them. ([#2], [#21], [#24])
- The transfer-format commands are renamed **Copy for a new Google Doc (Zotero transfer format)** and **Export to Google Docs (file for a new Doc)**, and the copy's command ID changed, so re-assign any hotkey you gave it. ([#14])
- **Insert citation** is renamed **Cite (insert citation)**, so typing `/cite` finds it when Obsidian's Slash commands core plugin is on. Its command ID is unchanged, so hotkeys keep working. ([#17])
- **Copy for Google Docs** is now **Copy with citations**. Its command ID is unchanged, so hotkeys keep working. ([#18])
- Copy with citations and the exports cite an item once per citation, even when the citation links it twice, as two highlights of the same paper do. Before, Zotero received the item twice. ([#20])
- The build writes a complete plugin folder to `dist/`. Copy or link that folder, not the repository root. ([#5])
- Requires Obsidian 1.15 or later (was 1.5). ([#22])

### Fixed

- A hover card left open when the plugin is disabled or updated now closes. ([#21])
- Titles with Zotero's rich-text formatting, such as *Balanus amphitrite* or α₂, show in the picker in italics, subscript, superscript, bold or small caps instead of as raw `<i>` and `<sub>` tags with gaps around them. Typing matches the visible words only, so `sub` no longer finds every title with a subscript, and inserted link text never contains tags. ([#19])

[Unreleased]: https://github.com/jowch/Zite/compare/0.1.1...HEAD
[0.1.1]: https://github.com/jowch/Zite/compare/0.1.0...0.1.1
[0.1.0]: https://github.com/jowch/Zite/releases/tag/0.1.0
[#1]: https://github.com/jowch/Zite/pull/1
[#2]: https://github.com/jowch/Zite/pull/2
[#4]: https://github.com/jowch/Zite/pull/4
[#5]: https://github.com/jowch/Zite/pull/5
[#6]: https://github.com/jowch/Zite/pull/6
[#7]: https://github.com/jowch/Zite/pull/7
[#8]: https://github.com/jowch/Zite/pull/8
[#9]: https://github.com/jowch/Zite/pull/9
[#10]: https://github.com/jowch/Zite/pull/10
[#11]: https://github.com/jowch/Zite/pull/11
[#12]: https://github.com/jowch/Zite/pull/12
[#13]: https://github.com/jowch/Zite/pull/13
[#14]: https://github.com/jowch/Zite/pull/14
[#16]: https://github.com/jowch/Zite/pull/16
[#17]: https://github.com/jowch/Zite/pull/17
[#18]: https://github.com/jowch/Zite/pull/18
[#19]: https://github.com/jowch/Zite/pull/19
[#20]: https://github.com/jowch/Zite/pull/20
[#21]: https://github.com/jowch/Zite/pull/21
[#22]: https://github.com/jowch/Zite/pull/22
[#23]: https://github.com/jowch/Zite/pull/23
[#24]: https://github.com/jowch/Zite/pull/24
[#26]: https://github.com/jowch/Zite/pull/26
[#30]: https://github.com/jowch/Zite/pull/30
[#31]: https://github.com/jowch/Zite/pull/31
[#33]: https://github.com/jowch/Zite/pull/33
[#39]: https://github.com/jowch/Zite/pull/39
[#36]: https://github.com/jowch/Zite/pull/36
[#34]: https://github.com/jowch/Zite/pull/34
[#37]: https://github.com/jowch/Zite/pull/37

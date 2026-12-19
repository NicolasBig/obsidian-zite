# Simple Zotero

Zotero citations you can copy into Google Docs or Word. Cite items and highlights from Zotero in your notes, see them as numbered references with a bibliography, and copy the note into a Google Doc or Word document with its Zotero citations intact. It talks to Zotero's local API, so it needs Zotero 7 or later running on the same computer. It does not need Better BibTeX. Desktop only, and it needs Obsidian 1.15 or later.

## Network use and files outside your vault

- **Network:** the plugin talks only to Zotero's local API at `http://localhost:23119`, on your own computer, to search your libraries and format citations. It sends nothing over the internet and has no telemetry. A bibliography entry's Article link (its DOI or URL) opens in your browser only when you click it. Zotero itself may download a citation style from zotero.org the first time you use it.
- **Files outside your vault:** to show image annotations, the plugin reads the picture Zotero saved for that annotation in its data directory (`~/Zotero/cache/` by default; see the **Zotero data directory** setting). Zotero's local API doesn't serve these pictures, so the plugin reads Zotero's copy. It reads nothing else there and writes nothing. Turn off **Show image highlights** and it reads no files outside your vault.
- **macOS clipboard:** on macOS, **Copy with citations** also adds a copy of the note in the form Safari reads. Obsidian can't add that form to the clipboard itself, so the plugin runs the system's `osascript` and hands it the data directly; it writes no files. It doesn't touch the clipboard if you've copied something else in the meantime.

## Setup

1. In Zotero, open Settings → Advanced and turn on **Allow other applications on this computer to communicate with Zotero**.
2. Build the plugin (`npm install && npm run build`) and copy the contents of `dist/` (`main.js`, `manifest.json` and `styles.css`) into `<vault>/.obsidian/plugins/simple-zotero/`.
3. Enable Simple Zotero under Settings → Community plugins.

## How citations are stored

Each citation is an ordinary Markdown link whose text you can read and whose URL points at the Zotero item:

```markdown
DNA is organized by protofibrils [Lee, Nat Commun, 2019](zotero://select/library/items/UJJS8NPL).
Two at once [Lee, PNAS, 2016](zotero://select/library/items/L4XYR7PD) [Lande, Nature, 2007](zotero://select/library/items/3FTJ24XL).
```

- The link text is "first author, journal abbreviation, year".
- Items in a group library use `zotero://select/groups/<group id>/items/<key>`.
- Links separated only by spaces form one citation.
- A citation of a Zotero highlight (or another annotation) adds `?annotation=<key>` to the item's link, as in `[Lee, Nat Commun, 2019](zotero://select/library/items/UJJS8NPL?annotation=8XKM2Q4T)`. The link still names the item, so it numbers, appears in the bibliography and exports like any citation of that item, and without the plugin Zotero still opens the item.
- Nothing else is written to the note: no numbers, no frontmatter, no companion files. The note stays readable without the plugin.

## Commands

- **Cite (insert citation)**: search all your Zotero libraries as you type, by any mix of words from the title, authors, journal and year (such as `lee macrophage 2019`), and insert a citation link at the cursor. With Obsidian's Slash commands core plugin on, type `/cite` in a note to run it. Simple Zotero loads your libraries once in the background and picks up changes each time the picker opens.
- **Cite highlight (insert citation of a Zotero annotation)**: search the text and comments of your PDF highlights, notes and image annotations, and cite the item a highlight belongs to, pointing at the highlight. In the Cite picker, press Tab to switch between items and highlights. Zotero runs this search, so results appear a moment after you stop typing. In Zotero 10 it also matches the item's authors and title, so `lee macrophage` finds highlights on Lee's papers that mention macrophages. Annotations on a file that isn't attached to an item can't be cited.
- **Copy with citations**: copies the note so it pastes anywhere in a Google Doc (Chrome or Safari) or a Word document (macOS), new or existing, with live Zotero citations. Then choose Zotero → Refresh to format and number the citations. The copy carries no bibliography; add one with Zotero → Add/Edit Bibliography if the document doesn't have one. If Zotero is slow and the copy misses the moment the browser allows it, a notice with a **Copy** button appears; click it to finish.
  - In Google Docs, headings, bold, italics, code, links, lists and quotes come through as Docs formatting, and the Zotero Connector links each citation as you paste. This writes Google Docs' own clipboard format, which Google doesn't document and could change. If it stops working, use one of the two commands below. On macOS, the copy for Safari is added through the system's `osascript` (see [Network use and files outside your vault](#network-use-and-files-outside-your-vault)).
  - In Word, each citation arrives as a Zotero field showing its link text until you refresh. In a document that doesn't use Zotero yet, Refresh first asks for a citation style. Needs Zotero's Word add-in.
- **Copy for a new Google Doc (Zotero transfer format)**: puts Zotero's transfer document on the clipboard. Paste it into a new, empty Google Doc, then choose Zotero → Refresh. Zotero converts the transfer format only when the Doc starts with it, so pasting into the middle of an existing Doc leaves the citations as raw `ITEM CSL_CITATION` text.
- **Export to Google Docs (file for a new Doc)**: writes the same transfer document to `<note> (Google Docs).html` next to the note. Upload it to Google Drive, open it with Google Docs, then choose Zotero → Refresh.
- **Copy Zotero item key**: copies the key of the citation at the cursor (the 8 characters at the end of its `zotero://` link). Zotero's citation search finds an item by its exact key, so in a Google Doc or Word file that already uses Zotero, choose Zotero → Add/Edit Citation, paste the key and press Enter. The search takes one key at a time, so for a citation of several items, paste each key in turn. In reading view and live preview, each bibliography entry also has a **Copy key** button next to its Article and Zotero links, and you can right-click a citation number, or a bibliography entry's number, to copy its key.
- **Reload citations from Zotero**: drops the cached entries, for example after editing an item in Zotero.

## Display

In reading view and live preview, each citation shows as a number such as `[1]` or `[1, 2]`, numbered in order of first appearance. Hovering shows the formatted reference, and clicking selects the item in Zotero. A bibliography appears at the bottom of the note, each entry with an "Article" link (its DOI, or its URL when it has no DOI) and a "Zotero" link. In live preview, moving the cursor into a citation shows its source so you can edit it.

Citations inside embedded notes (`![[Other note]]`) and hover previews keep their readable link text instead of numbers, because their numbering would clash with the host note's. Links in frontmatter, code, `%% %%` comments and HTML comments are ignored.

If Zotero is closed or its local API is off, "Zotero offline" appears in the status bar; it is hidden otherwise. While offline, the plugin checks Zotero in the background (after 5 s, then 10 s, 20 s and so on, up to every 5 minutes) and whenever Obsidian gets focus or you open a note. Click the indicator to check now. When Zotero comes back, only the citations that failed are fetched again. A request Zotero does not answer within 15 s (30 s for formatted entries and large library pages) counts as a failure and is retried on the same kind of schedule. This can happen just after Zotero starts, so citations may take a minute or so to come back after a restart.

The plugin settings hold:

- **Citation display**: brackets `[1]` (the default), parentheses `(1)`, superscript ¹, or **citation style**, which shows the style's own in-text citation as Zotero formats it. A numeric style such as IEEE or Nature keeps the note's numbers in the style's form, and an author-date style shows citations such as `(Lee et al., 2019; Kim, 2020)` with an alphabetical, unnumbered bibliography. Until Zotero has formatted any of the note's items, citations show as `[1]`; with an author-date style, an item Zotero could not format shows its link text. Zotero formats each item on its own, so two works by the same author and year both read `(Lee, 2019)`, without `2019a` and `2019b`.
- **Citation style** (default Nature): a list of common styles, or **Custom…** for any style ID from [zotero.org/styles](https://www.zotero.org/styles), which Zotero downloads on first use. Zotero's local API has no way to list the styles installed in Zotero, so the list is fixed.
- **Bibliography heading**.
- **Include bibliography in export** (on by default; applies to the transfer-format copy and export): turn it off to export only the citations. Zotero → Refresh then adds no bibliography, and you can add one later in Google Docs with Zotero → Add/Edit Bibliography.

Changing the display needs no new requests to Zotero. Copying and exporting to Google Docs always use the citation style, since Zotero formats the citations there.

Citations of highlights look like any other citation. Hovering shows the reference and, under it, the highlighted text, its comment and page, or for an image annotation the image itself. Clicking opens the PDF in Zotero at the highlight, and right-clicking lists each highlight in the citation, plus **Show item in Zotero**. Zotero can only open a PDF that is on this computer, so for a file that isn't downloaded the click does nothing; use Show item in Zotero instead. If the highlight is deleted, the citation still cites its item. Zotero saves an image annotation's picture in its cache folder once it has shown it on this computer; until then the hover says "Image will load after opening the PDF in Zotero."

Three more settings, under **Zotero highlights**:

- **Page numbers from highlights** (off by default): citations of a highlight show its page, such as `[1, p. 12]` or `(Lee et al., 2019, p. 12)`, and Copy with citations and the Google Docs export pass the page to Zotero, which formats it in the document's citation style. The page is the one printed on the PDF page, so it can read `xii` or `e1234`. In the note, Simple Zotero adds the page to Zotero's citation itself, always as `p.` or `pp.`, so a style such as Chicago author-date, which writes `(Lee 2019, 12)`, reads differently in the note than in the document; in Docs and Word, Zotero formats it in the style. If a highlight's page can't be found when you copy or export (the highlight was deleted, or Zotero couldn't be reached), the notice says how many citations went out without their page.
- **Show image highlights** (on by default): hovering a citation of an image annotation shows its picture, read from Zotero's cache folder. Turn it off and the plugin reads no files outside your vault; the hover then shows the highlight's comment and page only.
- **Zotero data directory** (default `~/Zotero`): where image annotations are read from. Change it if Zotero's Settings → Advanced → Files and Folders shows another folder.

The first time you click a citation, Obsidian asks whether to open `zotero://` links. Tick "Always open zotero:// links" to stop the question.

## Development

```bash
npm install
npm run dev     # rebuilds dist/ on change
npm test        # unit tests
npm run lint    # Obsidian's own lint rules, as its plugin review applies them
```

To release, set the new version in `manifest.json` and `package.json`, add it to `versions.json` with its `minAppVersion`, move the CHANGELOG's Unreleased entries under it, and push a tag with exactly that version (such as `0.1.0`, without a `v`). The release workflow builds the plugin and creates a draft GitHub release with `main.js`, `manifest.json` and `styles.css`; publish the draft to make it installable.

Each pull request that changes what users see or do adds a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md), written for users.

import { browser } from "@wdio/globals";
import { fakeZotero } from "../fake-zotero.ts";
import { type Mode, VIEW, bibliographies, citations, openNote, resetAll, setMode, waitForBibliography, waitForHighlight, withPlugin } from "../helpers.ts";

const WATSON = "Watson, J. D. & Crick, F. H. C. Molecular Structure of Nucleic Acids";

describe("Rendering citations", function () {
  beforeEach(resetAll);

  for (const mode of ["live", "reading"] as Mode[]) {
    describe(mode === "live" ? "live preview" : "reading view", function () {
      it("numbers citations in order of first use and groups adjacent links", async function () {
        await openNote("Citations.md", mode);
        // Watson; Shannon+Jumper grouped; Watson again; the group-library paper; a Jumper highlight.
        expect(await citations(mode)).toEqual(["[1]", "[2, 3]", "[1]", "[4]", "[3]"]);
      });

      it("draws one bibliography with each item once, from both libraries", async function () {
        await openNote("Citations.md", mode);
        const bibs = await bibliographies(mode);
        expect(bibs).toHaveLength(1);
        expect(bibs[0].heading).toBe("References");
        expect(bibs[0].entries.map((e) => e.number)).toEqual(["[1]", "[2]", "[3]", "[4]"]);
        expect(bibs[0].entries[0].text).toContain(WATSON);
        expect(bibs[0].entries[3].text).toContain("Attention is All you Need");
        // An item with a DOI links to the article; one without (Vaswani) only to Zotero.
        expect(bibs[0].entries[0].links).toEqual(["Article", "Zotero"]);
        expect(bibs[0].entries[3].links).toEqual(["Zotero"]);
      });
    });
  }

  it("fills in live preview after a switch from reading view, with one bibliography", async function () {
    // Hold Zotero's answers until reading view shows, so they arrive while live preview is hidden.
    fakeZotero().delayMs = 500;
    await openNote("Citations.md", "reading");
    await setMode("live");
    await waitForBibliography("live");
    await setMode("reading");
    await waitForBibliography("reading");
    expect(await bibliographies("reading")).toHaveLength(1);
    expect(await bibliographies("live")).toHaveLength(1);
  });

  it("gives each citation the full reference as its tooltip", async function () {
    await openNote("Citations.md", "live");
    // Obsidian draws the tooltip from aria-label; whether its own hover code shows it is Obsidian's job.
    const labels = await browser.execute((sel) => [...document.querySelectorAll(`${sel} .zite-cite`)].map((el) => el.getAttribute("aria-label")), VIEW.live);
    expect(labels[0]).toContain(`[1] ${WATSON}`);
    // A group lists every item it cites.
    expect(labels[1]).toContain("[2] Shannon, C. E. A Mathematical Theory of Communication");
    expect(labels[1]).toContain("[3] Jumper, John");
  });

  it("shows the highlighted text when hovering a citation of a highlight", async function () {
    await openNote("Citations.md", "live");
    // Hover once the highlight has loaded: its arrival redraws the citation, which takes down a card
    // opened on the old element.
    await waitForHighlight("HLFOLD01");
    await browser.executeObsidian(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    // The last citation in the note cites a highlight.
    const cites = await $$(`${VIEW.live} .zite-cite`);
    const cite = cites[cites.length - 1];
    // Scroll first and let it settle: a scroll takes the card down, as it should for a user.
    await cite.scrollIntoView({ block: "center" });
    await browser.pause(200);
    await cite.moveTo();
    const card = $(".zite-hover-card");
    await card.waitForDisplayed();
    await browser.waitUntil(async () => (await card.getText()).includes("AlphaFold greatly improves"), {
      timeoutMsg: "the highlight's text never appeared in the hover card",
    });
    expect(await card.getText()).toContain("Key claim");
  });

  it("follows the citation display setting without asking Zotero again", async function () {
    await openNote("Citations.md", "live");
    // The highlight loads apart from the items; let it finish so its requests aren't counted.
    await waitForHighlight("HLFOLD01");
    const before = fakeZotero().requests.length;
    await withPlugin("setCitationFormat", "parentheses");
    await browser.waitUntil(async () => (await citations("live"))[0] === "(1)");
    expect(await citations("live")).toEqual(["(1)", "(2, 3)", "(1)", "(4)", "(3)"]);
    expect(fakeZotero().requests.length).toBe(before);
  });

  it("refetches in the new style and shows author-date citations", async function () {
    await openNote("Citations.md", "live");
    await withPlugin("setStyle", "apa");
    await withPlugin("setCitationFormat", "style");
    await browser.waitUntil(async () => (await citations("live"))[0] === "(Watson & Crick, 1953)", {
      timeoutMsg: `citations never switched to APA: ${JSON.stringify(await citations("live"))}`,
    });
    await waitForBibliography("live");
    const [bib] = await bibliographies("live");
    // Author-date bibliographies are unnumbered and sorted by author.
    expect(bib.entries.map((e) => e.number)).toEqual(["", "", "", ""]);
    expect(bib.entries.map((e) => e.text.split(",")[0])).toEqual(["Jumper", "Shannon", "Vaswani", "Watson"]);
  });
});

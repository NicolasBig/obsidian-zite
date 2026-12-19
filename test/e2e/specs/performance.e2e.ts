import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { fakeZotero } from "../fake-zotero.ts";
import { generatedKey, largeNote } from "../large-note.ts";
import { VIEW, bibliographies, openNote, resetAll, setMode, waitForBibliography } from "../helpers.ts";
import { record } from "../metrics.ts";

/**
 * Performance regressions, checked two ways. Counts (requests to Zotero, elements redrawn) are
 * exact and don't depend on the machine, so they carry most of the weight. Timings use budgets
 * several times what a CI runner needs, to catch a change that makes something much slower (an
 * accidental full refetch or redraw, a quadratic loop) without failing on a slow runner.
 */

const PARAGRAPHS = 300;
const DISTINCT = 150;
const BUDGET_MS = {
  /** Open a 300-paragraph note in live preview until every bibliography entry is formatted */
  openLive: 5000,
  /** The same note switched to reading view */
  openReading: 8000,
  /** One keystroke in that note: the editor's synchronous update, median of 40 */
  keystroke: 50,
  /** One picker search over the whole library (3,000+ items), median of 60 */
  search: 15,
};

const formatted = (r: { params: Record<string, string> }) => (r.params.include ?? "").includes("bib");

describe("Performance", function () {
  before(async function () {
    await resetAll();
    await obsidianPage.write("Large.md", largeNote(PARAGRAPHS, DISTINCT));
  });

  it("formats each of a long note's items once, in batches of at most 50", async function () {
    fakeZotero().requests = [];
    const start = Date.now();
    await openNote("Large.md", "live");
    const openLive = Date.now() - start;
    record("Open long note, live preview (ms)", openLive, BUDGET_MS.openLive);
    expect(openLive).toBeLessThan(BUDGET_MS.openLive);
    // Every item once, in batches of at most 50. How the 150 split depends on timing.
    const batches = fakeZotero().requests.filter(formatted).map((r) => r.params.itemKey.split(","));
    const keys = batches.flat();
    expect(keys).toHaveLength(DISTINCT);
    expect(new Set(keys).size).toBe(DISTINCT);
    expect(Math.max(...batches.map((b) => b.length))).toBeLessThanOrEqual(50);
    expect(batches.length).toBeLessThanOrEqual(4);
    expect((await bibliographies("live"))[0].entries).toHaveLength(DISTINCT);
  });

  it("switches to reading view without asking Zotero again", async function () {
    fakeZotero().requests = [];
    const start = Date.now();
    await setMode("reading");
    await waitForBibliography("reading");
    const openReading = Date.now() - start;
    record("Switch long note to reading view (ms)", openReading, BUDGET_MS.openReading);
    expect(openReading).toBeLessThan(BUDGET_MS.openReading);
    expect(fakeZotero().count(formatted)).toBe(0);
    expect(await bibliographies("reading")).toHaveLength(1);
    await setMode("live");
    await waitForBibliography("live");
    expect(fakeZotero().count(formatted)).toBe(0);
  });

  it("types without redrawing citations or asking Zotero", async function () {
    fakeZotero().requests = [];
    const result = await browser.executeObsidian(async ({ app, obsidian }, sel) => {
      const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView)!;
      const editor = view.editor;
      // Mid-note, in prose between citations, scrolled into view: live preview only draws what shows.
      editor.setCursor(100, 10);
      editor.scrollIntoView({ from: { line: 100, ch: 0 }, to: { line: 100, ch: 0 } }, true);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const drawn = document.querySelectorAll(`${sel} .zite-cite`).length;
      let redrawn = 0;
      const observer = new MutationObserver((records) => {
        for (const r of records) {
          r.addedNodes.forEach((n) => {
            if (n instanceof HTMLElement && (n.matches(".zite-cite, .zite-bibliography") || n.querySelector(".zite-cite, .zite-bibliography"))) redrawn++;
          });
        }
      });
      observer.observe(document.querySelector(sel)!, { childList: true, subtree: true });
      const times: number[] = [];
      for (let i = 0; i < 40; i++) {
        const t = performance.now();
        editor.replaceRange("x", editor.getCursor());
        times.push(performance.now() - t);
        // Let the editor draw before the next keystroke, as a typist would.
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      observer.disconnect();
      times.sort((a, b) => a - b);
      return { median: times[times.length >> 1], redrawn, drawn };
    }, VIEW.live);
    record("Keystroke in long note, median (ms)", result.median, BUDGET_MS.keystroke);
    // Citations around the cursor are on screen, so a redraw would be seen.
    expect(result.drawn).toBeGreaterThan(10);
    expect(result.redrawn).toBe(0);
    expect(result.median).toBeLessThan(BUDGET_MS.keystroke);
    expect(fakeZotero().requests).toHaveLength(0);
  });

  it("searches the whole library quickly in the picker's index", async function () {
    const median = await browser.executeObsidian(({ app }) => {
      const library = (app as any).plugins.plugins.zite.library;
      const queries = ["protein", "immune response", "chen 2001", "kinase pathway model", "synthetic 2999", "ga"];
      const times: number[] = [];
      for (let round = 0; round < 10; round++) {
        for (const q of queries) {
          const t = performance.now();
          library.search(q, 50);
          times.push(performance.now() - t);
        }
      }
      times.sort((a, b) => a - b);
      return times[times.length >> 1];
    });
    record("Picker search over the whole library, median (ms)", median, BUDGET_MS.search);
    expect(median).toBeLessThan(BUDGET_MS.search);
  });

  it("reopens the picker with one versions check per library when nothing changed", async function () {
    await obsidianPage.openFile("Draft.md");
    // Let the first refresh after startup finish.
    await browser.executeObsidian(({ app }) => (app as any).plugins.plugins.zite.library.refresh());
    fakeZotero().requests = [];
    await browser.executeObsidianCommand("zite:insert-citation");
    await $(".prompt-input").waitForDisplayed();
    await browser.keys("protein");
    await browser.waitUntil(async () => (await $$(".suggestion-item")).length > 0);
    await browser.keys("Escape");
    const unchanged = fakeZotero().requests.filter((r) => r.params.format === "versions");
    expect(unchanged.map((r) => r.status)).toEqual([304, 304]);
    // No library pages and no items: the index is already current.
    expect(fakeZotero().count((r) => (r.params.include ?? "").includes("csljson"))).toBe(0);
  });

  it("fetches only the changed item after an edit in Zotero", async function () {
    const key = generatedKey(1234);
    fakeZotero().editTitle(key, "A freshly edited title about zebrafish");
    fakeZotero().requests = [];
    await browser.executeObsidian(({ app }) => (app as any).plugins.plugins.zite.library.refresh());
    const fetched = fakeZotero()
      .requests.filter((r) => (r.params.include ?? "").includes("csljson"))
      .map((r) => r.params.itemKey ?? `page from ${r.params.start}`);
    expect(fetched).toEqual([key]);
    const found = await browser.executeObsidian(({ app }) =>
      (app as any).plugins.plugins.zite.library.search("zebrafish", 5).map((e: { title: string }) => e.title),
    );
    expect(found).toEqual(["A freshly edited title about zebrafish"]);
  });
});

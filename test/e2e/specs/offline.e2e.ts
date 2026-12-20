import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { fakeZotero } from "../fake-zotero.ts";
import { bibliographies, citations, openNote, resetAll, waitForBibliography } from "../helpers.ts";

async function statusBar(): Promise<string | null> {
  return browser.execute(() => {
    const el = document.querySelector<HTMLElement>(".zite-status");
    return el && el.style.display !== "none" && el.isConnected && el.offsetParent !== null ? el.textContent : null;
  });
}

describe("Zotero closed", function () {
  beforeEach(resetAll);

  it("keeps numbers, falls back to link text, and recovers when Zotero is back", async function () {
    fakeZotero().online = false;
    await openNote("Citations.md", "live", { waitForEntries: false });
    await browser.waitUntil(async () => (await statusBar()) === "Zotero offline", {
      timeoutMsg: "the status bar never said Zotero is offline",
    });
    expect(await citations("live")).toEqual(["[1]", "[2, 3]", "[1]", "[4]", "[3]"]);
    // Each entry shows the link text it was cited with.
    await browser.waitUntil(async () => ((await bibliographies("live"))[0]?.entries[0]?.text ?? "").includes("Watson, Nature, 1953"));

    fakeZotero().online = true;
    // Clicking the status bar item pings Zotero and retries what failed, without a reload.
    await $(".zite-status").click();
    await waitForBibliography("live");
    expect((await bibliographies("live"))[0].entries[0].text).toContain("Molecular Structure of Nucleic Acids");
    await browser.waitUntil(async () => (await statusBar()) === null, { timeoutMsg: "the offline notice stayed" });
  });

  it("recovers on window focus as well", async function () {
    fakeZotero().online = false;
    await openNote("Citations.md", "reading", { waitForEntries: false });
    await browser.waitUntil(async () => (await statusBar()) === "Zotero offline");
    fakeZotero().online = true;
    await browser.execute(() => window.dispatchEvent(new Event("focus")));
    await waitForBibliography("reading");
    expect(await bibliographies("reading")).toHaveLength(1);
  });

  it("searches the saved copy in the picker while Zotero can't be reached, and says why", async function () {
    fakeZotero().online = false;
    await browser.executeObsidian(({ app }) => (app as any).plugins.plugins.zite.library.reload().catch(() => {}));
    await obsidianPage.openFile("Draft.md");
    await browser.executeObsidianCommand("zite:insert-citation");
    await $(".prompt-input").waitForDisplayed();
    await browser.keys("alphafold");
    await browser.waitUntil(async () => (await $$(".suggestion-item")).length > 0, { timeoutMsg: "the saved copy wasn't searched" });
    await browser.keys(" qwertyuiop");
    await browser.waitUntil(
      async () => ((await browser.execute(() => document.querySelector(".suggestion-empty")?.textContent)) ?? "").includes("Could not reach Zotero"),
      { timeoutMsg: "the picker never said Zotero is unreachable" },
    );
    await browser.keys("Escape");
  });
});

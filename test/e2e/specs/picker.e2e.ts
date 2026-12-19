import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { fakeZotero } from "../fake-zotero.ts";
import { VIEW, citations, resetAll, setMode } from "../helpers.ts";

/** Opens Draft.md with the cursor at the end of its text, then runs a Zite command there. */
async function pickerIn(command: string): Promise<void> {
  await obsidianPage.openFile("Draft.md");
  await setMode("live");
  await browser.executeObsidian(({ app, obsidian }) => {
    const editor = app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor;
    editor.focus();
    editor.setCursor(editor.lastLine(), editor.getLine(editor.lastLine()).length);
  });
  await browser.executeObsidianCommand(`zite:${command}`);
  await $(".prompt-input").waitForDisplayed();
}

async function suggestions(): Promise<string[]> {
  return browser.execute(() => [...document.querySelectorAll(".suggestion-item")].map((el) => el.textContent ?? ""));
}

async function noteText(): Promise<string> {
  return browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.getValue());
}

describe("Citation picker", function () {
  beforeEach(resetAll);
  afterEach(async function () {
    await browser.keys("Escape");
  });

  it("finds an item by title words and inserts its citation link", async function () {
    await pickerIn("insert-citation");
    await browser.keys("alphafold protein");
    await browser.waitUntil(async () => (await suggestions()).length > 0, { timeoutMsg: "no suggestions" });
    const [first] = await suggestions();
    expect(first).toContain("Highly accurate protein structure prediction with AlphaFold");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await noteText()).includes("zotero://"));
    expect(await noteText()).toMatch(/\[[^\]]*Jumper[^\]]*\]\(zotero:\/\/select\/library\/items\/JUMPER21\)/);
    // Live preview shows the link's source while the cursor touches it; move away to see it drawn.
    await browser.executeObsidian(({ app, obsidian }) => app.workspace.getActiveViewOfType(obsidian.MarkdownView)!.editor.setCursor(0, 0));
    await browser.waitUntil(async () => (await citations("live")).includes("[1]"), { timeoutMsg: "the new citation was not rendered" });
  });

  it("finds items in a group library", async function () {
    await pickerIn("insert-citation");
    await browser.keys("attention vaswani");
    await browser.waitUntil(async () => (await suggestions()).length > 0, { timeoutMsg: "no suggestions" });
    expect((await suggestions())[0]).toContain("Lab group");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await noteText()).includes("zotero://"));
    expect(await noteText()).toContain("(zotero://select/groups/4711/items/VASWANI7)");
  });

  it("searches highlights through Zotero and cites the highlight", async function () {
    await pickerIn("insert-annotation-citation");
    await browser.keys("evoformer");
    await browser.waitUntil(async () => (await suggestions()).length > 0, { timeoutMsg: "no highlight suggestions" });
    expect((await suggestions())[0]).toContain("the Evoformer block exchanges information");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await noteText()).includes("zotero://"));
    expect(await noteText()).toContain("(zotero://select/library/items/JUMPER21?annotation=HLFOLD02)");
    // Zotero searched each library once for the finished query, not once per keystroke.
    const searches = fakeZotero().requests.filter((r) => r.params.itemType === "annotation");
    expect(searches.map((r) => `${r.path} ${r.params.q}`).sort()).toEqual([
      "/api/groups/4711/items evoformer",
      "/api/users/0/items evoformer",
    ]);
  });

  it("says when nothing matches", async function () {
    await pickerIn("insert-citation");
    await browser.keys("qwertyuiop");
    await browser.waitUntil(async () => (await browser.execute(() => document.querySelector(".suggestion-empty")?.textContent ?? "")) !== "");
    expect(await $(".suggestion-empty").getText()).toBe("No matching items in Zotero");
  });

  it("leaves the note alone on Escape", async function () {
    await pickerIn("insert-citation");
    await browser.keys("alphafold");
    await browser.keys("Escape");
    await $(".prompt-input").waitForDisplayed({ reverse: true });
    expect(await noteText()).toBe("Nothing cited here yet.\n");
    expect(await $$(`${VIEW.live} .zite-cite`)).toHaveLength(0);
  });
});

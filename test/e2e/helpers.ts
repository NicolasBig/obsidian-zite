import { browser } from "@wdio/globals";
import { obsidianPage } from "wdio-obsidian-service";
import { fakeZotero } from "./fake-zotero.ts";

export type Mode = "live" | "reading";

/** The open note's view: live preview, or reading view. */
export const VIEW = {
  live: ".workspace-leaf.mod-active .markdown-source-view.is-live-preview",
  reading: ".workspace-leaf.mod-active .markdown-reading-view",
};

/** Opens a note in the given mode and waits until its bibliography has every entry formatted. */
export async function openNote(path: string, mode: Mode = "live", { waitForEntries = true } = {}): Promise<void> {
  await obsidianPage.openFile(path);
  await setMode(mode);
  if (waitForEntries) await waitForBibliography(mode);
}

export async function setMode(mode: Mode): Promise<void> {
  await browser.executeObsidian(async ({ app, obsidian }, mode) => {
    const view = app.workspace.getActiveViewOfType(obsidian.MarkdownView)!;
    const state = view.getState();
    await view.setState(
      { ...state, mode: mode === "reading" ? "preview" : "source", source: false },
      { history: false },
    );
  }, mode);
  await $(VIEW[mode]).waitForDisplayed();
}

/** Waits until the note shows a bibliography with no entry still loading. */
export async function waitForBibliography(mode: Mode): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute((sel) => {
        const root = document.querySelector(sel);
        // Live preview only draws what is on screen, and the bibliography sits at the end.
        const scroller = root?.querySelector(".cm-scroller");
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
        const bib = root?.querySelector(".zite-bibliography");
        return !!bib && !bib.querySelector(".zite-bibliography-status") && bib.querySelectorAll("li").length > 0;
      }, VIEW[mode]),
    { timeout: 10000, timeoutMsg: "bibliography never finished loading" },
  ).catch(async (err: Error) => {
    const html = await browser.execute(
      (sel) => document.querySelector(sel)?.querySelector(".zite-bibliography")?.outerHTML ?? "no bibliography",
      VIEW[mode],
    );
    throw new Error(`${err.message}\n${html}`);
  });
}

/** Waits until Zite has loaded a highlight (personal library) that a note cites. */
export async function waitForHighlight(key: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.executeObsidian(
        ({ app }, key) => (app as any).plugins.plugins.zite.annotations.state({ groupId: null, key }) === "loaded",
        key,
      ),
    { timeoutMsg: `highlight ${key} never loaded` },
  );
}

/** The citation markers the open note shows, in order. */
export async function citations(mode: Mode): Promise<string[]> {
  return browser.execute(
    (sel) => [...document.querySelectorAll(`${sel} .zite-cite`)].map((el) => el.textContent ?? ""),
    VIEW[mode],
  );
}

export interface Entry {
  number: string;
  text: string;
  links: string[];
}

/** Every bibliography the open note shows (there should be one), with its entries. */
export async function bibliographies(mode: Mode): Promise<{ heading: string; entries: Entry[] }[]> {
  return browser.execute(
    (sel) =>
      [...document.querySelectorAll(`${sel} .zite-bibliography`)].map((bib) => ({
        heading: bib.querySelector(".zite-bibliography-heading")?.textContent ?? "",
        entries: [...bib.querySelectorAll("li")].map((li) => ({
          number: li.querySelector(".zite-bibliography-number")?.textContent ?? "",
          text: li.querySelector(".zite-bibliography-text")?.textContent ?? "",
          links: [...li.querySelectorAll(".zite-bibliography-links a")].map((a) => a.textContent ?? ""),
        })),
      })),
    VIEW[mode],
  );
}

/** Puts the fake Zotero, the vault and Zite's caches back to the start, so tests don't share state. */
export async function resetAll(): Promise<void> {
  fakeZotero().reset();
  await obsidianPage.resetVault();
  await browser.executeObsidian(async ({ app }) => {
    const plugin = (app as any).plugins.plugins.zite;
    await plugin.setCitationFormat("brackets");
    await plugin.setStyle("nature");
    // The search cache is saved between runs: fill it again from the fixture library. First, so
    // an open note can't refetch its citations while it runs, after the caches below are cleared.
    await plugin.library.reload().catch(() => {});
    plugin.cache.clear();
    plugin.annotations.clear();
  });
  // Drop what the reset itself asked for.
  fakeZotero().requests = [];
}

/** Calls fn on Zite's plugin instance inside Obsidian. */
export async function withPlugin<T>(fn: string, ...args: unknown[]): Promise<T> {
  return browser.executeObsidian(
    async ({ app }, fn, args) => {
      const plugin = (app as any).plugins.plugins.zite;
      return (await plugin[fn](...args)) as unknown;
    },
    fn,
    args,
  ) as Promise<T>;
}

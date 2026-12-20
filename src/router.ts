import { ZoteroError } from "./csl.ts";
import type { ZoteroSource } from "./webapi.ts";

/** Where a request goes: the Zotero app's local API, or Zotero's web API. */
export type Target = "local" | "web";

/** The Zotero app took too long: it may be running but stuck on one request, as it can be right after it starts. */
export class LocalTimeout extends ZoteroError {
  constructor(message: string) {
    super(message, "unreachable");
  }
}

/** What the router needs from the client: the settings, and a cheap ping of each API. */
export interface RouterOptions {
  getSource(): ZoteroSource;
  hasKey(): boolean;
  pingLocal(): Promise<unknown>;
  pingWeb(): Promise<unknown>;
}

/**
 * Picks the Zotero app or the web API for each request. In auto mode with a key:
 * - the ping picks the target: the app if it answers, else the web;
 * - a request the app doesn't answer goes to the web, and later ones follow only if the app also
 *   fails a ping (an app stuck on one request while answering pings stays in use; that one
 *   request still goes to the web if `standIn`);
 * - a probe of the app alone moves back to it once it answers.
 * Entries read from the web stay as they are on the way back: the app was closed meanwhile.
 */
export class Router {
  private active: Target = "local";
  /** Counts moves between the app and the web, so a reader can tell one happened even if it moved back */
  switches = 0;
  private listeners = new Set<(target: Target) => void>();
  private options: RouterOptions;

  constructor(options: RouterOptions) {
    this.options = options;
  }

  /** Where requests go now: always local or web, or in auto mode the one that answered last. */
  target(): Target {
    const source = this.options.getSource();
    if (source === "auto") return this.options.hasKey() ? this.active : "local";
    return source;
  }

  /** Auto mode with a key: the web can stand in for the app. */
  canUseWeb(): boolean {
    return this.options.getSource() === "auto" && this.options.hasKey();
  }

  onSwitch(listener: (target: Target) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Moves auto mode to the app or the web, telling listeners if that is a change. */
  moveTo(target: Target): void {
    if (target === this.active) return;
    this.active = target;
    this.switches++;
    this.listeners.forEach((l) => l(target));
  }

  /**
   * Runs one request at the current target, falling back from the app to the web as described
   * above. standIn: the web may answer this one request for an app that is up but stuck on it.
   */
  async route<T>(local: () => Promise<T>, web: () => Promise<T>, standIn = false): Promise<T> {
    if (this.target() === "web") return web();
    try {
      return await local();
    } catch (e) {
      if (!this.canFallBack(e)) throw e;
      const away = await this.appAway(e);
      if (!away && !standIn) throw e;
      let res: T;
      try {
        res = await web();
      } catch (w) {
        throw away ? bothFailed(w) : e;
      }
      if (away) this.moveTo("web");
      return res;
    }
  }

  /**
   * One tiny request: resolves if Zotero is usable, throws ZoteroError if not. In auto mode it asks
   * the app first, even while on the web, and moves to whichever answered.
   */
  async ping(): Promise<void> {
    if (this.options.getSource() === "web") {
      await this.options.pingWeb();
      return;
    }
    try {
      await this.options.pingLocal();
    } catch (e) {
      if (!this.canFallBack(e)) throw e;
      if (await this.appAway(e)) {
        try {
          await this.options.pingWeb();
        } catch (web) {
          throw bothFailed(web);
        }
        this.moveTo("web");
        return;
      }
    }
    this.moveTo("local");
  }

  /** In auto mode: asks the app alone (never the web) and moves back to it if it answers. */
  async probeLocal(): Promise<boolean> {
    if (!this.canUseWeb()) return false;
    try {
      await this.options.pingLocal();
    } catch {
      return false;
    }
    this.moveTo("local");
    return true;
  }

  /** Only Zotero not answering falls back: an app with its local API off or too old says so instead. */
  private canFallBack(e: unknown): boolean {
    return this.canUseWeb() && e instanceof ZoteroError && e.kind === "unreachable";
  }

  /**
   * Whether the app is gone, after a request it didn't answer. A timeout alone isn't enough: the
   * app can hang on one formatted request just after it starts while answering a ping at once.
   */
  private async appAway(e: unknown): Promise<boolean> {
    if (!(e instanceof LocalTimeout)) return true;
    try {
      await this.options.pingLocal();
      return false;
    } catch {
      return true;
    }
  }
}

/** Both the app and the web failed: Zotero counts as unavailable, and is tried again when the app is back. */
export function bothFailed(web: unknown): unknown {
  if (!(web instanceof ZoteroError)) return web;
  return new ZoteroError(`The Zotero app isn't reachable, and reading from zotero.org failed too: ${web.message}`, "unreachable");
}

/** The longest pause the web API may ask for that Zite waits out rather than failing at once. */
export const MAX_WAIT_MS = 30_000;

/**
 * Honors the web API's Backoff and Retry-After: requests wait out a short pause, and fail at once
 * during a long one. The clock and the wait are injectable for tests.
 */
export class WebPacer {
  private pausedUntil = 0;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;

  constructor(
    now: () => number = () => Date.now(),
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
  ) {
    this.now = now;
    this.sleep = sleep;
  }

  /** Remembers a pause the API asked for, in seconds; a shorter one never cuts a longer one short. */
  note(seconds: number): void {
    if (seconds > 0) this.pausedUntil = Math.max(this.pausedUntil, this.now() + seconds * 1000);
  }

  /** Whether a pause is under way. */
  paused(): boolean {
    return this.pausedUntil > this.now();
  }

  /** Waits out a short pause, or fails if it is long. */
  async wait(): Promise<void> {
    const pause = this.pausedUntil - this.now();
    if (pause > MAX_WAIT_MS) {
      throw new ZoteroError("Zotero's web API asked Zite to wait a while. Zite will try again later.", "unreachable");
    }
    if (pause > 0) await this.sleep(pause);
  }

  reset(): void {
    this.pausedUntil = 0;
  }
}

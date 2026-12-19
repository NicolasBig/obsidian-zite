import { browser } from "@wdio/globals";
import { appendFileSync } from "node:fs";

/**
 * Prints a performance measurement next to its budget and, on GitHub Actions, adds it to the job
 * summary, so slow drift shows up in CI runs before it breaks a budget.
 */
export function record(name: string, value: number, budget: number): void {
  const label = `${name}, Obsidian ${browser.getObsidianVersion()}`;
  console.log(`[perf] ${label}: ${value.toFixed(1)} (budget ${budget})`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `| ${label} | ${value.toFixed(1)} | ${budget} |\n`);
}

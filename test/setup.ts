// The plugin calls window.setTimeout and window.clearTimeout, as Obsidian asks for pop-out
// windows. Node has no window, so point it at the global scope, where the tests' mock timers live.
(globalThis as { window?: unknown }).window ??= globalThis;

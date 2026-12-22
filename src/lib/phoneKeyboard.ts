import { derived, writable } from "svelte/store";
import { isMobile } from "./stores";

/** P3: true once a key was pressed with Ctrl or Cmd: a phone's own keyboard has neither, so there is a real one. */
const keyboardSeen = writable(false);
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (e) => e.isTrusted && (e.ctrlKey || e.metaKey) && keyboardSeen.set(true), true);
}

/** On a phone without a keyboard the shortcuts are of no use: the window opens on the symbols, under that name. */
export const symbolsFirst = derived([isMobile, keyboardSeen], ([mobile, seen]) => mobile && !seen);

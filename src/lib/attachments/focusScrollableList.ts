import { untrack } from "svelte";

/** §71: used by the Keyboard Shortcuts and Symbols & Sections drawers,
 * neither of which has a text input to focus (unlike the Date picker,
 * Action Drawer, History, and Search modals) — without moving focus
 * somewhere, it never leaves the background editor when one of these
 * opens, so every key (arrows included) kept reaching CodeMirror instead
 * of scrolling the drawer's own list.
 *
 * Focusing the list element is necessary but, in practice, not reliably
 * sufficient on its own — the browser's *default* arrow-key/Page Up/Page
 * Down/Home/End scroll action for a focused, `overflow: auto` element
 * couldn't be confirmed to fire consistently, so this handles those keys
 * itself rather than depending on that default action happening. Nothing
 * here stops propagation: the app's global shortcuts (bound on `window`
 * in App.svelte, Escape included) keep working exactly as if focus were
 * still on the editor. */
function attachScrollKeys(node: HTMLElement) {
  function onKeydown(e: KeyboardEvent) {
    switch (e.key) {
      case "ArrowDown":
        node.scrollBy({ top: 40 });
        break;
      case "ArrowUp":
        node.scrollBy({ top: -40 });
        break;
      case "PageDown":
        node.scrollBy({ top: node.clientHeight });
        break;
      case "PageUp":
        node.scrollBy({ top: -node.clientHeight });
        break;
      case "Home":
        node.scrollTo({ top: 0 });
        break;
      case "End":
        node.scrollTo({ top: node.scrollHeight });
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  node.addEventListener("keydown", onKeydown);

  return () => node.removeEventListener("keydown", onKeydown);
}

/** Focuses `node` immediately (and makes it programmatically focusable —
 * `tabIndex = -1`, deliberately outside normal Tab order, same reasoning
 * as `scrollableListKeys` below) so the drawer it's in opens ready for
 * arrow-key scrolling with no click needed first. Use on whichever pane
 * should hold focus the moment a drawer opens. */
export function focusScrollableList(node: HTMLElement) {
  node.tabIndex = -1;
  // Whatever reads state when it gets or loses the focus must not run this again.
  untrack(() => node.focus());
  return attachScrollKeys(node);
}

/** #47: for a second (third, …) independently-scrollable pane in the same
 * drawer (the Shortcuts & symbols drawer's side-by-side columns) — same
 * arrow-key handling as `focusScrollableList`, but doesn't steal focus on
 * mount (only one pane can be focused at a time; `focusScrollableList`
 * already claims it for the primary one). `tabIndex = -1` still makes
 * this pane focusable by clicking into it, at which point its own arrow
 * keys start scrolling it instead. */
export function scrollableListKeys(node: HTMLElement) {
  node.tabIndex = -1;
  return attachScrollKeys(node);
}

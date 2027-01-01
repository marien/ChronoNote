// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { focusTrap } from "./focusTrap";

const live: Array<() => void> = [];
afterEach(() => {
  while (live.length) live.pop()!();
  document.body.innerHTML = "";
});

function setup(innerHTML: string) {
  // Stand in for the CodeMirror editor — `focusTrap` restores focus here
  // (or to whatever `.cm-editor` descendant held it) when removed.
  const cmEditor = document.createElement("div");
  cmEditor.className = "cm-editor";
  const cmContent = document.createElement("div");
  cmContent.className = "cm-content";
  cmContent.tabIndex = 0;
  cmEditor.appendChild(cmContent);
  document.body.appendChild(cmEditor);
  cmContent.focus(); // pretend focus was in the editor when the modal opened

  const card = document.createElement("div");
  card.innerHTML = innerHTML;
  document.body.appendChild(card);
  const detach = focusTrap(card);
  live.push(detach);
  const buttons = [...card.querySelectorAll("button")] as HTMLButtonElement[];
  return { card, detach, buttons, outside: cmContent };
}

function tab(node: HTMLElement, shift = false) {
  const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, cancelable: true, bubbles: true });
  node.dispatchEvent(e);
  return e;
}

describe("focusTrap", () => {
  it("wraps Tab from the last focusable back to the first", () => {
    const { card, buttons } = setup("<button>a</button><button>b</button><button>c</button>");
    buttons[2].focus();
    const e = tab(card);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("wraps Shift+Tab from the first focusable back to the last", () => {
    const { card, buttons } = setup("<button>a</button><button>b</button><button>c</button>");
    buttons[0].focus();
    const e = tab(card, true);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(buttons[2]);
  });

  it("leaves Tab alone in the middle of the list", () => {
    const { card, buttons } = setup("<button>a</button><button>b</button><button>c</button>");
    buttons[1].focus();
    const e = tab(card);
    expect(e.defaultPrevented).toBe(false);
  });

  it("swallows Tab when the modal has no focusables", () => {
    const { card } = setup("<p>just text</p>");
    const e = tab(card);
    expect(e.defaultPrevented).toBe(true);
  });

  it("ignores disabled and hidden controls", () => {
    const { card, buttons } = setup(
      '<button>a</button><button disabled>skip</button><button hidden>skip2</button><button>b</button>',
    );
    buttons[3].focus(); // "b" — the real last one
    tab(card);
    expect(document.activeElement).toBe(buttons[0]); // wrapped to "a", not a skipped one
  });

  it("restores focus to the editor afterwards when that's where it came from", () => {
    const { card, detach, buttons, outside } = setup("<button>a</button>");
    buttons[0].focus();
    detach();
    card.remove();
    expect(document.activeElement).toBe(outside); // the .cm-content stand-in
  });

  it("sends focus to the editor even when the modal was opened from a top-bar button", () => {
    // A button that isn't inside .cm-editor / .overlay — e.g. a TopBar icon —
    // held focus when the modal opened.
    const toolbarBtn = document.createElement("button");
    toolbarBtn.textContent = "📅";
    document.body.appendChild(toolbarBtn);
    toolbarBtn.focus();

    const { card, detach } = setup("<button>a</button>");
    // `setup` focuses .cm-content; simulate the click having moved focus
    // to the toolbar button *before* the trap captured it — re-run capture.
    detach();
    live.pop();
    toolbarBtn.focus();
    const detach2 = focusTrap(card);
    live.push(detach2);

    detach2();
    card.remove();
    expect(document.activeElement).toBe(document.querySelector(".cm-content"));
    toolbarBtn.remove();
  });

  it("leaves the focus in the dialog below when the one in between closed first (§571)", () => {
    const dialog = (from: HTMLElement) => {
      from.focus();
      const overlay = document.createElement("div");
      overlay.className = "overlay";
      overlay.innerHTML = "<div><button>x</button></div>";
      document.body.appendChild(overlay);
      const detach = focusTrap(overlay.firstElementChild as HTMLElement);
      live.push(detach);
      return { overlay, detach, button: overlay.querySelector("button")! };
    };
    const { outside } = setup("<button>a</button>");
    const settings = dialog(outside);
    const picker = dialog(settings.button);
    const question = dialog(picker.button);
    question.button.focus();
    // Answering the question closes it and the picker together: both are gone before the first one lets go.
    picker.overlay.remove();
    question.overlay.remove();
    picker.detach();
    question.detach();
    expect(document.activeElement).toBe(settings.button);
  });

  it("stops trapping after it is removed (no leaked listener)", () => {
    const { card, detach, buttons } = setup("<button>a</button><button>b</button>");
    detach();
    buttons[1].focus();
    const e = tab(card);
    expect(e.defaultPrevented).toBe(false);
  });
});

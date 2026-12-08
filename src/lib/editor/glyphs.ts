import { get } from "svelte/store";
import { t } from "../i18n";
import { RangeSetBuilder, type EditorState } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { lineSectionRole, symbolAfterClick, toggleOpenClosedAtIndex } from "../tokens";
import { arrowGlyphFor, GLYPHS, glyphSpecForSymbol } from "../grammar/glyphs";
import { isTitleLine, tokenizeDocLine, tokenizeLine } from "../grammar/tokenize";
import { editorContextMenu } from "../stores";

export function glyphAriaLabel(sym: string): string | undefined {
  const dict = get(t);
  switch (sym) {
    case "#":
      return dict("a11y.glyph.open", undefined);
    case "v":
      return dict("a11y.glyph.done", undefined);
    case ">":
      return dict("a11y.glyph.deferred", undefined);
    case "x":
      return dict("a11y.glyph.wontDo", undefined);
    case "o":
      return dict("a11y.glyph.topicOpen", undefined);
    case ".":
      return dict("a11y.glyph.topicDone", undefined);
    case ",":
      return dict("a11y.glyph.topicSkipped", undefined);
    case "=>":
    case "->":
      return dict("a11y.glyph.followUp", undefined);
    default:
      return undefined;
  }
}

export function lineStateAnnouncement(sym: string): string {
  const label = glyphAriaLabel(sym) ?? sym;
  return get(t)("a11y.lineState", { state: label });
}

/** Renders the raw plain-text tokens (spec 2.2) as their visual glyphs
 * without changing a single byte on disk: the underlying document always
 * matches the file, only the on-screen presentation is replaced. Sized via
 * CSS (`display: inline-block; width: Nch`) rather than trusting the
 * glyph's own natural rendered width, since single-Unicode-character
 * symbols don't reliably occupy exactly one monospace cell in every font —
 * without a forced width, text after the glyph wouldn't line up with the
 * same line if it had no glyph at all. */
class InlineGlyphWidget extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly className: string,
    /** §106: the four action-state glyphs (standalone or the inner symbol
     * of a `=> <symbol>` consequence-action) toggle on click between open
     * and closed: `#` becomes `v`, and `v`/`>`/`x` reopen to `#`. The
     * arrow, bullet and assignee glyphs are not clickable. */
    private readonly cyclable = false,
    /** #34: the raw symbol behind a clickable glyph (`#`/`v`/`>`/`x`), so
     * the widget can preview what a click will do on hover before it
     * commits. Only meaningful when `cyclable`. */
    private readonly symbol = "",
  ) {
    super();
  }

  eq(other: InlineGlyphWidget): boolean {
    return (
      other.label === this.label &&
      other.className === this.className &&
      other.cyclable === this.cyclable &&
      other.symbol === this.symbol
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = this.className;
    const initialLabel = glyphAriaLabel(this.symbol);
    if (initialLabel) span.setAttribute("aria-label", initialLabel);
    // #93: the drawn character lives in its own nested span so a shrinking
    // transform (app.css's `.glyph-ink` rule) never touches this outer
    // span's own box — CodeMirror measures THIS node to place the cursor
    // right after the glyph, so its box must stay the full, untransformed
    // cell width.
    const ink = document.createElement("span");
    ink.className = "glyph-ink";
    ink.textContent = this.label;
    span.appendChild(ink);
    if (this.cyclable) {
      span.classList.add("glyph-cyclable");
      const nextSym = symbolAfterClick(this.symbol);
      const { char: nextChar, cls: nextClass } = glyphSpecForSymbol(nextSym);
      // #34: on hover, morph into the glyph a click will produce so you can
      // see what it will do; revert on leave. Bypassed on touchscreens.
      span.addEventListener("mouseenter", () => {
        if (window.matchMedia?.("(pointer: coarse)").matches) return;
        ink.textContent = nextChar;
        span.className = `${nextClass} glyph-cyclable glyph-cyclable-preview`;
        const nextLabel = glyphAriaLabel(nextSym);
        if (nextLabel) span.setAttribute("aria-label", nextLabel);
      });
      span.addEventListener("mouseleave", () => {
        ink.textContent = this.label;
        span.className = `${this.className} glyph-cyclable`;
        if (initialLabel) span.setAttribute("aria-label", initialLabel);
        else span.removeAttribute("aria-label");
      });
      const handleCycle = (e: Event) => {
        // Don't let the click place the editor cursor or steal focus.
        e.preventDefault();
        const pos = view.posAtDOM(span);
        const line = view.state.doc.lineAt(pos);
        // Exactly the glyph that was hit: its position in the line is where its symbol sits.
        const updated = toggleOpenClosedAtIndex(line.text, pos - line.from);
        if (updated !== null && updated !== line.text) {
          view.dispatch({
            changes: { from: line.from, to: line.to, insert: updated },
            effects: [EditorView.announce.of(lineStateAnnouncement(nextSym))],
          });
        }
      };

      // §D6: On touchscreens, a 500ms long-press on a cyclable glyph opens the line
      // context menu as a bottom sheet without toggling the glyph. Short tap toggles.
      let touchStartX = 0;
      let touchStartY = 0;
      let longPressTimer: ReturnType<typeof setTimeout> | null = null;
      let longPressed = false;

      const clearTimer = () => {
        if (longPressTimer !== null) {
          clearTimeout(longPressTimer);
          longPressTimer = null;
        }
      };

      span.addEventListener("touchstart", (e: TouchEvent) => {
        // The glyph handles its own taps (touchend) and long-press: keep the browser from starting its own
        // long-press (text selection, focus and keyboard, a native menu), which closed our menu at once on a
        // real phone (Marien, 2026-10-10). Also suppresses the emulated mouse events, so a tap cycles once.
        if (e.cancelable) e.preventDefault();
        const touch = e.touches?.[0];
        if (touch) {
          touchStartX = touch.clientX;
          touchStartY = touch.clientY;
        }
        longPressed = false;
        clearTimer();
        longPressTimer = setTimeout(() => {
          longPressed = true;
          longPressTimer = null;
          try {
            navigator.vibrate?.(10);
          } catch {
            // Vibrations may be disallowed or unsupported
          }
          try {
            const pos = view.posAtDOM(span);
            const line = view.state.doc.lineAt(pos);
            view.dispatch({ selection: { anchor: pos } });
            editorContextMenu.set({
              x: touchStartX,
              y: touchStartY,
              line: line.text,
              role: lineSectionRole(view.state.doc.toString().split("\n"), line.number - 1),
            });
          } catch {
            // The view or node might have been torn down
          }
        }, 500);
      }, { passive: false });

      span.addEventListener("touchmove", (e: TouchEvent) => {
        if (longPressTimer !== null) {
          const touch = e.touches?.[0];
          if (touch) {
            const dx = touch.clientX - touchStartX;
            const dy = touch.clientY - touchStartY;
            if (Math.hypot(dx, dy) > 10) {
              clearTimer();
            }
          }
        }
      });

      span.addEventListener("touchend", (e: TouchEvent) => {
        if (longPressed) {
          e.preventDefault();
          longPressed = false;
          return;
        }
        clearTimer();
        handleCycle(e);
      });

      span.addEventListener("touchcancel", () => {
        clearTimer();
        longPressed = false;
      });

      // Only the main button toggles; a right-click opens the line menu (see ignoreEvent).
      span.addEventListener("mousedown", (e) => {
        if (e.button === 0) handleCycle(e);
      });
    }
    return span;
  }


  // Our own `mousedown` handler above does the work — keep CodeMirror from
  // also treating the click as a cursor placement into the atomic range. A
  // right-click goes to the editor's `contextmenu` handler, which opens the
  // line menu (otherwise the browser's own menu showed on a glyph).
  ignoreEvent(event: Event): boolean {
    return event.type !== "contextmenu";
  }
}

const MARK_EMPHASIS = Decoration.mark({ class: "glyph-emphasis-line" });
const MARK_ASSIGNEE = Decoration.mark({ class: "glyph-assignee", attributes: { spellcheck: "false" } });
const MARK_TOPIC = Decoration.mark({ class: "glyph-topic", attributes: { spellcheck: "false" } });
const MARK_ESCAPE = Decoration.mark({ class: "glyph-escape" });
// The parentheses of a `(topic)` stay real text (each exactly 1ch) but are drawn transparent, so they act
// as the pill's inner padding: hidden pill = same width as the raw text, zero column shift. CSS shows them
// again on the line being edited or hovered.
const MARK_TOPIC_PAREN = Decoration.mark({ class: "glyph-topic-paren" });
// Only the range of an atomic decoration matters, never its content.
const ATOMIC = Decoration.replace({});

/** Builds the glyph decorations and the atomic ranges for the visible lines from the one line tokenizer
 * (src/lib/grammar/tokenize.ts), in a single pass so no line is tokenized twice. The document always
 * matches the file: replaced tokens are only drawn differently; `@name`, `(topic)` and the `! ` line are
 * marked in place and stay editable. Atomic = exactly the replaced tokens (the arrow and a consequence
 * symbol each their own range, so the cursor can land between them).
 * §463: a token a caret in `held` sits strictly inside stays text and is not atomic. That only happens right after
 * typing: `v` typed in front of a space that was already there (a line that looked empty) completes `v ` with the
 * caret between them, and drawing it would hide the letter and push the caret past the space, mid-word. */
const TITLE_TOKENIZE_OPTS = { title: true } as const;

export function buildGlyphDecorations(
  view: EditorView,
  held: readonly number[] = [],
): { decorations: DecorationSet; atomic: DecorationSet } {
  const deco = new RangeSetBuilder<Decoration>();
  const atomic = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  let doneTo = -1; // end of the last line handled, so touching visible ranges never repeat a line
  for (const { from, to } of view.visibleRanges) {
    const startPos = Math.max(from, doneTo + 1);
    let line = startPos <= to ? doc.lineAt(startPos) : null;
    while (line && line.from <= to) {
      const nextLine = line.to < doc.length ? doc.lineAt(line.to + 1) : null;
      const title = nextLine !== null && isTitleLine(line.text, nextLine.text);
      doneTo = line.to;
      let afterEmphasis = false; // #208: a bullet right after `! ` takes the emphasis colour
      for (const t of title ? tokenizeLine(line.text, TITLE_TOKENIZE_OPTS) : tokenizeLine(line.text)) {
        const emphasisBullet = afterEmphasis && t.kind === "bullet";
        afterEmphasis = t.kind === "emphasis";
        const a = line.from + t.from;
        const b = line.from + t.to;
        if (t.replaced && held.some((h) => h > a && h < b)) continue;
        if (t.replaced) atomic.add(a, b, ATOMIC);
        switch (t.kind) {
          case "emphasis":
            deco.add(a, line.to, MARK_EMPHASIS);
            break;
          case "arrow": {
            const g = arrowGlyphFor(t.symbol);
            deco.add(a, b, Decoration.replace({ widget: new InlineGlyphWidget(g.char, g.cls, false, t.symbol ?? "=>") }));
            break;
          }
          case "bullet":
            deco.add(a, b, Decoration.replace({
              widget: new InlineGlyphWidget(GLYPHS.bullet.char, emphasisBullet ? `${GLYPHS.bullet.cls} glyph-bullet-emphasis` : GLYPHS.bullet.cls),
            }));
            break;
          case "action":
          case "topic":
          case "consequence":
          case "consequenceTopic": {
            // Action, agenda-topic and consequence symbols cycle on click; the arrow and bullet do not.
            const g = glyphSpecForSymbol(t.symbol!);
            deco.add(a, b, Decoration.replace({ widget: new InlineGlyphWidget(g.char, g.cls, true, t.symbol) }));
            break;
          }
          case "assignee":
            deco.add(a, b, MARK_ASSIGNEE);
            break;
          case "topicTag":
            // #36/#39: only right after the action symbol; `(word)` elsewhere is ordinary text.
            deco.add(a, b, MARK_TOPIC);
            deco.add(a, a + 1, MARK_TOPIC_PAREN);
            deco.add(b - 1, b, MARK_TOPIC_PAREN);
            break;
          case "escape":
            deco.add(a, b, MARK_ESCAPE);
            break;
          // paren draws nothing in the editor.
        }
      }
      line = nextLine && nextLine.from <= to ? nextLine : null;
    }
  }
  return { decorations: deco.finish(), atomic: atomic.finish() };
}

/** §463: the carets (empty selections) that sit strictly inside a replaced token, which then stays text. Only the
 * caret's own line is tokenized, so a caret move costs one line. */
function heldCarets(state: EditorState): number[] {
  const out: number[] = [];
  for (const r of state.selection.ranges) {
    if (!r.empty) continue;
    const line = state.doc.lineAt(r.head);
    const col = r.head - line.from;
    if (col === 0 || col === line.length) continue;
    if (tokenizeDocLine(state.doc, line).some((t) => t.replaced && t.from < col && t.to > col)) out.push(r.head);
  }
  return out;
}

export const liveGlyphs = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomicDecorations: DecorationSet;
    held: number[];
    constructor(view: EditorView) {
      this.held = heldCarets(view.state);
      ({ decorations: this.decorations, atomic: this.atomicDecorations } = buildGlyphDecorations(view, this.held));
    }
    update(update: ViewUpdate) {
      const held = update.docChanged || update.selectionSet ? heldCarets(update.state) : this.held;
      const heldChanged = held.length !== this.held.length || held.some((h, i) => h !== this.held[i]);
      this.held = held;
      if (update.docChanged || update.viewportChanged || heldChanged) {
        ({ decorations: this.decorations, atomic: this.atomicDecorations } = buildGlyphDecorations(update.view, held));
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/** Makes each glyph's underlying raw token (`# `, `v `, `> `, `x `, `- `,
 * `* `, the `=> ` portion of a follow-up/delegation/consequence-action, and
 * a consequence-action's inner symbol) an atomic unit for cursor motion
 * and selection: a selection boundary can never land in the middle of a
 * replaced token. Without this, selecting a line for copy could silently
 * drop half of a token, and the glyph wouldn't visually appear selected
 * even when its text was included. It's also what makes backspace remove
 * a whole `=> ` glyph in one step when the cursor sits right after it. */
export const glyphAtomicRanges = EditorView.atomicRanges.of((view) => {
  return view.plugin(liveGlyphs)?.atomicDecorations ?? Decoration.none;
});

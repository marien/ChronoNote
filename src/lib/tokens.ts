/** Token semantics from spec section 2.2/2.3: parsing helpers shared by the
 * editor's glyph rendering, the action drawer, and section history. The per-line
 * questions are answered from `tokenizeLine` (grammar/), so there is one definition
 * of each token. */
import { ACTION_SYMBOLS, TOPIC_SYMBOLS } from "./grammar/symbols";
import {
  columnOf,
  getLineActionParts,
  hasOpenAction,
  isSetextUnderline,
  isTitleLine,
  isTitleUnderline,
  tokenAfterArrow,
  tokenizeLine,
  tokenizeNoteLine,
  trailingForwardLinksStart,
  type Token,
  type TokenizeOptions,
} from "./grammar/tokenize";
export { columnOf, hasOpenAction, isSetextUnderline, isTitleLine, isTitleUnderline, tokenizeNoteLine };
import { addDaysISO, parseDueWord } from "./date";

/** §40: `x` (won't-do) folds into Closed alongside `v` (done) — both mean
 * "no longer outstanding," just for different reasons. §41: a
 * `=> <symbol>` consequence-action counts toward the same bucket its
 * inner symbol would on its own (`=> #` → Open, `=> v`/`=> x` → Closed,
 * `=> >` → Forwarded). §50: the leading action symbol may be indented,
 * matching how bulleted lines already tolerate indentation. */
export function countActions(text: string): { open: number; closed: number; forwarded: number } {
  const counts = { open: 0, closed: 0, forwarded: 0 };
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    for (const tok of tokenizeNoteLine(lines, i)) {
      // Topic symbols (o . ,) are agenda items, not actions: never counted.
      if (tok.kind !== "action" && tok.kind !== "consequence") continue;
      if (tok.symbol === "#") counts.open++;
      else if (tok.symbol === ">") counts.forwarded++;
      else counts.closed++;
    }
  }
  return counts;
}

/** The action symbol that actually governs a line's state — whether it's
 * a plain action line or a `=> <symbol>` consequence-action (§41).
 * Returns `null` for lines with no action symbol at all (including plain
 * `=> text` and `=> @name text`, which have no state of their own). Shared
 * by the Action Drawer's "only open" toggle (§44) and its glyph-only
 * display (§45), so both agree on exactly what counts as "this line's
 * action state." */
/** Where `innermostActionSymbol`'s symbol sits in the line, or null (§423: the drawer cycles the symbol it shows). */
export function innermostActionSymbolCol(line: string): number | null {
  const tokens = tokenizeLine(line);
  return (tokens.find((t) => t.kind === "consequence") ?? tokens.find((t) => t.kind === "action"))?.from ?? null;
}

export function innermostActionSymbol(line: string): "#" | "v" | ">" | "x" | null {
  const tokens = tokenizeLine(line);
  const sym = (tokens.find((t) => t.kind === "consequence") ?? tokens.find((t) => t.kind === "action"))?.symbol;
  return (sym as "#" | "v" | ">" | "x" | undefined) ?? null;
}

/** #36/#39: a `(topic)` tag used to group actions by subject, but only
 * when it sits **immediately after the action symbol** — a leading
 * (optionally indented) `# `/`v `/`> `/`x `, or a `=> <symbol> `
 * consequence-action. `(word)` anywhere else on the line (or in prose) is
 * left as ordinary text. Returns the tag's char range within `line`, or
 * `null`. Shared by the editor (`glyphs.ts`) and the read-only line
 * renderer (`glyphLine.ts`). */
export function leadingTopicTag(line: string): { from: number; to: number } | null {
  // `(@name)` is a parenthesised delegate (#126), not a topic: the tokenizer excludes it.
  const tag = tokenizeLine(line).find((t) => t.kind === "topicTag");
  return tag ? { from: tag.from, to: tag.to } : null;
}

/** 0-based indices of every line whose governing action symbol is an open
 * `#` — a plain (optionally indented, §50) `# ` line or a `=> #`
 * consequence-action (§41). Exactly the set `countActions().open` counts
 * and the Action Drawer's "Only Open" toggle shows. */
export function openActionLineIndices(text: string): number[] {
  const out: number[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (hasOpenAction(lines[i], lines[i + 1])) out.push(i);
  }
  return out;
}

/** The line to jump to for "next open action" (`dir` +1) or "previous"
 * (`dir` -1) relative to `fromLineIdx`, wrapping around at the ends.
 * `null` when the note has no open actions at all. When the cursor is
 * already on the only open action, returns that same line (nothing else
 * to move to). Shared by `EditorPane`'s `Ctrl+J`/`Ctrl+Shift+J` (§78, rebound
 * off F2 because F2 needs Fn on laptops; earlier rebound off `Ctrl+↓`/`Ctrl+↑`
 * by §83 — see that binding's own comment for why). */
export function adjacentOpenActionLine(text: string, fromLineIdx: number, dir: 1 | -1): number | null {
  const idxs = openActionLineIndices(text);
  if (idxs.length === 0) return null;
  if (dir === 1) {
    return idxs.find((i) => i > fromLineIdx) ?? idxs[0];
  }
  const before = idxs.filter((i) => i < fromLineIdx);
  return before.length > 0 ? before[before.length - 1] : idxs[idxs.length - 1];
}

/** True when `col` is past the indent inside a leading token's symbol (before its trailing space). */
export function isCaretInLeadingSymbol(lineText: string, col: number): boolean {
  const tokens = tokenizeLine(lineText);
  const first = tokens[0];
  if (!first) return false;
  if (first.kind === "arrow" && lineText.slice(0, first.from).trim() !== "") return false;
  let expectedFrom = first.from;
  for (const tok of tokens) {
    if (tok.from < expectedFrom || lineText.slice(expectedFrom, tok.from).trim() !== "") break;
    if (
      tok.kind !== "action" &&
      tok.kind !== "topic" &&
      tok.kind !== "bullet" &&
      tok.kind !== "emphasis" &&
      tok.kind !== "arrow" &&
      tok.kind !== "consequence" &&
      tok.kind !== "consequenceTopic"
    ) {
      break;
    }
    const symbolEnd = tok.kind === "arrow" ? tok.to - 1 : tok.from + (tok.symbol?.length ?? 0);
    if (col > tok.from && col <= symbolEnd) return true;
    expectedFrom = tok.kind === "emphasis" ? tok.from + 2 : tok.to;
  }
  return false;
}

/** Delimiter that ends a numbered marker (`1.`, `1)`, `1.)`). */
export type ListDelimiter = "." | ")" | ".)";

/** Regex source for a numbered marker: group 1 = dot-joined positive integers, group 2 = delimiter (`.)` before `[.)]`,
 * so `1.)` is not read as `1.` followed by text). */
export const NUMBERED_MARKER_SOURCE = String.raw`((?:[1-9]\d{0,8})(?:\.[1-9]\d{0,8})*)(\.\)|[.)])`;

const ACTION_NUMBERED_RE = new RegExp(String.raw`^(\s*)([#vx>])\s+${NUMBERED_MARKER_SOURCE}(\s|$)(.*)$`);
const TOPIC_NUMBERED_RE = new RegExp(String.raw`^(\s*)([o.,])\s+${NUMBERED_MARKER_SOURCE}(\s|$)(.*)$`);
const TOPIC_NUMBERED_INDENT_RE = new RegExp(String.raw`^(\s*)([o.,])\s+${NUMBERED_MARKER_SOURCE}(\s|$)`);

/** §85 (#12): what pressing `Enter` on an action line should do, given
 * the current line's full text. A leading (optionally indented, §50)
 * `# `/`v `/`> `/`x ` line continues the way a bullet does — except the
 * new line is always a fresh **open** action (`# `), since you're adding
 * a task and tasks start open. An *empty* action line (just the symbol)
 * exits instead, same as an empty bullet.
 *
 * #34: a line that *is* a `=> ` follow-up (leading `=> `) continues as
 * another `=> ` follow-up, so a chain of "led to → led to" notes keeps
 * its thread. If the current line carries a consequence-action symbol
 * (`=> # `/`=> v `/…) the new line is a fresh open `=> # ` (adding a
 * task, tasks start open); a plain `=> ` or `=> @name` follow-up
 * continues as a bare `=> ` with **no** action symbol. An empty `=> ` /
 * `=> # ` line exits.
 *
 * Returns `null` for anything else (plain text, a mid-line `=> `) — the
 * caller then falls through to CodeMirror's default newline.
 *
 * The insert is placed at the cursor, so pressing Enter mid-line splits
 * the line in two, the tail becoming its own continued action —
 * mirroring `bulletContinuation`'s split-anywhere behaviour. */
export function actionLineEnter(
  lineText: string,
  col?: number,
  nextLine?: string,
): { removeSymbol: true } | { plain: true } | { insert: string } | null {
  if (col !== undefined && isCaretInLeadingSymbol(lineText, col)) return { plain: true };
  if (nextLine !== undefined && isTitleUnderline(nextLine)) return { plain: true };
  const actionNumbered = ACTION_NUMBERED_RE.exec(lineText);
  if (actionNumbered) {
    const [, indent, sym, numStr, delim, , text] = actionNumbered;
    if (text.trim() === "") return { removeSymbol: true };
    const markerEnd = indent.length + sym.length + 1 + numStr.length + delim.length;
    if (col !== undefined && col <= markerEnd) return { plain: true };
    const numbers = numStr.split(".").map(Number);
    numbers[numbers.length - 1] += 1;
    const nextMarker = numbers.join(".") + delim;
    return { insert: `\n${indent}# ${nextMarker} ` };
  }

  // Also `# ! - item` (#208): the new line is `# ! - `.
  const actionBullet = lineText.match(/^(\s*)([#vx>])\s+((?:!\s)?[-*])(\s|$)(.*)$/);
  if (actionBullet) {
    const [, indent, , marker, , text] = actionBullet;
    if (text.trim() === "") return { removeSymbol: true };
    return { insert: `\n${indent}# ${marker} ` };
  }

  const [first, second] = tokenizeLine(lineText);
  if (first?.kind === "action") {
    if (lineText.trim() === first.symbol) return { removeSymbol: true };
    return { insert: `\n${lineText.slice(0, first.from)}# ` };
  }
  if (first?.kind === "arrow" && lineText.slice(0, first.from).trim() === "") {
    const trimmed = lineText.trim();
    const arrowSym = first.symbol ?? "=>";
    if (trimmed === arrowSym || /^[=-]>\s*[#vx>o.,]$/.test(trimmed)) return { removeSymbol: true };
    const consequenceAction = second?.kind === "consequence";
    const consequenceTopic = second?.kind === "consequenceTopic";
    const sym = consequenceAction ? "# " : consequenceTopic ? "o " : "";
    return { insert: `\n${lineText.slice(0, first.from)}${arrowSym} ${sym}` };
  }
  return null;
}

/** Enter behavior for agenda topic lines (plain topics, numbered topics, bulleted topics).
 * - Empty topic item: exits the list ({ removeSymbol: true })
 * - Topic with numbered item: increments number, e.g. "o 1. Text" -> "o 2. "
 * - Topic with bullet: continues as "o - "
 * - Plain topic: continues as "o "
 * New lines always start in the open state ("o "). */
export function topicLineEnter(
  lineText: string,
  col?: number,
  nextLine?: string,
): { removeSymbol: true } | { plain: true } | { insert: string } | null {
  if (col !== undefined && isCaretInLeadingSymbol(lineText, col)) return { plain: true };
  if (nextLine !== undefined && isTitleUnderline(nextLine)) return { plain: true };
  // Topic with numbered list: e.g. "o 1. Title" or ". 1. Title"
  const topicNumbered = TOPIC_NUMBERED_RE.exec(lineText);
  if (topicNumbered) {
    const [, indent, , numStr, delim, , text] = topicNumbered;
    if (text.trim() === "") return { removeSymbol: true };
    const markerEnd = indent.length + 2 + numStr.length + delim.length;
    if (col !== undefined && col <= markerEnd) return { plain: true };
    const numbers = numStr.split(".").map(Number);
    numbers[numbers.length - 1] += 1;
    const nextMarker = numbers.join(".") + delim;
    return { insert: `\n${indent}o ${nextMarker} ` };
  }

  // Topic with bullet (and optional emphasis `#208` / `o ! -`): e.g. "o - Title" or "o ! - Title"
  const topicBullet = lineText.match(/^(\s*)([o.,])\s+((?:!\s)?[-*])(\s|$)(.*)$/);
  if (topicBullet) {
    const [, indent, , marker, , text] = topicBullet;
    if (text.trim() === "") return { removeSymbol: true };
    return { insert: `\n${indent}o ${marker} ` };
  }

  // Plain topic: e.g. "o Title"
  const topicPlain = lineText.match(/^(\s*)([o.,])(\s|$)(.*)$/);
  if (topicPlain) {
    const [, indent, , , text] = topicPlain;
    if (text.trim() === "") return { removeSymbol: true };
    return { insert: `\n${indent}o ` };
  }

  return null;
}

/** Shift+Enter continuation indent for topic lines. */
export function topicContinuationIndent(lineText: string): string | null {
  const topicNumbered = TOPIC_NUMBERED_INDENT_RE.exec(lineText);
  if (topicNumbered) {
    const [, indent, , numStr, delim] = topicNumbered;
    return indent + "  " + " ".repeat(numStr.length + delim.length + 1);
  }
  const topicEmphasisBullet = lineText.match(/^(\s*)([o.,])\s+!\s[-*](\s|$)/);
  if (topicEmphasisBullet) {
    return topicEmphasisBullet[1] + "      ";
  }
  const topicBulletOrEmphasis = lineText.match(/^(\s*)([o.,])\s+(?:[-*]|!)(\s|$)/);
  if (topicBulletOrEmphasis) {
    return topicBulletOrEmphasis[1] + "    ";
  }
  const topicPlain = lineText.match(/^(\s*)([o.,])\s/);
  if (topicPlain) {
    return topicPlain[1] + "  ";
  }
  return null;
}

/** A numbered list item (`1. text`, `2) text`, and numbered sub-items `1.1. text`, `2.3.1) text`). The marker
 * must be the first non-blank character of the line, be a run of positive whole numbers (`1`-`999999999`, no
 * leading zero) separated by dots, and END in `.` or `)`, followed by whitespace (or nothing but the end of the line
 * once the space has been typed). So `3.5 hours` and `1.5` are prose; `2019. A year` is an item (any positive
 * number may start a list). Deliberately no styling: it is plain text that Enter and Tab understand, like a
 * bullet's indentation. The only automatic renumbering is when Enter inserts an item in the middle of a list
 * (`renumberAfterInsert`, #123). */
export interface NumberedItem {
  /** Leading whitespace, kept verbatim. */
  indent: string;
  /** Optional leading action/topic symbol + space (`# `, `v `, `> `, `x `, `o `, `. `, `, `) between indent and marker. */
  lead: string;
  /** The whole marker, e.g. `1.`, `12)`, `1.2.`. */
  marker: string;
  /** The numbers in it: `1.2.` is [1, 2]. */
  numbers: number[];
  /** The string that ends it: `.`, `)`, or `.)`. */
  delimiter: ListDelimiter;
  /** The text after the marker and its whitespace (may be empty). */
  text: string;
  /** Column where the marker ends (just after its delimiter), counted on the whole line. */
  markerEnd: number;
}

export const LEAD_PREFIX_RE = new RegExp(String.raw`^(\s*)([${ACTION_SYMBOLS}${TOPIC_SYMBOLS}] )`);
const NUMBERED_ITEM_RE = new RegExp(
  String.raw`^(\s*)([${ACTION_SYMBOLS}${TOPIC_SYMBOLS}] )?${NUMBERED_MARKER_SOURCE}(\s|$)`,
);

/** Visual column of a non-list line. A lead with extra spaces after it (`#    b`, what Backspace leaves when it
 * removes a number) counts at its text column, so it continues the item above; any other line, `# call Sam` or
 * `o Hiring` included, counts at its indent, so a topic or action line between two lists still splits them. */
export function nonListLineColumn(line: string): number {
  const m = LEAD_PREFIX_RE.exec(line);
  if (m) {
    const extra = line.slice(m[0].length).match(/^ */)![0].length;
    if (extra > 0) return indentLen(m[1]) + m[2].length + extra;
  }
  return indentLen(line.match(/^\s*/)![0]);
}

export function nextLead(lead: string): string {
  if (!lead) return "";
  return ACTION_SYMBOLS.includes(lead[0]) ? "# " : "o ";
}

export function parseNumberedItem(line: string): NumberedItem | null {
  let k = 0;
  while (k < line.length && (line[k] === " " || line[k] === "\t")) k++;
  if (
    k + 1 < line.length &&
    line[k + 1] === " " &&
    (ACTION_SYMBOLS.includes(line[k]) || TOPIC_SYMBOLS.includes(line[k]))
  ) {
    k += 2;
  }
  const c = line.charCodeAt(k);
  if (Number.isNaN(c) || (c >= 33 && c <= 126 && (c < 49 || c > 57))) return null;
  // The marker has to be followed by whitespace (a space typed after it) — "1." alone is not yet an item.
  const m = NUMBERED_ITEM_RE.exec(line);
  if (!m || m[5] === "") return null;
  const indent = m[1];
  const lead = m[2] ?? "";
  const marker = m[3] + m[4];
  const numbers = m[3].includes(".") ? m[3].split(".").map(Number) : [Number(m[3])];
  const markerEnd = indent.length + lead.length + marker.length;
  return {
    indent,
    lead,
    marker,
    numbers,
    delimiter: m[4] as ListDelimiter,
    text: line.slice(markerEnd).trim(),
    markerEnd,
  };
}

/** The marker of the item that follows `item`: the last number plus one, everything else (the parent numbers,
 * the delimiter) kept: `1.` gives `2.`, `9)` gives `10)`, `1.2.` gives `1.3.`. */
export function nextNumberedMarker(item: NumberedItem): string {
  const numbers = [...item.numbers];
  numbers[numbers.length - 1] += 1;
  return numbers.join(".") + item.delimiter;
}

export function indentLen(str: string): number {
  return columnOf(str);
}

/** Shift a line's leading indent by `delta` columns (never below `minIndent`), preserving leading tabs when possible. */
export function shiftLineIndent(line: string, delta: number, minIndent = 0): string {
  if (delta === 0) return line;
  const lead = line.match(/^\s*/)![0];
  const cur = indentLen(lead);
  const target = Math.max(minIndent, cur + delta);
  const actual = target - cur;
  if (actual === 0) return line;
  const body = line.slice(lead.length);
  if (actual > 0) return lead + " ".repeat(actual) + body;
  let trim = 0;
  while (trim < -actual && trim < lead.length && lead[lead.length - 1 - trim] === " ") trim++;
  if (trim === -actual) return lead.slice(0, lead.length - trim) + body;
  return " ".repeat(target) + body;
}

/** #123: a new item was just inserted after `item` (Enter on it), taking the number `nextNumberedMarker(item)`.
 * The items after it that would now repeat a number are pushed down by one, in a chain: `1. 2. 3. 4.` with a new
 * item after `1.` becomes `1. 2. 3. 4. 5.`. Only a real collision shifts anything, so a list that already had a gap
 * keeps it past the first free number (`1. 2. 4.` + a new item after `1.` gives `1. 2. 3. 4.`, not `1. 2. 3. 5.`).
 * Sub-items (`2.1.`) follow their parent's new number; deeper lines in between never stop sibling renumbering, and
 * subtrees shift along when a marker changes width (`9.` to `10.`). The walk stops at a blank line, a line shallower
 * than the list, a non-matching line at the same indent, or the first sibling that does not collide.
 * `following` are the lines after the one Enter was pressed on; returns the lines to rewrite, by index into it. */
export function renumberAfterInsert(following: string[], item: NumberedItem): { index: number; text: string }[] {
  const depth = item.numbers.length;
  const itemIndentLen = indentLen(item.indent);
  const prefix = item.numbers.slice(0, -1);
  const samePrefix = (n: number[]) => prefix.every((v, i) => n[i] === v);
  const out: { index: number; text: string }[] = [];
  const bumped = new Map<number, number>(); // old last number → new last number, for sub-items to follow
  const stack: { origIndent: number; newIndent: number; shift: number }[] = [];
  let taken = item.numbers[depth - 1] + 1; // the number the new item has just claimed
  const rewrite = (line: string, p: NumberedItem, numbers: number[]) =>
    p.indent + p.lead + numbers.join(".") + p.delimiter + line.slice(p.markerEnd);

  for (let i = 0; i < following.length; i++) {
    const line = following[i];
    if (line.trim() === "") break;
    const origIndent = indentLen(line.match(/^\s*/)![0]);
    while (stack.length > 0 && stack[stack.length - 1].origIndent >= origIndent) stack.pop();
    const parent = stack[stack.length - 1];
    const parentShift = parent ? parent.shift : 0;

    const p = parseNumberedItem(line);
    if (!p) {
      if (nonListLineColumn(line) <= itemIndentLen) break;
      if (parentShift !== 0) {
        const minInd = parent ? parent.newIndent + 1 : 0;
        const shifted = shiftLineIndent(line, parentShift, minInd);
        if (shifted !== line) out.push({ index: i, text: shifted });
      }
      continue;
    }

    const pIndentLen = indentLen(p.indent);
    if (pIndentLen < itemIndentLen) break;

    let newLine = line;
    let markerDelta = 0;

    if (pIndentLen === itemIndentLen && p.numbers.length === depth && samePrefix(p.numbers) && p.delimiter === item.delimiter) {
      const last = p.numbers[depth - 1];
      if (last !== taken) break;
      taken += 1;
      bumped.set(last, taken);
      const newNums = [...prefix, taken];
      newLine = rewrite(line, p, newNums);
      markerDelta = newNums.join(".").length + p.delimiter.length - p.marker.length;
    } else if (
      pIndentLen >= itemIndentLen &&
      p.numbers.length > depth &&
      samePrefix(p.numbers) &&
      p.delimiter === item.delimiter &&
      (((pIndentLen > itemIndentLen || bumped.size === 0) && p.numbers[depth - 1] === item.numbers[depth - 1]) ||
        bumped.has(p.numbers[depth - 1]))
    ) {
      const numbers = [...p.numbers];
      numbers[depth - 1] =
        p.numbers[depth - 1] === item.numbers[depth - 1] ? item.numbers[depth - 1] + 1 : bumped.get(p.numbers[depth - 1])!;
      newLine = rewrite(line, p, numbers);
      markerDelta = numbers.join(".").length + p.delimiter.length - p.marker.length;
    } else if (
      pIndentLen > itemIndentLen ||
      (p.numbers.length > depth && (p.delimiter !== item.delimiter || samePrefix(p.numbers)))
    ) {
      // Deeper item (indented or flat sub-item): never stops sibling renumbering.
    } else {
      break;
    }

    let newIndent = origIndent;
    if (parentShift !== 0) {
      const minInd = parent ? parent.newIndent + 1 : 0;
      newLine = shiftLineIndent(newLine, parentShift, minInd);
      newIndent = Math.max(minInd, origIndent + parentShift);
    }
    if (newLine !== line) out.push({ index: i, text: newLine });
    if (parentShift !== 0 || markerDelta !== 0) {
      stack.push({ origIndent, newIndent, shift: parentShift + markerDelta });
    }
  }
  return out;
}

/** What Enter does on a numbered item, mirroring bullets:
 *  - an empty item (marker only) exits the list: `{ exit: true }` (the caller clears the line);
 *  - with the caret at or before the marker's end (in the indent or inside the marker), or on a section title
 *    (the next line is its `====` underline, so a new item would land between them): `{ plain: true }`, a
 *    plain newline;
 *  - otherwise `{ insert }`: a newline, the same indent and the next marker, at the caret (so Enter mid-item
 *    splits it and the tail becomes the next item).
 * `null` when the line is not a numbered item. */
export function numberedListEnter(
  line: string,
  col: number,
  nextLine?: string,
): { exit: true } | { plain: true } | { insert: string } | null {
  const item = parseNumberedItem(line);
  if (!item) return null;
  if (item.text === "") return { exit: true };
  if (col <= item.markerEnd) return { plain: true };
  if (nextLine !== undefined && isTitleUnderline(nextLine)) return { plain: true };
  return { insert: `\n${item.indent}${nextLead(item.lead)}${nextNumberedMarker(item)} ` };
}

/** Shift+Enter on a numbered item: a plain continuation line aligned under the item's text (the indent, then
 * as many spaces as the lead, marker, and its space take). `null` when the line is not a numbered item. */
export function numberedContinuationIndent(line: string): string | null {
  const item = parseNumberedItem(line);
  return item ? item.indent + " ".repeat(item.lead.length + item.marker.length + 1) : null;
}

/** The action-cycle logic (§40: `# → v → > → x → #`) behind `Ctrl+Space`/
 * `Ctrl+Shift+Space` in the Action Drawer (`toggleActionLine` in
 * `actions.ts`) — the editor's own `Ctrl+Space`/`Ctrl+Enter` used to share
 * this too, but #73 narrowed those to `closeOpenAction`/`reopenDoneAction`
 * below (a plain two-state close/reopen, not a four-state cycle), since
 * every state is now directly reachable via `Ctrl+1`-`4`. The Action
 * Drawer keeps the full cycle — it has no direct-state shortcuts of its
 * own, and only ever operates on a line already known to be an action
 * from its own snapshot, so cycling through all four states is still the
 * only way to reach won't-do/deferred there.
 * Handles both a plain (optionally indented, §50) action line and a
 * `=> <symbol>` consequence-action (§41), cycling only the symbol itself
 * and preserving everything else (indentation, the `=> ` prefix, the rest
 * of the line). Returns `null` if the line has no action symbol to cycle
 * (including plain `=> text` and `=> @name text`, which have none).
 *
 * The consequence-action match isn't anchored to the start of the line —
 * `=> <symbol>` can (and often does) follow other text on the line, e.g.
 * "Talked to Sam => # follow up", and cycling needs to work there too, not
 * just when the arrow happens to open the line. */
const ACTION_CYCLE_ORDER = ["#", "v", ">", "x"];
function nextCycleSymbol(sym: string, direction: 1 | -1): string {
  const len = ACTION_CYCLE_ORDER.length;
  return ACTION_CYCLE_ORDER[(ACTION_CYCLE_ORDER.indexOf(sym) + direction + len) % len];
}
export function cycleActionSymbol(line: string, direction: 1 | -1 = 1): string | null {
  return replaceActionSymbol(line, (sym) => nextCycleSymbol(sym, direction));
}

/** Like `cycleActionSymbol`, but cycles exactly the symbol at `index` (one node's own symbol of a line that
 *  holds several); `null` when the character there is not an action symbol. */
export function cycleActionSymbolAt(line: string, index: number, direction: 1 | -1 = 1): string | null {
  const ch = line[index];
  if (ch === undefined || !ACTION_CYCLE_ORDER.includes(ch)) return null;
  return line.slice(0, index) + nextCycleSymbol(ch, direction) + line.slice(index + 1);
}

/** What clicking an action glyph does: an open action (`#`) is closed (`v`); anything that is no longer
 * open (done, deferred or won't-do) is reopened (`#`). Two states only: click used to walk through all
 * four, which never landed where you wanted; the direct shortcuts (`Ctrl/Cmd+1`-`4`, `Ctrl+Space`) reach
 * the others. Same line shapes as `cycleActionSymbol` (a plain leading symbol, or a `=> <symbol>`
 * consequence action); `null` when the line has no action symbol. */
export function innermostTopicSymbol(line: string): "o" | "." | "," | null {
  const topics = tokenizeLine(line).filter((t) => t.kind === "topic" || t.kind === "consequenceTopic");
  return (topics.at(-1)?.symbol as "o" | "." | "," | undefined) ?? null;
}

export function isTopicLikeLine(line: string): boolean {
  return tokenizeLine(line)[0]?.kind === "topic";
}

/** The length of the indentation before a line's leading marker (bullet, action or topic symbol, or a leading
 * `=> `); `null` when the line does not start with one. */
export function leadingMarkerIndent(line: string): number | null {
  const [first, second] = tokenizeLine(line);
  if (!first) return null;
  if (first.kind === "action" || first.kind === "topic" || first.kind === "bullet") return first.from;
  if (first.kind === "emphasis" && second?.kind === "bullet") return first.from; // `! - item` (#208)
  if (first.kind === "arrow" && line.slice(0, first.from).trim() === "") return first.from;
  return null;
}

/** Character offset in `lineText` right after any leading ChronoNote marker (`- `, `# `, `# ! - `, `o 1. `, `=> # `, etc.), or `null` when the line starts with plain/indented text. */
export function leadingMarkerCharEnd(lineText: string): number | null {
  const tokens = tokenizeLine(lineText);
  const [first, second, third] = tokens;
  if (first?.kind === "arrow" && lineText.slice(0, first.from).trim() === "") {
    const after = tokenAfterArrow(lineText, tokens, 0);
    if (after && (after.kind === "consequence" || after.kind === "consequenceTopic")) {
      return after.to;
    }
    return first.to;
  }
  if (first && (first.kind === "action" || first.kind === "topic")) {
    if (second?.kind === "bullet" && second.from === first.to) {
      return second.to;
    }
    if (second?.kind === "emphasis" && second.from === first.to) {
      if (third?.kind === "bullet" && third.from === second.from + 2) {
        return third.to;
      }
      return second.from + 2;
    }
    const numbered = parseNumberedItem(lineText);
    if (numbered && numbered.lead !== "") {
      return numbered.markerEnd + 1;
    }
    return first.to;
  }
  if (first?.kind === "bullet") {
    return first.to;
  }
  if (first?.kind === "emphasis") {
    const emEnd = first.from + 2;
    return second?.kind === "bullet" && second.from === emEnd ? second.to : emEnd;
  }
  const numbered = parseNumberedItem(lineText);
  return numbered ? numbered.markerEnd + 1 : null;
}

/** Display column (with tabs expanded to 2 spaces) where text starts after any leading marker, or `null` when the line has no leading marker. */
export function leadingMarkerTextColumn(lineText: string): number | null {
  const charEnd = leadingMarkerCharEnd(lineText);
  if (charEnd === null) return null;
  return columnOf(lineText.slice(0, charEnd));
}

/** The line without its leading action/topic symbol, bullet or `!` and the space after it (the indentation
 * goes with it); a line with none of them is returned as it is. For turning one kind of line marker into another. */
export function withoutLineMarker(line: string): string {
  const first = tokenizeLine(line)[0];
  if (!first) return line;
  if (first.kind === "action" || first.kind === "topic" || first.kind === "bullet") {
    return line.slice(first.to);
  }
  if (first.kind === "emphasis") {
    return line.slice(first.from + 2);
  }
  return line;
}

export function toggleOpenClosed(line: string, col?: number): string | null {
  const m = matchActionSymbol(line, col);
  if (!m) return null;
  if (m.sym === "#") return m.rebuild("v");
  if (m.sym === "o") return m.rebuild(".");
  if (m.sym === "." || m.sym === ",") return m.rebuild("o");
  return m.rebuild("#");
}

/** A click or tap on a glyph: toggles exactly the symbol whose character sits at `index` in the line (the
 * position of the glyph that was hit), whatever else the line holds. `null` if no action or topic symbol is there. */
export function toggleOpenClosedAtIndex(line: string, index: number): string | null {
  const s = findActionSymbols(line).find((x) => x.index === index);
  if (!s) return null;
  if (s.sym === "o") return setSymbolAt(line, s.index, ".");
  if (s.sym === "." || s.sym === ",") return setSymbolAt(line, s.index, "o");
  return setSymbolAt(line, s.index, s.sym === "#" ? "v" : "#");
}

/** The symbol a click on a glyph showing `sym` produces (`toggleOpenClosed`'s target), for the hover preview. */
export function symbolAfterClick(sym: string): string {
  if (sym === "o") return ".";
  if (sym === "." || sym === ",") return "o";
  return sym === "#" ? "v" : "#";
}

/** #65/#70: forces a line's action symbol straight to `symbol`, instead
 * of stepping through the cycle — used by the "mark selection as <state>"
 * shortcuts (`Ctrl/Cmd+1`-`4`, one per state), which apply this per line
 * rather than `cycleActionSymbol` since a multi-line selection can start
 * from any state (or a mix of them) and the point is to land on one state
 * deterministically, not to advance each line by one step. Same line-
 * shape contract as `cycleActionSymbol` (plain leading symbol or
 * `=> <symbol>` consequence-action, §41) — including #69's promotion of
 * a line with no action symbol yet into one, now created directly at
 * `symbol` rather than always at open. Already-matching lines pass
 * through unchanged (a no-op replacement), which callers rely on to
 * distinguish "nothing to do" from "did work" only via *some* line in a
 * selection changing, not this one specifically. */
export function setActionSymbolTo(line: string, symbol: "#" | "v" | ">" | "x", col?: number): string | null {
  return replaceActionSymbol(line, () => symbol, symbol, col);
}

/** Sets a line or selection directly to topic state `o`, `.`, or `,` (`Ctrl/Cmd+5`-`7`).
 * Promotes a plain line, list item or unstated follow-up to the target topic state. */
export function setTopicSymbolTo(line: string, symbol: "o" | "." | ",", col?: number): string | null {
  return replaceActionSymbol(line, () => symbol, symbol, col);
}

/** #65/#73/#257: `Ctrl/Cmd+Shift+O` — sets every line in the selection to open,
 * aware of the difference between actions (`#`, `v`, `>`, `x` → `#`) and
 * meeting agenda topics (`o`, `.`, `,` → `o`), *without* #69's promotion of a
 * plain line into a new action (unlike `Ctrl+1`, which shares the open action
 * target state but does promote). Marien: Ctrl+Shift+O had drifted into being
 * wired identically to Ctrl+1, including that promotion, which wasn't the point
 * of either #65 (predates #69) or of having two separate shortcuts at all — this
 * restores #65's original "only touch lines that already have a state"
 * contract. Same line-shape matching as `cycleActionSymbol` (no
 * `createAs`), so a plain line, bullet, emphasis, delegated follow-up, or
 * the setext underline itself all correctly return `null`. */
export function setActionSymbolOpen(line: string, col?: number): string | null {
  return replaceActionSymbol(
    line,
    (sym) => (sym === "o" || sym === "." || sym === "," ? "o" : "#"),
    undefined,
    col,
  );
}

/** #73: Ctrl+Space / Mod-Enter: close an open action (`# → v`) or mark an open topic discussed (`o → .`).
 * No-op (`null`) for anything else. */
export function closeOpenAction(line: string, col?: number): string | null {
  const m = matchActionSymbol(line, col);
  if (!m) return null;
  if (m.sym === "#") return m.rebuild("v");
  if (m.sym === "o") return m.rebuild(".");
  return null;
}

/** #73: Ctrl+Shift+Space / Mod-Shift-Enter: reopen a done action (`v → #`) or reset a discussed/postponed topic (`.`/`,` → `o`). */
export function reopenDoneAction(line: string, col?: number): string | null {
  const m = matchActionSymbol(line, col);
  if (!m) return null;
  if (m.sym === "v") return m.rebuild("#");
  if (m.sym === "." || m.sym === ",") return m.rebuild("o");
  return null;
}

/** Section History's take-over: re-adopting a deferred (`>`) or skipped topic (`,`) turns it back into fresh open (`#` or `o`). */
export function reopenDeferredAction(line: string, col?: number): string | null {
  const m = matchActionSymbol(line, col);
  if (!m) return null;
  if (m.sym === ">") return m.rebuild("#");
  if (m.sym === "," || m.sym === ".") return m.rebuild("o");
  return null;
}

/** An agenda topic that has been dealt with (`. ` discussed, `, ` skipped) becomes open (`o `) again, keeping
 * its indentation and text; every other line, including any action (`#`/`v`/`>`/`x`), is returned untouched.
 * For reusing a past agenda as a template: only the topics are reset, the rest is copied as it was. */
export function openAgendaTopic(line: string): string {
  let out = line;
  for (const tok of tokenizeLine(line)) {
    if ((tok.kind === "topic" || tok.kind === "consequenceTopic") && (tok.symbol === "." || tok.symbol === ",")) {
      out = setSymbolAt(out, tok.from, "o");
    }
  }
  return out;
}

/** Shared line-matching for the symbol transforms above — a plain
 * (optionally indented, §50) leading action or topic symbol, or a `=> <symbol>`
 * consequence-action (§41) anywhere on the line. */
/** One action or topic symbol on a line: the index of its character and which one it is. */
export interface ActionSymbolRef {
  index: number;
  sym: string;
}

/** Every action and topic symbol on a line, left to right. */
export function findActionSymbols(line: string): ActionSymbolRef[] {
  const out: ActionSymbolRef[] = [];
  for (const t of tokenizeLine(line)) {
    if (t.kind === "action" || t.kind === "topic" || t.kind === "consequence" || t.kind === "consequenceTopic") {
      out.push({ index: t.from, sym: t.symbol! });
    }
  }
  return out;
}

/** Action/topic/plain state and picked symbol under column `col` for the right-click context menu. */
export function lineMenuStateAt(
  line: string,
  col?: number,
  options?: TokenizeOptions,
): { kind: "action" | "topic" | "plain"; symbol: string | null; hasActionPart: boolean } {
  const tokens = tokenizeLine(line, options);
  const syms: ActionSymbolRef[] = [];
  for (const t of tokens) {
    if (t.kind === "action" || t.kind === "topic" || t.kind === "consequence" || t.kind === "consequenceTopic") {
      syms.push({ index: t.from, sym: t.symbol! });
    }
  }
  const hasActionPart = getLineActionParts(line, tokens).length > 0;
  if (syms.length === 0) return { kind: "plain", symbol: null, hasActionPart };
  const picked = col !== undefined ? pickActionSymbol(syms, col) : syms[syms.length - 1];
  if (!picked) return { kind: "plain", symbol: null, hasActionPart };
  const kind = ACTION_SYMBOLS.includes(picked.sym)
    ? "action"
    : TOPIC_SYMBOLS.includes(picked.sym)
      ? "topic"
      : "plain";
  return { kind, symbol: picked.sym, hasActionPart };
}

/** Which symbol a caret at column `col` (between the characters `col - 1` and `col`) means: the nearest one to
 * its LEFT (its character before the caret); when there is none on the left, the nearest to the RIGHT. `null` when
 * the line has no action symbol. With the caret right after a symbol (even before the space that follows it) that
 * symbol is the left one; with the caret right before it, the symbol is to the right. */
export function pickActionSymbol(symbols: ActionSymbolRef[], col: number): ActionSymbolRef | null {
  let left: ActionSymbolRef | null = null;
  for (const s of symbols) if (s.index < col) left = s;
  return left ?? symbols.find((s) => s.index >= col) ?? null;
}

function setSymbolAt(line: string, index: number, sym: string): string {
  return line.slice(0, index) + sym + line.slice(index + 1);
}

/** The reference column for a line when a command (keyboard shortcut, palette entry, phone button) applies to
 * a selection. A caret or a selection inside one line: the caret (`head`). A multi-line selection: on the line
 * holding the caret, the caret; on the line holding the other end, that end; on every line in between, the start
 * of the line, so the leftmost symbol there is the one found. `line` gives the line's document span. */
export function referenceColumn(sel: { from: number; to: number; head: number }, line: { from: number; to: number }): number {
  const inside = (pos: number) => pos >= line.from && pos <= line.to;
  if (inside(sel.head)) return sel.head - line.from;
  if (inside(sel.from)) return sel.from - line.from;
  if (inside(sel.to)) return sel.to - line.from;
  return 0;
}

/** Shared line-matching for the symbol transforms above. Without `col` it is the line-wide rule:
 * the innermost (last) symbol on the line. With `col` (a caret column) it is the symbol the caret
 * means (`pickActionSymbol`). */
function matchActionSymbol(line: string, col?: number): { sym: string; rebuild: (newSym: string) => string } | null {
  const symbols = findActionSymbols(line);
  const pick = col === undefined ? (symbols[symbols.length - 1] ?? null) : pickActionSymbol(symbols, col);
  return pick ? { sym: pick.sym, rebuild: (newSym) => setSymbolAt(line, pick.index, newSym) } : null;
}

/** #69: when neither shape `matchActionSymbol` recognizes is present,
 * `createAs` (if given) promotes the line into an action instead of
 * leaving it alone — "a direct state shortcut converts a non-action line
 * into an action line." Two promotable shapes: a `=> text` follow-up with
 * no state of its own gets `createAs` inserted right after the arrow
 * (`=> text` → `=> # text`); anything else with no recognized state
 * symbol (including bullets, numbered items, and emphasis lines) gets
 * `createAs` prepended in front, preserving indentation. Left alone
 * regardless of `createAs`: a `=> @name` delegated line, whose whole
 * point is having no state of its own (§41's "mutually exclusive with
 * delegating to a person") — an empty `=> ` — and the setext `====`
 * underline itself. A section-header *title* line (the one above the
 * underline) has no way to be recognized from a single line in
 * isolation — callers with document context (`EditorPane.svelte`) check
 * that themselves and skip the line entirely before ever calling this.
 * Omitting `createAs` restores the original "leave it alone" behavior,
 * for any caller that shouldn't promote plain lines (`cycleActionSymbol`,
 * `setActionSymbolOpen`, `closeOpenAction`/`reopenDoneAction`, all via
 * `matchActionSymbol` directly instead of this function). */
function replaceActionSymbol(line: string, next: (sym: string) => string, createAs?: string, col?: number): string | null {
  const m = matchActionSymbol(line, col);
  if (m) return m.rebuild(next(m.sym));
  if (createAs === undefined) return null;
  const tokens = tokenizeLine(line);
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i].kind !== "arrow") continue;
    const arrow = tokens[i];
    const after = tokenAfterArrow(line, tokens, i);
    // A delegated (`=> @name`) or empty (`=> `) follow-up — leave alone
    if (after?.kind === "assignee" || line.slice(arrow.to).trim() === "") return null;
    return `${line.slice(0, arrow.to)}${createAs} ${line.slice(arrow.to)}`;
  }
  if (isTitleUnderline(line)) return null; // the `====` or `----` itself, not just the title line above it — leave alone
  const indent = line.length - line.trimStart().length;
  return `${line.slice(0, indent)}${createAs} ${line.slice(indent)}`;
}

/** Reorders a leading list marker followed by a state symbol to state-first:
 * `- # task` -> `# - task`, `  * o topic` -> `  o * topic`, `1. # task` -> `# 1. task`,
 * `2) v done` -> `v 2) done`, `1.2. , item` -> `, 1.2. item`.
 * Returns null when the line is already state-first or not a list-marker-then-state line. */
export function stateFirst(line: string): string | null {
  const [first] = tokenizeLine(line);
  if (first?.kind === "bullet") {
    const after = line.slice(first.to);
    const [sub] = tokenizeLine(after);
    if (sub && (sub.kind === "action" || sub.kind === "topic")) {
      return `${line.slice(0, first.from)}${sub.symbol} ${first.symbol} ${after.slice(sub.to)}`;
    }
    return null;
  }
  const item = parseNumberedItem(line);
  if (item && !item.lead) {
    const after = line.slice(item.markerEnd);
    const [sub] = tokenizeLine(after);
    if (sub && (sub.kind === "action" || sub.kind === "topic")) {
      return `${item.indent}${sub.symbol} ${item.marker} ${after.slice(sub.to)}`;
    }
  }
  return null;
}

/** Strips a line's leading token(s) for display in the Action Drawer/
 * Section History (§45), which already show the equivalent glyph
 * separately — showing the raw character too was a duplicate, confusing
 * presentation (`☐ # Buy milk`). Leaves a delegated `@name` in place
 * (real, meaningful content — who it's assigned to — not a duplicate of
 * any glyph) and strips only the token characters proper. */
export function stripLeadingToken(line: string): string {
  const tokens = tokenizeLine(line);
  let out = line;
  // Strip right-to-left so earlier token indices stay valid.
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.kind !== "arrow") continue;
    const next = tokenAfterArrow(line, tokens, i);
    const stripEnd = next?.kind === "consequence" ? next.to : t.to;
    out = out.slice(0, t.from) + out.slice(stripEnd);
    break;
  }
  if (tokens[0]?.kind === "action") {
    out = out.slice(0, tokens[0].from) + out.slice(tokens[0].to);
  }
  return out;
}

/** Whitespace-delimited word count for the status bar (§100). Single
 * pass, no allocation — it runs on every keystroke over the whole note.
 * Glyph tokens (`# `, `=> `, …) count as words; not worth special-casing. */
export function countWords(text: string): number {
  let n = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const ws = text.charCodeAt(i) <= 32;
    if (!ws && !inWord) n++;
    inWord = !ws;
  }
  return n;
}

export function getSectionHeaderForLine(lines: string[], lineIdx: number): string {
  if (lineIdx < 0 || lineIdx >= lines.length) return "";
  if (lineIdx + 1 < lines.length && isSetextUnderline(lines[lineIdx + 1])) {
    return lines[lineIdx].trim();
  }
  if (isSetextUnderline(lines[lineIdx]) && lineIdx > 0) {
    return lines[lineIdx - 1].trim();
  }
  for (let i = lineIdx; i >= 1; i--) {
    if (isSetextUnderline(lines[i])) {
      return lines[i - 1].trim();
    }
  }
  return "";
}

/** Where a line sits for the line menu: a title or its `===`/`---` underline, a line inside a section, or a
 * line above the first section. */
export type LineSectionRole = "title" | "body" | "outside";

export function lineSectionRole(lines: string[], lineIdx: number): LineSectionRole {
  if (lineIdx + 1 < lines.length && isTitleLine(lines[lineIdx], lines[lineIdx + 1])) return "title";
  if (lineIdx > 0 && isTitleUnderline(lines[lineIdx])) return "title";
  return getSectionHeaderForLine(lines, lineIdx) ? "body" : "outside";
}

export function normalizeHeaderTitle(rawHeader: string): string {
  return rawHeader
    .replace(/^\[\d{2}:\d{2}\s*-\s*\d{2}:\d{2}\]\s*/, "")
    .replace(/^\[CANCELED\]\s*/i, "")
    .trim();
}

/** Section History (§34/§37) should treat "Weekly Sync - 2026-08-08" and
 * "Weekly Sync - 2026-08-09" as the same recurring section — a date is a
 * very natural thing to include in a section title, and without this the
 * feature never finds a second match. Deliberately layered on top of
 * normalizeHeaderTitle()'s output rather than folded into it: that
 * function's result is also used to build the Action Drawer's section-tag
 * *display*, where the date is useful context, not noise — only the
 * History *matching* comparison should ignore it. Only the spec's own
 * YYYY-MM-DD format is stripped; other date spellings a user might type
 * aren't recognized, which is an accepted limitation, not a bug. */
export function titleForMatching(normalizedTitle: string): string {
  return normalizedTitle
    .replace(/^\d{4}-\d{2}-\d{2}\s*[-:]?\s*/, "")
    .replace(/\s*[-:]?\s*\d{4}-\d{2}-\d{2}$/, "")
    .trim();
}

export interface SectionItem {
  title: string;
  lineIdx: number;
  open: number;
}

/** Lists all setext sections in document order with their 0-based title line index
 * and the count of open actions in their body. */
export function listSections(text: string): SectionItem[] {
  const lines = text.split("\n");
  const headers: { title: string; lineIdx: number; bodyStart: number }[] = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (isSetextUnderline(lines[i + 1]) && !isSetextUnderline(lines[i]) && lines[i].trim() !== "") {
      headers.push({
        title: lines[i].trim(),
        lineIdx: i,
        bodyStart: i + 2,
      });
    }
  }

  const result: SectionItem[] = [];
  for (let h = 0; h < headers.length; h++) {
    const start = headers[h].bodyStart;
    const end = h + 1 < headers.length ? headers[h + 1].lineIdx : lines.length;
    const bodyText = lines.slice(start, end).join("\n");
    result.push({
      title: headers[h].title,
      lineIdx: headers[h].lineIdx,
      open: countActions(bodyText).open,
    });
  }
  return result;
}


export interface DueItem {
  /** 0-based line index in the text. */
  lineIdx: number;
  /** Offsets of the due (or dueWord) token in the line. */
  from: number;
  to: number;
  /** ISO date; undefined for a dueWord. */
  date?: string;
  /** The text after `by:` for a dueWord. */
  word?: string;
  /** The state of the action part it belongs to: "#", "v", ">", "x"; null for a delegated part. */
  state: "#" | "v" | ">" | "x" | null;
  /** True for a `=> @name` part. */
  delegated: boolean;
  /** The first @name of a delegated part, without the `@`. */
  assignee?: string;
}

/** Every due / dueWord token in the text, in line order. */
export function dueItems(text: string): DueItem[] {
  const items: DueItem[] = [];
  const lines = text.split("\n");
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const tokens = tokenizeNoteLine(lines, lineIdx);
    const dueTokens = tokens.filter((t) => t.kind === "due" || t.kind === "dueWord");
    if (dueTokens.length === 0) continue;

    const actionParts = getLineActionParts(line, tokens);
    for (const tok of dueTokens) {
      const part = actionParts.find((p) => tok.from >= p.from && tok.from < p.to);
      items.push({
        lineIdx,
        from: tok.from,
        to: tok.to,
        date: tok.date,
        word: tok.word,
        state: part ? part.state : null,
        delegated: part ? part.delegated : false,
        assignee: part?.assignee,
      });
    }
  }
  return items;
}

/** Open own actions (state "#", not delegated) with a due date strictly before `todayISO`. */
export function countOverdue(text: string, todayISO: string): number {
  let count = 0;
  for (const item of dueItems(text)) {
    if (item.state === "#" && !item.delegated && item.date !== undefined && item.date < todayISO) {
      count++;
    }
  }
  return count;
}

/** Open own actions (state "#", not delegated) with a due date between `todayISO` and `todayISO + (days - 1)` inclusive. */
export function countUpcoming(text: string, todayISO: string, days = 7): number {
  if (days <= 0) return 0;
  const maxDate = addDaysISO(todayISO, days - 1);
  let count = 0;
  for (const item of dueItems(text)) {
    if (
      item.state === "#" &&
      !item.delegated &&
      item.date !== undefined &&
      item.date >= todayISO &&
      item.date <= maxDate
    ) {
      count++;
    }
  }
  return count;
}

/** "overdue" (date < today), "today", or "later", for an ISO due date. Pure string compare on ISO dates. */
export function dueStatus(dateISO: string, todayISO: string): "overdue" | "today" | "later" {
  if (dateISO < todayISO) return "overdue";
  if (dateISO === todayISO) return "today";
  return "later";
}

/** Replaces every dueWord token on the line whose word parseDueWord understands with `by:<ISO>` (lowercase `by:`).
 * Words it does not understand, and `due` tokens that are already dates, are left exactly as written.
 * Returns null when nothing changed. */
export function rewriteDueWords(
  line: string,
  todayISO: string,
  locale: string,
  extra?: { today: string[]; tomorrow: string[] },
): string | null {
  const tokens = tokenizeLine(line);
  const dueWordTokens = tokens.filter((t) => t.kind === "dueWord" && t.word !== undefined);
  if (dueWordTokens.length === 0) return null;

  let changed = false;
  let result = line;

  for (let i = dueWordTokens.length - 1; i >= 0; i--) {
    const tok = dueWordTokens[i];
    const parsed = parseDueWord(tok.word!, todayISO, locale, extra);
    if (parsed !== null) {
      changed = true;
      result = result.slice(0, tok.from) + `by:${parsed}` + result.slice(tok.to);
    }
  }

  return changed ? result : null;
}

/** Pure helper doing the text work for setDueDateAt.
 * Replaces the part's existing due/dueWord token with `by:<iso>`, or appends ` by:<iso>` at the end of that part
 * (before trailing forward links if it is the last part), or with null removes the token and the one space before it. */
export function withDueDate(line: string, partFrom: number, iso: string | null): string {
  const tokens = tokenizeLine(line);
  const parts = getLineActionParts(line, tokens);
  if (parts.length === 0) return line;

  const part = parts.find((p) => partFrom >= p.from && (partFrom < p.to || p === parts[parts.length - 1])) ?? parts[0];
  const dueTok = tokens.find((t) => (t.kind === "due" || t.kind === "dueWord") && t.from >= part.from && t.from < part.to);

  if (iso !== null) {
    if (dueTok) {
      return line.slice(0, dueTok.from) + `by:${iso}` + line.slice(dueTok.to);
    }
    const isLastPart = part === parts[parts.length - 1] || part.to >= line.length;
    if (isLastPart) {
      const linksStart = trailingForwardLinksStart(line, "all");
      if (linksStart !== null) {
        return line.slice(0, linksStart).trimEnd() + ` by:${iso} ` + line.slice(linksStart).trimStart();
      }
      return line.trimEnd() + ` by:${iso}`;
    }
    const beforePartEnd = line.slice(0, part.to).trimEnd();
    return beforePartEnd + ` by:${iso} ` + line.slice(part.to).trimStart();
  }

  // iso === null: remove existing token and the one space before it
  if (!dueTok) return line;
  const hasSpaceBefore = dueTok.from > 0 && line[dueTok.from - 1] === " ";
  const removeStart = hasSpaceBefore ? dueTok.from - 1 : dueTok.from;
  return line.slice(0, removeStart) + line.slice(dueTok.to);
}

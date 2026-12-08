import { arrowGlyphFor, GLYPHS, glyphSpecForSymbol } from "../grammar/glyphs";
import { getLineActionParts, tokenizeLine } from "../grammar/tokenize";
import { dueStatus } from "../tokens";
import { longDate, todayISO } from "../date";
import { locale } from "../i18n";
import { get } from "svelte/store";
import { dueTooltip } from "../dueTooltip";

/** One rendered piece of a line: `text` is what to show; `cls` (a
 * `.glyph-*` or `.cm-due*` class) is set when it's a glyph or a styled span, absent for
 * plain text. Nested `parts` represent inner structure (e.g. flag + date inside a due pill). */
export interface GlyphPart {
  text: string;
  cls?: string;
  title?: string;
  parts?: GlyphPart[];
}

export interface ParseGlyphLineOpts {
  today?: string;
  from?: number;
  to?: number;
  title?: boolean;
}

/** Exported for `ActionDrawerModal` (§127, finding B) — its row icon used
 * to duplicate this mapping as a private `--glyph-*` inline-style lookup;
 * sharing it means both places agree on colour/weight through one map,
 * not two kept in sync by hand. The map itself is `GLYPHS` in `grammar/`. */
export function glyphForSymbol(sym: string): GlyphPart {
  const g = glyphSpecForSymbol(sym);
  return { text: g.char, cls: g.cls };
}

/** Arrow glyph character for a delegated-only row (`=> @name` or `-> @name`), matching the row's own arrow. */
export function delegatedArrowGlyph(line: string, from = 0, to = line.length): GlyphPart {
  const tokens = tokenizeLine(line);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.kind === "arrow" && t.from >= from && t.to <= to) {
      return { text: arrowGlyphFor(t.symbol).char };
    }
  }
  return { text: arrowGlyphFor(undefined).char };
}

/** Turn one plain-text line into the sequence of styled parts a read-only
 * viewer (Section History's occurrence body, #33) should
 * render — the same tokens the editor's glyph decorations come from
 * (`grammar/tokenize.ts`), but as plain spans instead of CodeMirror
 * decorations, and with the token's trailing space folded into a literal
 * gap after the glyph so columns still line up without the editor's
 * fixed-width CSS.
 *
 * Also applies the inline highlights: every `@name` on *any* line (not one
 * glued to a word, so emails are left alone), a parenthesised `(@name)` or
 * list `(@a, @b, @c)` (#126), a `(topic)` tag immediately after the
 * action symbol (#36/#39), and due dates (§426). Text between tokens is emitted verbatim,
 * one part per gap. */
export function parseGlyphLine(line: string, opts?: ParseGlyphLineOpts): GlyphPart[] {
  const rangeFrom = opts?.from ?? 0;
  const rangeTo = opts?.to ?? line.length;
  if (rangeFrom >= rangeTo) return [{ text: "" }];

  const today = opts?.today ?? todayISO();
  const tokens = tokenizeLine(line, { title: opts?.title });
  const actionParts = getLineActionParts(line, tokens);

  const parts: GlyphPart[] = [];
  let at = rangeFrom; // chars of `line` already emitted
  let emphasisFrom: number | null = null;
  let emphasisEnd = 0;

  const pushPlain = (slice: string) => {
    if (!slice) return;
    if (at < emphasisEnd || emphasisFrom !== null) {
      const last = parts[parts.length - 1];
      if (last && last.cls === "glyph-emphasis-line" && !last.parts && !last.title) {
        last.text += slice;
        return;
      }
      parts.push({ text: slice, cls: "glyph-emphasis-line" });
    } else {
      parts.push({ text: slice });
    }
  };

  const gap = (toIdx: number) => {
    const start = Math.max(at, rangeFrom);
    const end = Math.min(toIdx, rangeTo);
    if (end > start) {
      const slice = line.slice(start, end);
      if (emphasisFrom !== null && start < emphasisEnd) {
        pushPlain(slice);
      } else {
        parts.push({ text: slice });
      }
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.to <= rangeFrom) continue;
    if (t.from >= rangeTo) break;

    if (t.kind === "emphasis") {
      // Emit up to the `! ` prefix and keep walking subsequent tokens inside [t.from, t.to).
      const prefixEnd = Math.min(t.from + 2, t.to, rangeTo);
      if (t.from > at) gap(t.from);
      emphasisFrom = t.from;
      emphasisEnd = Math.min(t.to, rangeTo);
      const start = Math.max(t.from, rangeFrom);
      if (prefixEnd > start) {
        parts.push({ text: line.slice(start, prefixEnd), cls: "glyph-emphasis-line" });
      }
      at = Math.max(at, prefixEnd);
      continue;
    }

    // Straddles rangeFrom
    if (t.from < rangeFrom) {
      const end = Math.min(t.to, rangeTo);
      parts.push({ text: line.slice(rangeFrom, end) });
      at = end;
      continue;
    }

    // Gap before token
    gap(t.from);

    // Straddles rangeTo
    if (t.to > rangeTo) {
      parts.push({ text: line.slice(t.from, rangeTo) });
      at = rangeTo;
      break;
    }

    // Completely within [rangeFrom, rangeTo)
    switch (t.kind) {
      case "action":
      case "topic":
      case "consequence":
      case "consequenceTopic":
        parts.push(glyphForSymbol(t.symbol!), { text: " " });
        break;
      case "bullet": {
        const emphasisBullet = emphasisFrom !== null && t.from === emphasisFrom + 2;
        parts.push(
          { text: GLYPHS.bullet.char, cls: emphasisBullet ? `${GLYPHS.bullet.cls} glyph-bullet-emphasis` : GLYPHS.bullet.cls },
          { text: " " },
        );
        break;
      }
      case "arrow": {
        const g = arrowGlyphFor(t.symbol);
        parts.push({ text: g.char, cls: g.cls }, { text: " " });
        break;
      }
      case "assignee":
        parts.push({ text: line.slice(t.from, t.to), cls: "glyph-assignee" });
        break;
      case "escape":
        parts.push({ text: "\\", cls: "glyph-escape" });
        break;
      case "topicTag":
        // As in the editor when the caret is elsewhere: the parentheses stay as text, transparent (§426).
        parts.push({
          text: line.slice(t.from, t.to),
          cls: "glyph-topic",
          parts: [
            { text: "(", cls: "glyph-topic-paren" },
            { text: line.slice(t.from + 1, t.to - 1) },
            { text: ")", cls: "glyph-topic-paren" },
          ],
        });
        break;
      case "forwardLink": {
        const dirCls = t.dir === ">" ? "cm-fwd-dir cm-fwd-dir-to" : "cm-fwd-dir cm-fwd-dir-from";
        const loc = get(locale);
        const formattedDate = longDate(loc, t.date!);
        const title = t.section ? `${formattedDate} · ${t.section}` : formattedDate;
        const subParts: GlyphPart[] = [
          { text: `(${t.dir}`, cls: dirCls },
          { text: t.date! },
        ];
        if (t.section !== undefined) {
          subParts.push(
            { text: "#", cls: "cm-fwd-sep" },
            { text: t.section },
          );
        }
        subParts.push({ text: ")", cls: "cm-fwd-paren" });
        parts.push({
          text: line.slice(t.from, t.to),
          cls: "cm-fwd-link",
          title,
          parts: subParts,
        });
        break;
      }
      case "due": {
        const part = actionParts.find((p) => t.from >= p.from && t.from < p.to);
        const resolved = part?.state === "v" || part?.state === ">" || part?.state === "x";
        const status = resolved ? "resolved" : dueStatus(t.date!, today);
        const title = dueTooltip(t.date!, dueStatus(t.date!, today), today);
        parts.push({
          text: line.slice(t.from, t.to),
          cls: `cm-due cm-due-${status}`,
          title,
          parts: [
            { text: line.slice(t.from, t.from + 3), cls: "cm-due-flag" },
            { text: line.slice(t.from + 3, t.to) },
          ],
        });
        break;
      }
      default: // "dueWord", "paren": ordinary text, but bolded if inside `! `
        if (emphasisFrom !== null && t.from < emphasisEnd) {
          pushPlain(line.slice(t.from, t.to));
        } else {
          parts.push({ text: line.slice(t.from, t.to) });
        }
    }
    at = t.to;
  }

  if (at < rangeTo) gap(rangeTo);

  return parts.length > 0 ? parts : [{ text: "" }];
}

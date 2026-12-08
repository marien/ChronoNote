import { ACTION_SYMBOLS, TOPIC_SYMBOLS } from "./grammar/symbols";
import {
  indentLen,
  isTitleUnderline,
  LEAD_PREFIX_RE,
  leadingMarkerCharEnd,
  nextNumberedMarker,
  nonListLineColumn,
  parseNumberedItem,
  shiftLineIndent,
  type ListDelimiter,
  type NumberedItem,
} from "./tokens";

export { indentLen };

export interface LineEdit {
  line: number;
  text: string;
}

export interface ParsedBullet {
  kind: "bullet";
  indent: string;
  lead: string;
  marker: string;
  text: string;
}

const BULLET_ITEM_RE = new RegExp(
  String.raw`^(\s*)([${ACTION_SYMBOLS}${TOPIC_SYMBOLS}] )?((?:! )?[-*])(?:\s+(.*)|\s*$)`,
);

function leadingWidth(line: string): number {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c === 32) w += 1;
    else if (c === 9) w += 2;
    else if (c > 126 && /\s/.test(line[i])) w += 1;
    else break;
  }
  return w;
}

export function parseBulletItem(line: string): ParsedBullet | null {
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
  if (Number.isNaN(c) || (c >= 33 && c <= 126 && c !== 45 && c !== 42 && c !== 33)) return null;
  const m = BULLET_ITEM_RE.exec(line);
  if (!m) return null;
  return {
    kind: "bullet",
    indent: m[1],
    lead: m[2] ?? "",
    marker: m[3],
    text: m[4] !== undefined ? m[4].trim() : "",
  };
}

export type ParsedItem = ({ kind: "numbered" } & NumberedItem) | ParsedBullet;

export function textColumn(item: ParsedItem): number {
  return indentLen(item.indent) + item.lead.length + item.marker.length + 1;
}

export function parseListItem(line: string): ParsedItem | null {
  const num = parseNumberedItem(line);
  if (num) return { kind: "numbered", ...num };
  return parseBulletItem(line);
}

export interface ListBlock {
  start: number;
  end: number;
  minIndent: number;
}

function findBlocksInRange(
  lines: string[],
  start: number,
  end: number,
  parsedOffset?: number,
  parsedCache?: (ParsedItem | null)[],
): ListBlock[] {
  if (start > end) return [];
  let firstList = -1;
  let minIndent = Infinity;
  const off = parsedOffset ?? start;
  const parsed = parsedCache ?? new Array<ParsedItem | null>(end - start + 1);
  for (let i = start; i <= end; i++) {
    const item = parsedCache ? parsed[i - off] : (parsed[i - off] = parseListItem(lines[i]));
    if (item !== null) {
      if (firstList === -1) firstList = i;
      const ind = indentLen(item.indent);
      if (ind < minIndent) minIndent = ind;
    }
  }
  if (firstList === -1) return [];

  const splitters: number[] = [];
  for (let i = start; i <= end; i++) {
    if (parsed[i - off] === null) {
      const ind = nonListLineColumn(lines[i]);
      if (ind <= minIndent) {
        splitters.push(i);
      }
    }
  }

  if (splitters.length === 0) {
    return [{ start: firstList, end, minIndent }];
  }

  const blocks: ListBlock[] = [];
  let curStart = start;
  for (const s of splitters) {
    if (s - 1 >= curStart) {
      blocks.push(...findBlocksInRange(lines, curStart, s - 1, off, parsed));
    }
    curStart = s + 1;
  }
  if (curStart <= end) {
    blocks.push(...findBlocksInRange(lines, curStart, end, off, parsed));
  }
  return blocks;
}

export function getAllListBlocks(lines: string[]): ListBlock[] {
  const blocks: ListBlock[] = [];
  let runStart: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "") {
      if (runStart !== null) {
        blocks.push(...findBlocksInRange(lines, runStart, i - 1));
        runStart = null;
      }
    } else {
      if (runStart === null) runStart = i;
    }
  }
  if (runStart !== null) {
    blocks.push(...findBlocksInRange(lines, runStart, lines.length - 1));
  }
  return blocks;
}

/** The list blocks in the run of non-blank lines around `idx` only, so a list edit never scans the whole note. */
function blocksAround(lines: string[], idx: number): ListBlock[] {
  if (idx < 0 || idx >= lines.length || lines[idx].trim() === "") return [];
  let start = idx;
  let end = idx;
  while (start > 0 && lines[start - 1].trim() !== "") start--;
  while (end < lines.length - 1 && lines[end + 1].trim() !== "") end++;
  return findBlocksInRange(lines, start, end);
}

export function getBlockForLine(lines: string[], idx: number): ListBlock | null {
  const blocks = blocksAround(lines, idx);
  for (const b of blocks) {
    if (idx >= b.start && idx <= b.end) return b;
  }
  return null;
}

export function findParentInBlock(
  lines: string[],
  block: ListBlock,
  idx: number,
): { index: number; item: ParsedItem } | null {
  const cur = parseListItem(lines[idx]);
  const myIndent = cur ? indentLen(cur.indent) : indentLen(lines[idx].match(/^\s*/)?.[0] ?? "");
  for (let i = idx - 1; i >= block.start; i--) {
    const item = parseListItem(lines[i]);
    if (!item) continue;
    const ind = indentLen(item.indent);
    if (ind < myIndent) return { index: i, item };
    if (
      ind === myIndent &&
      cur?.kind === "numbered" &&
      item.kind === "numbered" &&
      item.delimiter === cur.delimiter &&
      item.numbers.length < cur.numbers.length
    ) {
      return { index: i, item };
    }
  }
  return null;
}

/** The new indent string for Tab on line `idx`, or null for the default behaviour (rule 1). */
export function tabIndentTarget(lines: string[], idx: number): string | null {
  if (idx < 0 || idx >= lines.length) return null;
  const item = parseListItem(lines[idx]);
  if (!item) return null;

  const block = getBlockForLine(lines, idx);
  if (!block) return null;

  const myIndent = indentLen(item.indent);
  let P: ParsedItem | null = null;
  for (let i = idx - 1; i >= block.start; i--) {
    const prev = parseListItem(lines[i]);
    if (!prev) continue;
    const prevIndent = indentLen(prev.indent);
    // Stop at the parent: only look at preceding items within the same parent (rule 2).
    if (prevIndent < myIndent) break;
    if (prevIndent === myIndent) {
      if (item.kind === "bullet" || (prev.kind === "numbered" && prev.delimiter === item.delimiter)) {
        P = prev;
      }
      break;
    }
  }

  if (P && P.kind === "numbered") {
    return " ".repeat(textColumn(P));
  }
  return null;
}

/** The new indent string for Shift+Tab on line `idx`, or null for the default behaviour (rule 1). */
export function shiftTabIndentTarget(lines: string[], idx: number): string | null {
  if (idx < 0 || idx >= lines.length) return null;
  const item = parseListItem(lines[idx]);
  if (!item) return null;

  const myIndent = indentLen(item.indent);
  if (myIndent === 0) return null;

  const block = getBlockForLine(lines, idx);
  if (!block) return null;

  const parent = findParentInBlock(lines, block, idx);
  if (parent) {
    return parent.item.indent;
  }
  return null;
}

export interface NumberedGroup {
  first: number;
  indent: number;
  delimiter: ListDelimiter;
  parent: number | null;
  start: number;
  items: { line: number; item: NumberedItem }[];
}

export function getGroupsInBlock(
  lines: string[],
  block: ListBlock,
  parsedOffset?: number,
  parsedCache?: (ParsedItem | null)[],
): NumberedGroup[] {
  const groups: NumberedGroup[] = [];
  const groupMap = new Map<string, NumberedGroup>();
  const parentStack: { index: number; indent: number; item: ParsedItem }[] = [];
  const chains = new Map<number, Map<ListDelimiter, { index: number; parts: number }[]>>();

  for (let i = block.start; i <= block.end; i++) {
    const item = parsedCache && parsedOffset !== undefined ? parsedCache[i - parsedOffset] : parseListItem(lines[i]);
    if (!item) continue;

    const ind = indentLen(item.indent);
    while (parentStack.length > 0 && parentStack[parentStack.length - 1].indent > ind) {
      chains.delete(parentStack[parentStack.length - 1].indent);
      parentStack.pop();
    }
    while (parentStack.length > 0 && parentStack[parentStack.length - 1].indent >= ind) {
      parentStack.pop();
    }
    const shallowerEntry = parentStack.length > 0 ? parentStack[parentStack.length - 1] : null;
    parentStack.push({ index: i, indent: ind, item });

    if (item.kind !== "numbered") continue;

    const parts = item.numbers.length;
    let byDelim = chains.get(ind);
    if (!byDelim) {
      byDelim = new Map();
      chains.set(ind, byDelim);
    }
    let chain = byDelim.get(item.delimiter);
    if (!chain) {
      chain = [];
      byDelim.set(item.delimiter, chain);
    }
    while (chain.length > 0 && chain[chain.length - 1].parts >= parts) chain.pop();
    const flatParent = chain.length > 0 ? chain[chain.length - 1].index : null;
    chain.push({ index: i, parts });

    const parentIdx = flatParent ?? (shallowerEntry ? shallowerEntry.index : null);
    const numberedIndentedParent = flatParent === null && shallowerEntry !== null && shallowerEntry.item.kind === "numbered";
    const key = numberedIndentedParent
      ? `${parentIdx}:${ind}:${item.delimiter}`
      : flatParent !== null
        ? `${parentIdx}:${ind}:${item.delimiter}:flat`
        : `${parentIdx}:${ind}:${item.delimiter}:${parts}`;

    let g = groupMap.get(key);
    if (!g) {
      g = {
        first: i,
        indent: ind,
        delimiter: item.delimiter,
        parent: parentIdx,
        start: item.numbers[parts - 1],
        items: [],
      };
      groupMap.set(key, g);
      groups.push(g);
    }
    g.items.push({ line: i, item });
  }

  return groups;
}

/** True when a list block contains at least one flat sub-item (same indent as its parent). */
export function isFlatStyleGroups(
  lines: string[],
  groups: NumberedGroup[],
  parsedOffset?: number,
  parsedCache?: (ParsedItem | null)[],
): boolean {
  for (const g of groups) {
    if (g.parent === null) continue;
    const pItem =
      parsedCache && parsedOffset !== undefined ? parsedCache[g.parent - parsedOffset] : parseListItem(lines[g.parent]);
    if (pItem && indentLen(pItem.indent) === g.indent) return true;
  }
  return false;
}

export interface TouchedRun {
  block: ListBlock;
  runStart: number;
  runEnd: number;
  parsed: (ParsedItem | null)[];
}

export function getTouchedRuns(lines: string[], touched: number[]): TouchedRun[] {
  const result: TouchedRun[] = [];
  const seenBlocks = new Set<number>();
  const runCache: { start: number; end: number; blocks: ListBlock[]; parsed: (ParsedItem | null)[] }[] = [];
  for (const t of new Set(touched)) {
    if (t < 0 || t >= lines.length || lines[t].trim() === "") continue;
    let cached = runCache.find((r) => t >= r.start && t <= r.end);
    if (!cached) {
      let start = t;
      let end = t;
      while (start > 0 && lines[start - 1].trim() !== "") start--;
      while (end < lines.length - 1 && lines[end + 1].trim() !== "") end++;
      const parsed = new Array<ParsedItem | null>(end - start + 1);
      for (let i = start; i <= end; i++) parsed[i - start] = parseListItem(lines[i]);
      cached = { start, end, blocks: findBlocksInRange(lines, start, end, start, parsed), parsed };
      runCache.push(cached);
    }
    for (const b of cached.blocks) {
      if (t >= b.start && t <= b.end && !seenBlocks.has(b.start)) {
        seenBlocks.add(b.start);
        result.push({ block: b, runStart: cached.start, runEnd: cached.end, parsed: cached.parsed });
      }
    }
  }
  return result.sort((a, b) => a.block.start - b.block.start);
}

/** Recompute blocks inside an already-parsed run after lines `[fromIdx, toIdx]` changed (rule 15). */
export function refreshRunsForRange(
  lines: string[],
  run: TouchedRun,
  fromIdx: number,
  toIdx: number,
  focusIdx = fromIdx,
): { run: TouchedRun; groups: NumberedGroup[] } | null {
  const parsed = [...run.parsed];
  const lo = Math.max(run.runStart, fromIdx);
  const hi = Math.min(run.runEnd, toIdx);
  let sameBlock = focusIdx >= run.block.start && focusIdx <= run.block.end;
  for (let i = lo; i <= hi; i++) {
    const prev = parsed[i - run.runStart];
    const next = parseListItem(lines[i]);
    if (!prev || !next || indentLen(prev.indent) !== indentLen(next.indent)) sameBlock = false;
    parsed[i - run.runStart] = next;
  }
  const block = sameBlock
    ? run.block
    : findBlocksInRange(lines, run.runStart, run.runEnd, run.runStart, parsed).find((b) => focusIdx >= b.start && focusIdx <= b.end);
  if (!block) return null;
  const updated: TouchedRun = { block, runStart: run.runStart, runEnd: run.runEnd, parsed };
  return { run: updated, groups: getGroupsInBlock(lines, block, run.runStart, parsed) };
}

/** Recompute blocks inside an already-parsed run after `changedIdx` changed (rule 15). */
export function refreshRunsForLine(
  lines: string[],
  run: TouchedRun,
  changedIdx: number,
  idx: number,
): { run: TouchedRun; groups: NumberedGroup[] } | null {
  return refreshRunsForRange(lines, run, changedIdx, changedIdx, idx);
}

/** Fast single-run indent target lookup using pre-parsed items (rule 2, rule 15). */
export function tabIndentTargetInRun(run: TouchedRun, idx: number): string | null {
  const item = run.parsed[idx - run.runStart];
  if (!item) return null;
  const myIndent = indentLen(item.indent);
  let P: ParsedItem | null = null;
  for (let i = idx - 1; i >= run.block.start; i--) {
    const prev = run.parsed[i - run.runStart];
    if (!prev) continue;
    const prevIndent = indentLen(prev.indent);
    if (prevIndent < myIndent) break;
    if (prevIndent === myIndent) {
      if (item.kind === "bullet" || (prev.kind === "numbered" && prev.delimiter === item.delimiter)) {
        P = prev;
      }
      break;
    }
  }
  if (P && P.kind === "numbered") {
    return " ".repeat(textColumn(P));
  }
  return null;
}

export function findParentInRun(run: TouchedRun, idx: number): { index: number; item: ParsedItem } | null {
  const cur = run.parsed[idx - run.runStart];
  const myIndent = indentLen(cur?.indent ?? "");
  for (let i = idx - 1; i >= run.block.start; i--) {
    const item = run.parsed[i - run.runStart];
    if (!item) continue;
    const ind = indentLen(item.indent);
    if (ind < myIndent) return { index: i, item };
    if (
      ind === myIndent &&
      cur?.kind === "numbered" &&
      item.kind === "numbered" &&
      item.delimiter === cur.delimiter &&
      item.numbers.length < cur.numbers.length
    ) {
      return { index: i, item };
    }
  }
  return null;
}

/** Each group in the blocks containing `touched`: its first item's line, indent length, delimiter, parent line
 *  (null at top level) and its first item's current number. Used to carry starts across an edit. */
export function listGroups(
  lines: string[],
  touched: number[],
): { first: number; indent: number; delimiter: ListDelimiter; parent: number | null; start: number }[] {
  const out: { first: number; indent: number; delimiter: ListDelimiter; parent: number | null; start: number }[] = [];
  for (const { block, runStart, parsed } of getTouchedRuns(lines, touched)) {
    for (const g of getGroupsInBlock(lines, block, runStart, parsed)) {
      out.push({
        first: g.first,
        indent: g.indent,
        delimiter: g.delimiter,
        parent: g.parent,
        start: g.start,
      });
    }
  }
  return out;
}

export function listGroupSummaries(
  lines: string[],
  touched: number[],
): { first: number; indent: number; delimiter: ListDelimiter; parent: number | null; start: number; parts: number }[] {
  const out: {
    first: number;
    indent: number;
    delimiter: ListDelimiter;
    parent: number | null;
    start: number;
    parts: number;
  }[] = [];
  for (const { block, runStart, parsed } of getTouchedRuns(lines, touched)) {
    for (const g of getGroupsInBlock(lines, block, runStart, parsed)) {
      out.push({
        first: g.first,
        indent: g.indent,
        delimiter: g.delimiter,
        parent: g.parent,
        start: g.start,
        parts: g.items[0].item.numbers.length,
      });
    }
  }
  return out;
}

/** Pairs each new group with the old group of the same indent and delimiter whose mapped first line is closest
 *  at or before it, and returns the starts map for `renumberLists`. When one old group splits into several new ones,
 *  only the first keeps the old start and every split-off part starts again at 1 (rule 4). */
export function matchGroupStarts(
  oldGroups: { first: number; indent: number; delimiter: ListDelimiter; parent: number | null; start: number; parts?: number }[],
  newGroups: { first: number; indent: number; delimiter: ListDelimiter; parent: number | null; start: number; parts?: number }[],
  mappedFirstLine: (oldFirst: number) => number,
): Map<number, number> {
  const starts = new Map<number, number>();
  const claimed = new Set<(typeof oldGroups)[0]>();
  for (const ng of newGroups) {
    let bestOld: (typeof oldGroups)[0] | null = null;
    let bestDist = Infinity;
    for (const og of oldGroups) {
      if (
        og.indent === ng.indent &&
        og.delimiter === ng.delimiter &&
        (og.parts === undefined || ng.parts === undefined || og.parts === ng.parts)
      ) {
        const mappedLine = mappedFirstLine(og.first);
        if (mappedLine <= ng.first) {
          const dist = ng.first - mappedLine;
          if (dist < bestDist) {
            bestDist = dist;
            bestOld = og;
          }
        }
      }
    }
    if (bestOld) {
      if (claimed.has(bestOld)) {
        starts.set(ng.first, 1);
      } else {
        claimed.add(bestOld);
        starts.set(ng.first, bestOld.start);
      }
    }
  }
  return starts;
}

function renumberRuns(
  lines: string[],
  runs: { block: ListBlock; groups: NumberedGroup[] }[],
  starts?: Map<number, number>,
  skipWidthShift?: Set<number>,
): LineEdit[] {
  const edits: LineEdit[] = [];
  const newNumbers = new Map<number, number[]>();

  for (const { block: b, groups } of runs) {
    const rewritten = new Map<number, string>();
    const markerDeltaByLine = new Map<number, number>();

    for (const g of groups) {
      const start = starts?.get(g.first) ?? g.start;
      const isDotted = g.items[0].item.numbers.length > 1;

      let prefix: number[] = [];
      if (isDotted && g.parent !== null) {
        prefix = newNumbers.get(g.parent) ?? parseNumberedItem(lines[g.parent])?.numbers ?? [];
      }
      // A dotted group with no numbered parent (`1.1.` at the top, or under a bullet) keeps its own prefix.
      if (isDotted && prefix.length === 0) prefix = g.items[0].item.numbers.slice(0, -1);

      for (let j = 0; j < g.items.length; j++) {
        const lineIdx = g.items[j].line;
        const seq = start + j;
        const hasPrefix = isDotted && prefix.length > 0;
        const itemNumbers = hasPrefix ? [...prefix, seq] : [seq];
        newNumbers.set(lineIdx, itemNumbers);

        const newMarker = hasPrefix ? itemNumbers.join(".") + g.delimiter : `${seq}${g.delimiter}`;
        const oldItem = g.items[j].item;
        const newLine = oldItem.indent + oldItem.lead + newMarker + lines[lineIdx].slice(oldItem.markerEnd);
        if (newLine !== lines[lineIdx]) {
          rewritten.set(lineIdx, newLine);
        }
        if (!skipWidthShift?.has(lineIdx)) {
          const delta = newMarker.length - oldItem.marker.length;
          if (delta !== 0) {
            markerDeltaByLine.set(lineIdx, delta);
          }
        }
      }
    }

    // Rule 10: if any marker changed width (`9.` <-> `10.`, `9.9.` <-> `9.10.`), shift its subtree by the same columns.
    if (markerDeltaByLine.size > 0) {
      const stack: { origIndent: number; newIndent: number; shift: number }[] = [];
      for (let i = b.start; i <= b.end; i++) {
        const baseLine = rewritten.get(i) ?? lines[i];
        const origIndent = leadingWidth(baseLine);
        while (stack.length > 0 && stack[stack.length - 1].origIndent >= origIndent) stack.pop();
        const parent = stack[stack.length - 1];
        const parentShift = parent ? parent.shift : 0;
        let finalLine = baseLine;
        let newIndent = origIndent;
        if (parentShift !== 0) {
          const minInd = parent ? parent.newIndent + 1 : 0;
          finalLine = shiftLineIndent(baseLine, parentShift, minInd);
          newIndent = Math.max(minInd, origIndent + parentShift);
        }
        if (finalLine !== lines[i]) {
          rewritten.set(i, finalLine);
        } else {
          rewritten.delete(i);
        }
        const markerDelta = markerDeltaByLine.get(i) ?? 0;
        if (parentShift !== 0 || markerDelta !== 0) {
          stack.push({ origIndent, newIndent, shift: parentShift + markerDelta });
        }
      }
    }

    for (const [lineIdx, text] of rewritten) {
      edits.push({ line: lineIdx, text });
    }
  }

  return edits.sort((a, b) => a.line - b.line);
}

/** Rule 5 on plain lines: renumber the groups of the list blocks containing the `touched` line indices. `starts`
 *  maps a group's first-item line index (in `lines`) to the start it must have; a group not in it starts at its
 *  first item's current number. */
export function renumberLists(
  lines: string[],
  touched: number[],
  starts?: Map<number, number>,
  skipWidthShift?: Set<number>,
): LineEdit[] {
  const runs = getTouchedRuns(lines, touched).map(({ block, runStart, parsed }) => ({
    block,
    groups: getGroupsInBlock(lines, block, runStart, parsed),
  }));
  return renumberRuns(lines, runs, starts, skipWidthShift);
}

/** Renumber `working` carrying group starts from `before` in one pass per side (rule 15). */
export function renumberEdited(
  before: string[],
  working: string[],
  touched: number[],
  extraStarts?: Map<number, number>,
  skipWidthShift?: Set<number>,
): LineEdit[] {
  const oldGroups: NumberedGroup[] = [];
  for (const { block, runStart, parsed } of getTouchedRuns(before, touched)) {
    oldGroups.push(...getGroupsInBlock(before, block, runStart, parsed));
  }
  const workingTouched = oldGroups.length > 0 ? [...touched, ...oldGroups.map((g) => g.first)] : touched;
  const newRuns = getTouchedRuns(working, workingTouched).map(({ block, runStart, parsed }) => ({
    block,
    groups: getGroupsInBlock(working, block, runStart, parsed),
  }));
  return renumberFromGroups(working, oldGroups, newRuns, extraStarts, skipWidthShift);
}

/** Renumber pre-analyzed `working` runs carrying group starts from `before` without re-parsing (rule 15). */
export function renumberPrepared(
  before: string[],
  beforeRun: TouchedRun,
  working: string[],
  workingRun: TouchedRun,
  workingGroups: NumberedGroup[],
  extraStarts?: Map<number, number>,
  skipWidthShift?: Set<number>,
  oldGroupsOverride?: NumberedGroup[],
): LineEdit[] {
  const oldGroups = oldGroupsOverride ?? getGroupsInBlock(before, beforeRun.block, beforeRun.runStart, beforeRun.parsed);
  return renumberFromGroups(working, oldGroups, [{ block: workingRun.block, groups: workingGroups }], extraStarts, skipWidthShift);
}

function renumberFromGroups(
  working: string[],
  oldGroups: NumberedGroup[],
  newRuns: { block: ListBlock; groups: NumberedGroup[] }[],
  extraStarts?: Map<number, number>,
  skipWidthShift?: Set<number>,
): LineEdit[] {
  const withParts = (groups: NumberedGroup[]) =>
    groups.map((g) => ({
      first: g.first,
      indent: g.indent,
      delimiter: g.delimiter,
      parent: g.parent,
      start: g.start,
      parts: g.items[0].item.numbers.length,
    }));
  const newGroups: NumberedGroup[] = [];
  for (const r of newRuns) newGroups.push(...r.groups);
  const starts = matchGroupStarts(withParts(oldGroups), withParts(newGroups), (first) => first);
  for (const [k, v] of extraStarts ?? []) starts.set(k, v);
  return renumberRuns(working, newRuns, starts, skipWidthShift);
}

/** Tab stops for a line that is not a list item but sits under one (a continuation, a line whose number was removed,
 * or text right below the list): the indent and text column of the nearest item above and of each of its parents,
 * ascending. Empty when the line is not under a list (a blank line or unindented text comes first). */
export function continuationStops(lines: string[], idx: number): number[] {
  if (idx <= 0 || idx >= lines.length || parseListItem(lines[idx]) !== null) return [];
  const stops = new Set<number>();
  let limit = Infinity;
  for (let i = idx - 1; i >= 0 && limit > 0; i--) {
    if (lines[i].trim() === "") break;
    const item = parseListItem(lines[i]);
    if (!item) {
      if (nonListLineColumn(lines[i]) === 0) break;
      continue;
    }
    const ind = indentLen(item.indent);
    if (ind >= limit) continue;
    stops.add(ind);
    stops.add(textColumn(item));
    limit = ind;
  }
  return [...stops].sort((a, b) => a - b);
}

/** The list item that non-empty continuation line `lines[idx]` belongs to, or null when `lines[idx]` is
 * blank, is a title underline, has a marker of its own, or is not indented to at least the nearest item's
 * text column (allowing only continuation lines or that item's sub-items in between). */
export function continuationOwner(lines: string[], idx: number): { index: number; item: ParsedItem } | null {
  if (idx <= 0 || idx >= lines.length) return null;
  const line = lines[idx];
  if (line.trim() === "" || isTitleUnderline(line) || leadingMarkerCharEnd(line) !== null) return null;
  const myIndent = indentLen(line.match(/^\s*/)![0]);
  if (myIndent === 0) return null;
  let minIndent = myIndent;
  for (let i = idx - 1; i >= 0; i--) {
    const prev = lines[i];
    if (prev.trim() === "" || isTitleUnderline(prev)) return null;
    const item = parseListItem(prev);
    if (!item) {
      if (leadingMarkerCharEnd(prev) !== null) return null;
      if (indentLen(prev.match(/^\s*/)![0]) < minIndent) return null;
      continue;
    }
    const itemIndent = indentLen(item.indent);
    if (itemIndent < minIndent) {
      return myIndent >= textColumn(item) ? { index: i, item } : null;
    }
  }
  return null;
}

/** Rule 4, first Backspace: the line's new text, or null when it does not apply. `col` = caret column. */
export function backspaceMarker(lines: string[], idx: number, col: number): string | null {
  if (idx < 0 || idx >= lines.length) return null;
  const line = lines[idx];
  const num = parseNumberedItem(line);
  if (!num) return null;

  const afterMarkerSpaces = line.slice(num.markerEnd).match(/^\s*/)![0];
  const textStartCol = num.markerEnd + afterMarkerSpaces.length;
  if (col !== textStartCol) return null;

  const block = getBlockForLine(lines, idx);
  if (!block) return null;

  const myIndent = indentLen(num.indent);
  let P: ParsedItem | null = null;
  for (let i = idx - 1; i >= block.start; i--) {
    const prev = parseListItem(lines[i]);
    if (prev && indentLen(prev.indent) <= myIndent) {
      P = prev;
      break;
    }
  }

  let targetPrefix: string;
  if (P) {
    // Keep P's own indent verbatim (so a leading tab stays a tab, rule 11), plus spaces past its marker.
    // If this line has a lead (# ), keep it at P's indent and pad only what remains to reach P's text column.
    const extraSpaces = Math.max(0, P.lead.length + P.marker.length + 1 - num.lead.length);
    targetPrefix = P.indent + num.lead + " ".repeat(extraSpaces);
  } else {
    targetPrefix = num.indent + num.lead;
  }

  return targetPrefix + line.slice(textStartCol);
}

/** Rule 4, second Backspace: the line's new text, or null. */
export function backspaceContinuation(lines: string[], idx: number, col: number): string | null {
  if (idx < 0 || idx >= lines.length) return null;
  const line = lines[idx];
  if (parseListItem(line) !== null) return null;

  const leadMatch = LEAD_PREFIX_RE.exec(line);
  let indent: string;
  let lead: string;
  let spacesAfterLead: string;
  if (leadMatch) {
    indent = leadMatch[1];
    lead = leadMatch[2];
    spacesAfterLead = line.slice(leadMatch[0].length).match(/^[ ]*/)![0];
    if (spacesAfterLead.length === 0) return null;
  } else {
    indent = line.match(/^[ \t]*/)![0];
    lead = "";
    spacesAfterLead = "";
    if (indent.length === 0) return null;
  }
  const textStartCol = indent.length + lead.length + spacesAfterLead.length;
  if (col !== textStartCol) return null;

  const block = getBlockForLine(lines, idx);
  if (!block) return null;

  const textCol = indentLen(indent) + lead.length + spacesAfterLead.length;
  let minIndent = textCol;
  let P: NumberedItem | null = null;
  for (let i = idx - 1; i >= block.start; i--) {
    const item = parseListItem(lines[i]);
    if (!item) continue;
    const ind = indentLen(item.indent);
    // Skip deeper sub-items or bullets between the continuation line and the item it continues (rule 6).
    if (ind < minIndent) {
      if (item.kind === "numbered" && textColumn(item) === textCol) {
        P = item;
        break;
      }
      minIndent = ind;
    }
  }
  if (!P) return null;

  // Back to the indent of the item it continued, keeping any lead and its one space.
  return P.indent + lead + line.slice(textStartCol);
}

/** Rule 7: the replacement text for an empty sub-item's line on Enter, or null when unchanged behaviour applies. */
export function emptySubItemEnter(lines: string[], idx: number): string | null {
  if (idx < 0 || idx >= lines.length) return null;
  const line = lines[idx];
  const num = parseNumberedItem(line);
  const bullet = parseBulletItem(line);

  let isEmpty = false;
  if (num && num.text === "") isEmpty = true;
  else if (bullet && bullet.text === "") isEmpty = true;

  if (!isEmpty) return null;

  const block = getBlockForLine(lines, idx);
  if (!block) return null;

  const parent = findParentInBlock(lines, block, idx);
  if (!parent || parent.item.kind !== "numbered") return null;

  const parentItem = parent.item;
  const parentIndentLen = indentLen(parentItem.indent);

  const grandparent = findParentInBlock(lines, block, parent.index);
  const grandparentIdx = grandparent ? grandparent.index : null;

  let prevSibling: NumberedItem = parentItem;
  for (let i = idx - 1; i > parent.index; i--) {
    const prevNum = parseNumberedItem(lines[i]);
    if (
      prevNum &&
      indentLen(prevNum.indent) === parentIndentLen &&
      prevNum.delimiter === parentItem.delimiter &&
      prevNum.numbers.length === parentItem.numbers.length
    ) {
      const prevParent = findParentInBlock(lines, block, i);
      const prevParentIdx = prevParent ? prevParent.index : null;
      if (prevParentIdx === grandparentIdx) {
        prevSibling = prevNum;
        break;
      }
    }
  }

  const lead = num ? num.lead : bullet!.lead;
  const nextMarker = nextNumberedMarker(prevSibling);
  return `${parentItem.indent}${lead}${nextMarker} `;
}

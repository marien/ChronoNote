/** Line-level diff for the sync-conflict screen: which lines of each side
 * are not part of what the two versions share, so only those get
 * highlighted. (The Rust merge in `onedrive/merge.rs` works on the same idea
 * but needs a common ancestor; this just compares the two visible texts.) */

export interface DiffRow {
  text: string;
  /** True when this line has no counterpart in the other version. */
  changed: boolean;
}

/** Splits into lines (normalizing CRLF), ignoring the empty piece a trailing newline leaves. */
function toLines(s: string): string[] {
  if (s === "") return [];
  const lines = s.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Which of `lines` the other text lacks, wherever they stand; a line that is there twice needs two of them. */
function unmatched(lines: string[], other: string[]): DiffRow[] {
  const left = new Map<string, number>();
  for (const l of other) left.set(l, (left.get(l) ?? 0) + 1);
  return lines.map((text) => {
    const count = left.get(text) ?? 0;
    left.set(text, count - 1);
    return { text, changed: count <= 0 };
  });
}

/** Above this many table cells fall back to a cheap comparison (`unmatched`) rather
 * than allocating a huge LCS table for a very long note. */
const MAX_CELLS = 4_000_000;

export function diffLines(a: string, b: string): { left: DiffRow[]; right: DiffRow[] } {
  const x = toLines(a);
  const y = toLines(b);
  const n = x.length;
  const m = y.length;

  if (n * m > MAX_CELLS) {
    // Mostly the same text: compare only the part between the shared start and end.
    let start = 0;
    while (start < n && start < m && x[start] === y[start]) start++;
    let end = 0;
    while (end < n - start && end < m - start && x[n - 1 - end] === y[m - 1 - end]) end++;
    const same = (lines: string[]) => lines.map((text) => ({ text, changed: false }));
    const [midX, midY] = [x.slice(start, n - end), y.slice(start, m - end)];
    const mid =
      midX.length * midY.length > MAX_CELLS
        ? { left: unmatched(midX, midY), right: unmatched(midY, midX) }
        : diffLines(midX.map((l) => `${l}\n`).join(""), midY.map((l) => `${l}\n`).join(""));
    return {
      left: [...same(x.slice(0, start)), ...mid.left, ...same(x.slice(n - end))],
      right: [...same(y.slice(0, start)), ...mid.right, ...same(y.slice(m - end))],
    };
  }

  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }

  const left: DiffRow[] = [];
  const right: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) {
      left.push({ text: x[i], changed: false });
      right.push({ text: y[j], changed: false });
      i++;
      j++;
    } else if (j < m && (i === n || t[i * w + j + 1] >= t[(i + 1) * w + j])) {
      right.push({ text: y[j], changed: true });
      j++;
    } else {
      left.push({ text: x[i], changed: true });
      i++;
    }
  }
  return { left, right };
}

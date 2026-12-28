export type MergeResult = 
  | { type: 'clean'; content: string }
  | { type: 'conflict' };

export interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

function splitLines(s: string): string[] {
  let text = s;
  if (text.length > 0 && !text.endsWith('\n')) {
    text += '\n';
  }
  if (text === "") {
      return [];
  }
  // split inclusive of newline
  const lines = text.split(/(?<=\n)/);
  // remove the last empty string if it split exactly on newline at the end
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

const MAX_LCS_CELLS = 4_000_000;

function hunks(base: string[], newVal: string[]): Hunk[] | null {
  const n = base.length;
  const m = newVal.length;
  if (n * m > MAX_LCS_CELLS) {
    return null;
  }
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = (base[i] === newVal[j]) 
        ? t[(i + 1) * w + j + 1] + 1 
        : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  const out: Hunk[] = [];
  let cur: Hunk | null = null;
  while (i < n || j < m) {
    if (i < n && j < m && base[i] === newVal[j]) {
      if (cur !== null) {
        out.push(cur);
        cur = null;
      }
      i++;
      j++;
    } else if (j < m && (i === n || t[i * w + j + 1] >= t[(i + 1) * w + j])) {
      if (cur === null) {
        cur = { start: i, end: i, lines: [] };
      }
      cur.lines.push(newVal[j]);
      j++;
    } else {
      if (cur === null) {
        cur = { start: i, end: i, lines: [] };
      }
      cur.end = i + 1;
      i++;
    }
  }
  if (cur !== null) {
    out.push(cur);
  }
  return out;
}

function emit(out: string[], base: string[], pos: { val: number }, h: Hunk): boolean {
  if (h.start < pos.val) {
    return false;
  }
  for (let idx = pos.val; idx < h.start; idx++) {
    out.push(base[idx]);
  }
  for (const line of h.lines) {
    out.push(line);
  }
  pos.val = h.end;
  return true;
}

function commonPrefix(a: string[], b: string[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** Two notes with the same name, written on two devices before either knew of the other. Joined only when the text
 * after a shared beginning has no line in common: otherwise one may be an edited copy of the other, and joining them
 * would double lines. */
export function joinNewNotes(local: string, remote: string): MergeResult {
  const l = splitLines(local);
  const r = splitLines(remote);
  const same = commonPrefix(l, r);
  const rest = new Set(r.slice(same).filter((x) => x.trim() !== ""));
  if (l.slice(same).some((x) => rest.has(x))) return { type: 'conflict' };
  return merge3("", local, remote);
}

/** Which of the lines `h` adds are in the other side's changes at that same place. `null`: can't be known. */
function arrivedLines(h: Hunk, other: Hunk[], base: string[]): string[] | null {
  const same = other.find((o) => o.start === h.start && o.end === h.end);
  if (same) {
    const there = [...same.lines];
    return h.lines.filter((l) => {
      const i = there.indexOf(l);
      if (i !== -1) there.splice(i, 1);
      return i !== -1;
    });
  }
  if (h.start !== h.end) return [];
  // A blank line added above it can make it look like it is on the other side of a blank line (§565).
  let [from, to] = [h.start, h.start];
  while (from > 0 && base[from - 1].trim() === "") from--;
  while (to < base.length && base[to].trim() === "") to++;
  // Added right before or after a line the other side changed later: then it is the first or last of what is there.
  const next = other.find((o) => o.start === h.start || o.end === h.start);
  const near = new Set(other.filter((o) => o !== next && o.start <= to && o.end >= from).flatMap((o) => o.lines));
  const isNear = (l: string) => l.trim() !== "" && near.has(l);
  if (!next) return h.lines.some(isNear) ? null : [];
  const before = next.start === h.start;
  const n = before ? commonPrefix(h.lines, next.lines) : commonPrefix([...h.lines].reverse(), [...next.lines].reverse());
  const cut = before ? n : h.lines.length - n;
  const [arrived, rest] = before ? [h.lines.slice(0, cut), h.lines.slice(cut)] : [h.lines.slice(cut), h.lines.slice(0, cut)];
  // Further inside a part that was rewritten: ours, or the same words typed there? One guess doubles, the other loses.
  const inside = new Set(before ? next.lines.slice(n) : next.lines.slice(0, next.lines.length - n));
  // A blank line that stayed doesn't make it two parts (§563): it can be any blank line of the new text.
  const step = before ? 1 : -1;
  for (let i = other.indexOf(next); other[i + step]; i += step) {
    const [a, b] = before ? [other[i], other[i + 1]] : [other[i - 1], other[i]];
    if (base.slice(a.end, b.start).some((l) => l.trim() !== "")) break;
    for (const l of other[i + step].lines) inside.add(l);
  }
  return rest.some((l) => (l.trim() !== "" && inside.has(l)) || isNear(l)) ? null : arrived;
}

/** The common ancestor for a merge when the answer to an upload was lost (§554): `base` is the text from before that
 * upload, and `remote` may or may not have been written on top of it. Lines a sent text added count as shared when
 * `remote` changed exactly the same place too. Without that they look like the same addition made twice, and are doubled.
 * The place matters: the same short line under another topic, or somewhere in a part that was rewritten as a whole, is
 * somebody else's, and would take this one with it. `null`: it can't be known, so the user has to look. */
export function withSentLines(base: string, sent: string[], remote: string): string | null {
  const lines = splitLines(base);
  const theirs = splitLines(remote);
  for (const text of sent) {
    const ours = hunks(lines, splitLines(text));
    const other = hunks(lines, theirs);
    const unsent = [...lines]; // what the places in both lists of changes refer to
    if (!ours || !other) return base;
    for (const h of ours.reverse()) {
      const arrived = arrivedLines(h, other, unsent);
      if (!arrived) return null;
      lines.splice(h.end, 0, ...arrived);
    }
  }
  return lines.join("");
}

/** `merge3` for a note that may have been sent before, without an answer (§554). */
export function mergeSent(base: string, sent: string[], local: string, remote: string): MergeResult {
  const shared = withSentLines(base, sent, remote);
  if (shared === null) return { type: 'conflict' };
  // Emptied, and filled again on both sides: often with the same older text, which would then be there twice (§568).
  return shared.trim() === "" ? joinNewNotes(local, remote) : merge3(shared, local, remote);
}

export function merge3(base: string, local: string, remote: string): MergeResult {
  const b = splitLines(base);
  const hl = hunks(b, splitLines(local));
  const hr = hunks(b, splitLines(remote));
  
  if (!hl || !hr) {
    return { type: 'conflict' };
  }

  const out: string[] = [];
  const pos = { val: 0 };
  let li = 0;
  let ri = 0;

  while (true) {
    let stepOk = true;
    const x = hl[li];
    const y = hr[ri];

    if (!x && !y) {
      break;
    } else if (x && !y) {
      li++;
      stepOk = emit(out, b, pos, x);
    } else if (!x && y) {
      ri++;
      stepOk = emit(out, b, pos, y);
    } else {
      // Both exist
      if (
        x.start === y.start &&
        x.end === y.end &&
        x.lines.length === y.lines.length &&
        x.lines.every((val, index) => val === y.lines[index])
      ) {
        // Both sides made the identical change.
        li++;
        ri++;
        stepOk = emit(out, b, pos, x);
      } else if (x.start === x.end && y.start === y.end && x.start === y.start) {
        // Both added lines at the same spot: keep both (remote first). Lines both additions start with are the same
        // text that travelled twice (an upload whose answer got lost), so they stay once (§550).
        li++;
        ri++;
        const same = commonPrefix(x.lines, y.lines);
        stepOk = emit(out, b, pos, y);
        if (stepOk) {
          stepOk = emit(out, b, pos, { ...x, lines: x.lines.slice(same) });
        }
      } else {
        const overlap = x.start < y.end && y.start < x.end;
        const insertInside = 
          (x.start === x.end && y.start < x.start && x.start < y.end) ||
          (y.start === y.end && x.start < y.start && y.start < x.end);
          
        if (overlap || insertInside) {
          return { type: 'conflict' };
        }
        
        if (x.start < y.start || (x.start === y.start && x.end <= y.end)) {
          li++;
          stepOk = emit(out, b, pos, x);
        } else {
          ri++;
          stepOk = emit(out, b, pos, y);
        }
      }
    }

    if (!stepOk) {
      return { type: 'conflict' };
    }
  }

  for (let idx = pos.val; idx < b.length; idx++) {
    out.push(b[idx]);
  }

  return { type: 'clean', content: out.join('') };
}

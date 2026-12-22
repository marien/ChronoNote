import { describe, expect, it } from "vitest";
import { diffLines } from "./lineDiff";

const changed = (rows: { text: string; changed: boolean }[]) => rows.filter((r) => r.changed).map((r) => r.text);

describe("diffLines", () => {
  it("marks nothing when both sides are identical", () => {
    const d = diffLines("a\nb\n", "a\nb\n");
    expect(changed(d.left)).toEqual([]);
    expect(changed(d.right)).toEqual([]);
  });

  it("marks only the line that was edited on each side", () => {
    const d = diffLines("one\nphone\nthree\n", "one\npc\nthree\n");
    expect(changed(d.left)).toEqual(["phone"]);
    expect(changed(d.right)).toEqual(["pc"]);
  });

  it("marks an added line only on the side that has it", () => {
    const d = diffLines("a\nb\n", "a\nb\nc\n");
    expect(changed(d.left)).toEqual([]);
    expect(changed(d.right)).toEqual(["c"]);
  });

  it("keeps every line of each side, in order, changed or not", () => {
    const d = diffLines("x\ny\n", "y\nz\n");
    expect(d.left.map((r) => r.text)).toEqual(["x", "y"]);
    expect(d.right.map((r) => r.text)).toEqual(["y", "z"]);
  });

  it("ignores the trailing newline and handles empty texts", () => {
    expect(diffLines("a", "a\n").left).toEqual([{ text: "a", changed: false }]);
    const d = diffLines("", "a\n");
    expect(d.left).toEqual([]);
    expect(changed(d.right)).toEqual(["a"]);
  });

  it("falls back to a set comparison for very long notes without blowing up", () => {
    const long = Array.from({ length: 2500 }, (_, i) => `line ${i}`).join("\n");
    const d = diffLines(long, long.replace("line 7\n", "changed 7\n"));
    expect(changed(d.left)).toEqual(["line 7"]);
    expect(changed(d.right)).toEqual(["changed 7"]);
  });

  it("ignores CRLF vs LF differences and highlights only changed lines in a note", () => {
    const oldVer = "Top priorities\r\n==============\r\n# ask @Dana old\r\nPlain note\r\n";
    const curVer = "Top priorities\n==============\n# ask @Dana new\n=> follow up\nPlain note\n";
    const d = diffLines(oldVer, curVer);
    expect(d.left).toEqual([
      { text: "Top priorities", changed: false },
      { text: "==============", changed: false },
      { text: "# ask @Dana old", changed: true },
      { text: "Plain note", changed: false },
    ]);
    expect(d.right).toEqual([
      { text: "Top priorities", changed: false },
      { text: "==============", changed: false },
      { text: "# ask @Dana new", changed: true },
      { text: "=> follow up", changed: true },
      { text: "Plain note", changed: false },
    ]);
  });

  it("very long notes: a small change is still exact, and a line that is there twice needs two", () => {
    const long = Array.from({ length: 2500 }, (_, i) => `line ${i}`);
    const changed = [...long.slice(0, 1200), "new", ...long.slice(1200)];
    const near = diffLines(changed.join("\n"), long.join("\n"));
    expect(near.left.filter((r) => r.changed).map((r) => r.text)).toEqual(["new"]);
    expect(near.right).toHaveLength(2500);

    const other = ["x", ...Array.from({ length: 2500 }, (_, i) => `other ${i}`), "twice", "y"];
    const copy = ["p", "twice", ...long, "twice", "q"];
    const far = diffLines(copy.join("\n"), other.join("\n"));
    expect(far.left.filter((r) => r.text === "twice").map((r) => r.changed)).toEqual([false, true]);
  });
});

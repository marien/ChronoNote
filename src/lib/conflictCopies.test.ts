import { describe, expect, it } from "vitest";
import { putLinesOver } from "./conflictCopies";
import { firstLineOf, freeConflictCopyName, noteOfConflictCopy, noteOfSyncedCopy } from "./conflictCopyName";
import { diffLines } from "./lineDiff";

describe("putting lines of a conflict copy over into the note (§552)", () => {
  it("places the run after the line both have in front of it", () => {
    expect(putLinesOver("a\nx\ny\nb\n", "a\nb\n", 1)).toBe("a\nx\ny\nb\n");
    expect(putLinesOver("a\nx\ny\nb\n", "a\nb\n", 2)).toBe("a\nx\ny\nb\n"); // any line of the run
  });

  it("puts lines before the first shared one at the top, and after the last at the end", () => {
    expect(putLinesOver("x\na\n", "a\nb\n", 0)).toBe("x\na\nb\n");
    expect(putLinesOver("a\nb\nx\n", "a\nb\n", 2)).toBe("a\nb\nx\n");
  });

  it("keeps the note's own changed lines and its missing final newline", () => {
    expect(putLinesOver("a\nphone\nb", "a\npc\nb", 1)).toBe("a\nphone\npc\nb");
    expect(putLinesOver("x", "", 0)).toBe("x");
  });

  it("does nothing for a line both have, or one that is not there", () => {
    expect(putLinesOver("a\nb\n", "a\nb\n", 1)).toBe("a\nb\n");
    expect(putLinesOver("a\n", "a\n", 9)).toBe("a\n");
  });

  it("random notes: nothing of the note is lost, and putting everything over leaves nothing missing", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const text = () => Array.from({ length: rnd(9) }, () => "abcde "[rnd(6)]).join("\n") + (rnd(2) ? "\n" : "");
    for (let round = 0; round < 3000; round++) {
      const copy = text();
      const note = text();
      let now = note;
      for (let guard = 0; guard < 20; guard++) {
        const missing = diffLines(copy, now).left.findIndex((r) => r.changed);
        if (missing < 0) break;
        now = putLinesOver(copy, now, missing);
        expect(diffLines(note, now).left.some((r) => r.changed), `${copy}|${note}|${now}`).toBe(false);
      }
      expect(diffLines(copy, now).left.some((r) => r.changed), `${copy}|${note}|${now}`).toBe(false);
    }
  });
});

describe("names of conflict copies", () => {
  it("two copies in one second get two names, also around midnight", () => {
    const given = new Set<string>();
    const at = new Date(2026, 11, 22, 23, 59, 59);
    const next = () => {
      const name = freeConflictCopyName("2026-12-22.txt", (n) => given.has(n), at);
      given.add(name);
      return name;
    };
    expect([next(), next()]).toEqual(["2026-12-22-235959.txt", "2026-12-22-000000.txt"]);
  });

  it("gives the note, and refuses anything that is not a copy's name", () => {
    expect(noteOfConflictCopy("2026-09-07-143022.txt")).toBe("2026-09-07.txt");
    for (const bad of ["notes.txt", "../2026-09-07.txt", "2026-09-07-1.md", "2026-09-07/x.txt"]) {
      expect(noteOfConflictCopy(bad), bad).toBeNull();
    }
    expect(firstLineOf("\n  \n  # Call \nmore")).toBe("# Call");
  });
});

describe("second files of the OneDrive program (§554)", () => {
  it("carry a computer's name in capitals after the date", () => {
    expect(noteOfSyncedCopy("2026-12-03-LAPTOP-4F2K.txt")).toBe("2026-12-03.txt");
    for (const name of ["2026-12-03.txt", "2026-12-03-notes.txt", "2026-12-03-101010.txt", "LAPTOP.txt"]) {
      expect(noteOfSyncedCopy(name), name).toBeNull();
    }
  });
});

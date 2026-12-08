// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  getLineActionParts,
  isTitleUnderline,
  tokenizeLine,
  tokenizeNoteLine,
  type Token,
} from "./tokenize";
import { actionLineEnter, countActions, dueItems } from "../tokens";
import { noteToHtml, noteToMarkdown } from "../exportFormats";
import { createTestEditor, type TestEditor } from "../testing/testEditor";

const editors: TestEditor[] = [];

function openEditor(doc: string): TestEditor {
  const ed = createTestEditor({ doc });
  editors.push(ed);
  return ed;
}

afterEach(() => {
  while (editors.length > 0) editors.pop()!.destroy();
});

function stripMarkers(s: string): string {
  return s.replace(/[|\[\]]/g, "");
}

interface KeyCase {
  label: string;
  input: string;
  key: "Enter" | "Shift-Enter" | "Backspace";
  expected: string;
}

function runKeyTable(cases: KeyCase[]): void {
  for (const c of cases) {
    it(`${c.label}: ${JSON.stringify(c.input)} + ${c.key}`, () => {
      const ed = openEditor(c.input);
      ed.press(c.key);
      expect(ed.caret()).toBe(c.expected);

      if (stripMarkers(c.expected) !== stripMarkers(c.input)) {
        expect(ed.undo()).toBe(true);
        expect(ed.caret()).toBe(c.input);
        expect(ed.redo()).toBe(true);
        expect(ed.text()).toBe(stripMarkers(c.expected));
      }
    });
  }
}

function stripArrowSymbol(tokens: readonly Token[]): Array<Omit<Token, "symbol"> & { symbol?: string }> {
  return tokens.map((t) => {
    if (t.kind !== "arrow") return t;
    const copy: Token = { ...t };
    delete copy.symbol;
    return copy;
  });
}

describe("narrow arrow (->) — tokenization & semantics", () => {
  describe("Rule 1 & Rule 2: -> recognised everywhere => is, with symbol '->' vs '=>'", () => {
    const pairs: Array<[string, string, string]> = [
      ["plain mid-line", "a -> b", "a => b"],
      ["plain line-start", "-> he agreed", "=> he agreed"],
      ["indented line-start", "  -> indented", "  => indented"],
      ["delegation -> @dana", "-> @dana call", "=> @dana call"],
      ["consequence open -> #", "-> # call", "=> # call"],
      ["consequence done -> v", "-> v done", "=> v done"],
      ["consequence deferred -> >", "-> > deferred", "=> > deferred"],
      ["consequence wont-do -> x", "-> x wont", "=> x wont"],
      ["consequence topic -> o", "-> o topic", "=> o topic"],
      ["consequence topic -> .", "-> . discussed", "=> . discussed"],
      ["consequence topic -> ,", "-> , skipped", "=> , skipped"],
      ["paren assignees after ->", "note -> (@a, @b) review", "note => (@a, @b) review"],
      ["due date in consequence part", "note -> # task by:2026-12-10", "note => # task by:2026-12-10"],
      ["dueWord in delegated part", "note -> @dana call by:tomorrow", "note => @dana call by:tomorrow"],
      ["topic tag after -> #", "-> # (topic) ship it", "=> # (topic) ship it"],
      ["topic tag after -> o", "-> o (topic) discuss", "=> o (topic) discuss"],
      ["chained consequences", "# first -> # second -> @dana check", "# first => # second => @dana check"],
    ];

    for (const [label, narrowLine, wideLine] of pairs) {
      it(`Rule 1 parity (${label}): ${JSON.stringify(narrowLine)} matches ${JSON.stringify(wideLine)} apart from symbol`, () => {
        const narrowTokens = tokenizeLine(narrowLine);
        const wideTokens = tokenizeLine(wideLine);

        const narrowArrows = narrowTokens.filter((t) => t.kind === "arrow");
        expect(narrowArrows.length).toBeGreaterThan(0);
        for (const arr of narrowArrows) {
          expect(arr.symbol).toBe("->");
        }
        expect(stripArrowSymbol(narrowTokens)).toEqual(stripArrowSymbol(wideTokens));
      });
    }

    it("Rule 2: arrow token carries symbol '->' or '=>'", () => {
      expect(tokenizeLine("a -> b")).toEqual([
        { kind: "arrow", from: 2, to: 5, symbol: "->", replaced: true },
      ]);
      expect(tokenizeLine("a => b")).toEqual([
        { kind: "arrow", from: 2, to: 5, symbol: "=>", replaced: true },
      ]);
    });

    it("Rule 1: exact token kinds, offsets, and symbol on key forms", () => {
      expect(tokenizeLine("-> @dana call")).toEqual([
        { kind: "arrow", from: 0, to: 3, symbol: "->", replaced: true },
        { kind: "assignee", from: 3, to: 8, replaced: false },
      ]);
      expect(tokenizeLine("-> # (topic) ship by:2026-12-10")).toEqual([
        { kind: "arrow", from: 0, to: 3, symbol: "->", replaced: true },
        { kind: "consequence", from: 3, to: 5, symbol: "#", replaced: true },
        { kind: "topicTag", from: 5, to: 12, replaced: false },
        { kind: "due", from: 18, to: 31, replaced: false, date: "2026-12-10" },
      ]);
      expect(tokenizeLine("a -> o plan")).toEqual([
        { kind: "arrow", from: 2, to: 5, symbol: "->", replaced: true },
        { kind: "consequenceTopic", from: 5, to: 7, symbol: "o", replaced: true },
      ]);
    });

    it("Rule 1: getLineActionParts treats -> delegation and consequence parts identically to =>", () => {
      const checkParts = (narrow: string, wide: string) => {
        expect(getLineActionParts(narrow, tokenizeLine(narrow))).toEqual(
          getLineActionParts(wide, tokenizeLine(wide)),
        );
      };

      const delegatedParts = getLineActionParts("-> @dana call", tokenizeLine("-> @dana call"));
      expect(delegatedParts).toHaveLength(1);
      expect(delegatedParts).toMatchObject([
        { from: 0, to: 13, state: null, delegated: true, assignee: "dana" },
      ]);
      const consequenceParts = getLineActionParts("-> # call", tokenizeLine("-> # call"));
      expect(consequenceParts).toHaveLength(1);
      expect(consequenceParts).toMatchObject([
        { from: 0, to: 9, state: "#", delegated: false },
      ]);
      expect(getLineActionParts("a -> o topic", tokenizeLine("a -> o topic"))).toEqual([]);
      expect(getLineActionParts("a -> plain", tokenizeLine("a -> plain"))).toEqual([]);

      checkParts("-> @dana call", "=> @dana call");
      checkParts("-> # call", "=> # call");
      checkParts("# first -> v second", "# first => v second");
      checkParts("talked -> @dana call -> # ship by:2026-12-10", "talked => @dana call => # ship by:2026-12-10");
      checkParts("a -> o topic", "a => o topic");
    });

    it("Rule 1: countActions and dueItems treat -> parts like => parts", () => {
      const narrowNote = "a -> # one\nb -> v two\nc -> > three\nd -> x four\ne -> @dana call by:2026-12-10";
      const wideNote = "a => # one\nb => v two\nc => > three\nd => x four\ne => @dana call by:2026-12-10";
      expect(countActions(narrowNote)).toEqual({ open: 1, closed: 2, forwarded: 1 });
      expect(countActions(narrowNote)).toEqual(countActions(wideNote));
      expect(dueItems(narrowNote)).toEqual(dueItems(wideNote));
    });
  });

  describe("Rule 2: exportFormats", () => {
    it("writes \\u2192 for -> in text export (noteToMarkdown) and \\u2192 vs \\u2794 in HTML export", () => {
      expect(noteToMarkdown("a -> b")).toBe("a \u2192 b");
      expect(noteToMarkdown("Talk to @alex -> # new task -> @bob")).toBe(
        "Talk to @alex \u2192 \u2610 new task \u2192 @bob",
      );
      expect(noteToHtml("a -> b")).toContain("\u2192");
      expect(noteToHtml("a => b")).toContain("\u2794");
    });
  });

  describe("Rule 3: actionLineEnter", () => {
    it("continues -> with -> and exits empty -> markers", () => {
      expect(actionLineEnter("-> he agreed")).toEqual({ insert: "\n-> " });
      expect(actionLineEnter("  -> he agreed")).toEqual({ insert: "\n  -> " });
      expect(actionLineEnter("-> @dana call")).toEqual({ insert: "\n-> " });
      expect(actionLineEnter("-> # call")).toEqual({ insert: "\n-> # " });
      expect(actionLineEnter("-> v done")).toEqual({ insert: "\n-> # " });
      expect(actionLineEnter("-> > later")).toEqual({ insert: "\n-> # " });
      expect(actionLineEnter("-> x wont")).toEqual({ insert: "\n-> # " });
      expect(actionLineEnter("-> o topic")).toEqual({ insert: "\n-> o " });
      expect(actionLineEnter("-> . discussed")).toEqual({ insert: "\n-> o " });
      expect(actionLineEnter("-> ")).toEqual({ removeSymbol: true });
      expect(actionLineEnter("-> # ")).toEqual({ removeSymbol: true });
      expect(actionLineEnter("-> o ")).toEqual({ removeSymbol: true });
      expect(actionLineEnter("->| text", 2)).toEqual({ plain: true });
      expect(actionLineEnter("a -> b")).toBeNull();
    });
  });

  describe("Rule 4: \\-> escapes it", () => {
    it("emits an escape token for \\-> at line start, indented, and mid-line, matching \\=>", () => {
      for (const [narrow, wide] of [
        ["\\-> text", "\\=> text"],
        ["  \\-> text", "  \\=> text"],
        ["a \\-> b", "a \\=> b"],
        ["a \\-> # b", "a \\=> # b"],
      ]) {
        const narrowTokens = tokenizeLine(narrow);
        const wideTokens = tokenizeLine(wide);
        expect(narrowTokens[0]).toEqual({ kind: "escape", from: narrow.indexOf("\\"), to: narrow.indexOf("\\") + 1, replaced: false });
        expect(narrowTokens).toEqual(wideTokens);
      }
      expect(actionLineEnter("\\-> text")).toBeNull();
    });
  });

  describe("Rule 5: Not an arrow and --> x", () => {
    it("does not recognise ->x, a->b, <-, - > x, or --- underlines as arrows", () => {
      expect(tokenizeLine("->x")).toEqual([]);
      expect(tokenizeLine("a->b")).toEqual([]);
      expect(tokenizeLine("<-")).toEqual([]);
      expect(tokenizeLine("<- x")).toEqual([]);
      expect(tokenizeLine("- > x")).toEqual([{ kind: "bullet", from: 0, to: 2, symbol: "-", replaced: true }]);
      expect(isTitleUnderline("---")).toBe(true);
      expect(tokenizeLine("---")).toEqual([]);
      expect(tokenizeNoteLine(["Title", "---"], 0)).toEqual([]);
    });

    it("recognises -->  x and --> x as '-' followed by an arrow, matching ==> x", () => {
      const narrowTwoSpaces = tokenizeLine("-->  x");
      const wideTwoSpaces = tokenizeLine("==>  x");
      expect(narrowTwoSpaces).toEqual([{ kind: "arrow", from: 1, to: 4, symbol: "->", replaced: true }]);
      expect(stripArrowSymbol(narrowTwoSpaces)).toEqual(stripArrowSymbol(wideTwoSpaces));

      const narrowOneSpace = tokenizeLine("--> x");
      const wideOneSpace = tokenizeLine("==> x");
      expect(narrowOneSpace).toEqual([{ kind: "arrow", from: 1, to: 4, symbol: "->", replaced: true }]);
      expect(stripArrowSymbol(narrowOneSpace)).toEqual(stripArrowSymbol(wideOneSpace));
    });
  });

  describe("Rule 8: Nothing changes for =>", () => {
    it("preserves => tokenization, action parts, Enter helper, and HTML export", () => {
      expect(tokenizeLine("a => b")[0]).toMatchObject({ kind: "arrow", from: 2, to: 5, replaced: true });
      expect(tokenizeLine("=> @dana call")).toMatchObject([
        { kind: "arrow", from: 0, to: 3, replaced: true },
        { kind: "assignee", from: 3, to: 8, replaced: false },
      ]);
      expect(tokenizeLine("=> # call")).toMatchObject([
        { kind: "arrow", from: 0, to: 3, replaced: true },
        { kind: "consequence", from: 3, to: 5, symbol: "#", replaced: true },
      ]);
      expect(tokenizeLine("\\=> text")).toEqual([{ kind: "escape", from: 0, to: 1, replaced: false }]);
      expect(tokenizeLine("==> x")[0]).toMatchObject({ kind: "arrow", from: 1, to: 4, replaced: true });

      const wideDelegated = getLineActionParts("=> @dana call", tokenizeLine("=> @dana call"));
      expect(wideDelegated).toHaveLength(1);
      expect(wideDelegated).toMatchObject([
        { from: 0, to: 13, state: null, delegated: true, assignee: "dana" },
      ]);
      const wideChained = getLineActionParts("# first => # second", tokenizeLine("# first => # second"));
      expect(wideChained).toHaveLength(2);
      expect(wideChained).toMatchObject([
        { from: 0, to: 8, state: "#", delegated: false },
        { from: 8, to: 19, state: "#", delegated: false },
      ]);

      expect(actionLineEnter("=> he agreed")).toEqual({ insert: "\n=> " });
      expect(actionLineEnter("=> # call")).toEqual({ insert: "\n=> # " });
      expect(actionLineEnter("=> ")).toEqual({ removeSymbol: true });

      expect(noteToMarkdown("a => b")).toBe("a \u2192 b");
      expect(noteToHtml("a => b")).toContain("\u2794");
    });
  });
});

describe("narrow arrow (->) — editor key & paste tables", () => {
  // Rule 3: Enter continues and exits -> lines
  runKeyTable([
    { label: "Rule 3 Enter on -> he agreed", input: "-> he agreed|", key: "Enter", expected: "-> he agreed\n-> |" },
    { label: "Rule 3 Enter on indented ->", input: "  -> follow|", key: "Enter", expected: "  -> follow\n  -> |" },
    { label: "Rule 3 Enter on -> @dana call", input: "-> @dana call|", key: "Enter", expected: "-> @dana call\n-> |" },
    { label: "Rule 3 Enter on -> # call", input: "-> # call|", key: "Enter", expected: "-> # call\n-> # |" },
    { label: "Rule 3 Enter on -> v done opens next", input: "-> v done|", key: "Enter", expected: "-> v done\n-> # |" },
    { label: "Rule 3 Enter on -> o topic", input: "-> o topic|", key: "Enter", expected: "-> o topic\n-> o |" },
    { label: "Rule 3 Enter mid-text splits ->", input: "-> he |agreed", key: "Enter", expected: "-> he \n-> |agreed" },
    { label: "Rule 3 Enter on empty -> exits", input: "-> |", key: "Enter", expected: "|" },
    { label: "Rule 3 Enter on empty -> # exits", input: "-> # |", key: "Enter", expected: "|" },
    { label: "Rule 3 Enter on empty -> o exits", input: "-> o |", key: "Enter", expected: "|" },
    { label: "Rule 3 Enter at col 0 is plain break", input: "|-> follow", key: "Enter", expected: "\n|-> follow" },
    { label: "Rule 3 Enter inside held ->| is plain break", input: "->| follow", key: "Enter", expected: "->\n| follow" },
    { label: "Rule 3 Enter on mid-line a -> # b is plain break", input: "a -> # b|", key: "Enter", expected: "a -> # b\n|" },
    { label: "Rule 3 Shift-Enter on -> aligns 3 spaces", input: "-> he agreed|", key: "Shift-Enter", expected: "-> he agreed\n   |" },
    { label: "Rule 3 Shift-Enter on -> # aligns 5 spaces", input: "-> # call|", key: "Shift-Enter", expected: "-> # call\n     |" },
    { label: "Rule 3 Backspace removes -> ", input: "-> |task", key: "Backspace", expected: "|task" },
    { label: "Rule 3 Backspace on -> # removes # ", input: "-> # |task", key: "Backspace", expected: "-> |task" },
  ]);

  // Rule 8: => lines keep continuing and exiting identically
  runKeyTable([
    { label: "Rule 8 Enter on => he agreed", input: "=> he agreed|", key: "Enter", expected: "=> he agreed\n=> |" },
    { label: "Rule 8 Enter on => # call", input: "=> # call|", key: "Enter", expected: "=> # call\n=> # |" },
    { label: "Rule 8 Enter on empty => exits", input: "=> |", key: "Enter", expected: "|" },
    { label: "Rule 8 Enter on empty => # exits", input: "=> # |", key: "Enter", expected: "|" },
  ]);

  it("Rule 6: pasting onto an empty -> line behaves like pasting onto an empty => line", () => {
    const ed1 = openEditor("-> |");
    ed1.paste("-> next");
    expect(ed1.caret()).toBe("-> next|");

    const ed2 = openEditor("-> |");
    ed2.paste("=> # call Dana");
    expect(ed2.caret()).toBe("=> # call Dana|");

    const ed3 = openEditor("-> |");
    ed3.paste("plain follow-up");
    expect(ed3.caret()).toBe("-> plain follow-up|");
  });
});

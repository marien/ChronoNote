// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { actionLineEnter, parseNumberedItem, topicLineEnter } from "./tokens";
import { tokenizeLine } from "./grammar/tokenize";
import { getLineWrapIndent } from "./editor/wrapIndent";
import { noteTextToHtml } from "./richClipboard";
import { createTestEditor, type TestEditor } from "./testing/testEditor";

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
  key: "Enter" | "Shift-Enter" | "Tab" | "Shift-Tab" | "Backspace";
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

describe("dotparen numbered items (1.) — unit helpers", () => {
  describe("Rule 1: recognised 1.) item shapes", () => {
    it("parses plain, multi-digit, nested, indented, and lead-prefixed .) items", () => {
      expect(parseNumberedItem("1.) text") as unknown).toEqual({
        indent: "",
        lead: "",
        marker: "1.)",
        numbers: [1],
        delimiter: ".)",
        text: "text",
        markerEnd: 3,
      });
      expect(parseNumberedItem("12.) text") as unknown).toEqual({
        indent: "",
        lead: "",
        marker: "12.)",
        numbers: [12],
        delimiter: ".)",
        text: "text",
        markerEnd: 4,
      });
      expect(parseNumberedItem("1.2.) text") as unknown).toEqual({
        indent: "",
        lead: "",
        marker: "1.2.)",
        numbers: [1, 2],
        delimiter: ".)",
        text: "text",
        markerEnd: 5,
      });
      expect(parseNumberedItem("2.3.1.) text") as unknown).toEqual({
        indent: "",
        lead: "",
        marker: "2.3.1.)",
        numbers: [2, 3, 1],
        delimiter: ".)",
        text: "text",
        markerEnd: 7,
      });
      expect(parseNumberedItem("  1.) text") as unknown).toEqual({
        indent: "  ",
        lead: "",
        marker: "1.)",
        numbers: [1],
        delimiter: ".)",
        text: "text",
        markerEnd: 5,
      });
      expect(parseNumberedItem("# 1.) text") as unknown).toEqual({
        indent: "",
        lead: "# ",
        marker: "1.)",
        numbers: [1],
        delimiter: ".)",
        text: "text",
        markerEnd: 5,
      });
      expect(parseNumberedItem("o 2.) text") as unknown).toEqual({
        indent: "",
        lead: "o ",
        marker: "2.)",
        numbers: [2],
        delimiter: ".)",
        text: "text",
        markerEnd: 5,
      });
      expect(parseNumberedItem("1.) ") as unknown).toEqual({
        indent: "",
        lead: "",
        marker: "1.)",
        numbers: [1],
        delimiter: ".)",
        text: "",
        markerEnd: 3,
      });
    });
  });

  describe("Rule 2: non-items stay null", () => {
    it("rejects missing space, double delimiters, zero/leading-zero, bare marker, and mid-line 1.)", () => {
      for (const line of [
        "1.)text",
        "1..) x",
        "1.).) x",
        "0.) x",
        "01.) x",
        "see 1.) above",
        "1.)",
        "# 1.)text",
        "o 0.) x",
      ]) {
        expect(parseNumberedItem(line)).toBeNull();
      }
    });
  });

  describe("Rule 3: actionLineEnter and topicLineEnter", () => {
    it("continues and exits .) items behind action and topic leads", () => {
      expect(actionLineEnter("# 3.) x")).toEqual({ insert: "\n# 4.) " });
      expect(actionLineEnter("v 1.) x")).toEqual({ insert: "\n# 2.) " });
      expect(actionLineEnter("  > 1.2.) x")).toEqual({ insert: "\n  # 1.3.) " });
      expect(actionLineEnter("# 1.) ")).toEqual({ removeSymbol: true });

      expect(topicLineEnter("o 1.) x")).toEqual({ insert: "\no 2.) " });
      expect(topicLineEnter(". 2.) x")).toEqual({ insert: "\no 3.) " });
      expect(topicLineEnter("  , 1.2.) x")).toEqual({ insert: "\n  o 1.3.) " });
      expect(topicLineEnter("o 1.) ")).toEqual({ removeSymbol: true });
    });
  });

  describe("Rule 6: backslash escape", () => {
    it("tokenizes \\1.) x with an escape token and parseNumberedItem returns null", () => {
      expect(tokenizeLine("\\1.) x")).toEqual([{ kind: "escape", from: 0, to: 1, replaced: false }]);
      expect(tokenizeLine("  \\1.2.) x")).toEqual([{ kind: "escape", from: 2, to: 3, replaced: false }]);
      expect(parseNumberedItem("\\1.) text")).toBeNull();
    });
  });

  describe("Rule 8: wrap indent", () => {
    it("aligns wrapped lines to text after 1.) (one column wider than 1.)", () => {
      expect(getLineWrapIndent("1.) text")).toBe(4);
      expect(getLineWrapIndent("10.) text")).toBe(5);
      expect(getLineWrapIndent("1.2.) text")).toBe(6);
      expect(getLineWrapIndent("  1.) text")).toBe(6);
      expect(getLineWrapIndent("# 1.) text")).toBe(6);
      expect(getLineWrapIndent("o 1.) text")).toBe(6);
    });
  });

  describe("Rule 9: Copy as rich text (HTML)", () => {
    it("turns a .) list into <ol> just like . and ) lists", () => {
      const html = noteTextToHtml("1.) first\n2.) second");
      expect(html).not.toBeNull();
      expect(html).toContain("<ol>");
      expect(html).toContain("<li>first</li>");
      expect(html).toContain("<li>second</li>");

      const nested = noteTextToHtml("1.) a\n    1.) b\n2.) c");
      expect(nested).not.toBeNull();
      expect(nested).toContain("<ol>");
      expect(nested).toContain("<li>b</li>");
    });
  });

  describe("Rule 10: existing 1. and 1) lists remain unchanged", () => {
    it("parses 1. and 2) identically and preserves wrap indent and HTML copy", () => {
      expect(parseNumberedItem("1. text")).toEqual({
        indent: "",
        lead: "",
        marker: "1.",
        numbers: [1],
        delimiter: ".",
        text: "text",
        markerEnd: 2,
      });
      expect(parseNumberedItem("2) text")).toEqual({
        indent: "",
        lead: "",
        marker: "2)",
        numbers: [2],
        delimiter: ")",
        text: "text",
        markerEnd: 2,
      });
      expect(getLineWrapIndent("1. text")).toBe(3);
      expect(getLineWrapIndent("2) text")).toBe(3);
      expect(noteTextToHtml("1. first\n2. second")).toContain("<ol>");
    });
  });
});

describe("dotparen numbered items (1.) — key table", () => {
  // Rule 2: non-items get plain newline on Enter
  runKeyTable([
    "1.)text",
    "1..) x",
    "1.).) x",
    "0.) x",
    "01.) x",
    "see 1.) above",
    "1.)",
  ].map((line) => ({
    label: `Rule 2 non-item plain newline (${line})`,
    input: `${line}|`,
    key: "Enter" as const,
    expected: `${line}\n|`,
  })));

  // Rule 3: Enter continuation and exit
  runKeyTable([
    { label: "Rule 3 Enter on 1.) milk", input: "1.) milk|", key: "Enter", expected: "1.) milk\n2.) |" },
    { label: "Rule 3 Enter on 9.) digit boundary", input: "9.) nine|", key: "Enter", expected: "9.) nine\n10.) |" },
    { label: "Rule 3 Enter on 1.2.) x", input: "1.2.) x|", key: "Enter", expected: "1.2.) x\n1.3.) |" },
    { label: "Rule 3 Enter on indented 1.) x", input: "  1.) x|", key: "Enter", expected: "  1.) x\n  2.) |" },
    { label: "Rule 3 Enter on # 3.) x", input: "# 3.) x|", key: "Enter", expected: "# 3.) x\n# 4.) |" },
    { label: "Rule 3 Enter on v 1.) x opens next as #", input: "v 1.) x|", key: "Enter", expected: "v 1.) x\n# 2.) |" },
    { label: "Rule 3 Enter on o 1.) x", input: "o 1.) x|", key: "Enter", expected: "o 1.) x\no 2.) |" },
    { label: "Rule 3 Enter mid-text splits 1.) item", input: "1.) hel|lo", key: "Enter", expected: "1.) hel\n2.) |lo" },
    { label: "Rule 3 Enter at col 0 is plain break", input: "|1.) a", key: "Enter", expected: "\n|1.) a" },
    { label: "Rule 3 Enter inside marker 1.|) a is plain break", input: "1.|) a", key: "Enter", expected: "1.\n|) a" },
    { label: "Rule 3 Enter on empty 1.) exits", input: "1.) |", key: "Enter", expected: "|" },
    { label: "Rule 3 Enter on empty # 1.) exits", input: "# 1.) |", key: "Enter", expected: "|" },
    { label: "Rule 3 Enter on empty o 1.) exits", input: "o 1.) |", key: "Enter", expected: "|" },
    { label: "Rule 3 Enter on empty 2.) exits list", input: "1.) a\n2.) |", key: "Enter", expected: "1.) a\n|" },
    {
      label: "Rule 3 Enter on empty sub-item promotes to parent 2.)",
      input: "1.) a\n    1.) |",
      key: "Enter",
      expected: "1.) a\n2.) |",
    },
    {
      label: "Rule 3 Enter on empty dotted sub-item promotes to parent 2.)",
      input: "1.) a\n    1.1.) b\n    1.2.) |",
      key: "Enter",
      expected: "1.) a\n    1.1.) b\n2.) |",
    },
    {
      label: "Rule 3 Enter on empty middle 2.) restarts tail at 1.)",
      input: "1.) a\n2.) |\n3.) c",
      key: "Enter",
      expected: "1.) a\n|\n1.) c",
    },
  ]);

  // Rule 4: Tab, Shift+Tab, Backspace
  runKeyTable([
    {
      label: "Rule 4 Tab indents 2.) b under 1.) a (4 spaces)",
      input: "1.) a\n2.) b|",
      key: "Tab",
      expected: "1.) a\n    1.) b|",
    },
    {
      label: "Rule 4 Tab indents under 10.) text column (5 spaces)",
      input: "10.) a\n11.) b|",
      key: "Tab",
      expected: "10.) a\n     1.) b|",
    },
    {
      label: "Rule 4 Tab keeps dotted style when block uses dotted sub-items",
      input: "1.) a\n2.) b|\n3.) c\n    3.1.) d",
      key: "Tab",
      expected: "1.) a\n    1.1.) b|\n2.) c\n    2.1.) d",
    },
    {
      label: "Rule 4 Shift-Tab undoes plain .) sub-item",
      input: "1.) a\n    1.) b|",
      key: "Shift-Tab",
      expected: "1.) a\n2.) b|",
    },
    {
      label: "Rule 4 Shift-Tab converts dotted .) sub-item to outer plain number",
      input: "1.) a\n    1.1.) b|",
      key: "Shift-Tab",
      expected: "1.) a\n2.) b|",
    },
    {
      label: "Rule 4 Tab on first item shifts group +2",
      input: "1.) a|\n2.) b",
      key: "Tab",
      expected: "  1.) a|\n  2.) b",
    },
    {
      label: "Rule 4 Shift-Tab on indented top-level group shifts -2",
      input: "  1.) a|\n  2.) b",
      key: "Shift-Tab",
      expected: "1.) a|\n2.) b",
    },
    {
      label: "Rule 4 Backspace on first .) item removes marker",
      input: "1.) |item",
      key: "Backspace",
      expected: "|item",
    },
    {
      label: "Rule 4 Backspace on second .) item replaces marker with 4 spaces and renumbers",
      input: "1.) a\n2.) |b\n3.) c",
      key: "Backspace",
      expected: "1.) a\n    |b\n2.) c",
    },
    {
      label: "Rule 4 second Backspace on aligned line outdents and restarts tail",
      input: "1.) a\n    |b\n2.) c",
      key: "Backspace",
      expected: "1.) a\n|b\n1.) c",
    },
    {
      label: "Rule 4 Backspace on empty .) sub-item promotes to parent",
      input: "1.) a\n    1.) |",
      key: "Backspace",
      expected: "1.) a\n2.) |",
    },
    {
      label: "Rule 4 Backspace on digit inside 23.) does not renumber",
      input: "1.) a\n23|.) b\n4.) c",
      key: "Backspace",
      expected: "1.) a\n2|.) b\n4.) c",
    },
  ]);

  // Rule 5: Renumbering, flat outlines, and mixed 1. / 1) / 1.) neighbourhoods
  runKeyTable([
    {
      label: "Rule 5 Enter in middle of .) list renumbers following .) items",
      input: "1.) a|\n2.) b\n3.) c",
      key: "Enter",
      expected: "1.) a\n2.) |\n3.) b\n4.) c",
    },
    {
      label: "Rule 5 flat outline Enter continues flat .) sub-item",
      input: "1.) a\n1.1.) b|",
      key: "Enter",
      expected: "1.) a\n1.1.) b\n1.2.) |",
    },
    {
      label: "Rule 5 flat outline Tab deepens 2.) c to 1.2.) c",
      input: "1.) a\n1.1.) b\n2.) c|",
      key: "Tab",
      expected: "1.) a\n1.1.) b\n1.2.) c|",
    },
    {
      label: "Rule 5 flat outline Shift-Tab promotes 1.2.) c to 2.) c and renumbers 2.) e",
      input: "1.) a\n1.1.) b\n1.2.) c|\n2.) e",
      key: "Shift-Tab",
      expected: "1.) a\n1.1.) b\n2.) c|\n3.) e",
    },
    {
      label: "Rule 5 mixed: Enter on 1.) list stops before adjacent 1. list",
      input: "1.) a|\n2.) b\n1. x\n2. y",
      key: "Enter",
      expected: "1.) a\n2.) |\n3.) b\n1. x\n2. y",
    },
    {
      label: "Rule 5 mixed: Enter on 1. list stops before adjacent 1.) list",
      input: "1. x|\n2. y\n1.) a\n2.) b",
      key: "Enter",
      expected: "1. x\n2. |\n3. y\n1.) a\n2.) b",
    },
    {
      label: "Rule 5 mixed: Enter on 1.) list does not touch adjacent 1) list",
      input: "1.) a|\n1) x\n2) y",
      key: "Enter",
      expected: "1.) a\n2.) |\n1) x\n2) y",
    },
    {
      label: "Rule 5 mixed: Tab on 1.) b under 1. a never nests into 1.",
      input: "1. a\n1.) b|\n2. c",
      key: "Tab",
      expected: "1. a\n  1.) b|\n2. c",
    },
    {
      label: "Rule 5 mixed: Tab on 2.) c nests under 1.) b and ignores 1. a",
      input: "1. a\n1.) b\n2.) c|",
      key: "Tab",
      expected: "1. a\n1.) b\n    1.) c|",
    },
    {
      label: "Rule 5 mixed: Tab on 2. c nests under 1. b and ignores 1.) a",
      input: "1.) a\n1. b\n2. c|",
      key: "Tab",
      expected: "1.) a\n1. b\n   1. c|",
    },
    {
      label: "Rule 5 mixed: flat Tab never links 1.) with 1. outline",
      input: "1. a\n1.1. b\n1.) c|",
      key: "Tab",
      expected: "1. a\n1.1. b\n1.) c|",
    },
    {
      label: "Rule 5 mixed: flat Tab never links 1) with 1.) outline",
      input: "1.) a\n1.1.) b\n1) c|",
      key: "Tab",
      expected: "1.) a\n1.1.) b\n1) c|",
    },
    {
      label: "Rule 5 mixed: Backspace renumbers .) items while leaving interleaved 1. item untouched",
      input: "1.) a\n1. x\n2.) |b\n3.) c",
      key: "Backspace",
      // The line joins the item right above it (`1. x`, text column 3), as `1)` / `1.` lists do today.
      expected: "1.) a\n1. x\n   |b\n2.) c",
    },
    {
      label: "Rule 5 mixed: Shift-Tab on 1.) sub-item under 1.) parent skips interleaved 1. x",
      input: "1.) a\n1. x\n    1.) b|\n2.) c",
      key: "Shift-Tab",
      expected: "1.) a\n1. x\n2.) b|\n3.) c",
    },
  ]);

  // Rule 6: Escape key-level
  runKeyTable([
    { label: "Rule 6 Enter on escaped \\1.) text", input: "\\1.) text|", key: "Enter", expected: "\\1.) text\n|" },
    { label: "Rule 6 Backspace after escape backslash", input: "\\|1.) now a list", key: "Backspace", expected: "|1.) now a list" },
  ]);

  // Rule 8: Shift+Enter continuation
  runKeyTable([
    { label: "Rule 8 Shift-Enter on 1.) text aligns 4 spaces", input: "1.) text|", key: "Shift-Enter", expected: "1.) text\n    |" },
    { label: "Rule 8 Shift-Enter on 10.) text aligns 5 spaces", input: "10.) text|", key: "Shift-Enter", expected: "10.) text\n     |" },
    { label: "Rule 8 Shift-Enter on # 1.) text aligns 6 spaces", input: "# 1.) text|", key: "Shift-Enter", expected: "# 1.) text\n      |" },
    { label: "Rule 8 Shift-Enter on o 1.) text aligns 6 spaces", input: "o 1.) text|", key: "Shift-Enter", expected: "o 1.) text\n      |" },
  ]);

  // Rule 10: Existing 1. and 1) lists behave identically
  runKeyTable([
    { label: "Rule 10 Enter on 1. a", input: "1. a|", key: "Enter", expected: "1. a\n2. |" },
    { label: "Rule 10 Tab on 2. b under 1. a", input: "1. a\n2. b|", key: "Tab", expected: "1. a\n   1. b|" },
    { label: "Rule 10 Shift-Enter on 1. a", input: "1. a|", key: "Shift-Enter", expected: "1. a\n   |" },
    { label: "Rule 10 Backspace on 2. |b", input: "1. a\n2. |b\n3. c", key: "Backspace", expected: "1. a\n   |b\n2. c" },
    { label: "Rule 10 Enter on 1) a", input: "1) a|", key: "Enter", expected: "1) a\n2) |" },
  ]);
});

describe("dotparen numbered items (1.) — Rule 7 paste onto empty marker", () => {
  it("replaces empty 1.) marker when pasting a marker-bearing line or list", () => {
    const ed1 = openEditor("1.) |");
    ed1.paste("1.) x\n2.) y");
    expect(ed1.caret()).toBe("1.) x\n2.) y|");

    const ed2 = openEditor("  1.) |");
    ed2.paste("    # call Dana");
    expect(ed2.caret()).toBe("  # call Dana|");

    const ed3 = openEditor("1.) |");
    ed3.paste("plain tail");
    expect(ed3.caret()).toBe("1.) plain tail|");
  });
});

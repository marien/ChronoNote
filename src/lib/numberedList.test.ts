import { describe, expect, it } from "vitest";
import {
  nextNumberedMarker,
  numberedContinuationIndent,
  numberedListEnter,
  parseNumberedItem,
  renumberAfterInsert,
  setActionSymbolTo,
} from "./tokens";

const item = (line: string) => parseNumberedItem(line);

describe("parseNumberedItem: what is a numbered list item", () => {
  it("accepts a number, a dot, parenthesis, or dot-paren, and a space", () => {
    expect(item("1. one")).toMatchObject({ marker: "1.", numbers: [1], delimiter: ".", text: "one", indent: "", markerEnd: 2 });
    expect(item("2) two")).toMatchObject({ marker: "2)", numbers: [2], delimiter: ")", text: "two" });
    expect(item("1.) text")).toMatchObject({ marker: "1.)", numbers: [1], delimiter: ".)", text: "text", indent: "", markerEnd: 3 });
    expect(item("12.) text")).toMatchObject({ marker: "12.)", numbers: [12], delimiter: ".)", text: "text", markerEnd: 4 });
    expect(item("10. ten")).toMatchObject({ marker: "10.", numbers: [10], markerEnd: 3 });
  });

  it("any positive number may start a list", () => {
    for (const n of [1, 2, 7, 10, 42, 100, 2019, 999999999]) expect(item(`${n}. x`)?.numbers).toEqual([n]);
  });

  it("accepts numbered sub-items with several numbers (1.1. and 2.3.1)", () => {
    expect(item("1.1. sub")).toMatchObject({ marker: "1.1.", numbers: [1, 1], delimiter: "." });
    expect(item("1.2.3) deep")).toMatchObject({ marker: "1.2.3)", numbers: [1, 2, 3], delimiter: ")" });
    expect(item("1.2.) dotparen")).toMatchObject({ marker: "1.2.)", numbers: [1, 2], delimiter: ".)", markerEnd: 5 });
    expect(item("2.3.1.) deep dotparen")).toMatchObject({ marker: "2.3.1.)", numbers: [2, 3, 1], delimiter: ".)", markerEnd: 7 });
    expect(item("10.12.1. wide")?.numbers).toEqual([10, 12, 1]);
  });

  it("keeps the indentation, spaces or tabs, and records where the marker ends", () => {
    expect(item("  3. x")).toMatchObject({ indent: "  ", markerEnd: 4 });
    expect(item("\t4) x")).toMatchObject({ indent: "\t", markerEnd: 3 });
    expect(item("    1.1. x")).toMatchObject({ indent: "    ", markerEnd: 8 });
  });

  it("an item may be empty once its space has been typed; the text is trimmed", () => {
    expect(item("1. ")?.text).toBe("");
    expect(item("  9) ")?.text).toBe("");
    expect(item("1.   spaced   ")?.text).toBe("spaced");
    expect(item("1.\ttabbed")?.text).toBe("tabbed");
  });

  it("the text may itself look like anything else", () => {
    expect(item("1. - a bullet")?.text).toBe("- a bullet");
    expect(item("1. # a task")?.text).toBe("# a task");
    expect(item("1. 2. nested")?.text).toBe("2. nested");
  });

  it("is not an item without whitespace after the marker", () => {
    for (const line of ["1.", "1)", "1.)", "  2.", "1.1.", "1.2.)", "1.text", "1)text", "1.)text", "1.,x"]) expect(item(line)).toBeNull();
  });

  it("is not an item when the number is not a positive whole number", () => {
    for (const line of ["0. x", "01. x", "0.) x", "01.) x", "1.0. x", "1.01. x", "1..1. x", "1..) x", "1.).) x", "-1. x", "+1. x", "1000000000. x", "1e3. x"]) expect(item(line)).toBeNull();
  });

  it("is not an item when the marker does not end in a dot or parenthesis (decimals are prose)", () => {
    for (const line of ["3.5 hours", "1.5", "1.1 x", "2.3.4 x", "12 monkeys", "1 . x", "1 ) x", "1: x", "1- x", "1] x"]) expect(item(line)).toBeNull();
  });

  it("is not an item unless the marker is the first non-blank character (or directly after a lead)", () => {
    for (const line of ["a 1. x", "see 1.) above", "x. 1. y", "- 1. x", "* 2. x", "=> 1. x", "! 1. x", "(1). x", "[1] x", "#  1. x"]) {
      expect(item(line)).toBeNull();
    }
  });

  it("sees through an action or topic lead and computes markerEnd on the whole line", () => {
    expect(item("# 1. x")).toMatchObject({ indent: "", lead: "# ", marker: "1.", numbers: [1], text: "x", markerEnd: 4 });
    expect(item("v 2) x")).toMatchObject({ indent: "", lead: "v ", marker: "2)", numbers: [2], delimiter: ")", text: "x", markerEnd: 4 });
    expect(item("# 1.) text")).toMatchObject({ indent: "", lead: "# ", marker: "1.)", numbers: [1], delimiter: ".)", text: "text", markerEnd: 5 });
    expect(item("o 2.) text")).toMatchObject({ indent: "", lead: "o ", marker: "2.)", numbers: [2], delimiter: ".)", text: "text", markerEnd: 5 });
    expect(item("  1.) text")).toMatchObject({ indent: "  ", lead: "", marker: "1.)", numbers: [1], delimiter: ".)", text: "text", markerEnd: 5 });
    expect(item("1.) ")).toMatchObject({ indent: "", lead: "", marker: "1.)", numbers: [1], delimiter: ".)", text: "", markerEnd: 3 });
    expect(item("> 3. x")).toMatchObject({ indent: "", lead: "> ", marker: "3.", numbers: [3], text: "x", markerEnd: 4 });
    expect(item("x 1. x")).toMatchObject({ indent: "", lead: "x ", marker: "1.", numbers: [1], text: "x", markerEnd: 4 });
    expect(item("o 1. x")).toMatchObject({ indent: "", lead: "o ", marker: "1.", numbers: [1], text: "x", markerEnd: 4 });
    expect(item(". 1. x")).toMatchObject({ indent: "", lead: ". ", marker: "1.", numbers: [1], text: "x", markerEnd: 4 });
    expect(item(", 1. x")).toMatchObject({ indent: "", lead: ", ", marker: "1.", numbers: [1], text: "x", markerEnd: 4 });
    expect(item("  # 1. x")).toMatchObject({ indent: "  ", lead: "# ", marker: "1.", numbers: [1], text: "x", markerEnd: 6 });
  });

  it("is not an item for empty or blank lines", () => {
    for (const line of ["", " ", "   ", "\t"]) expect(item(line)).toBeNull();
  });

  it("letters, roman numerals and mixed markers are not supported", () => {
    for (const line of ["a. x", "A) x", "i. x", "iv. x", "1a. x", "1.a. x"]) expect(item(line)).toBeNull();
  });
});

describe("nextNumberedMarker", () => {
  const next = (line: string) => nextNumberedMarker(item(line)!);

  it("adds one to the last number and keeps the delimiter", () => {
    expect(next("1. a")).toBe("2.");
    expect(next("2) a")).toBe("3)");
    expect(next("1.) a")).toBe("2.)");
    expect(next("9.) a")).toBe("10.)");
    expect(next("1.2.) a")).toBe("1.3.)");
    expect(next("9. a")).toBe("10.");
    expect(next("99) a")).toBe("100)");
    expect(next("41. a")).toBe("42.");
  });

  it("for a sub-item, only the last number changes and the parents stay", () => {
    expect(next("1.1. a")).toBe("1.2.");
    expect(next("1.9. a")).toBe("1.10.");
    expect(next("3.4.5) a")).toBe("3.4.6)");
    expect(next("12.7. a")).toBe("12.8.");
  });

  it("carries on from wherever the list starts, even out of sequence", () => {
    expect(next("7. a")).toBe("8.");
    expect(next("1. a")).toBe("2.");
    expect(next("5. a")).toBe("6.");
  });

  it("handles the largest supported number", () => {
    expect(next("999999998. a")).toBe("999999999.");
    expect(next("999999999. a")).toBe("1000000000.");
  });
});

describe("numberedListEnter: what Enter does", () => {
  const at = (line: string, col = line.length, nextLine?: string) => numberedListEnter(line, col, nextLine);

  it("at the end of an item, continues with the next number at the same indentation", () => {
    expect(at("1. one")).toEqual({ insert: "\n2. " });
    expect(at("2) two")).toEqual({ insert: "\n3) " });
    expect(at("1.) milk")).toEqual({ insert: "\n2.) " });
    expect(at("1.2.) x")).toEqual({ insert: "\n1.3.) " });
    expect(at("  4. four")).toEqual({ insert: "\n  5. " });
    expect(at("\t1. tab")).toEqual({ insert: "\n\t2. " });
    expect(at("9. nine")).toEqual({ insert: "\n10. " });
  });

  it("continues numbered sub-items", () => {
    expect(at("1.1. first")).toEqual({ insert: "\n1.2. " });
    expect(at("  1.9. ninth")).toEqual({ insert: "\n  1.10. " });
    expect(at("2.3.1) x")).toEqual({ insert: "\n2.3.2) " });
  });

  it("an empty item exits the list, at any indentation and depth", () => {
    for (const line of ["1. ", "12) ", "1.) ", "  3. ", "1.1. ", "1.2.) ", "\t2.3) ", "1.    "]) expect(at(line)).toEqual({ exit: true });
  });

  it("an empty item exits even with the caret in the marker", () => {
    expect(at("1. ", 0)).toEqual({ exit: true });
    expect(at("1. ", 1)).toEqual({ exit: true });
  });

  it("in the middle of an item, splits it: the caret position does not matter to the marker", () => {
    expect(at("1. hello world", 8)).toEqual({ insert: "\n2. " });
    expect(at("1. hello world", 3)).toEqual({ insert: "\n2. " });
  });

  it("with the caret in the indent or inside the marker, only a plain newline (the marker is not split)", () => {
    expect(at("1. one", 0)).toEqual({ plain: true });
    expect(at("1. one", 1)).toEqual({ plain: true });
    expect(at("1. one", 2)).toEqual({ plain: true }); // right after the dot, before the space
    expect(at("  1. one", 0)).toEqual({ plain: true });
    expect(at("  1. one", 2)).toEqual({ plain: true });
    expect(at("  1. one", 4)).toEqual({ plain: true });
    expect(at("1.2. one", 3)).toEqual({ plain: true });
    expect(at("1. one", 3)).toEqual({ insert: "\n2. " }); // past the space: a real split
    expect(at("  1. one", 5)).toEqual({ insert: "\n  2. " });
  });

  it("on a section title (the next line is its underline) it is a plain newline, so the title is not broken up", () => {
    expect(at("1. Introduction", undefined, "===============")).toEqual({ plain: true });
    expect(at("2) Scope", undefined, "=====")).toEqual({ plain: true });
    expect(at("1. Introduction", undefined, "not an underline")).toEqual({ insert: "\n2. " });
    expect(at("1. Introduction", undefined, "")).toEqual({ insert: "\n2. " });
    expect(at("1. Introduction", undefined, undefined)).toEqual({ insert: "\n2. " });
  });

  it("returns null for everything that is not a numbered item", () => {
    for (const line of ["", "plain", "3.5 hours", "1.", "- bullet", "* bullet", "# task", "=> follow", "- 1. bullet with number", "#  1. double space"]) {
      expect(at(line)).toBeNull();
    }
  });

  it("continues lead items as open (# or o) with the next number", () => {
    expect(at("# 1. a")).toEqual({ insert: "\n# 2. " });
    expect(at("# 3.) x")).toEqual({ insert: "\n# 4.) " });
    expect(at("v 2. x")).toEqual({ insert: "\n# 3. " });
    expect(at("> 1. x")).toEqual({ insert: "\n# 2. " });
    expect(at("x 1. x")).toEqual({ insert: "\n# 2. " });
    expect(at("o 1. a")).toEqual({ insert: "\no 2. " });
    expect(at("o 1.) x")).toEqual({ insert: "\no 2.) " });
    expect(at(". 2. a")).toEqual({ insert: "\no 3. " });
    expect(at(", 3) a")).toEqual({ insert: "\no 4) " });
    expect(at("# 2. ")).toEqual({ exit: true });
    expect(at("# 1.) ")).toEqual({ exit: true });
  });
});

describe("numberedContinuationIndent: Shift+Enter aligns under the text", () => {
  it("is the indent plus as many spaces as the marker and its space", () => {
    expect(numberedContinuationIndent("1. a")).toBe("   ");
    expect(numberedContinuationIndent("1.) a")).toBe("    ");
    expect(numberedContinuationIndent("10. a")).toBe("    ");
    expect(numberedContinuationIndent("  2) a")).toBe("     ");
    expect(numberedContinuationIndent("1.1. a")).toBe("     ");
    expect(numberedContinuationIndent("1.2.) a")).toBe("      ");
    expect(numberedContinuationIndent("\t1. a")).toBe("\t   ");
    expect(numberedContinuationIndent("# 1. a")).toBe("     ");
    expect(numberedContinuationIndent("# 1.) a")).toBe("      ");
    expect(numberedContinuationIndent("  o 2) a")).toBe("       ");
    expect(numberedContinuationIndent("o 2.) a")).toBe("      ");
  });
  it("is null for anything else", () => {
    for (const line of ["", "plain", "- bullet", "3.5 x", "1."]) expect(numberedContinuationIndent(line)).toBeNull();
  });
});

describe("numbered items next to actions and bullets", () => {
  it("a numbered item gets a state symbol in front with Ctrl+1-4", () => {
    for (const line of ["1. buy milk", "  2) call Sam", "1.1. sub item", "3. "]) {
      const indent = line.match(/^(\s*)/)![1];
      const rest = line.slice(indent.length);
      expect(setActionSymbolTo(line, "#")).toBe(`${indent}# ${rest}`);
    }
  });
  it("a bullet gets a state symbol in front and prose that only looks numeric is still promoted", () => {
    expect(setActionSymbolTo("- bullet", "#")).toBe("# - bullet");
    expect(setActionSymbolTo("3.5 hours of work", "#")).toBe("# 3.5 hours of work");
    expect(setActionSymbolTo("1.5", "v")).toBe("v 1.5");
    expect(setActionSymbolTo("1.", "#")).toBe("# 1.");
  });
  it("an action line with a numbered marker is both a lead item and mutable by state shortcuts", () => {
    expect(parseNumberedItem("# 1. task")).toMatchObject({ lead: "# ", marker: "1.", text: "task" });
    expect(setActionSymbolTo("# 1. task", "v")).toBe("v 1. task");
  });
});

describe("renumberAfterInsert: a new item in the middle of a list (#123)", () => {
  /** Renumbers `following` after a new item was inserted after `after`, and returns the resulting lines. */
  const apply = (after: string, following: string[]) => {
    const out = [...following];
    for (const r of renumberAfterInsert(following, item(after)!)) out[r.index] = r.text;
    return out;
  };

  it("pushes every following item down by one", () => {
    expect(apply("1. a", ["2. b", "3. c", "4. d"])).toEqual(["3. b", "4. c", "5. d"]);
  });

  it("does nothing when the new item is the last one", () => {
    expect(apply("3. c", [])).toEqual([]);
    expect(apply("3. c", ["", "4. after a blank line"])).toEqual(["", "4. after a blank line"]);
  });

  it("only shifts on a real collision: a gap in the list stays closed, nothing past it moves", () => {
    expect(apply("1. a", ["2. b", "4. d", "5. e"])).toEqual(["3. b", "4. d", "5. e"]);
    expect(apply("1. a", ["5. e", "6. f"])).toEqual(["5. e", "6. f"]);
  });

  it("stops at a blank line, so a second list is left alone", () => {
    expect(apply("1. a", ["2. b", "", "2. other list"])).toEqual(["3. b", "", "2. other list"]);
  });

  it("stops at text that is not part of the list, but skips continuation lines", () => {
    expect(apply("1. a", ["2. b", "plain paragraph", "3. c"])).toEqual(["3. b", "plain paragraph", "3. c"]);
    expect(apply("1. a", ["2. b", "   continuation of b", "3. c"])).toEqual(["3. b", "   continuation of b", "4. c"]);
  });

  it("keeps the delimiter and the indentation, and ignores another delimiter", () => {
    expect(apply("  1) a", ["  2) b", "  3) c"])).toEqual(["  3) b", "  4) c"]);
    expect(apply("1.) a", ["2.) b", "3.) c"])).toEqual(["3.) b", "4.) c"]);
    expect(apply("1. a", ["2) not this list", "2. b"])).toEqual(["2) not this list", "2. b"]);
    expect(apply("1.) a", ["2. not this list", "2.) b"])).toEqual(["2. not this list", "2.) b"]);
    expect(apply("1. a", ["2.) not this list", "2. b"])).toEqual(["2.) not this list", "2. b"]);
  });

  it("sub-items follow their parent's new number", () => {
    expect(apply("1. a", ["2. b", "  2.1. b one", "  2.2. b two", "3. c", "  3.1. c one"])).toEqual([
      "3. b",
      "  3.1. b one",
      "  3.2. b two",
      "4. c",
      "  4.1. c one",
    ]);
  });

  it("renumbers siblings within a sub-list only", () => {
    expect(apply("1.1. a", ["1.2. b", "1.3. c", "2. next parent", "2.1. kept"])).toEqual([
      "1.3. b",
      "1.4. c",
      "2. next parent",
      "2.1. kept",
    ]);
  });

  it("stops at a shallower item (the parent list)", () => {
    expect(apply("  1. a", ["  2. b", "1. parent", "2. other"])).toEqual(["  3. b", "1. parent", "2. other"]);
  });

  it("keeps the text after the marker exactly as it was", () => {
    expect(apply("1. a", ["2.   spaced   text  "])).toEqual(["3.   spaced   text  "]);
  });

  it("rule 3: dotted sub-items under the edited item follow the new item, and deeper lines never stop sibling renumbering", () => {
    expect(apply("1. a", ["   1.1. sub", "2. b", "3. c"])).toEqual(["   2.1. sub", "3. b", "4. c"]);
    expect(apply("1. a", ["   1. sub", "2. b", "3. c"])).toEqual(["   1. sub", "3. b", "4. c"]);
    expect(apply("1. a", ["   - bullet", "   cont", "2. b"])).toEqual(["   - bullet", "   cont", "3. b"]);
  });

  it("rule 10: a bumped sibling whose marker widens shifts its sub-items and continuation lines along", () => {
    expect(apply("8. z", ["9. a", "   sub text", "   1. sub"])).toEqual(["10. a", "    sub text", "    1. sub"]);
    expect(apply("8.) z", ["9.) a", "    sub text", "    1.) sub"])).toEqual(["10.) a", "     sub text", "     1.) sub"]);
    expect(apply("9.8. z", ["9.9. a", "      sub text"])).toEqual(["9.10. a", "       sub text"]);
  });

  it("rule 11: tabs in the indent are compared by width (tab = 2 columns)", () => {
    expect(apply("1. a", ["\t1.1. sub", "2. b"])).toEqual(["\t2.1. sub", "3. b"]);
    expect(apply("  1. a", ["\t\t1.1. sub", "  2. b"])).toEqual(["\t\t2.1. sub", "  3. b"]);
  });

  it("flat sub-items follow parent on insert and never stop sibling renumbering without shifting indent", () => {
    expect(apply("1. a", ["1.1. b", "1.2. c", "2. e"])).toEqual(["2.1. b", "2.2. c", "3. e"]);
    expect(apply("8. z", ["9. a", "9.1. b"])).toEqual(["10. a", "10.1. b"]);
  });
});

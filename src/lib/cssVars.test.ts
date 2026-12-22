import { describe, it, expect } from "vitest";
import { undefinedVars } from "../../scripts/css-vars.mjs";

const names = (...texts: [string, string][]) => undefinedVars(texts.map(([name, text]) => ({ name, text }))).map((u) => u.name);

describe("undefinedVars (scripts/css-vars.mjs)", () => {
  it.each<[string, [string, string][], string[]]>([
    ["a defined name", [["a.css", ":root { --x: 1px; } .a { width: var(--x); }"]], []],
    ["defined in another file", [["a.css", ".a { width: var(--x); }"], ["b.css", ":root { --x: 1px; }"]], []],
    ["an undefined name", [["a.css", ".a { width: var(--x); }"]], ["--x"]],
    ["a fallback is no excuse", [["a.css", ".a { width: var(--x, 4px); }"]], ["--x"]],
    ["a name inside a fallback", [["a.css", ":root { --x: 1px; } .a { width: var(--x, var(--y)); }"]], ["--y"]],
    ["set in a Svelte style directive", [["a.svelte", "<i style:--x={w}></i><style>i { width: var(--x); }</style>"]], []],
    ["set in a style attribute", [["a.svelte", '<i style="--x: {w}px"></i><style>i { width: var(--x); }</style>']], []],
    ["set from TypeScript", [["a.css", ".a { width: var(--x); }"], ["a.ts", 'el.style.setProperty("--x", "1px");']], []],
    ["used and defined in comments only", [["a.css", "/* var(--y) and --x: 1px; */ .a { width: var(--x); }"]], ["--x"]],
    ["sometimes set, with a fallback", [["a.css", ".a { width: var(--modal-width, 720px); }"]], []],
    ["sometimes set, without a fallback", [["a.css", ".a { width: var(--no-such-width); }"]], ["--no-such-width"]],
  ])("%s", (_what, files, expected) => {
    expect(names(...files)).toEqual(expected);
  });

  it("gives the line in the file, comments counted", () => {
    expect(undefinedVars([{ name: "a.css", text: "/* one\n two */\n.a { width: var(--x); }" }])).toEqual([
      { file: "a.css", line: 3, name: "--x" },
    ]);
  });
});

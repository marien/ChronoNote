import { describe, expect, it } from "vitest";

const TESTS = import.meta.glob("./**/*.test.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** fast-check 5 runs every property asynchronously: `fc.assert(...)` without `await` lets the test end, green, before
 * anything was tried. */
describe("property tests", () => {
  it("await every fc.assert", () => {
    const asserts = Object.entries(TESTS)
      .filter(([file]) => !file.includes("propertyTests.guard"))
      .flatMap(([file, text]) =>
        text
          .split("\n")
          .filter((line) => line.includes("fc.assert("))
          .map((line) => `${file}: ${line.trim()}`),
      );
    expect(asserts.length).toBeGreaterThan(30);
    expect(asserts.filter((a) => !a.includes("await fc.assert("))).toEqual([]);
  });
});

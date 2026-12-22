// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordSave, saveFigures } from "./saveFigures";

const day = (d: number) => new Date(2026, 11, d, 12);

describe("save figures (§552)", () => {
  beforeEach(() => localStorage.clear());

  it("adds up the days and keeps the slowest", () => {
    recordSave({ ms: 12.4 }, day(20));
    recordSave({ ms: 41 }, day(21));
    recordSave({ ms: 8 }, day(22));
    recordSave("failed", day(22));
    expect(saveFigures(day(22))).toEqual({ saves: 3, failed: 1, slowestMs: 41 });
  });

  it("forgets what is older than 30 days", () => {
    recordSave({ ms: 900 }, new Date(2026, 10, 22, 12));
    recordSave({ ms: 10 }, new Date(2026, 10, 23, 12));
    expect(saveFigures(day(22))).toEqual({ saves: 1, failed: 0, slowestMs: 10 });
    recordSave({ ms: 5 }, day(22));
    expect(Object.keys(JSON.parse(localStorage.getItem("chrononote.saveFigures")!))).toEqual(["2026-11-23", "2026-12-22"]);
  });

  it("survives damaged or refused storage", () => {
    localStorage.setItem("chrononote.saveFigures", '{"2026-12-22":[1,"x"],"2026-12-21":null}');
    expect(saveFigures(day(22))).toEqual({ saves: 0, failed: 0, slowestMs: 0 });
    localStorage.setItem("chrononote.saveFigures", "{");
    recordSave({ ms: 3 }, day(22));
    expect(saveFigures(day(22)).saves).toBe(1);

    const refused = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => recordSave({ ms: 3 }, day(22))).not.toThrow();
    refused.mockRestore();
  });
});

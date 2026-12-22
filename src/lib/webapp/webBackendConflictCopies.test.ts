import { beforeEach, describe, expect, it } from "vitest";
import { WebBackend } from "./webBackend";
import { installIdbStub } from "../testing/idbStub";

describe("conflict copies in the web app (§552)", () => {
  let backend: WebBackend;
  beforeEach(() => {
    installIdbStub();
    backend = new WebBackend("0.41.0");
  });

  it("lists, reads and trashes a copy, which can then come back like any deleted note", async () => {
    await backend.invoke("write_conflict_copy", { name: "2026-12-20-101500.txt", content: "# Call\nmine\n" });
    await backend.invoke("write_conflict_copy", { name: "2026-12-21-101500.txt", content: "later\n" });
    expect(await backend.invoke("list_conflict_copies", {})).toEqual([
      { name: "2026-12-21-101500.txt", filename: "2026-12-21.txt", savedMs: 0, firstLine: "later" },
      { name: "2026-12-20-101500.txt", filename: "2026-12-20.txt", savedMs: 0, firstLine: "# Call" },
    ]);
    expect(await backend.invoke("read_conflict_copy", { name: "2026-12-20-101500.txt" })).toBe("# Call\nmine\n");

    await backend.invoke("trash_conflict_copy", { name: "2026-12-20-101500.txt" });
    expect(await backend.invoke("list_conflict_copies", {})).toHaveLength(1);
    const trash = (await backend.invoke("list_trash", {})) as { originalFilename: string }[];
    expect(trash.map((x) => x.originalFilename)).toEqual(["2026-12-20.txt"]);
    await expect(backend.invoke("trash_conflict_copy", { name: "2026-12-20-101500.txt" })).rejects.toThrow("not found");
  });

  it("counts its notes and has no backups", async () => {
    await backend.invoke("write_note", { filename: "2026-12-20.txt", content: "x" });
    expect(await backend.invoke("check_notes", {})).toEqual({ noteCount: 1, unreadable: [], agendaMs: null });
    expect(await backend.invoke("list_backups", {})).toEqual([]);
  });
});

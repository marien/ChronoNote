import { test, expect, type Page } from "@playwright/test";
import type { MockSeed } from "../../src/lib/testing/mockBackend";
import { activeTabContent, editor, mockNote, parkMouse, seedApp, tab, toast, REFERENCE_INSTANT } from "./helpers";

/** §551 (daily backup, restore) and §552 (Health, kept conflict copies, the status bar's one item). */
const DAY = 24 * 60 * 60 * 1000;
const NOW = REFERENCE_INSTANT.getTime();
const A = "2026-01-05.txt";
const B = "2026-01-06.txt";
const C = "2026-01-07.txt";

const settings = (page: Page) => page.locator(".settings-modal-card, .settings-page");
const health = (page: Page) => settings(page).getByTestId("health");

async function openNotesAndSync(page: Page) {
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+Comma");
  await settings(page).getByRole("tab", { name: "Notes & sync", exact: true }).click();
}

test.describe("backup in Settings", () => {
  test("Back up now makes one and says when, how many and that it was checked", async ({ page }) => {
    await seedApp(page, { seed: { notes: { [A]: "one\n", [B]: "two\n" } } });
    await openNotesAndSync(page);
    const section = settings(page).getByTestId("backup-section");
    await expect(section).toContainText("No backup yet");
    await section.getByRole("button", { name: "Back up now" }).click();
    await expect(toast(page)).toHaveText("Backup made and checked");
    await expect(section.getByRole("status")).toContainText(/Today 09:00.* · \d+ notes · checked/);
  });

  test("a second folder can be chosen and removed again", async ({ page }) => {
    await seedApp(page, { seed: { notes: { [A]: "one\n" } } });
    await openNotesAndSync(page);
    const section = settings(page).getByTestId("backup-section");
    await page.evaluate(() => {
      window.__CHRONO_MOCK__!.nextDialogResult = "D:\\Backups";
    });
    await section.getByRole("button", { name: "Browse…" }).click();
    await expect(section).toContainText("D:\\Backups");
    await section.getByRole("button", { name: "Remove" }).click();
    await expect(section).toContainText("Optional: another drive");
  });
});

test.describe("restoring", () => {
  const seed: MockSeed = {
    notes: { [A]: "one\nchanged\n", [C]: "new since\n" },
    session: { openTabs: [A], activeTab: A },
    backups: [
      { savedMs: NOW - DAY, notes: { [A]: "one\ntwo\nthree\n", [B]: "lost\n" } },
      { savedMs: NOW - 2 * DAY, notes: { [A]: "one\n" } },
    ],
  };

  async function openRestore(page: Page) {
    await seedApp(page, { seed });
    await openNotesAndSync(page);
    await settings(page).getByRole("button", { name: "Restore…" }).click();
    const dialog = page.getByRole("dialog", { name: "Restore from a backup" });
    await expect(dialog).toBeVisible();
    return dialog;
  }

  test("shows only the notes that differ, and ticks only the missing one", async ({ page }) => {
    const dialog = await openRestore(page);
    const rows = dialog.getByTestId("restore-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Missing");
    await expect(rows.nth(1)).toContainText("2 lines");
    await expect(rows.nth(1)).toContainText("3 lines");
    await expect(rows.nth(0).getByRole("checkbox")).toBeChecked();
    await expect(rows.nth(1).getByRole("checkbox")).not.toBeChecked();
    await expect(dialog).toContainText("not in this backup");

    await dialog.getByRole("button", { name: "Restore 1 note" }).click();
    await expect(dialog).toHaveCount(0);
    expect(await mockNote(page, B)).toBe("lost\n");
    expect(await mockNote(page, A)).toBe("one\nchanged\n");
  });

  test("Compare shows both texts, Escape goes back, and a ticked open note changes in its tab", async ({ page }) => {
    const dialog = await openRestore(page);
    await dialog.getByRole("button", { name: "Compare 2026-01-05" }).click();
    await expect(dialog.getByTestId("restore-then").locator(".changed")).toHaveText(["two", "three"]);
    await expect(dialog.getByTestId("restore-now").locator(".changed")).toHaveText(["changed"]);
    await page.keyboard.press("Escape");
    await expect(dialog.getByTestId("restore-row")).toHaveCount(2);

    await dialog.getByLabel("2026-01-05", { exact: true }).check();
    await dialog.getByRole("button", { name: "Restore 2 notes" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(toast(page)).toHaveText("2 notes restored");
    await expect.poll(() => activeTabContent(page)).toBe("one\ntwo\nthree\n");
    await expect(tab(page, A)).toBeVisible();
  });
});

test.describe("Health", () => {
  test("nothing to do: no item in the status bar, and the page says so", async ({ page }) => {
    await seedApp(page, { seed: { notes: { [A]: "one\n" }, backupStatus: { checkedMs: NOW, sinceMs: NOW, noteCount: 1 } } });
    await expect(page.locator("#stat-health")).toHaveCount(0);
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+k");
    await page.keyboard.type("health");
    await page.keyboard.press("Enter");
    await expect(health(page)).toBeFocused();
    await expect(health(page)).toContainText("readable");
    await expect(health(page)).toContainText("1 note · checked");
    await expect(health(page).locator(".attention")).toHaveCount(0);
  });

  test("a kept conflict copy: status bar, page, putting lines over, trash", async ({ page }) => {
    await seedApp(page, {
      seed: {
        notes: { [A]: "one\nmine\nlast\n" },
        session: { openTabs: [A], activeTab: A },
        conflictCopies: { "2026-01-05-101500.txt": "one\ntheirs\nlast\n" },
      },
    });
    await expect(page.locator("#stat-health")).toContainText("1 conflict copy");
    await page.locator("#stat-health").click();
    await health(page).getByRole("button", { name: "Show" }).click();

    const dialog = page.getByRole("dialog", { name: "Conflict copies" });
    await expect(dialog.getByTestId("conflict-copy")).toContainText("2026-01-05 10:15");
    await dialog.getByRole("button", { name: "Put over" }).click();
    await expect(dialog.getByTestId("note-text").locator(".conflict-line")).toHaveCount(4);
    await expect(dialog).toContainText("Every line of this copy is in the note");
    await expect.poll(() => mockNote(page, A)).toContain("theirs");
    expect(await mockNote(page, A)).toContain("mine");
    expect(await activeTabContent(page)).toBe(await mockNote(page, A));

    await dialog.getByRole("button", { name: "Move to trash" }).click();
    await expect(dialog).toContainText("No conflict copies.");
    await page.keyboard.press("Escape");
    await expect(page.locator("#stat-health")).toHaveCount(0);
  });

  test("the status bar item brings an open Settings window to Health", async ({ page }) => {
    await seedApp(page, {
      seed: { notes: { [A]: "one\n" }, backendKind: "web", conflictCopies: { "2026-01-05-101500.txt": "x\n" } },
    });
    await page.locator("#stat-health").click();
    await expect(health(page)).toBeFocused();
    await expect(health(page).getByText("Backup", { exact: true })).toHaveCount(0); // desktop only
    await parkMouse(page);
  });
});

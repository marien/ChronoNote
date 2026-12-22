import { test, expect, type Page } from "@playwright/test";
import { seedApp, typeInEditor, mockNote } from "./helpers";

/** §548 / §549: a save that fails. The text is tried again, closing asks first, and what still is not saved comes back
 * at the next start. */

const NOTE = "2026-09-07.txt";
const seed = {
  notes: { [NOTE]: "Today\n=====\n" },
  session: { openTabs: [NOTE], activeTab: NOTE },
};

/** Makes the "disk" refuse every note, or accept them again. */
async function lockDisk(page: Page, locked: boolean) {
  await page.evaluate((on) => {
    type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    const mock = window.__CHRONO_MOCK__! as unknown as { invoke: Invoke; realInvoke?: Invoke };
    const real = (mock.realInvoke ??= mock.invoke.bind(mock));
    mock.invoke = on
      ? (cmd, args) =>
          cmd === "write_note" ? Promise.reject("The process cannot access the file (os error 32)") : real(cmd, args)
      : real;
  }, locked);
}

const requestClose = (page: Page) => page.evaluate(() => window.__CHRONO_MOCK__!.emitEvent("tauri://close-requested"));
const destroyed = (page: Page) =>
  page.evaluate(() => window.__CHRONO_MOCK__!.invokeLog.some((e) => e.cmd === "plugin:window|destroy"));

test("a failed save is repeated by itself once the file is free", async ({ page }) => {
  await seedApp(page, { seed });
  await lockDisk(page, true);
  await typeInEditor(page, "\nimportant");
  await expect(page.getByText("Failed to save note")).toBeVisible();
  await lockDisk(page, false);
  await expect.poll(() => mockNote(page, NOTE), { timeout: 10_000 }).toContain("important");
});

test("closing with unsaved text asks; Try again saves it and closes", async ({ page }) => {
  await seedApp(page, { seed });
  await lockDisk(page, true);
  await typeInEditor(page, "\nimportant");
  await requestClose(page);
  const dialog = page.getByRole("dialog", { name: "Not Saved Yet" });
  await expect(dialog).toContainText("2026-09-07");
  await expect(dialog).toContainText("kept on this device");
  await expect(dialog.getByRole("button", { name: "Try again" })).toBeFocused();

  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("status")).toContainText("Still not saved");
  expect(await destroyed(page)).toBe(false);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await destroyed(page)).toBe(false);

  await requestClose(page);
  await expect(dialog).toBeVisible();
  await lockDisk(page, false);
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => destroyed(page)).toBe(true);
  expect(await mockNote(page, NOTE)).toContain("important");
});

test("Close anyway: the text is back in the note at the next start", async ({ page }) => {
  await seedApp(page, { seed });
  await lockDisk(page, true);
  await typeInEditor(page, "\nimportant");
  await requestClose(page);
  await page.getByRole("button", { name: "Close anyway" }).click();
  await expect.poll(() => destroyed(page)).toBe(true);
  expect(await mockNote(page, NOTE)).not.toContain("important");

  await page.reload();
  await expect(page.getByText("Unsaved text from last time is back in 2026-09-07")).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("important");
  expect(await mockNote(page, NOTE)).toContain("important");
});

test.describe("a large removal in OneDrive (§550)", () => {
  test.use({ viewport: { width: 400, height: 800 } });
  const names = Array.from({ length: 12 }, (_, i) => `2026-08-${String(i + 10)}.txt`);

  test("is announced, listed, and kept or moved to the trash", async ({ page }) => {
    await seedApp(page, { seed: { ...seed, backendKind: "web" as const, heldRemovals: names } });
    const bar = page.locator(".info-bar");
    await expect(bar).toContainText("12 notes are missing in OneDrive");
    await bar.getByRole("button", { name: "Review" }).click();
    const dialog = page.getByRole("dialog", { name: "Removed From OneDrive" });
    await expect(dialog).toContainText("2026-08-21");
    await expect(dialog).toContainText("and 4 more");
    for (const name of ["Keep them", "Move to trash", "Cancel"]) {
      const box = await dialog.getByRole("button", { name }).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(400);
    }
    await dialog.getByRole("button", { name: "Keep them" }).click();
    await expect(dialog).toBeHidden();
    await expect(bar).toBeHidden();
  });
});

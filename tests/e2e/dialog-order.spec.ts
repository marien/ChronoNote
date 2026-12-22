import { test, expect, type Locator, type Page } from "@playwright/test";
import { seedApp, editor, modalCard, MODAL_LABELS, currentModal, activeTabContent, todayFilename, tab } from "./helpers";
import { REFERENCE_TODAY } from "../../src/lib/testing/scenarios";

/** C2: Windows order in every dialog: what you came to do first, Cancel last, at the right. The blue button is the one
 * that loses nothing, there is at most one, and Enter and Esc do what they always did. */
async function expectButtons(dialog: Locator, names: (string | RegExp)[], main: string | RegExp) {
  const buttons = dialog.locator(".dialog-buttons .btn, .modal-footer .btn, .versions-actions .btn");
  await expect(buttons).toHaveText(names);
  await expect(dialog.locator(".btn.main")).toHaveCount(1);
  await expect(dialog.locator(".btn.main")).toHaveText(main);
  // Tab follows what you see, and the last one ends at the dialog's right side.
  const boxes = await Promise.all((await buttons.all()).map(async (b) => (await b.boundingBox())!));
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThan(boxes[i - 1].x);
  const card = (await dialog.boundingBox())!;
  const last = boxes[boxes.length - 1];
  expect(card.x + card.width - (last.x + last.width)).toBeLessThanOrEqual(26);
  for (const box of boxes) expect(box.width).toBeGreaterThanOrEqual(87.5);
}

const PLAN = "Daily Standup\n=============\n# one\n";

async function openRename(page: Page): Promise<Locator> {
  await seedApp(page, { seed: { notes: { [todayFilename()]: PLAN } } });
  await editor(page).locator(".cm-line", { hasText: "Daily Standup" }).first().click({ button: "right" });
  await page.locator(".editor-context-menu .editor-context-item", { hasText: "Rename everywhere" }).click();
  const dialog = page.locator(".rename-modal-card");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("button order in dialogs (C2)", () => {
  test("close with open actions: Cancel is blue, has focus, and Enter keeps the tab", async ({ page }) => {
    await seedApp(page, { seed: { notes: { [todayFilename()]: "# open action\n" } } });
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+w");
    const dialog = modalCard(page, MODAL_LABELS.safety);
    await expect(dialog).toBeVisible();
    await expectButtons(dialog, ["Close anyway", "Cancel"], "Cancel");
    await expect(dialog.locator(".btn.main")).toBeFocused();
    await page.keyboard.press("Enter");
    expect(await currentModal(page)).toBe("none");
    await expect(tab(page, todayFilename())).toHaveCount(1);
  });

  test("rename everywhere: Rename is blue, the name field keeps the focus, Esc changes nothing", async ({ page }) => {
    const dialog = await openRename(page);
    await expect(dialog.locator(".rename-input").nth(1)).toBeFocused();
    await dialog.locator(".rename-input").nth(1).fill("Morning Standup");
    await expectButtons(dialog, [/^\s*Rename in 1 note/, "Cancel"], /Rename in 1 note/);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await activeTabContent(page)).toBe(PLAN);
  });

  test("calendar changes: Sync is blue and has focus", async ({ page }) => {
    await seedApp(page, {
      seed: {
        calendarSyncEnabled: true,
        calendarAutoAdd: false,
        notes: { [todayFilename()]: "Budget sync\n===========\n# send it\n" },
        agendaJson: JSON.stringify([{ date: REFERENCE_TODAY, start: "10:00", end: "10:30", title: "Design review" }]),
      },
    });
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+Shift+KeyC");
    const dialog = page.getByRole("dialog", { name: "Calendar changes" });
    await expect(dialog).toBeVisible();
    await expectButtons(dialog, ["Sync", "Cancel"], "Sync");
    await expect(dialog.locator(".btn.main")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await activeTabContent(page)).not.toContain("Design review");
  });

  test("earlier versions: Restore first, Close last", async ({ page }) => {
    await seedApp(page, {
      seed: {
        notes: { [todayFilename()]: PLAN },
        versions: {
          [todayFilename()]: [{ name: "2026-09-07_08-15-00", savedMs: Date.parse("2026-09-07T08:15:00"), sizeBytes: 9, content: "old text\n" }],
        },
      },
    });
    await page.locator("#tab-bar .tab.active").click({ button: "right" });
    await page.locator(".tab-context-menu .tab-context-item", { hasText: "Earlier versions" }).click();
    const dialog = page.locator('.modal-card[role="dialog"]').first();
    await expect(dialog).toBeVisible();
    await expectButtons(dialog, ["Restore this version", "Close"], "Restore this version");
  });
});

test.describe("focus ring (C5)", () => {
  test("Settings opens without a box around its first tab; Tab draws the ring", async ({ page }) => {
    await seedApp(page);
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+Comma");
    const settings = page.locator("main.settings-page");
    await expect(settings).toBeVisible();
    const first = settings.getByRole("tab").first();
    const ring = (el: Element) => {
      const s = getComputedStyle(el);
      return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? "outline" : s.boxShadow;
    };
    expect(await first.evaluate(ring)).toBe("none");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus");
    await expect(focused).toHaveCount(1);
    expect(await focused.evaluate(ring)).not.toBe("none");
  });

  test("the status bar draws the ring inside its buttons", async ({ page }) => {
    await seedApp(page, { seed: { notes: { [todayFilename()]: PLAN } } });
    const help = page.locator(".status-help");
    await page.locator("#stat-open").focus();
    await page.keyboard.press("Tab");
    await help.focus();
    expect(await help.evaluate((el) => getComputedStyle(el).boxShadow)).toMatch(/2px inset|inset/);
    // S2: every item is 24 px high to click, in a bar of the same height as before.
    for (const button of await page.locator("#status-bar button:visible").all()) {
      expect((await button.boundingBox())!.height, (await button.getAttribute("class")) ?? "").toBeGreaterThanOrEqual(24);
    }
    expect((await page.locator("#status-bar").boundingBox())!.height).toBe(25);
  });
});

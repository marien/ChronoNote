import { test, expect } from "@playwright/test";
import { activeTabContent, editor, seedApp, typeInEditor } from "./helpers";

test.beforeEach(async ({ page }) => {
  await seedApp(page, { seed: "empty" });
});

test.describe("dotparen (1.)) & narrow arrow (->)", () => {
  test("-> @dana call renders .glyph-arrow-narrow with \\u2192 and same width as => glyph", async ({ page }) => {
    await typeInEditor(page, "-> @dana call");

    const lines = editor(page).locator(".cm-line");
    const narrowGlyph = lines.nth(0).locator(".glyph-arrow-narrow");
    await expect(narrowGlyph).toHaveCount(1);
    await expect(narrowGlyph).toHaveClass(/\bglyph-followup\b/);
    await expect(narrowGlyph).toHaveText("\u2192");
    await expect(lines.nth(0).locator(".glyph-assignee")).toHaveText("@dana");

    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("=> @sam reply");

    const wideGlyph = lines.nth(1).locator(".glyph-followup");
    await expect(wideGlyph).toHaveCount(1);
    await expect(wideGlyph).not.toHaveClass(/\bglyph-arrow-narrow\b/);
    await expect(wideGlyph).toHaveText("\u2794");

    const narrowBox = await narrowGlyph.boundingBox();
    const wideBox = await wideGlyph.boundingBox();
    expect(narrowBox).not.toBeNull();
    expect(wideBox).not.toBeNull();
    expect(narrowBox!.width).toBeCloseTo(wideBox!.width, 1);
  });

  test("typing 1.) a and pressing Enter continues with 2.) ", async ({ page }) => {
    await typeInEditor(page, "1.) a");
    await page.keyboard.press("Enter");

    expect(await activeTabContent(page)).toBe("1.) a\n2.) ");

    await page.keyboard.type("b");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("plain");

    expect(await activeTabContent(page)).toBe("1.) a\n2.) b\nplain");
  });
});

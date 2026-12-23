import { test, expect, type Page } from "@playwright/test";
import { seedApp, editor, openViaShortcut, todayFilename } from "./helpers";
import type { MockSeed } from "../../src/lib/testing/mockBackend";

/** P1: on every phone screen each control has at least 44 px of height to touch. Measured the way a finger finds it:
 * from the middle of the control up and down for as long as the page answers with that same control. Two controls that
 * overlap therefore show up as one that is too small. Links inside running text are exempt. */
const PHONE = {
  isMobile: true,
  hasTouch: true,
  userAgent:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36",
};

async function tooSmall(page: Page): Promise<string[]> {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => (a.effect?.getTiming().iterations === Infinity ? null : a.finished))),
  );
  return page.evaluate(() => {
    const CONTROL =
      "button, a[href], input, select, textarea, label:has(input), [role=button], [role=option], [role=tab], [role=menuitem], [role=switch]";
    const found: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(CONTROL)) {
      // Note text (the editor, the lines of an older note) is text, and keeps its line height.
      if (el.closest(".cm-editor, .hp-line") || (el.tagName === "A" && el.closest("p, .s-desc, .setting-desc"))) continue;
      if (el.matches("input, [role=switch]") && el.closest("label, [role=option]")) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const x = r.left + r.width / 2;
      const middle = r.top + r.height / 2;
      const own = (y: number) => {
        const hit = document.elementFromPoint(x, y);
        return !!hit && (el.contains(hit) || (hit.contains(el) && hit.matches(CONTROL)));
      };
      if (!own(middle)) continue;
      // Partly behind the edge of something that scrolls: no verdict on its size.
      let clip = { top: 0, bottom: innerHeight };
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (!["auto", "scroll"].includes(getComputedStyle(p).overflowY)) continue;
        const c = p.getBoundingClientRect();
        clip = { top: Math.max(clip.top, c.top), bottom: Math.min(clip.bottom, c.bottom) };
      }
      let top = middle;
      let bottom = middle;
      while (own(top - 0.5)) top -= 0.5;
      while (own(bottom + 0.5)) bottom += 0.5;
      const height = bottom - top;
      const cut = r.top - 5 < clip.top || r.bottom + 5 > clip.bottom;
      if (height >= 43 || (cut && clip.bottom - clip.top < innerHeight)) continue;
      found.push(`${el.tagName.toLowerCase()}.${el.className} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}" ${height}px`);
    }
    return found;
  });
}

const NOTES: Partial<MockSeed> = {
  notes: {
    [todayFilename()]: "Daily Sync\n==========\n# Action by:2026-09-19\n=> @Dana sends the plan\n# Another\n  # Subtask\n",
    "2026-09-14.txt": "Daily Sync\n==========\nv Past action\n# Old one\n",
  },
  session: { openTabs: [todayFilename(), "2026-09-14.txt"], activeTab: todayFilename() },
};

/** Each surface: how to open it from the note. */
const SURFACES: Record<string, (page: Page) => Promise<unknown>> = {
  note: async () => {},
  "symbol bar": async (page) => {
    await editor(page).click();
    await page.locator(".mobile-accessory-bar").waitFor();
  },
  "symbol bar, more": async (page) => {
    await editor(page).click();
    await page.locator('.mobile-accessory-bar > .accessory-btn[aria-expanded="false"]').click();
  },
  actions: (page) => openViaShortcut(page, "ControlOrMeta+Shift+A", "actions"),
  history: (page) => openViaShortcut(page, "ControlOrMeta+Shift+h", "history"),
  "week review": (page) => openViaShortcut(page, "ControlOrMeta+Shift+KeyK", "weekReview"),
  search: async (page) => {
    const search = await openViaShortcut(page, "ControlOrMeta+Shift+f", "search");
    await search.locator(".modal-input").fill("action");
    await search.locator(".modal-star-btn").click();
    await expect(search.locator(".saved-search-chip")).toBeVisible();
  },
  palette: (page) => openViaShortcut(page, "ControlOrMeta+k", "commandPalette"),
  shortcuts: (page) => openViaShortcut(page, "ControlOrMeta+/", "shortcuts"),
  calendar: async (page) => {
    await page.locator(".mobile-title-btn").click();
    await expect(page.locator(".datepicker-pop")).toBeVisible();
  },
  "due date": async (page) => {
    await editor(page).locator(".cm-line", { hasText: "Another" }).click();
    await page.keyboard.press("ControlOrMeta+Shift+d");
    await expect(page.locator(".compact-picker")).toBeVisible();
  },
  "more menu": async (page) => {
    await page.locator(".mobile-more-btn").click();
    await expect(page.locator(".more-actions-pop")).toBeVisible();
  },
  tabs: async (page) => {
    await page.locator(".mobile-tab-drawer-btn").click();
    await expect(page.locator(".mobile-drawer-card")).toBeVisible();
  },
  about: async (page) => {
    const palette = await openViaShortcut(page, "ControlOrMeta+k", "commandPalette");
    await palette.locator(".modal-input").fill(">about");
    await page.keyboard.press("Enter");
    await expect(page.locator('.modal-card[aria-label="About ChronoNote"]')).toBeVisible();
  },
};

for (const viewport of [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
]) {
  test.describe(`touch size on a ${viewport.width}x${viewport.height} phone (P1)`, () => {
    test.use({ viewport, ...PHONE });
    for (const [name, open] of Object.entries(SURFACES)) {
      test(name, async ({ page }) => {
        await seedApp(page, { seed: { backendKind: "web", ...NOTES } });
        await open(page);
        expect(await tooSmall(page)).toEqual([]);
      });
    }

    test("settings, every tab", async ({ page }) => {
      await seedApp(page, { seed: { backendKind: "web", ...NOTES } });
      const settings = await openViaShortcut(page, "ControlOrMeta+,", "settings");
      for (const tab of await settings.locator('[role="tab"]').all()) {
        await tab.click();
        expect(await tooSmall(page), (await tab.textContent()) ?? "").toEqual([]);
      }
    });

    test("the text of a list row is in the middle of the row (§564)", async ({ page }) => {
      const lastWeek = { "2026-09-02.txt": "Team Sync\n=========\n# Prepare the review\n  # With numbers\n=> @Dana sends the plan\n" };
      await seedApp(page, { seed: { backendKind: "web", ...NOTES, notes: { ...NOTES.notes, ...lastWeek } } });
      for (const [key, name] of [["ControlOrMeta+Shift+KeyK", "weekReview"], ["ControlOrMeta+Shift+A", "actions"]] as const) {
        const list = await openViaShortcut(page, key, name);
        await expect(list.locator(".action-row").first()).toBeVisible();
        const off = await list.locator(".action-row").evaluateAll((rows) =>
          rows.map((row) => {
            const middle = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
            return Math.abs(middle(row.querySelector(".modal-item-main")!) - middle(row));
          }),
        );
        expect(Math.max(...off), name).toBeLessThanOrEqual(1);
        await page.keyboard.press("Escape");
        await expect(list).toBeHidden();
      }
    });

    test("Settings has no hints about a tooltip or a right-click (§564)", async ({ page }) => {
      await seedApp(page, { seed: { backendKind: "web", ...NOTES } });
      const settings = await openViaShortcut(page, "ControlOrMeta+,", "settings");
      for (const tab of await settings.locator('[role="tab"]').all()) {
        await tab.click();
        await expect(settings).not.toContainText(/tooltip|right-click/i);
      }
    });

    test("the calendar shows all its days without scrolling", async ({ page }) => {
      await seedApp(page, { seed: { backendKind: "web", ...NOTES } });
      await page.locator(".mobile-title-btn").click();
      const pop = page.locator(".datepicker-pop");
      await expect(pop).toBeVisible();
      await pop.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      const box = (await pop.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(Math.round(box.y + box.height)).toBe(viewport.height);
    });
  });
}

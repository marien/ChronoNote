import { test, expect, type Page } from "@playwright/test";
import { seedApp, editor, setEditorText, modalCard, MODAL_LABELS } from "./helpers";

const settings = (page: Page) => modalCard(page, MODAL_LABELS.settings);
const LONG_LINE =
  "This is a deliberately very long single line of prose that will overflow the editor width many times over so we can tell wrapping apart from not wrapping without any ambiguity at all whatsoever indeed.";

async function openSettings(page: Page) {
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+Comma");
  await expect(settings(page)).toBeVisible();
}

/** Whether the CodeMirror scroller actually overflows horizontally. */
async function scrollsHorizontally(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const s = document.querySelector<HTMLElement>(".cm-scroller")!;
    return s.scrollWidth > s.clientWidth + 1;
  });
}

test.describe("word wrap (§80)", () => {
  test("off by default: a long line scrolls horizontally", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, LONG_LINE);
    expect(await scrollsHorizontally(page)).toBe(true);
    expect(await page.evaluate(() => window.__CHRONO_MOCK__!.wordWrap)).toBe(false);
  });

  test("toggling it on wraps the line, and it persists across a reload", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, LONG_LINE);

    await openSettings(page);
    await page.locator(".settings-modal-card, .settings-page").getByRole("tab", { name: "Editor", exact: true }).click();
    // §127: "Word wrap" is now the "Wrap" segment of the Editor-width control.
    await settings(page).getByRole("radio", { name: "Wrap" }).click();
    await page.keyboard.press("Escape");

    // Wrapped now — no horizontal overflow, and the line occupies several rows.
    await expect.poll(() => scrollsHorizontally(page)).toBe(false);
    const lineHeight = await page.evaluate(
      () => document.querySelector(".cm-line")!.getBoundingClientRect().height,
    );
    expect(lineHeight).toBeGreaterThan(40); // > 2 rows

    expect(await page.evaluate(() => window.__CHRONO_MOCK__!.wordWrap)).toBe(true);

    // Persisted: a fresh boot reads it back and the editor comes up wrapped.
    await page.reload();
    await expect(editor(page)).toBeVisible();
    await setEditorText(page, LONG_LINE);
    expect(await scrollsHorizontally(page)).toBe(false);
  });

  test("seeded on: the editor boots already wrapped", async ({ page }) => {
    await seedApp(page, { seed: { notes: {}, wordWrap: true } });
    await setEditorText(page, LONG_LINE);
    expect(await scrollsHorizontally(page)).toBe(false);
  });

  test("toggling wrap reconfigures in place — same editor element, document intact", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, "line one\nline two\nline three");

    // Tag the current CodeMirror DOM node.
    await page.evaluate(() => {
      (document.querySelector(".cm-editor") as HTMLElement).dataset.wwProbe = "1";
    });

    await openSettings(page);
    await page.locator(".settings-modal-card, .settings-page").getByRole("tab", { name: "Editor", exact: true }).click();
    // §127: "Word wrap" is now the "Wrap" segment of the Editor-width control.
    await settings(page).getByRole("radio", { name: "Wrap" }).click();
    await page.keyboard.press("Escape");

    // Same node (not remounted), same content.
    expect(await page.evaluate(() => document.querySelector(".cm-editor")!.getAttribute("data-ww-probe"))).toBe("1");
    expect(await page.evaluate(() => window.__CHRONO_MOCK__!.debug!.getEditorContent())).toBe(
      "line one\nline two\nline three",
    );
    expect(await scrollsHorizontally(page)).toBe(false); // wrapping is on
  });

  test("continuation lines preserve indentation for action and indented lines (§258)", async ({ page }) => {
    await seedApp(page, { seed: { notes: {}, wordWrap: true } });
    const indentedAction = "  # " + LONG_LINE;
    await setEditorText(page, indentedAction);

    // The line should be marked with cm-line-wrap-indent and style variable --line-indent: 4ch
    const lineInfo = await page.evaluate(() => {
      const line = document.querySelector(".cm-line");
      if (!line) return null;
      return {
        hasWrapIndentClass: line.classList.contains("cm-line-wrap-indent"),
        style: line.getAttribute("style") ?? "",
      };
    });

    expect(lineInfo).not.toBeNull();
    expect(lineInfo!.hasWrapIndentClass).toBe(true);
    expect(lineInfo!.style).toContain("--line-indent: 4ch;");
  });

  test("glyphs stay visible on hanging-indented lines: the negative text-indent must not leak into them (§259)", async ({ page }) => {
    await seedApp(page, { seed: { notes: {}, wordWrap: true } });
    await setEditorText(page, "# open task\nv done task");

    const boxes = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".cm-line .glyph-open, .cm-line .glyph-done")).map((g) => {
        const box = g.getBoundingClientRect();
        const ink = g.firstElementChild!.getBoundingClientRect();
        return { boxLeft: box.left, inkLeft: ink.left, inkRight: ink.right, boxRight: box.right };
      }),
    );
    expect(boxes.length).toBe(2);
    for (const b of boxes) {
      // The character sits inside its own box, not shifted out (and clipped).
      expect(b.inkLeft).toBeGreaterThanOrEqual(b.boxLeft - 0.5);
      expect(b.inkRight).toBeLessThanOrEqual(b.boxRight + 0.5);
    }
  });

  test("glyph and text sit at the same x with word wrap on as with it off (§259)", async ({ page }) => {
    const measure = async (wordWrap: boolean) => {
      await seedApp(page, { seed: { notes: {}, wordWrap } });
      await setEditorText(page, "  # open task\n- bullet item");
      return page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>(".cm-line")).map((line) => {
          const first = line.querySelector<HTMLElement>('[class*="glyph-"]')!;
          const text = [...line.childNodes].find((n) => n.nodeType === 3)!;
          const r = document.createRange();
          r.selectNodeContents(text);
          return { glyph: first.getBoundingClientRect().left, text: r.getBoundingClientRect().left };
        }),
      );
    };
    const off = await measure(false);
    const on = await measure(true);
    expect(on.length).toBe(off.length);
    on.forEach((p, i) => {
      // CodeMirror's own 6px left padding must survive the hanging indent.
      expect(p.glyph).toBeCloseTo(off[i].glyph, 0);
      expect(p.text).toBeCloseTo(off[i].text, 0);
    });
  });

  test("broken visual lines display curved return arrow indicators (§258)", async ({ page }) => {
    await seedApp(page, { seed: { notes: {}, wordWrap: true } });
    await setEditorText(page, LONG_LINE);

    // Should have wrap indicators for the broken visual lines
    await expect.poll(async () => {
      return page.evaluate(() => document.querySelectorAll(".cm-wrap-indicator").length);
    }).toBeGreaterThanOrEqual(1);

    const indicatorInfo = await page.evaluate(() => {
      const indicators = Array.from(document.querySelectorAll<HTMLElement>(".cm-wrap-indicator"));
      return indicators.map((el) => {
        const svg = el.querySelector("svg");
        return {
          hasSvg: svg !== null,
          ariaHidden: el.getAttribute("aria-hidden"),
          left: parseFloat(el.style.left || "0"),
          top: parseFloat(el.style.top || "0"),
        };
      });
    });

    expect(indicatorInfo.length).toBeGreaterThan(0);
    for (const info of indicatorInfo) {
      expect(info.hasSvg).toBe(true);
      expect(info.ariaHidden).toBe("true");
      expect(info.left).toBeGreaterThan(0);
    }
  });

  test("#215: a URL that wraps gets one arrow per broken line, none where the URL ends", async ({ page }) => {
    await page.setViewportSize({ width: 700, height: 600 });
    await seedApp(page, { seed: { notes: {}, wordWrap: true } });
    await setEditorText(
      page,
      "Some words before the link https://example.com/path/to/a/page?query=one&other=two&third=three&fourth=four&fifth=five&sixth=six after it",
    );
    await expect(page.locator(".cm-link")).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => document.querySelectorAll(".cm-wrap-indicator").length)).toBeGreaterThan(0);
    const { indicators, visualLines } = await page.evaluate(() => {
      const line = document.querySelector<HTMLElement>(".cm-line")!;
      const lineHeight = parseFloat(getComputedStyle(line).lineHeight);
      return {
        indicators: document.querySelectorAll(".cm-wrap-indicator").length,
        visualLines: Math.round(line.getBoundingClientRect().height / lineHeight),
      };
    });
    expect(visualLines).toBeGreaterThan(1);
    expect(indicators).toBe(visualLines - 1);
  });

  for (const [name, text] of [
    ["a delegated arrow line", "=> @dana " + LONG_LINE],
    ["a consequence arrow line", "=> # " + LONG_LINE],
    ["an arrow in the middle", "Words before " + "=> @dana " + LONG_LINE],
    ["a topic and a name mid-line", "Talk about (budget) with @dana " + LONG_LINE + " (planning) @erik end"],
    ["a dated arrow line", "# " + LONG_LINE + " => 2026-11-20 and some words after the date to wrap again"],
    // Marien's case: `=> v`, `=> x`, `=> >`, `=> .`, `=> ,` mute the rest of the line (a mark span, like a link's).
    ["a muted consequence (=> v)", "Some words first => v " + LONG_LINE],
    ["a muted consequence (=> x)", "Some words first => x " + LONG_LINE],
    ["a muted consequence (=> >)", "Some words first => > " + LONG_LINE],
    ["a muted consequence (=> .)", "Some words first => . " + LONG_LINE],
    ["a muted consequence (=> ,)", "Some words first => , " + LONG_LINE],
  ] as const) {
    test(`#215: ${name} gets one arrow per broken line`, async ({ page }) => {
      await page.setViewportSize({ width: 700, height: 600 });
      await seedApp(page, { seed: { notes: {}, wordWrap: true } });
      await setEditorText(page, text);
      await expect.poll(() => page.evaluate(() => document.querySelectorAll(".cm-wrap-indicator").length)).toBeGreaterThan(0);
      const { indicators, visualLines } = await page.evaluate(() => {
        const line = document.querySelector<HTMLElement>(".cm-line")!;
        const lineHeight = parseFloat(getComputedStyle(line).lineHeight);
        return {
          indicators: document.querySelectorAll(".cm-wrap-indicator").length,
          visualLines: Math.round(line.getBoundingClientRect().height / lineHeight),
        };
      });
      expect(visualLines).toBeGreaterThan(1);
      expect(indicators).toBe(visualLines - 1);
    });
  }

  test("no wrap indicators or indent classes when word wrap is disabled", async ({ page }) => {
    await seedApp(page, { seed: { notes: {}, wordWrap: false } });
    await setEditorText(page, "  # " + LONG_LINE);

    const count = await page.evaluate(() => {
      return {
        indicators: document.querySelectorAll(".cm-wrap-indicator").length,
        wrapIndentLines: document.querySelectorAll(".cm-line-wrap-indent").length,
      };
    });

    expect(count.indicators).toBe(0);
    expect(count.wrapIndentLines).toBe(0);
  });
});

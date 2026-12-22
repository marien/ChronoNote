import { test, expect } from "@playwright/test";
import { seedApp, editor, setEditorText } from "./helpers";

/** S3: a section title (`===`) is semibold, and that must not move anything: same width per character, same height as
 * an ordinary line. Runs at 100, 125 and 150 % in the Windows layout job. */
test("a section title is semibold without getting wider or higher", async ({ page }) => {
  await seedApp(page, { seed: { occurrenceHint: false } });
  const titles = ["Weekly planning", "Launch (budget)", "1:1 @Priya Shah", "Überblick & größere Themen"];
  await setEditorText(page, titles.map((t) => `${t}\n${"=".repeat(t.length)}\n${t}\n`).join("\n") + "\nSub part\n--------\nSub part");
  await editor(page).locator(".cm-line").last().click();

  const lines = await editor(page).locator(".cm-line").evaluateAll((els) =>
    els.map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return {
        text: el.textContent ?? "",
        width: range.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
        weight: getComputedStyle(el).fontWeight,
        title: el.classList.contains("cm-section-title"),
      };
    }),
  );
  for (const text of titles) {
    const [title, plain] = lines.filter((l) => l.text === text);
    expect(title.title, text).toBe(true);
    expect(title.weight, text).toBe("600");
    expect(plain.weight, text).toBe("400");
    expect(Math.abs(title.width - plain.width), text).toBeLessThanOrEqual(0.1);
    expect(title.height, text).toBe(plain.height);
  }
  for (const sub of lines.filter((l) => l.text === "Sub part")) expect(sub.weight).toBe("400");
});

test("a title keeps its weight while the caret is on it and on its underline", async ({ page }) => {
  await seedApp(page);
  await setEditorText(page, "Weekly planning\n===============\ntext");
  const title = editor(page).locator(".cm-line").first();
  for (const line of [0, 1, 2]) {
    await editor(page).locator(".cm-line").nth(line).click();
    await expect(title).toHaveCSS("font-weight", "600");
  }
});

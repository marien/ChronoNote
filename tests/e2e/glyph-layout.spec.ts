import { test, expect } from "@playwright/test";
import { seedApp, editor, setEditorText, typeInEditor } from "./helpers";

/** §79 — a line carrying a token glyph must be exactly as tall as a plain
 * line. The geometric glyph characters (☐ ☑ ☒ » ➔ •) fall back to a
 * symbol font whose glyph box runs ~1px taller than the editor's line
 * box; the CSS pins the glyph `inline-block` to one line so that can't
 * leak into layout. */
const SAMPLER = [
  "plain reference line, no token",
  "# open action",
  "v done action",
  "x wont-do action",
  "> deferred action",
  "  # indented open action",
  "- bulleted item",
  "=> plain follow-up",
  "=> @dana delegated",
  "Talked to Sam => # consequence action",
  "-> narrow follow-up",
  "-> @dana narrow delegated",
  "Talked to Sam -> # narrow consequence action",
  "! emphasis line",
  "another plain reference line",
].join("\n");

test.describe("glyph line layout", () => {
  test("every glyph line is the same height as a plain line", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, SAMPLER);

    const heights = await page.$$eval(".cm-line", (els) =>
      els.map((el) => Math.round(el.getBoundingClientRect().height * 100) / 100),
    );
    expect(new Set(heights).size).toBe(1);
  });

  test("narrow arrow -> keeps the exact 3ch footprint of =>", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, ["=> follow up", "-> follow up", "== follow up"].join("\n"));

    const layout = await page.evaluate(() => {
      const lines = [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")];
      const arrowRect = (el: HTMLElement) => el.querySelector<HTMLElement>(".glyph-followup")!.getBoundingClientRect();
      const followX = (el: HTMLElement) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let n: Node | null;
        while ((n = w.nextNode())) {
          const i = n.nodeValue!.indexOf("follow");
          if (i !== -1) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + 1);
            return r.getBoundingClientRect().left;
          }
        }
        return NaN;
      };
      const wide = arrowRect(lines[0]);
      const narrow = arrowRect(lines[1]);
      return {
        wideW: wide.width,
        narrowW: narrow.width,
        wideH: wide.height,
        narrowH: narrow.height,
        narrowVsWideX: followX(lines[1]) - followX(lines[0]),
        narrowVsPlainX: followX(lines[1]) - followX(lines[2]),
      };
    });

    expect(Math.abs(layout.narrowW - layout.wideW)).toBeLessThan(0.5);
    expect(Math.abs(layout.narrowH - layout.wideH)).toBeLessThan(0.5);
    expect(Math.abs(layout.narrowVsWideX)).toBeLessThan(0.5);
    expect(Math.abs(layout.narrowVsPlainX)).toBeLessThan(1);
  });

  test("holds even when the glyph renders from a taller fallback font", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, "plain line\n# open action\nplain line");

    // Force the glyph onto Segoe UI Symbol / Emoji — the exact fallback
    // WebView2 uses, and the metrics that caused the bug.
    const heightWithTallFont = await page.evaluate(() => {
      const g = document.querySelector<HTMLElement>(".glyph-open")!;
      g.style.fontFamily = '"Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji"';
      const line = g.closest(".cm-line")!;
      return line.getBoundingClientRect().height;
    });
    const plainHeight = await page.$$eval(
      ".cm-line",
      (els) => els[els.length - 1].getBoundingClientRect().height,
    );
    expect(Math.abs(heightWithTallFont - plainHeight)).toBeLessThan(0.5);
  });

  test("box glyphs share the topic circles' box, start on the token's column, and sit on the text (§87 / §327)", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, ["# open action", "v done", "> deferred", "x wont", "o topic", ". discussed", ", skipped"].join("\n"));

    const rows = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")].map((line) => {
        const ink = line.querySelector<HTMLElement>(".glyph-ink")!;
        const lr = line.getBoundingClientRect();
        const ir = ink.getBoundingClientRect();
        // The first visible character after the glyph widget.
        const widget = ink.closest<HTMLElement>("[class*='glyph-']:not(.glyph-ink)")!;
        let n: Node | null = widget.nextSibling;
        while (n && !(n.textContent ?? "").trim()) n = n.nextSibling;
        const r = document.createRange();
        const text = n!.nodeType === Node.TEXT_NODE ? n! : n!.firstChild!;
        const at = (text.nodeValue ?? "").search(/\S/);
        r.setStart(text, at);
        r.setEnd(text, at + 1);
        const cr = r.getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(line).paddingLeft);
        return {
          left: ir.left - lr.left - pad,
          top: ir.top - lr.top,
          w: ir.width,
          h: ir.height,
          centreVsText: ir.top + ir.height / 2 - (cr.top + cr.height / 2),
          fontSize: parseFloat(getComputedStyle(line).fontSize),
        };
      }),
    );
    expect(rows).toHaveLength(7);
    const [first] = rows;
    for (const r of rows) {
      // §87: on the token's first column; the rest of the cell is the gap.
      expect(Math.abs(r.left)).toBeLessThan(0.5);
      // Squares and circles stand on the same line: the text baseline (§346, Marien: bottom-aligned with a, d, o).
      expect(r.top + r.h).toBeCloseTo(first.top + first.h, 1);
      // On the text: centre within 0.2em of the next character's centre.
      expect(Math.abs(r.centreVsText)).toBeLessThan(0.2 * r.fontSize);
    }
    // The four squares share one size; the three circles share a slightly smaller one (a circle of the same size
    // reads larger).
    const squares = rows.slice(0, 4);
    const circles = rows.slice(4);
    for (const r of squares) expect(r.w).toBeCloseTo(first.w, 1);
    for (const r of circles) {
      expect(r.w).toBeCloseTo(circles[0].w, 1);
      expect(r.w).toBeLessThan(first.w);
      expect(r.w).toBeGreaterThan(first.w * 0.9);
    }
  });

  test("#42: a delegated `@name` / `(topic)` badge doesn't shift text or lengthen the line", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    // Each glyph line paired with its raw equivalent (`== ` and `x ` are
    // the same character width as `=> ` and `# `).
    await setEditorText(
      page,
      [
        "=> @dana chase it now",
        "== @dana chase it now",
        "# (billing) chase it now",
        "x (billing) chase it now",
      ].join("\n"),
    );

    const { assigneeDelta, topicDelta } = await page.evaluate(() => {
      const lines = [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")];
      const xOf = (el: HTMLElement, needle: string) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let n: Node | null;
        while ((n = w.nextNode())) {
          const i = n.nodeValue!.indexOf(needle);
          if (i !== -1) {
            const r = document.createRange();
            r.setStart(n, i);
            r.setEnd(n, i + 1);
            return r.getBoundingClientRect().left;
          }
        }
        return NaN;
      };
      return {
        assigneeDelta: xOf(lines[0], "chase") - xOf(lines[1], "chase"),
        topicDelta: xOf(lines[2], "chase") - xOf(lines[3], "chase"),
      };
    });
    // Text after each badge sits on the same column as the un-glyphed line.
    expect(Math.abs(assigneeDelta)).toBeLessThan(1);
    expect(Math.abs(topicDelta)).toBeLessThan(1);
  });

  test("v0.12 topic pill: hidden parentheses are the padding, so the text after it never moves — idle or being edited", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    // Line 0 is the raw twin ("= " is as wide as the "# " glyph and is not an action, so no pill).
    await setEditorText(page, ["= (billing) chase it now", "# (billing) chase it now"].join("\n"));
    const measure = () =>
      page.evaluate(() => {
        const lines = [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")];
        const xOf = (el: HTMLElement, needle: string) => {
          const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let n: Node | null;
          while ((n = w.nextNode())) {
            const i = n.nodeValue!.indexOf(needle);
            if (i !== -1) {
              const r = document.createRange();
              r.setStart(n, i);
              r.setEnd(n, i + 1);
              return r.getBoundingClientRect().left;
            }
          }
          return NaN;
        };
        const paren = lines[1].querySelector<HTMLElement>(".glyph-topic-paren");
        const pill = lines[1].querySelector<HTMLElement>(".glyph-topic");
        return {
          delta: xOf(lines[1], "chase") - xOf(lines[0], "chase"),
          parenColor: paren ? getComputedStyle(paren).color : "",
          italic: pill ? getComputedStyle(pill).fontStyle : "",
          border: pill ? getComputedStyle(pill).borderTopColor : "",
          radius: pill ? getComputedStyle(pill).borderTopLeftRadius : "",
          editing: !!lines[1].querySelector(".glyph-topic-editing"),
        };
      });

    // Caret on the raw line: the pill is idle.
    await page.keyboard.press("ControlOrMeta+Home");
    await expect.poll(async () => (await measure()).editing).toBe(false);
    const idle = await measure();
    expect(Math.abs(idle.delta)).toBeLessThan(1);
    expect(idle.parenColor).toBe("rgba(0, 0, 0, 0)"); // transparent
    expect(idle.italic).toBe("normal");
    expect(idle.radius).toBe("4px");

    // §422: the caret on the pill's line but away from the pill (its end): still idle, parentheses hidden.
    await page.keyboard.press("ControlOrMeta+End");
    // Deliberate: asserts nothing happens for 250 ms (parens stay hidden and any colour transition does not appear)
    await page.waitForTimeout(250);
    const onLine = await measure();
    expect(onLine.editing).toBe(false);
    expect(onLine.parenColor).toBe("rgba(0, 0, 0, 0)");

    // Hovering the pill does not show them either.
    await page.locator(".cm-line").nth(1).locator(".glyph-topic").hover();
    // Deliberate: asserts nothing happens for 250 ms (hovering the pill does not reveal parens)
    await page.waitForTimeout(250);
    expect((await measure()).parenColor).toBe("rgba(0, 0, 0, 0)");

    // Caret right before the pill (two Home presses to reach col 0, then one step past the atomic `# ` glyph): the parentheses show, and nothing moved.
    await page.keyboard.press("Home");
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await measure()).editing).toBe(true);
    await expect.poll(async () => (await measure()).parenColor).not.toBe("rgba(0, 0, 0, 0)");
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getComputedTiming?.().iterations !== Infinity)
          .map((a) => a.finished),
      ),
    );
    const editing = await measure();
    expect(Math.abs(editing.delta)).toBeLessThan(1);
    expect(editing.parenColor).not.toBe("rgba(0, 0, 0, 0)");
    // The pill looks the same, apart from the parentheses.
    expect(editing.border).toBe(idle.border);

    // Right after the pill (past `)`): still shown; one more step into the text: hidden again.
    for (let i = 0; i < "(billing)".length; i++) await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await measure()).editing).toBe(true);
    await page.keyboard.press("ArrowRight");
    await expect.poll(async () => (await measure()).editing).toBe(false);
  });

  test("§422 review: a selection over a pill shows its parentheses, on every line it spans", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    // (A line has at most one topic pill: the grammar only reads the first `(topic)` after an action symbol.)
    await setEditorText(page, ["# (billing) chase it", "# (budget) middle line", "plain line", "# (other) next"].join("\n"));
    const editingCount = () => page.locator(".glyph-topic-editing").count();

    // A caret away from every pill: none show.
    await editor(page).locator(".cm-line").nth(2).click();
    await expect.poll(editingCount).toBe(0);

    // Select from the end of the first line into the last one: the pill on the middle line, which neither end of the
    // selection touches, shows too; the first line's pill is not covered (the selection starts after it).
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("End");
    await page.keyboard.press("ControlOrMeta+Shift+End");
    await expect.poll(editingCount).toBe(2);
    await expect(page.locator(".cm-line").nth(1).locator(".glyph-topic-editing")).toHaveText("(budget)");

    // Select all: every pill.
    await page.keyboard.press("ControlOrMeta+a");
    await expect.poll(editingCount).toBe(3);

    // Back to a caret on the plain line: none.
    await editor(page).locator(".cm-line").nth(2).click();
    await expect.poll(editingCount).toBe(0);
  });

  test("the glyph sits at the column its token started at, not centred in the cell (§87 / #16)", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, "# open action\n  # indented open\nplain line");

    const { unindented, indented, oneCh } = await page.evaluate(() => {
      const lines = [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")];
      // x of column 0, measured from the plain line's first character.
      const t = lines[2].firstChild!;
      const r = document.createRange();
      r.setStart(t, 0);
      r.setEnd(t, 1);
      const col0 = r.getBoundingClientRect();
      const g0 = lines[0].querySelector<HTMLElement>(".glyph-open")!.getBoundingClientRect();
      const gi = lines[1].querySelector<HTMLElement>(".glyph-open")!.getBoundingClientRect();
      return {
        unindented: g0.left - col0.left,
        indented: gi.left - col0.left,
        oneCh: col0.width,
      };
    });
    // Unindented glyph starts flush with column 0 (same x as a plain char).
    expect(Math.abs(unindented)).toBeLessThan(1);
    // Indented glyph starts exactly two spaces in — the indentation is
    // real, untouched whitespace.
    expect(Math.abs(indented - 2 * oneCh)).toBeLessThan(1.5);
  });

  test("#93: the caret after an open glyph with no following text sits past the trailing space, not against the shrunk checkbox", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    // A reference x for "end of a real 2-character cell": two plain
    // characters, measured independent of any glyph/transform. This is
    // where the caret *should* land after `# ` — comparing against the
    // glyph's own (possibly transformed) box would be circular, since
    // CodeMirror measures the caret off that same widget node.
    await setEditorText(page, "AA");
    const refRight = await page.evaluate(() => {
      const t = document.querySelector(".cm-line")!.firstChild!;
      const r = document.createRange();
      r.setStart(t, 0);
      r.setEnd(t, 2);
      return r.getBoundingClientRect().right;
    });

    await typeInEditor(page, "# ", { clear: true });
    // CodeMirror's cursor overlay can briefly report a stale position (still
    // at column 0) right after the last keystroke before it settles — a real
    // race caught in CI, not a rendering difference; poll instead of a
    // single read.
    await expect
      .poll(async () => {
        const cursorLeft = await page.evaluate(
          () => document.querySelector<HTMLElement>(".cm-cursor-primary")!.getBoundingClientRect().left,
        );
        return Math.abs(cursorLeft - refRight);
      })
      .toBeLessThan(1.5);
  });

  test("find exact pixel edges of action box vs topic circle", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(
      page,
      [
        "# Action Open",
        "v Action Done",
        "> Action Progress",
        "o Topic Open",
        ". Topic Done",
        ", Topic Skipped",
      ].join("\n"),
    );

    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());

    const line1 = page.locator(".cm-line").nth(0);
    const line2 = page.locator(".cm-line").nth(3); // Line 4 is 'o Topic Open'

    const line1Buf = await line1.screenshot();
    const line2Buf = await line2.screenshot();

    const scan = await page.evaluate(async ({ b1, b2, cellEnd }) => {
      function getInkPixels(base64: string) {
        return new Promise<{ topY: number; bottomY: number; leftX: number; rightX: number; w: number; h: number }>((resolve) => {
          const img = new Image();
          img.src = "data:image/png;base64," + base64;
          img.onload = () => {
            const canvas = document.createElement("canvas");
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(img, 0, 0);
            const d = ctx.getImageData(0, 0, img.width, img.height).data;
            let topY = 999, bottomY = -1, leftX = 999, rightX = -1;
            // Scan only the glyph's own 2ch cell (6px line padding + 2ch);
            // the text starts right after it, and ClearType's coloured
            // fringes on the letters would otherwise count as glyph ink.
            for (let y = 0; y < img.height; y++) {
              for (let x = 0; x < cellEnd; x++) {
                const idx = (y * img.width + x) * 4;
                const r = d[idx], g = d[idx+1], b = d[idx+2];
                // §328: open actions and open topics are red in Color mode;
                // the text next to them is not.
                if (r > 150 && g < 140 && b < 140) {
                  if (y < topY) topY = y;
                  if (y > bottomY) bottomY = y;
                  if (x < leftX) leftX = x;
                  if (x > rightX) rightX = x;
                }
              }
            }
            resolve({ topY, bottomY, leftX, rightX, w: rightX - leftX + 1, h: bottomY - topY + 1 });
          };
        });
      }

      const box1 = await getInkPixels(b1);
      const circle2 = await getInkPixels(b2);

      return {
        box1,
        circle2,
        topDiff: circle2.topY - box1.topY,
      };
    }, {
      b1: line1Buf.toString("base64"),
      b2: line2Buf.toString("base64"),
      cellEnd: await line1.evaluate((el) => {
        const g = el.querySelector<HTMLElement>(".glyph-open")!;
        // The screenshot is in device pixels (1.5x at 150% scaling).
        return Math.floor((g.getBoundingClientRect().right - el.getBoundingClientRect().left) * window.devicePixelRatio);
      }),
    });

    // One CSS pixel of rounding, in device pixels: 1 at 100%, 2 at 150%.
    const tolerance = Math.max(1, Math.ceil(await page.evaluate(() => window.devicePixelRatio)));
    // Tops within a pixel: the circle (0.66em) is a little smaller than the box (0.70em, §346), both on the baseline.
    expect(Math.abs(scan.topDiff)).toBeLessThanOrEqual(tolerance);
    // Ink width differs by the same small amount.
    expect(Math.abs(scan.circle2.w - scan.box1.w)).toBeLessThanOrEqual(tolerance);
  });

  test("verify bottom of action and agenda topic glyphs touches the d baseline", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    // Switch to dark theme to match user's screenshot environment
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
    });

    await setEditorText(
      page,
      [
        "test",
        "====",
        "o d to be discussed => # jksas",
        ". d discussed",
        ", d did not discuss",
        "# d open action",
        "v d done action",
        "x d cancelled action",
        "> d deferred action",
      ].join("\n"),
    );
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await expect(page.locator(".cm-editor")).not.toHaveClass(/cm-focused/);
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));

    const content = page.locator(".cm-content");
    const buf = await content.screenshot();

    const contentBox = await content.boundingBox();

    const analysis = await page.evaluate(async ({ base64, cBox }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + base64;
      await new Promise((r) => (img.onload = r));
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;

      function getInkBottom(box: DOMRect) {
        // The screenshot is in device pixels; boxes are CSS pixels (differs at 125-150% scaling).
        const s = window.devicePixelRatio;
        const x0 = Math.max(0, Math.floor((box.left - cBox.x) * s));
        const x1 = Math.min(img.width - 1, Math.ceil((box.right - cBox.x) * s));
        const y0 = Math.max(0, Math.floor((box.top - cBox.y) * s));
        const y1 = Math.min(img.height - 1, Math.ceil((box.bottom - cBox.y) * s));

        let bottomY = -1;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const idx = (y * img.width + x) * 4;
            const r = d[idx], g = d[idx + 1], b = d[idx + 2], a = d[idx + 3];
            if (a > 50 && (r > 60 || g > 60 || b > 60)) {
              if (y > bottomY) bottomY = y;
            }
          }
        }
        return { x0, x1, y0, y1, bottomY };
      }

      const lines = document.querySelectorAll(".cm-line");
      const results: any[] = [];

      for (let i = 2; i < lines.length; i++) {
        const line = lines[i];
        const text = (line as HTMLElement).innerText;

        const glyph = line.querySelector('[class*="glyph-"]');
        const glyphInk = glyph?.querySelector(".glyph-ink") || glyph;

        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let n: Node | null, dBox: DOMRect | null = null;
        while ((n = walker.nextNode())) {
          const idx = n.nodeValue!.indexOf("d");
          if (idx !== -1) {
            const r = document.createRange();
            r.setStart(n, idx);
            r.setEnd(n, idx + 1);
            dBox = r.getBoundingClientRect();
            break;
          }
        }

        let consequenceInk: Element | null = null;
        const allGlyphs = line.querySelectorAll('[class*="glyph-"]');
        if (allGlyphs.length > 1) {
          const last = allGlyphs[allGlyphs.length - 1];
          consequenceInk = last.querySelector(".glyph-ink") || last;
        }

        const glyphScan = glyphInk ? getInkBottom(glyphInk.getBoundingClientRect()) : null;
        const dScan = dBox ? getInkBottom(dBox) : null;
        const conseqScan = consequenceInk ? getInkBottom(consequenceInk.getBoundingClientRect()) : null;

        results.push({
          lineIndex: i,
          text,
          glyphBottom: glyphScan ? glyphScan.bottomY : -1,
          dBottom: dScan ? dScan.bottomY : -1,
          diff: glyphScan && dScan ? glyphScan.bottomY - dScan.bottomY : null,
          consequenceBottom: conseqScan ? conseqScan.bottomY : -1,
          consequenceDiff: conseqScan && dScan ? conseqScan.bottomY - dScan.bottomY : null,
        });
      }

      return results;
    }, { base64: buf.toString("base64"), cBox: contentBox! });

    for (const r of analysis) {
      if (r.diff !== null) {
        // Must align with the baseline of 'd' within 1px (anti-aliasing tolerance)
        expect(Math.abs(r.diff)).toBeLessThanOrEqual(1);
      }
      if (r.consequenceDiff != null) {
        expect(Math.abs(r.consequenceDiff)).toBeLessThanOrEqual(1);
      }
    }
  });

  test("baseline alignment is preserved across all supported line heights", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await page.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "dark");
    });

    const testLines = [
      "o d to be discussed => # jksas",
      ". d discussed",
      ", d did not discuss",
      "# d open action",
      "v d done action",
    ].join("\n");

    const lineHeights = [1.3, 1.4, 1.5, 1.6, 1.7, 1.8];

    for (const lh of lineHeights) {
      await page.evaluate((val) => {
        document.documentElement.style.setProperty("--editor-line-height", val.toString());
      }, lh);
      await setEditorText(page, testLines);
      await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
      await expect(page.locator(".cm-editor")).not.toHaveClass(/cm-focused/);
      await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));

      const content = page.locator(".cm-content");
      const buf = await content.screenshot();
      const contentBox = await content.boundingBox();

      const diffs = await page.evaluate(async ({ base64, cBox }) => {
        const img = new Image();
        img.src = "data:image/png;base64," + base64;
        await new Promise((r) => (img.onload = r));
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const d = ctx.getImageData(0, 0, img.width, img.height).data;

        function getInkBottom(box: DOMRect) {
          const s = window.devicePixelRatio;
          const x0 = Math.max(0, Math.floor((box.left - cBox.x) * s));
          const x1 = Math.min(img.width - 1, Math.ceil((box.right - cBox.x) * s));
          const y0 = Math.max(0, Math.floor((box.top - cBox.y) * s));
          const y1 = Math.min(img.height - 1, Math.ceil((box.bottom - cBox.y) * s));

          let bottomY = -1;
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              const idx = (y * img.width + x) * 4;
              const r = d[idx], g = d[idx + 1], b = d[idx + 2], a = d[idx + 3];
              if (a > 50 && (r > 60 || g > 60 || b > 60)) {
                if (y > bottomY) bottomY = y;
              }
            }
          }
          return bottomY;
        }

        const lines = document.querySelectorAll(".cm-line");
        const res: number[] = [];

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const glyph = line.querySelector('[class*="glyph-"]');
          const glyphInk = glyph?.querySelector(".glyph-ink") || glyph;

          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          let n: Node | null, dBox: DOMRect | null = null;
          while ((n = walker.nextNode())) {
            const idx = n.nodeValue!.indexOf("d");
            if (idx !== -1) {
              const r = document.createRange();
              r.setStart(n, idx);
              r.setEnd(n, idx + 1);
              dBox = r.getBoundingClientRect();
              break;
            }
          }

          if (glyphInk && dBox) {
            const gBottom = getInkBottom(glyphInk.getBoundingClientRect());
            const dBottom = getInkBottom(dBox);
            if (gBottom !== -1 && dBottom !== -1) {
              res.push(gBottom - dBottom);
            }
          }
        }
        return res;
      }, { base64: buf.toString("base64"), cBox: contentBox! });

      for (const diff of diffs) {
        expect(Math.abs(diff)).toBeLessThanOrEqual(1);
      }
    }
  });

  test("the discussed dot is part of the circle itself, in the editor and in drawers (no separately placed dot)", async ({ page }) => {
    // A dot positioned on its own snapped to other device pixels than the ring at 125%/150% scaling and sat
    // off-centre, so the same glyph looked different in the editor and in the Shortcuts legend.
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, ["Talk", "====", ". discussed topic", "plain line"].join("\n"));
    await page.locator(".cm-line").last().click();
    const look = (sel: string) =>
      page.locator(sel).first().evaluate((el) => ({
        bg: getComputedStyle(el).backgroundImage,
        after: getComputedStyle(el, "::after").content,
      }));
    const ed = await look(".cm-line .glyph-topic-done .glyph-ink");
    expect(ed.bg).toContain("radial-gradient");
    expect(ed.after).toBe("none");

    await page.keyboard.press("Control+Slash");
    const lg = await look(".item-tag .glyph-topic-done");
    expect(lg.bg).toContain("radial-gradient");
    expect(lg.after).toBe("none");
  });
});


/** §421: a due date is drawn on its own text: `by:` becomes a flag over its own three cells and one outline surrounds
 * the flag and the date. Nothing is replaced, so the line keeps its width (the text after it stays on the column it
 * has in a line without the token), its height (at every editor font size) and its baseline (the date digits sit
 * exactly where they would without the outline), and moving the caret onto or off the line changes nothing. */
test.describe("due date drawn in place (§421)", () => {
  const DUE = "# send the report by:2026-10-30 tail";
  const RAW = "# send the report bx:2026-10-30 tail"; // the same characters, not a due date

  const measure = () => {
    const lines = [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")];
    const rectOf = (el: HTMLElement, needle: string) => {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n: Node | null;
      while ((n = w.nextNode())) {
        const i = n.nodeValue!.indexOf(needle);
        if (i !== -1) {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          return r.getBoundingClientRect();
        }
      }
      return null;
    };
    const top0 = lines[0].getBoundingClientRect().top;
    const top1 = lines[1].getBoundingClientRect().top;
    return {
      dueElements: lines[0].querySelectorAll(".cm-due").length,
      dueText: lines[0].querySelector(".cm-due")?.textContent ?? "",
      flags: lines[0].querySelectorAll(".cm-due .cm-due-flag").length,
      tailDelta: rectOf(lines[0], "tail")!.left - rectOf(lines[1], "tail")!.left,
      digitDeltaX: rectOf(lines[0], "-10-30")!.left - rectOf(lines[1], "-10-30")!.left,
      baselineDelta: rectOf(lines[0], "-10-30")!.bottom - top0 - (rectOf(lines[1], "-10-30")!.bottom - top1),
      dueLineHeight: lines[0].getBoundingClientRect().height,
      plainLineHeight: lines[2].getBoundingClientRect().height,
      lastTop: lines[lines.length - 1].getBoundingClientRect().top,
    };
  };
  const settle = (page: import("@playwright/test").Page) =>
    page.evaluate(() => new Promise((r) => setTimeout(r, 50)));

  test("keeps the line's width, height and baseline, as one outline, at every font size", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, [DUE, RAW, "plain line", "last line"].join("\n"));
    await editor(page).locator(".cm-line").last().click();

    for (const px of [11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24]) {
      await page.evaluate((size) => {
        document.querySelector<HTMLElement>(".cm-editor")!.style.setProperty("--editor-font-size", `${size}px`);
      }, px);
      await settle(page);
      const m = await page.evaluate(measure);
      expect(m.dueElements, `${px}px: one outline element`).toBe(1);
      expect(m.dueText, `${px}px: the whole token, unchanged`).toBe("by:2026-10-30");
      expect(m.flags, `${px}px: one flag`).toBe(1);
      expect(Math.abs(m.tailDelta), `${px}px: text after the date`).toBeLessThan(0.05);
      expect(Math.abs(m.digitDeltaX), `${px}px: the digits' column`).toBeLessThan(0.05);
      expect(Math.abs(m.baselineDelta), `${px}px: the digits' baseline`).toBeLessThan(0.05);
      expect(m.dueLineHeight, `${px}px line height`).toBe(m.plainLineHeight);
    }
  });

  test("nothing moves when the caret enters or leaves the line", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, [DUE, RAW, "plain line", "a", "b", "last line"].join("\n"));
    for (const px of [12, 16, 20]) {
      await page.evaluate((size) => {
        document.querySelector<HTMLElement>(".cm-editor")!.style.setProperty("--editor-font-size", `${size}px`);
      }, px);
      await settle(page);
      await editor(page).locator(".cm-line").last().click();
      await page.keyboard.press("ControlOrMeta+End");
      await settle(page);
      const off = await page.evaluate(measure);

      await page.keyboard.press("ControlOrMeta+Home");
      await settle(page);
      const on = await page.evaluate(measure);
      expect(on.dueElements, `${px}px: drawn the same on the caret line`).toBe(1);
      expect(on.lastTop, `${px}px: lines below stay put`).toBe(off.lastTop);
      expect(Math.abs(on.tailDelta), `${px}px: line end stays put`).toBeLessThan(0.05);

      await page.keyboard.press("ArrowDown");
      await settle(page);
      const back = await page.evaluate(measure);
      expect(back.lastTop, `${px}px: lines below stay put after leaving`).toBe(off.lastTop);
    }
  });
});


/** §428: a forward link is drawn on its own text: `(>` or `(<` becomes an arrow over its two cells, `#` becomes a
 * dot, and one outline surrounds the pill. Nothing is replaced: width, height, and baseline remain byte-for-byte
 * identical to plain text at every font size and display scaling. */
test.describe("forward links drawn in place (§428)", () => {
  const FWD = "# send the report (>2026-10-30#Weekly Sync) tail";
  const RAW = "# send the report (?2026-10-30#Weekly Sync) tail"; // the same characters, not a forward link

  const measure = () => {
    const lines = [...document.querySelectorAll<HTMLElement>(".cm-editor .cm-line")];
    const rectOf = (el: HTMLElement, needle: string) => {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n: Node | null;
      while ((n = w.nextNode())) {
        const i = n.nodeValue!.indexOf(needle);
        if (i !== -1) {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          return r.getBoundingClientRect();
        }
      }
      return null;
    };
    const top0 = lines[0].getBoundingClientRect().top;
    const top1 = lines[1].getBoundingClientRect().top;
    return {
      fwdElements: lines[0].querySelectorAll(".cm-fwd-link").length,
      fwdText: lines[0].querySelector(".cm-fwd-link")?.textContent ?? "",
      dirs: lines[0].querySelectorAll(".cm-fwd-link .cm-fwd-dir").length,
      seps: lines[0].querySelectorAll(".cm-fwd-link .cm-fwd-sep").length,
      parens: lines[0].querySelectorAll(".cm-fwd-link .cm-fwd-paren").length,
      tailDelta: rectOf(lines[0], "tail")!.left - rectOf(lines[1], "tail")!.left,
      digitDeltaX: rectOf(lines[0], "-10-30")!.left - rectOf(lines[1], "-10-30")!.left,
      baselineDelta: rectOf(lines[0], "-10-30")!.bottom - top0 - (rectOf(lines[1], "-10-30")!.bottom - top1),
      fwdLineHeight: lines[0].getBoundingClientRect().height,
      plainLineHeight: lines[2].getBoundingClientRect().height,
      lastTop: lines[lines.length - 1].getBoundingClientRect().top,
      isEditing: !!lines[0].querySelector(".cm-fwd-editing"),
    };
  };
  const settle = (page: import("@playwright/test").Page) =>
    page.evaluate(() => new Promise((r) => setTimeout(r, 50)));

  test("keeps the line's width, height and baseline, as one outline, at every font size", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, [FWD, RAW, "plain line", "last line"].join("\n"));
    await editor(page).locator(".cm-line").last().click();

    for (const px of [11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 24]) {
      await page.evaluate((size) => {
        document.querySelector<HTMLElement>(".cm-editor")!.style.setProperty("--editor-font-size", `${size}px`);
      }, px);
      await settle(page);
      const m = await page.evaluate(measure);
      expect(m.fwdElements, `${px}px: one outline element`).toBe(1);
      expect(m.fwdText, `${px}px: the whole token, unchanged`).toBe("(>2026-10-30#Weekly Sync)");
      expect(m.dirs, `${px}px: one dir arrow`).toBe(1);
      expect(m.seps, `${px}px: one sep dot`).toBe(1);
      expect(m.parens, `${px}px: one paren`).toBe(1);
      // 0.1px, not the due date's 0.05: the pill splits its text into more runs than the raw line, and Chrome rounds
      // each run's advance, which left 1/16px on the Linux runner's font at 17px (0.06-0.13px seen locally). Not visible.
      expect(Math.abs(m.tailDelta), `${px}px: text after the forward link`).toBeLessThan(0.1);
      expect(Math.abs(m.digitDeltaX), `${px}px: the digits' column`).toBeLessThan(0.1);
      expect(Math.abs(m.baselineDelta), `${px}px: the digits' baseline`).toBeLessThan(0.05);
      expect(m.fwdLineHeight, `${px}px line height`).toBe(m.plainLineHeight);
    }
  });

  test("nothing moves when the caret enters or leaves the link; with caret inside, .cm-fwd-editing is set", async ({ page }) => {
    await seedApp(page, { seed: "empty" });
    await setEditorText(page, [FWD, RAW, "plain line", "a", "b", "last line"].join("\n"));
    for (const px of [12, 16, 20]) {
      await page.evaluate((size) => {
        document.querySelector<HTMLElement>(".cm-editor")!.style.setProperty("--editor-font-size", `${size}px`);
      }, px);
      await settle(page);
      await editor(page).locator(".cm-line").last().click();
      await page.keyboard.press("ControlOrMeta+End");
      await settle(page);
      const off = await page.evaluate(measure);
      expect(off.isEditing, `${px}px: not editing when caret is elsewhere`).toBe(false);

      // Move caret onto line 0, inside the forward link pill (position 22)
      await page.keyboard.press("ControlOrMeta+Home");
      for (let i = 0; i < 22; i++) await page.keyboard.press("ArrowRight");
      await settle(page);
      const on = await page.evaluate(measure);
      expect(on.fwdElements, `${px}px: drawn the same on the caret line`).toBe(1);
      expect(on.isEditing, `${px}px: .cm-fwd-editing is set when caret is inside`).toBe(true);
      expect(on.lastTop, `${px}px: lines below stay put`).toBe(off.lastTop);
      expect(Math.abs(on.tailDelta), `${px}px: line end stays put`).toBeLessThan(0.05);

      await page.keyboard.press("ArrowDown");
      await settle(page);
      const back = await page.evaluate(measure);
      expect(back.isEditing, `${px}px: not editing after leaving`).toBe(false);
      expect(back.lastTop, `${px}px: lines below stay put after leaving`).toBe(off.lastTop);
      expect(Math.abs(back.tailDelta), `${px}px: line end stays put after leaving`).toBeLessThan(0.05);
    }
  });
});

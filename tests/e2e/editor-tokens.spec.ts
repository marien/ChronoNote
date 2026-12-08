import { test, expect } from "@playwright/test";
import { seedApp, editor, typeInEditor, setEditorText, activeTabContent, statusCounts } from "./helpers";

/** Spec 2.2 — every token renders its glyph on screen while the document
 * on disk stays literal plain text. The glyph parsing itself is unit-
 * tested in `src/lib/tokens.test.ts`; this checks it actually wires
 * through CodeMirror in a real browser. */
test.describe("editor — token glyphs", () => {
  test.beforeEach(async ({ page }) => {
    await seedApp(page, { seed: "empty" });
  });

  test("the four action symbols each render their glyph", async ({ page }) => {
    await setEditorText(page, "# open one\nv done one\nx wont one\n> fwd one");

    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-done")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-cancelled")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-progress")).toHaveCount(1);

    // Status bar buckets: x folds in with v (Closed); > is Forwarded.
    expect(await statusCounts(page)).toEqual({ open: 1, closed: 2, forwarded: 1 });
  });

  test("bullets, emphasis, follow-ups and delegation", async ({ page }) => {
    await setEditorText(page, "- a bullet\n* also a bullet\n! remember this\n=> a follow up\n=> @dana do the thing");

    await expect(editor(page).locator(".glyph-bullet")).toHaveCount(2);
    await expect(editor(page).locator(".glyph-emphasis-line")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-followup")).toHaveCount(2); // one plain, one on the delegated line
    // @name stays real, editable text (a mark, not a replaced widget).
    await expect(editor(page).locator(".glyph-assignee")).toHaveText("@dana");
  });

  test("consequence-action: => # mid-line renders arrow + open glyph", async ({ page }) => {
    await setEditorText(page, "Talked to Sam => # follow up with the team");

    await expect(editor(page).locator(".glyph-followup")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    // Counts toward Open even though it's not at the line start.
    expect((await statusCounts(page)).open).toBe(1);
    expect(await activeTabContent(page)).toContain("=> # follow up");
  });

  test("narrow arrow -> renders narrow glyph with same meaning and counts", async ({ page }) => {
    await setEditorText(page, "-> a follow up\n-> @dana do the thing\nTalked to Sam -> # follow up");

    const narrow = editor(page).locator(".glyph-followup.glyph-arrow-narrow");
    await expect(narrow).toHaveCount(3);
    await expect(narrow.first()).toHaveText("\u2192");
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-assignee")).toHaveText("@dana");
    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    expect((await statusCounts(page)).open).toBe(1);
  });

  test("@name is highlighted everywhere: after the arrow, mid-sentence, on plain prose and action lines", async ({ page }) => {
    await setEditorText(page, "=> ask @dana and cc @sam\nemail @dana about lunch\n# chase @lee for the report");
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-assignee")).toHaveText(["@dana", "@sam"]);
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-assignee")).toHaveText("@dana");
    await expect(editor(page).locator(".cm-line").nth(2).locator(".glyph-assignee")).toHaveText("@lee");
  });

  test("an email address or a URL path is not mistaken for an @name", async ({ page }) => {
    await setEditorText(page, "write to dana@example.com\nprofile https://social.example/@dana\nbut @dana is");
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-assignee")).toHaveCount(0);
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-assignee")).toHaveCount(0);
    await expect(editor(page).locator(".cm-line").nth(2).locator(".glyph-assignee")).toHaveText("@dana");
  });

  test("a parenthesised list of delegates, (@a, @b, @c), badges every name", async ({ page }) => {
    await setEditorText(page, "# review the plan (@mary-jane, @dana, @sam)\nnotes (@dana, @sam) on a prose line");
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-assignee")).toHaveText(["@mary-jane", "@dana", "@sam"]);
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-topic")).toHaveCount(0);
    // (@name) needs no leading action symbol or `=> ` at all (nor does a bare @name)
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-assignee")).toHaveText(["@dana", "@sam"]);
  });

  test("#125/#126: a hyphenated @name, and a parenthesised (@name), both badge", async ({ page }) => {
    await setEditorText(page, "=> @jean-luc owns it\n# review the plan (@mary-jane)");
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-assignee")).toHaveText("@jean-luc");
    const paren = editor(page).locator(".cm-line").nth(1);
    await expect(paren.locator(".glyph-assignee")).toHaveText("@mary-jane");
    await expect(paren.locator(".glyph-topic")).toHaveCount(0); // (@name) is a delegate, not a topic
  });

  test("(@name) badges on plain prose and agenda topic lines too, with no action symbol or => at all", async ({ page }) => {
    await setEditorText(page, "notes from lunch with (@dana)\no discuss the roadmap with (@sam, @lee)");
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-assignee")).toHaveText("@dana");
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-assignee")).toHaveText(["@sam", "@lee"]);
  });

  test("#36/#39: a (topic) tag is highlighted only right after the action symbol", async ({ page }) => {
    await setEditorText(
      page,
      "# (release) ship the docs\n# ship the docs (release)\njust prose (an aside) here",
    );
    // right after the symbol → highlighted
    await expect(editor(page).locator(".cm-line").nth(0).locator(".glyph-topic")).toHaveText("(release)");
    // elsewhere on an action line → plain
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-topic")).toHaveCount(0);
    // in prose → plain
    await expect(editor(page).locator(".cm-line").nth(2).locator(".glyph-topic")).toHaveCount(0);
  });

  test("#73: Ctrl+Space closes an open line to done, and does nothing more (no cycling)", async ({ page }) => {
    await typeInEditor(page, "# a task");
    await page.keyboard.press("Control+Space");
    await expect(editor(page).locator(".glyph-done")).toHaveCount(1);
    expect(await activeTabContent(page)).toBe("v a task");
    // pressing it again on an already-done line is a no-op
    await page.keyboard.press("Control+Space");
    expect(await activeTabContent(page)).toBe("v a task");
  });

  test("#73: Ctrl/Cmd+Enter is the same close action as Ctrl+Space (§106)", async ({ page }) => {
    await typeInEditor(page, "# a task");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(editor(page).locator(".glyph-done")).toHaveCount(1);
    expect(await activeTabContent(page)).toBe("v a task");
  });

  test("#73: Ctrl+Shift+Space reopens a done line, and does nothing more (§145)", async ({ page }) => {
    await typeInEditor(page, "v a task");
    await page.keyboard.press("Control+Shift+Space");
    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    expect(await activeTabContent(page)).toBe("# a task");
    // pressing it again on an already-open line is a no-op
    await page.keyboard.press("Control+Shift+Space");
    expect(await activeTabContent(page)).toBe("# a task");
  });

  test("#73: Ctrl/Cmd+Shift+Enter is the same reopen action as Ctrl+Shift+Space (§145)", async ({ page }) => {
    await typeInEditor(page, "v a task");
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    expect(await activeTabContent(page)).toBe("# a task");
  });

  test("#73: Ctrl+Space and Ctrl+Shift+Space are no-ops on deferred, won't-do, or plain lines", async ({ page }) => {
    await setEditorText(page, "> deferred\nx wont do\njust prose");
    for (let i = 0; i < 3; i++) {
      await editor(page).click();
      await page.keyboard.press("ControlOrMeta+Home");
      for (let j = 0; j < i; j++) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Home");
      await page.keyboard.press("Control+Space");
      await page.keyboard.press("Control+Shift+Space");
    }
    expect(await activeTabContent(page)).toBe("> deferred\nx wont do\njust prose");
  });

  test("#70: Ctrl+1/2/3/4 set the current line directly to open/done/deferred/won't-do", async ({ page }) => {
    await typeInEditor(page, "a task");
    await page.keyboard.press("Home");
    await page.keyboard.press("ControlOrMeta+2");
    expect(await activeTabContent(page)).toBe("v a task");
    await page.keyboard.press("ControlOrMeta+3");
    expect(await activeTabContent(page)).toBe("> a task");
    await page.keyboard.press("ControlOrMeta+4");
    expect(await activeTabContent(page)).toBe("x a task");
    await page.keyboard.press("ControlOrMeta+1");
    expect(await activeTabContent(page)).toBe("# a task");
  });

  test("#70: Ctrl+2 (done) promotes a plain line directly, not just an existing action", async ({ page }) => {
    await typeInEditor(page, "just prose");
    await page.keyboard.press("Home");
    await page.keyboard.press("ControlOrMeta+2");
    expect(await activeTabContent(page)).toBe("v just prose");
  });

  test("#70: Ctrl+3 (deferred) applies across a multi-line selection", async ({ page }) => {
    await setEditorText(page, "# first\nplain\n# second");
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+3");
    expect(await activeTabContent(page)).toBe("> first\n> plain\n> second");
  });

  test("#65/#73/#257: Ctrl/Cmd+Shift+O marks every already-actioned line as open (# or o), but does NOT promote plain lines or a section header", async ({
    page,
  }) => {
    await setEditorText(
      page,
      "v done\n. discussed\nplain text\nTalked to Sam => x follow up\n, postponed\n> deferred\nSection\n========",
    );
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+Shift+O");

    expect(await activeTabContent(page)).toBe(
      "# done\no discussed\nplain text\nTalked to Sam => # follow up\no postponed\n# deferred\nSection\n========",
    );
  });

  test("#65: a true no-op selection (bullets, emphasis, plain text, and a section header) leaves the document untouched", async ({
    page,
  }) => {
    await setEditorText(page, "- a bullet\n! remember this\nplain text\nSection\n========");
    await editor(page).click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("ControlOrMeta+Shift+O");

    expect(await activeTabContent(page)).toBe("- a bullet\n! remember this\nplain text\nSection\n========");
  });

  test("#34: hovering a clickable glyph previews what a click will do, then reverts", async ({ page }) => {
    await setEditorText(page, "# a task\nplain line");
    const glyph = editor(page).locator(".cm-line").first().locator(".glyph-cyclable");
    await expect(glyph).toHaveText("☐");

    await glyph.hover();
    await expect(glyph).toHaveText("☑"); // preview of `# → v`
    await expect(glyph).toHaveClass(/glyph-cyclable-preview/);

    await editor(page).locator(".cm-line").nth(1).hover(); // move away
    await expect(glyph).toHaveText("☐");
    // the document was never touched — preview only
    expect(await activeTabContent(page)).toBe("# a task\nplain line");
  });

  test("hovering a closed glyph (done, deferred, won't-do) previews the open glyph", async ({ page }) => {
    await setEditorText(page, "v done\n> deferred\nx wontdo\nplain");
    for (const i of [0, 1, 2]) {
      const glyph = editor(page).locator(".cm-line").nth(i).locator(".glyph-cyclable");
      await glyph.hover();
      await expect(glyph).toHaveText("☐");
      await editor(page).locator(".cm-line").nth(3).hover();
    }
    expect(await activeTabContent(page)).toBe("v done\n> deferred\nx wontdo\nplain");
  });

  test("clicking a glyph toggles open and closed, never a third state; deferred and won't-do reopen", async ({ page }) => {
    await setEditorText(page, "# open\nv done\n> deferred\nx wontdo\n=> # follow up\n  # indented");
    const line = (i: number) => editor(page).locator(".cm-line").nth(i);
    // open -> done (and only the clicked line changes)
    await line(0).locator(".glyph-cyclable").click();
    expect(await activeTabContent(page)).toBe("v open\nv done\n> deferred\nx wontdo\n=> # follow up\n  # indented");
    // done -> open again: two states, not four
    await line(0).locator(".glyph-cyclable").click();
    expect((await activeTabContent(page)).split("\n")[0]).toBe("# open");
    // done, deferred and won't-do all reopen
    await line(1).locator(".glyph-cyclable").click();
    await line(2).locator(".glyph-cyclable").click();
    await line(3).locator(".glyph-cyclable").click();
    expect(await activeTabContent(page)).toBe("# open\n# done\n# deferred\n# wontdo\n=> # follow up\n  # indented");
    // a consequence action and an indented one toggle too, keeping the arrow and the indentation
    await line(4).locator(".glyph-cyclable").last().click();
    await line(5).locator(".glyph-cyclable").click();
    expect(await activeTabContent(page)).toBe("# open\n# done\n# deferred\n# wontdo\n=> v follow up\n  v indented");
  });

  test("clicking a glyph changes only that line and keeps the caret out of the glyph (§106)", async ({ page }) => {
    await setEditorText(page, "# first task\n# second task");
    const secondGlyph = editor(page).locator(".cm-line").nth(1).locator(".glyph-open");
    await secondGlyph.click();
    // only the clicked line changed
    expect(await activeTabContent(page)).toBe("# first task\nv second task");
    // the cursor/selection wasn't yanked onto the glyph
    await page.keyboard.type("X");
    expect(await activeTabContent(page)).toContain("X");
  });

  test("indented action symbols still render and count", async ({ page }) => {
    await typeInEditor(page, "  # indented task");
    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    expect((await statusCounts(page)).open).toBe(1);
    // The indentation is untouched real whitespace.
    expect(await activeTabContent(page)).toBe("  # indented task");
  });

  test("bullet continuation: Enter repeats the marker, empty bullet + Enter exits", async ({ page }) => {
    await typeInEditor(page, "- first");
    await page.keyboard.press("Enter");
    await page.keyboard.type("second");
    await page.keyboard.press("Enter"); // empty bullet
    await page.keyboard.press("Enter"); // exits the list
    await page.keyboard.type("plain");

    expect(await activeTabContent(page)).toBe("- first\n- second\nplain");
  });

  test("action continuation (#12): Enter on an action line starts a new open action", async ({ page }) => {
    await typeInEditor(page, "# first task");
    await page.keyboard.press("Enter"); // continues as a new open action
    await page.keyboard.type("second task");
    await page.keyboard.press("Enter"); // empty action line
    await page.keyboard.press("Enter"); // exits — symbol removed
    await page.keyboard.type("plain line");

    expect(await activeTabContent(page)).toBe("# first task\n# second task\nplain line");
    expect((await statusCounts(page)).open).toBe(2);
  });

  test("action continuation (#12): a done/deferred line still spawns an *open* action, and Enter mid-line splits it", async ({ page }) => {
    await typeInEditor(page, "v shipped the thing");
    // walk the caret back to just before "the thing", then split there
    for (let i = 0; i < "the thing".length; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Enter");

    expect(await activeTabContent(page)).toBe("v shipped \n# the thing");
    expect((await statusCounts(page)).open).toBe(1);
    expect((await statusCounts(page)).closed).toBe(1);
  });

  test("action continuation (#12): Shift+Enter continues at the action's text column without adding a marker", async ({ page }) => {
    await typeInEditor(page, "# a task");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("continued prose");

    expect(await activeTabContent(page)).toBe("# a task\n  continued prose");
  });

  test("#34: Enter with the caret before the glyph is a plain newline, no duplicated symbol", async ({ page }) => {
    await typeInEditor(page, "# a task");
    await page.keyboard.press("ControlOrMeta+Home"); // caret to the very start, before `#`
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("\n# a task");
  });

  test("#34: Enter on a plain `=> ` follow-up continues as `=> ` — no action symbol added", async ({ page }) => {
    await typeInEditor(page, "=> chase the vendor");
    await page.keyboard.press("Enter");
    await page.keyboard.type("call them back");
    await page.keyboard.press("Enter"); // empty `=> ` line
    await page.keyboard.press("Enter"); // exits
    await page.keyboard.type("plain");

    expect(await activeTabContent(page)).toBe("=> chase the vendor\n=> call them back\nplain");
  });

  test("#34: Enter on a `=> # ` consequence-action continues as a fresh open `=> # `", async ({ page }) => {
    await typeInEditor(page, "=> # ship the docs");
    await page.keyboard.press("Enter");
    await page.keyboard.type("write the notes");

    expect(await activeTabContent(page)).toBe("=> # ship the docs\n=> # write the notes");
  });

  test("resolved lines (v, >, x) are dimmed (opacity 0.72) and restore full opacity (1) when caret is on the line", async ({ page }) => {
    await setEditorText(page, "# open line\nv done line");

    const lines = editor(page).locator(".cm-line");
    await expect(lines).toHaveCount(2);

    // Click on first line so caret is on line 1 (# open line)
    await lines.first().click();

    // Line 2 should have cm-line-resolved with opacity 0.72
    await expect(lines.nth(1)).toHaveClass(/\bcm-line-resolved\b/);
    const dimmedOpacity = await lines.nth(1).evaluate((el) => window.getComputedStyle(el).opacity);
    expect(parseFloat(dimmedOpacity)).toBeCloseTo(0.72, 2);

    // Move caret to line 2 (v done line)
    await page.keyboard.press("ArrowDown");

    // Line 2 should now receive cm-line-resolved-active and restore opacity 1
    await expect(lines.nth(1)).toHaveClass(/\bcm-line-resolved-active\b/);
    await expect
      .poll(async () => {
        const op = await lines.nth(1).evaluate((el) => window.getComputedStyle(el).opacity);
        return parseFloat(op);
      })
      .toBeCloseTo(1.0, 2);
  });

  test("URLs in content are decorated as clickable links and open via Ctrl+Click or middle-click", async ({ page }) => {
    await setEditorText(page, "# Check https://github.com/marien/ChronoNote for updates");

    const link = editor(page).locator(".cm-link");
    await expect(link).toHaveCount(1);
    await expect(link).toHaveText("https://github.com/marien/ChronoNote");
    await expect(link).toHaveAttribute("data-url", "https://github.com/marien/ChronoNote");

    // Regular click places caret without opening external browser
    await link.click();
    let opened = await page.evaluate(() => window.__CHRONO_MOCK__!.openedUrls);
    expect(opened).toEqual([]);

    // Ctrl+Click (or Cmd+Click) opens the URL externally
    await link.click({ modifiers: ["ControlOrMeta"] });
    opened = await page.evaluate(() => window.__CHRONO_MOCK__!.openedUrls);
    expect(opened).toEqual(["https://github.com/marien/ChronoNote"]);

    // Middle-click also opens the URL externally
    await link.click({ button: "middle" });
    opened = await page.evaluate(() => window.__CHRONO_MOCK__!.openedUrls);
    expect(opened).toEqual(["https://github.com/marien/ChronoNote", "https://github.com/marien/ChronoNote"]);
  });

  test("a resolved topic with an open follow-up: only the topic part is dimmed, the open action stays at full strength", async ({ page }) => {
    await setEditorText(page, "o to discuss\n. discussed budget => # send the numbers\n. discussed => v already sent");
    const lines = editor(page).locator(".cm-line");
    const opacity = (loc: ReturnType<typeof lines.nth>) => loc.evaluate((el) => Number(getComputedStyle(el).opacity));

    // The line itself is not dimmed; its topic part is.
    await expect(lines.nth(1)).not.toHaveClass(/(^|\s)cm-line-resolved(\s|$)/); // (the -partial class is fine)
    expect(await opacity(lines.nth(1))).toBe(1);
    await expect(lines.nth(1).locator(".cm-resolved-part")).toHaveCount(1);
    await expect.poll(() => opacity(lines.nth(1).locator(".cm-resolved-part"))).toBeLessThan(1);
    // The open follow-up (arrow, ☐ and its text) sits outside the dimmed part.
    await expect(lines.nth(1).locator(".cm-resolved-part .glyph-open")).toHaveCount(0);
    await expect(lines.nth(1).locator(".glyph-open")).toHaveCount(1);
    expect(await opacity(lines.nth(1).locator(".glyph-open"))).toBe(1);
    // Caret on the line brings the dimmed part back to full strength too.
    await lines.nth(1).click();
    await expect.poll(() => opacity(lines.nth(1).locator(".cm-resolved-part"))).toBe(1);
    // A topic whose follow-up is DONE is resolved all the way: the whole line is dimmed, as before.
    await expect(lines.nth(2)).toHaveClass(/(^|\s)cm-line-resolved(\s|$)/);
  });

  test("every => starts a part dimmed by its own state: open parts keep full strength between dealt-with ones", async ({ page }) => {
    await setEditorText(page, "first line\n. budget => v sent => # check reply => , next week\n# ask Sam => v mailed");
    const lines = editor(page).locator(".cm-line");
    const opacity = (loc: ReturnType<typeof lines.nth>) => loc.evaluate((el) => Number(getComputedStyle(el).opacity));
    const parts = lines.nth(1).locator(".cm-resolved-part");
    await expect.poll(() => parts.allTextContents()).toEqual(["◉budget ", "➔☑sent ", "➔◌next week"]); // each part with its own glyph
    expect(await opacity(lines.nth(1).locator(".glyph-open"))).toBe(1);
    await expect(lines.nth(1).locator(".cm-resolved-part .glyph-open")).toHaveCount(0);
    // An open action with a done follow-up: only the follow-up is dimmed.
    await expect(lines.nth(2).locator(".cm-resolved-part")).toHaveText(["➔☑mailed"]);
    await expect.poll(() => opacity(lines.nth(2).locator(".cm-resolved-part"))).toBeLessThan(1);
  });

  test("meeting topics: rendering glyphs, zero action counts, and dimming", async ({ page }) => {
    await setEditorText(page, "o to discuss\n. discussed\n, skipped");

    await expect(editor(page).locator(".glyph-topic-open")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-topic-done")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-topic-skipped")).toHaveCount(1);

    // Strict Non-Action invariant: excluded from status counts
    expect(await statusCounts(page)).toEqual({ open: 0, closed: 0, forwarded: 0 });

    const lines = editor(page).locator(".cm-line");
    // Lines 2 and 3 are resolved (. and ,)
    await expect(lines.nth(0)).not.toHaveClass(/\bcm-line-resolved\b/);
    await expect(lines.nth(1)).toHaveClass(/\bcm-line-resolved\b/);
    await expect(lines.nth(2)).toHaveClass(/\bcm-line-resolved\b/);
  });

  test("meeting topics: shortcuts Ctrl+5, Ctrl+6, Ctrl+7, Ctrl+Space, and Ctrl+Shift+Space", async ({ page }) => {
    await typeInEditor(page, "item");
    // Ctrl+5 converts to o item
    await page.keyboard.press("ControlOrMeta+5");
    expect(await activeTabContent(page)).toBe("o item");

    // Ctrl+Space marks as discussed
    await page.keyboard.press("Control+Space");
    expect(await activeTabContent(page)).toBe(". item");

    // Ctrl+Shift+Space reopens
    await page.keyboard.press("Control+Shift+Space");
    expect(await activeTabContent(page)).toBe("o item");

    // Ctrl+7 marks as skipped
    await page.keyboard.press("ControlOrMeta+7");
    expect(await activeTabContent(page)).toBe(", item");

    // Ctrl+6 marks as discussed
    await page.keyboard.press("ControlOrMeta+6");
    expect(await activeTabContent(page)).toBe(". item");
  });

  test("meeting topics: smart Enter continuation with numbered and bulleted topics", async ({ page }) => {
    // Numbered topic: o 1. First -> Enter -> o 2.
    await typeInEditor(page, "o 1. First");
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("o 1. First\no 2. ");

    // Typing and Enter again
    await page.keyboard.type("Second");
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("o 1. First\no 2. Second\no 3. ");

    // Empty Enter removes prefix
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("o 1. First\no 2. Second\n");

    // Bulleted topic: o - Bullet -> Enter -> o -
    await page.keyboard.type("o - Bullet");
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("o 1. First\no 2. Second\no - Bullet\no - ");
  });

  test("bullet after state symbol: # - task shows two glyphs and counts 1 open", async ({ page }) => {
    await setEditorText(page, "# - task");
    await expect(editor(page).locator(".glyph-open")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-bullet")).toHaveCount(1);
    expect((await statusCounts(page)).open).toBe(1);
  });

  test("agenda topic after follow-up: Notes => o raise it shows topic glyph and click toggles to .", async ({ page }) => {
    await setEditorText(page, "Notes => o raise it");
    await expect(editor(page).locator(".glyph-followup")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-topic-open")).toHaveCount(1);
    await editor(page).locator(".glyph-topic-open").click();
    expect(await activeTabContent(page)).toBe("Notes => . raise it");
  });

  test("emphasis indented and after action symbol: marked from ! on, counts 1 open", async ({ page }) => {
    await setEditorText(page, "  ! remember\n# ! urgent");
    const lines = editor(page).locator(".cm-line");
    await expect(lines.nth(0).locator(".glyph-emphasis-line")).toHaveText("! remember");
    await expect(lines.nth(1).locator(".glyph-emphasis-line")).toHaveText("! urgent");
    expect((await statusCounts(page)).open).toBe(1);
  });

  test("#208: `! - item` is an emphasised list item: bullet glyph, bold text, Enter continues and exits", async ({ page }) => {
    await typeInEditor(page, "! - first");
    const first = editor(page).locator(".cm-line").nth(0);
    await expect(first.locator(".glyph-bullet")).toHaveCount(1);
    await expect(first.locator(".glyph-emphasis-line").last()).toContainText("first");
    // The bullet takes the emphasis colour (yellow), not the text colour of a plain bullet.
    const colourOf = (sel: string) => first.locator(sel).first().evaluate((el) => getComputedStyle(el).color);
    expect(await colourOf(".glyph-bullet")).toBe(await colourOf(".glyph-emphasis-line"));
    await page.keyboard.press("Enter");
    await page.keyboard.type("second");
    await page.keyboard.press("Enter"); // empty `! - `
    await page.keyboard.press("Enter"); // exits the list
    await page.keyboard.type("plain");
    expect(await activeTabContent(page)).toBe("! - first\n! - second\nplain");
    await expect(editor(page).locator(".cm-line").nth(1).locator(".glyph-bullet")).toHaveCount(1);
  });

  test("topic tag after topic symbol: o (budget) item shows topic pill", async ({ page }) => {
    await setEditorText(page, "o (budget) item");
    await expect(editor(page).locator(".glyph-topic-open")).toHaveCount(1);
    await expect(editor(page).locator(".glyph-topic")).toHaveText("(budget)");
  });

  test("state shortcuts work on list and follow-up lines", async ({ page }) => {
    await setEditorText(page, "- item\n1. item\nNotes => later");
    const lines = editor(page).locator(".cm-line");

    await lines.nth(0).click();
    await page.keyboard.press("ControlOrMeta+1");
    expect((await activeTabContent(page)).split("\n")[0]).toBe("# - item");

    await lines.nth(1).click();
    await page.keyboard.press("ControlOrMeta+5");
    expect((await activeTabContent(page)).split("\n")[1]).toBe("o 1. item");

    await lines.nth(2).click();
    await page.keyboard.press("ControlOrMeta+5");
    expect((await activeTabContent(page)).split("\n")[2]).toBe("Notes => o later");
  });

  test("reordering list-then-state when caret leaves the line and undo restores it", async ({ page }) => {
    await typeInEditor(page, "- # task");
    await page.clock.fastForward(1000);
    await page.keyboard.press("Enter");
    expect((await activeTabContent(page)).split("\n")[0]).toBe("# - task");
    await page.keyboard.press("ControlOrMeta+z");
    expect(await activeTabContent(page)).toBe("- # task");
  });

  test("Enter continues combined numbered and bullet lines, and exits on empty", async ({ page }) => {
    await typeInEditor(page, "# 1. first");
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("# 1. first\n# 2. ");

    await setEditorText(page, "");
    await typeInEditor(page, "# - a");
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("# - a\n# - ");
    await page.keyboard.press("Enter");
    expect(await activeTabContent(page)).toBe("# - a\n");
  });
});


/** Shared helpers for the ChronoNote E2E specs.
 *
 * `seedApp()` is the entry point every test uses: it pins the wall clock
 * to the dataset's reference date, injects a mock-backend seed, navigates
 * to `/?mock`, and waits for the app to finish booting. From there tests
 * interact through the real UI and assert against either the DOM or the
 * mock backend (`readMock()`).
 */
import { type Page, type Locator, expect } from "@playwright/test";
import type { MockSeed } from "../../src/lib/testing/mockBackend";
import { REFERENCE_TODAY, scenario, type ScenarioName } from "../../src/lib/testing/scenarios";

/** 09:00 on the dataset's reference day — pinned so `todayISO()` and the
 * date-picker grammar ("today", "-2", …) are stable. `setFixedTime` keeps
 * real timers running (unlike `clock.install`), so the app's debounced
 * autosave / rAF layout code is unaffected. */
export const REFERENCE_INSTANT = new Date(`${REFERENCE_TODAY}T09:00:00`);

export interface SeedApp {
  /** A named scenario, or a hand-built seed object. */
  seed?: ScenarioName | MockSeed;
  /** Override the pinned instant (rarely needed). */
  now?: Date;
  /** Skip the wait for the app to finish booting — for specs that
   * deliberately break boot (e.g. a seeded `throwOnCommands`). */
  expectBootFailure?: boolean;
  /** Extra query parameters after `?mock` (e.g. `"devbuild"`). */
  query?: string;
}

export async function seedApp(page: Page, opts: SeedApp = {}): Promise<void> {
  const seed: MockSeed =
    typeof opts.seed === "string" ? scenario(opts.seed) : (opts.seed ?? scenario("empty"));

  // #23: session restore forces today's tab active on the *first* launch of
  // a day (`lastOpenedDate` older than today, or absent). Specs that seed a
  // session expect the ordinary "later launch" behaviour — their saved
  // active tab restored — so stamp today's date on any seeded session that
  // doesn't set one. A spec exercising the first-open-of-day path passes an
  // explicit older `lastOpenedDate` (or seeds no session at all).
  const stampToday = (s: MockSeed["session"]) =>
    s && s.lastOpenedDate == null ? { ...s, lastOpenedDate: REFERENCE_TODAY } : s;
  seed.session = stampToday(seed.session);
  if (seed.sessions) {
    seed.sessions = Object.fromEntries(
      Object.entries(seed.sessions).map(([path, s]) => [path, stampToday(s)!]),
    );
  }

  // A fresh id per call: state the previous page saved under another id is
  // not hydrated (see the sessionStorage note below).
  seed.seedId = `seed-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  await page.clock.setFixedTime(opts.now ?? REFERENCE_INSTANT);
  await page.addInitScript((s) => {
    (window as unknown as { __CHRONO_SEED__: unknown }).__CHRONO_SEED__ = s;
  }, seed);

  // `installMockTauri` prefers whatever's in `sessionStorage` over a fresh
  // seed on reload (deliberately, so a real `page.reload()` can test
  // "…survives a restart"). A test that calls `seedApp()` a second time
  // wants the opposite — a genuinely fresh start under the new seed — so
  // clear any state a previous `seedApp()` call on this same page left
  // behind first. The clear alone was not enough: the old page keeps
  // running until the navigation commits, and a write it makes in that
  // window (a save, the tab session) put the old state back, so under load
  // the new page booted on the previous seed (§380). The `seedId` above
  // makes the mock ignore such leftovers; the clear stays as tidiness.
  // A no-op on the very first call (nothing's been
  // navigated to yet) or under `expectBootFailure` seeds with no
  // storage access.
  await page.evaluate(() => {
    try {
      sessionStorage.clear();
    } catch {
      /* private-mode / disabled storage, or no document yet — nothing to clear */
    }
  }).catch(() => {});

  await page.goto(opts.query ? `/?mock&${opts.query}` : "/?mock");
  if (opts.expectBootFailure) return;
  // `#top-bar` only renders once `controller.initApp()` resolves.
  await expect(page.locator("#top-bar")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".cm-editor")).toBeVisible();
}

// --- editor -----------------------------------------------------------

export function editor(page: Page): Locator {
  return page.locator(".cm-content");
}

/** Click into the editor, move to the end, and type character-by-
 * character (real key events — needed when a test is about the editor's
 * own key handling). NOTE: pressing Enter after a `- `/`* ` line triggers
 * the app's bullet-continuation; use `setEditorText` for plain multi-line
 * "arrange" content instead. */
export async function typeInEditor(page: Page, text: string, opts: { clear?: boolean } = {}): Promise<void> {
  const content = editor(page);
  await content.click();
  if (opts.clear) {
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Delete");
  } else {
    await page.keyboard.press("ControlOrMeta+End");
  }
  await content.pressSequentially(text);
}

/** Replace the active editor's whole document in one dispatch — bypasses
 * typing (and the editor's smart Enter handling). For test setup. */
export async function setEditorText(page: Page, text: string): Promise<void> {
  await editor(page).click();
  await page.evaluate((t) => window.__CHRONO_MOCK__!.debug!.setEditorContent(t), text);
}

/** The raw document text of the active tab, straight from app state
 * (CodeMirror's DOM shows glyphs, not the underlying `# `/`v `/… tokens). */
export async function activeTabContent(page: Page): Promise<string> {
  return page.evaluate(() => {
    const t = window.__CHRONO_MOCK__?.debug?.activeTab() as { content?: string } | null;
    return t?.content ?? "";
  });
}

// --- mock backend ----------------------------------------------------

/** Run a function in page context — by convention it reads
 * `window.__CHRONO_MOCK__`. */
export async function readMock<T>(page: Page, fn: () => T): Promise<T> {
  return page.evaluate(fn);
}

/** Latest persisted content for a note file, or `null` if never written.
 * Waits until the mock backend records a write for that file. */
export async function lastWrittenNote(page: Page, filename: string): Promise<string | null> {
  await page.waitForFunction((f) => window.__CHRONO_MOCK__!.lastWrite(f) !== null, filename);
  return page.evaluate((f) => window.__CHRONO_MOCK__!.lastWrite(f), filename);
}

/** All `write_note` payloads for a file, oldest first. */
export async function noteWrites(page: Page, filename: string): Promise<string[]> {
  return page.evaluate((f) => window.__CHRONO_MOCK__!.writesFor(f), filename);
}

/** Current in-memory content of a note file in the active dir. */
export async function mockNote(page: Page, filename: string): Promise<string | null> {
  return page.evaluate((f) => window.__CHRONO_MOCK__!.getNote(f), filename);
}

export async function mockFiles(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__CHRONO_MOCK__!.listFiles());
}

export function todayFilename(): string {
  return `${REFERENCE_TODAY}.txt`;
}

// --- chrome / tabs --------------------------------------------------

/** §110: dated tabs display the date without the `.txt` extension. */
export const dateLabel = (filename: string) => filename.replace(/\.txt$/, "");

export function tab(page: Page, filename: string): Locator {
  // §103: the tab shows an icon + `.tab-label` (date, no `.txt`) or an
  // italic `.tab-label` + a dot (scratchpads); match on the label text.
  return page.locator("#tab-bar .tab", { hasText: dateLabel(filename) });
}

export function activeTabLabel(page: Page): Locator {
  return page.locator("#tab-bar .tab.active .tab-label");
}

/** Every open tab's visible label text, in display order. */
export function tabLabels(page: Page): Promise<string[]> {
  return page.locator("#tab-bar .tab .tab-label").allTextContents();
}

/** Transient status messages (§102 — formerly the floating `#toast`) now
 * surface in the status bar's centre zone. */
export function toast(page: Page): Locator {
  return page.locator("#stat-message, .long-toast, .mobile-toast");
}

export async function statusCounts(page: Page): Promise<{ open: number; closed: number; forwarded: number }> {
  // Each count button carries a full label and a compact number; read the number (§B4).
  // A count of zero is not shown, except the open actions (S2), so read what is there now instead of waiting for it.
  await page.locator("#stat-open").waitFor();
  const text = async (id: string) => (await page.locator(`#${id} .stat-compact`).allTextContents())[0] ?? "";
  const num = (s: string) => Number(s.replace(/\D+/g, ""));
  return {
    open: num(await text("stat-open")),
    closed: num(await text("stat-closed")),
    forwarded: num(await text("stat-forwarded")),
  };
}

// --- modals --------------------------------------------------------

export function modalCard(page: Page, label: string): Locator {
  if (label === MODAL_LABELS.about) {
    return page.locator(`.modal-card[aria-label="${label}"], .settings-page [role="tabpanel"]`);
  }
  if (label === MODAL_LABELS.settings) {
    return page.locator(`.modal-card[aria-label="${label}"], main.settings-page[aria-label="${label}"]`);
  }
  return page.locator(
    `.modal-card[aria-label="${label}"], aside.history-pane[aria-label="${label}"], aside.actions-pane[aria-label="${label}"], aside.week-review-pane[aria-label="${label}"], aside.person-pane[aria-label="${label}"]`
  );
}

/** §104: the date picker is an anchored calendar popover, not a
 * `.modal-card`. */
export function datePicker(page: Page): Locator {
  return page.locator(".datepicker-pop");
}

export const MODAL_LABELS = {
  date: "Jump to date",
  actions: "Actions",
  history: "Section history",
  search: "Cross-tab search",
  safety: "Close with open actions?",
  settings: "Settings",
  shortcuts: "Keyboard shortcuts",
  about: "About ChronoNote",
  unsavedScratchpads: "Unsaved scratchpads",
  conflict: "Note changed on disk",
  commandPalette: "Command palette",
  syncReview: "Calendar changes",
  syncConflicts: "Sync conflicts",
  droppedNotes: "Dropped notes differ",
  weekReview: "Week review",
} as const;

export type ModalKey = keyof typeof MODAL_LABELS;

/** Move the mouse to the top-left corner, away from any modal. Modal list
 * rows select on `mouseenter` (hover-to-select), and Playwright's
 * `mouse.move` dispatches `mousemove` along its whole path — so moving the
 * pointer *while a centered modal is open* drags the selection onto
 * whatever row the path last crossed. Always park BEFORE opening a modal
 * you'll drive by keyboard, never after. */
export async function parkMouse(page: Page): Promise<void> {
  await page.mouse.move(1, 1);
}

/** Focus the app, park the mouse, then press a shortcut and wait for the
 * modal it opens. Order matters: the mouse is parked before the modal
 * exists, so opening it can't land the hover-selection on a stray row. */
export async function openViaShortcut(page: Page, combo: string, modal: ModalKey): Promise<Locator> {
  await editor(page).click();
  await parkMouse(page);
  await page.keyboard.press(combo);
  const card = modal === "date" ? datePicker(page) : modalCard(page, MODAL_LABELS[modal]);
  await expect(card).toBeVisible();
  return card;
}

/** Assert exactly which modal (if any) is open, via app state. */
export async function currentModal(page: Page): Promise<string> {
  return page.evaluate(() => window.__CHRONO_MOCK__?.debug?.modal() ?? "unknown");
}

/** Status bar reads "Ln N, Col C" (1-based). */
export async function cursorLine(page: Page): Promise<number> {
  const t = (await page.locator("#stat-pos").textContent()) ?? "";
  return Number(t.match(/Ln\s+(\d+)/)?.[1] ?? 0);
}


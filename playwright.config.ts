import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { e2ePort, e2eReuse } from "./src/lib/testing/e2ePort";

/** ChronoNote UI/UX end-to-end tests.
 *
 * These drive the real Svelte frontend in headless Chromium against the
 * in-memory mock Tauri backend (`src/lib/testing/`). No Rust build, no
 * native window — fast and deterministic. See `tests/e2e/README.md`.
 *
 * The Rust storage layer and the pure TS logic are covered separately by
 * `cargo test` and the Vitest suite (`*.test.ts`); this config is only
 * for the browser-level behaviour those can't reach. */
/** Specs that exercise layout, tabs, menus and settings: the ones the environment projects re-run. */
const LAYOUT_SPECS = [
  "tab-switch-width", "tab-archetypes", "titlebar", "merged-titlebar", "topbar-collapse", "editor-context-menu",
  "glyph-layout", "word-wrap", "settings", "history-pane", "actions-pane", "section-title-weight", "pane-resize", "visual-audit", "peek-bar-layout",
].map((name) => `**/${name}.spec.ts`);

/** Specs that check colours or read screenshot pixels against a dark background: meaningless in a contrast theme, where
 * Windows picks the colours. */
const COLOUR_SPECS = ["settings", "tab-archetypes", "glyph-layout"].map((name) => `**/${name}.spec.ts`);
const PERF_SPEC = "**/perf.spec.ts";

// German (longer labels) is not a project: specs assert English text, and visual-audit already checks every language.
const ENV_PROJECTS = [
  { name: "reduced-motion", use: { ...devices["Desktop Chrome"], contextOptions: { reducedMotion: "reduce" as const } }, testIgnore: PERF_SPEC },
  { name: "scale-150", use: { ...devices["Desktop Chrome"], deviceScaleFactor: 1.5 }, testIgnore: PERF_SPEC },
  {
    name: "forced-colors",
    use: { ...devices["Desktop Chrome"], contextOptions: { forcedColors: "active" as const } },
    testIgnore: [...COLOUR_SPECS, PERF_SPEC],
  },
].map((p) => ({ ...p, testMatch: LAYOUT_SPECS }));

/** Pill and alignment specs that measure widths and columns in the note's font (§473, editor review test plan step 6):
 * only the Windows layout job runs them a second time, since the environment projects add nothing for them. */
const WINDOWS_ALIGNMENT_SPECS = [
  "drawer-pills.independent", "forward-link-pill.independent", "find-bar-align", "due-flag", "action-tree-lines",
].map((name) => `**/${name}.spec.ts`);

/** CI's Windows layout job (`E2E_WINDOWS_LAYOUT=1`): only the layout specs, with Windows fonts, at the scales Marien's
 * laptops use. The Linux run missed the @codemirror/view 6.43.14 glyph shift at 150% (§379); only a local Windows run
 * caught it. */
const WINDOWS_LAYOUT_PROJECTS = [
  { name: "win-100", use: { ...devices["Desktop Chrome"] } },
  { name: "win-125", use: { ...devices["Desktop Chrome"], deviceScaleFactor: 1.25 } },
  { name: "win-150", use: { ...devices["Desktop Chrome"], deviceScaleFactor: 1.5 } },
].map((p) => ({ ...p, testMatch: [...LAYOUT_SPECS, ...WINDOWS_ALIGNMENT_SPECS] }));

/** Each checkout derives a Vite port (1500-1899) and temp cacheDir so parallel runs never collide or leak stale HMR.
 * `E2E_PORT` overrides the port; `E2E_REUSE=1` (outside CI) reuses a dev server on 1420; `E2E_VITE_CONFIG` picks an
 * alternate Vite config (used by `scripts/visual-review.mjs`). */
const PORT = e2ePort(process.cwd(), process.env);
const REUSE = e2eReuse(process.env);
const VITE_CONFIG = process.env.E2E_VITE_CONFIG ? ` --config ${process.env.E2E_VITE_CONFIG}` : "";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "**/*.spec.ts",
  // Each spec seeds its own dataset and asserts on it — safe in parallel.
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  // §411: on CI also a JSON report, read by scripts/report-flaky.mjs to list tests that only passed on the retry.
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never" }], ["json", { outputFile: "test-results/results.json" }]]
    : [["list"], ["html", { open: "never" }]],
  outputDir: "./test-results/e2e",

  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // The app targets a 1100x720 Tauri window (tauri.conf.json).
    viewport: { width: 1100, height: 720 },
    // i18n roadmap: without this, Chromium's reported `navigator.language`
    // (and therefore which language the app's UI renders in) follows the
    // *host OS's* locale — meaning the exact same spec could render
    // English on a CI runner and Dutch on a contributor's own machine.
    // Pinned so the suite is deterministic regardless of where it runs;
    // `i18n-locales.spec.ts` explicitly overrides this per-test to
    // exercise the other two languages.
    locale: "en-US",
  },

  projects: process.env.E2E_WINDOWS_LAYOUT === "1" ? WINDOWS_LAYOUT_PROJECTS : [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      testIgnore: PERF_SPEC,
    },
    // D4: timing budgets mean nothing while other tests load the machine, so the perf project only exists when asked
    // for: `PERF=1 npx playwright test --project=perf --workers=1` (CI does that on pushes to main).
    ...(process.env.PERF === "1"
      ? [{ name: "perf", use: { ...devices["Desktop Chrome"] }, testMatch: PERF_SPEC }]
      : []),
    // D2 (readiness review): the v0.30 follow-up bugs only showed under settings the default run never uses (Windows
    // "Animation effects" off, 125-150% scaling, a contrast theme). These projects re-run the specs that touch layout,
    // tabs and menus under each one. On by default; `E2E_MATRIX=0` runs the default project only (CI does that for PRs).
    ...(process.env.E2E_MATRIX === "0" ? [] : ENV_PROJECTS),
  ],

  webServer: {
    command: REUSE ? "npm run dev" : `npx vite --port ${PORT} --strictPort${VITE_CONFIG}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: REUSE,
    ...(REUSE || process.env.E2E_VITE_CONFIG
      ? {}
      : { env: { E2E_CACHE_DIR: path.join(os.tmpdir(), "chrononote-vite", String(PORT)) } }),
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});

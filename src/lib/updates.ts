/** GitHub-releases update check (§update-check,
 * `docs/design/maturity-0.7-roadmap.md`). Wraps `@tauri-apps/plugin-
 * updater` (polls a signed `latest.json` manifest attached to the latest
 * GitHub release, verifies its minisign signature) and `@tauri-apps/
 * plugin-process` (relaunch, for the platforms where installing doesn't
 * already exit the app). Checking can run automatically on launch; a
 * download only ever starts from the user's own click in About or
 * Settings — never silent, never forced.
 *
 * The `Update` handle `check()` returns is a Tauri `Resource` (backed by
 * a Rust-side id) — kept in this module's own variable rather than a
 * store, which should only ever hold plain, serializable-ish state. */
import { get } from "svelte/store";
import * as api from "./tauriApi";
import { relaunch } from "@tauri-apps/plugin-process";
import { Channel } from "@tauri-apps/api/core";
import { confirmNothingUnsaved } from "./unsavedGate";
import { t } from "./i18n";
import {
  earlyUpdates,
  previousVersion,
  updateAvailableVersion,
  updateDownloadProgress,
  updateErrorDuring,
  updateErrorMessage,
  updateInstalling,
  updateLastChecked,
  updateReleaseNotes,
  updateStatus,
} from "./stores";

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Whether a failed launch of the installer is Windows refusing it under an application-control policy: error
 * 4551 (Code Integrity: Smart App Control, WDAC, or a security product built on it) or 1260 (AppLocker / group
 * policy). The installer is unsigned, so a machine that enforces one of these can block it. Same codes as
 * `policy_block_code` in `update_install.rs`, which logs the hint to `update.log`. */
export function isBlockedByPolicy(message: string): boolean {
  return /os error (4551|1260)(?!\d)/.test(message);
}

/** Runs a check and updates the stores — used by both the launch-time
 * check and every user-initiated "Check now" click. Never throws: a
 * failure lands in `updateStatus === "error"` / `updateErrorMessage`
 * rather than an unhandled rejection, since the launch call is never
 * awaited by anything that would catch it. */
export async function checkForUpdates(): Promise<void> {
  if (installRunning) return;
  updateStatus.set("checking");
  updateErrorMessage.set(null);
  updateErrorDuring.set("check");
  try {
    // Rust `check_update` (update_install.rs): the stable or the early channel's manifest.
    const result = await api.checkUpdate(get(earlyUpdates));
    if (installRunning) return; // going back was chosen meanwhile (§555): the screen shows that now
    if (result) {
      updateAvailableVersion.set(result.version);
      updateReleaseNotes.set(result.body ?? null);
      updateLastChecked.set(Date.now());
      updateStatus.set("available");
    } else {
      updateAvailableVersion.set(null);
      updateReleaseNotes.set(null);
      updateLastChecked.set(Date.now());
      updateStatus.set("upToDate");
    }
  } catch (e) {
    if (installRunning) return;
    updateStatus.set("error");
    updateErrorMessage.set(errorMessage(e));
  }
}

/** `boot.ts`'s launch-time check, gated on the `autoCheckUpdates`
 * setting. Runs `checkForUpdates()` in the background without raising a toast
 * (InfoBar / About surface an available update). */
export async function checkForUpdatesOnLaunch(): Promise<void> {
  await checkForUpdates();
}

/** How long the installer gets to start once it's been launched. On Windows the
 * app exits the moment it has started, so still being here a minute later
 * means it never did (typically security software holding or blocking it). */
const LAUNCH_TIMEOUT_MS = 60_000;

type InstallEvent =
  | { event: "started"; data: { contentLength: number | null } }
  | { event: "progress"; data: { chunkLength: number } }
  | { event: "finished" }
  | { event: "launching" };

/** Downloads and installs the update found by the last `checkForUpdates`
 * call. Only ever called from an explicit "Download & install" click.
 *
 * Runs Rust's `install_update` (`update_install.rs`) rather than the plugin's
 * own `downloadAndInstall`: the plugin closes every window before it launches
 * the Windows installer, so when that launch fails the error has nowhere to
 * show and the app is left running without a window (seen on a laptop with
 * F-Secure). Here the window stays until the installer is really running.
 *
 * Platform note: on Windows a successful install exits the app to run the
 * installer and (by default) relaunches it automatically - this function may
 * simply never resolve because the process ends first. The `"ready"` status
 * only matters where install doesn't self-relaunch. */
export async function downloadAndInstallUpdate(): Promise<void> {
  if (get(updateAvailableVersion)) await install(null);
}

/** §555: installs the version this computer ran before, over this one. Notes and settings stay. */
export async function goBackToPreviousVersion(): Promise<void> {
  const previous = get(previousVersion);
  if (previous) await install(previous);
}

/** "Try again" after a failed install: the same version once more. */
export async function retryInstall(): Promise<void> {
  await (lastInstall === null ? downloadAndInstallUpdate() : install(lastInstall));
}
let lastInstall: string | null = null;
let installRunning = false;

/** `previous`: that earlier version instead of the update that was found. */
async function install(previous: string | null): Promise<void> {
  if (installRunning) return;
  installRunning = true;
  lastInstall = previous;
  updateStatus.set("downloading");
  updateInstalling.set(false);
  updateErrorMessage.set(null);
  updateDownloadProgress.set({ doneBytes: 0, totalBytes: 0 });
  let doneBytes = 0;
  let launchTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    // The process exits without the window-close barrier once the installer
    // starts, so write out anything still waiting on its autosave first.
    if (!(await confirmNothingUnsaved(previous ? "goBack" : "update"))) {
      updateStatus.set(get(updateAvailableVersion) ? "available" : "idle");
      return;
    }
    // Coming forward from there later, that version is the one to go back to, not the one that is left now.
    if (previous) saveRunVersions(previous, null);
    await new Promise<void>((resolve, reject) => {
      const channel = new Channel<InstallEvent>();
      channel.onmessage = (e) => {
        if (e.event === "started") {
          updateDownloadProgress.set({ doneBytes: 0, totalBytes: e.data.contentLength ?? 0 });
        } else if (e.event === "progress") {
          doneBytes += e.data.chunkLength;
          updateDownloadProgress.update((p) => ({ doneBytes, totalBytes: p?.totalBytes ?? 0 }));
        } else if (e.event === "launching") {
          updateInstalling.set(true);
          launchTimer = setTimeout(
            () =>
              reject(
                new Error(
                  "The installer didn't start within a minute. Security software may be blocking it - " +
                    "download the installer from GitHub instead.",
                ),
              ),
            LAUNCH_TIMEOUT_MS,
          );
        }
      };
      const early = get(earlyUpdates);
      api.installUpdate(early, previous, channel).then(() => resolve(), reject);
    });
    updateInstalling.set(false);
    updateStatus.set("ready");
  } catch (e) {
    updateInstalling.set(false);
    updateStatus.set("error");
    updateErrorDuring.set("install");
    const raw = errorMessage(e);
    // A Windows policy block gets a plain-language explanation up front, with the raw reason kept after it.
    updateErrorMessage.set(isBlockedByPolicy(raw) ? `${get(t)("about.error.blockedByPolicy", undefined)} (${raw})` : raw);
  } finally {
    installRunning = false;
    if (launchTimer) clearTimeout(launchTimer);
  }
}

const RUN_VERSIONS_KEY = "chrononote:runVersions";
/** Set by `bringToFrontAfterUpdate`. */
export const RAISED_AFTER_UPDATE_KEY = "chrononote.raisedAfterUpdate";

/** 0.41.0-2 < 0.41.0 < 0.41.1; anything unreadable counts as not older. */
export function isOlderVersion(a: string, b: string): boolean {
  const parts = (v: string) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-(\d+))?$/.exec(v);
    return m && [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? Infinity : Number(m[4])];
  };
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i] < y[i];
}

function saveRunVersions(now: string, before: string | null): void {
  try {
    localStorage.setItem(RUN_VERSIONS_KEY, JSON.stringify({ now, before }));
  } catch {
    // Only the way back is missing at the next start.
  }
}

/** The version before this one, at the first start of a version that keeps track: the last one that raised its window
 * after an update, else the last one whose notice was seen (which can lag behind). A beta of that time can't be gone
 * back to: it has no `latest.json`. */
function firstKnownVersion(running: string, lastSeen: string | null): string | null {
  const raised = localStorage.getItem(RAISED_AFTER_UPDATE_KEY);
  const version = raised && raised !== running ? raised : lastSeen;
  return version?.includes("-") ? null : version;
}

/** At start (§555), before the window is raised after an update: notes which version ran before this one, on this
 * computer only. After going back there is nothing older to go back to. */
export function rememberVersion(running: string, lastSeen: string | null): void {
  let now: string | null = null;
  let before: string | null = null;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RUN_VERSIONS_KEY) ?? "null");
    const { now: n, before: b } = (saved ?? {}) as { now?: unknown; before?: unknown };
    if (typeof n === "string") now = n;
    if (typeof b === "string") before = b;
  } catch {
    // Unreadable: as if this is the first start.
  }
  if (now === null) before = firstKnownVersion(running, lastSeen);
  else if (now !== running) before = now;
  if (before && !isOlderVersion(before, running)) before = null;
  previousVersion.set(before);
  saveRunVersions(running, before);
}

/** "Restart to finish" — only needed when `downloadAndInstallUpdate`
 * actually reached `"ready"` rather than the app having already exited
 * on its own (the normal Windows path). */
export async function restartToFinishUpdate(): Promise<void> {
  await relaunch();
}

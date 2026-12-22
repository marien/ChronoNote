/** IndexedDB-backed `TauriCommands` implementation — the third backend
 * alongside the real Tauri IPC bridge (`tauriApi.ts`) and the in-memory
 * test/demo mock (`testing/mockBackend.ts`). Installed as
 * `window.__TAURI_INTERNALS__` by `main-webapp.ts`, exactly the way the
 * mock installs itself, so the entire frontend above the command layer
 * (`controller.ts`, every Svelte component) runs completely unmodified.
 * See `docs/design/webapp-roadmap.md` for the full design.
 *
 * Schema — one IndexedDB database (`chrononote-webapp`), three object
 * stores, each addressed by an explicit key (see `idb.ts`):
 *   - `notes`    filename -> `{ content, contentHash, modifiedMs }`
 *                (this shape *is* `FileMetadata` plus `content` — kept
 *                current on every write so reads never recompute a hash)
 *   - `conflicts` a `.txt`-suffixed name -> raw content, written by
 *                `write_conflict_copy` (§94's "keep my version" path).
 *                Deliberately a separate store from `notes` so it can
 *                never be picked up by `list_note_files`/`read_all_notes`
 *                — no filename-shape filtering needed to keep them apart.
 *   - `config`   a single fixed-key row holding the whole `AppConfig`
 *                (minus `notesDir`/`recentNotesDirs`, meaningless here —
 *                see below) plus `session`, the one `TabSession` row.
 *
 * `notesDir`/`recentNotesDirs`/`set_notes_dir`/`path_exists` are the one
 * part of `AppConfig`/`TauriCommands` with no browser-storage analogue —
 * v1 is a single implicit workspace per browser origin (the design doc's
 * "what's deferred" list). `AppConfig.notesDir` is filled with a fixed,
 * user-visible placeholder string since the type requires *something*;
 * nothing reads it as a real path. The Settings UI hides the "Notes
 * Location" section entirely when `backendKind` is `"web"`, so this
 * placeholder is never actually shown.
 */
import {
  activeAgendaDates,
  activeDetailsForDate,
  activeEntriesForDate,
  activeTitlesAfterDate,
  activeTitlesForDate,
  parseAgendaMeetings,
  removedTitlesForDate,
} from "../agendaTitles";
import type { AppConfig, AppError, ColorMode, FileMetadata, LanguageMode, PeekConfig, StartupTabMode, TabSession, ThemeMode } from "../types";
import type { BackupStatus, TabLabelStyle, NoteVersion } from "../generated/tauri-types";
import { firstLineOf, freeConflictCopyName, freeTrashTime, noteOfConflictCopy } from "../conflictCopyName";
import { PEEK_DEFAULTS, clampPeek } from "../peekDefaults";
import type { CommandArgs, CommandReturn, TauriCommand, TauriCommands } from "../tauriCommands";
import { isValidNoteFilename } from "../noteFilename";
import { normalizeNoteText } from "../noteText";
import { pruneAutoAddedMeetings } from "../sessionMeetings";
import { IDB_META_KEYS, IDB_STORES, idbClear, idbDelete, idbGet, idbGetAllEntries, idbGetAllKeys, idbPut, idbTransaction, openDb } from "./idb";
import { WebOneDriveSyncEngine, type SyncCache } from "./webOneDriveSync";
import { merge3 } from "./lineMerge";

const DB_NAME = "chrononote-webapp";
const DB_VERSION = 2;
const STORE_NOTES = IDB_STORES.NOTES;
const STORE_NOTES_BROWSER = IDB_STORES.NOTES_BROWSER;
const STORE_NOTES_CLOUD = IDB_STORES.NOTES_CLOUD;
const STORE_NOTES_ARCHIVE = IDB_STORES.NOTES_ARCHIVE;
const STORE_CONFLICTS = IDB_STORES.CONFLICTS;
const STORE_META = IDB_STORES.META;
const CONFIG_KEY = IDB_META_KEYS.CONFIG;
const SESSION_KEY = IDB_META_KEYS.SESSION;

/** Shown in place of a real path — nothing in the web-app UI reads this
 * as an actual filesystem location (see the module doc above). */
const NOTES_DIR_PLACEHOLDER = "Browser storage";

interface StoredNote {
  content: string;
  contentHash: string;
  modifiedMs: number;
}

interface StoredVersionEntry {
  name: string;
  savedMs: number;
  sizeBytes: number;
  content: string;
}

interface StoredConfig {
  schemaVersion?: number;
  colorMode: ColorMode;
  themeMode: ThemeMode;
  languageMode: LanguageMode;
  wordWrap: boolean;
  spellCheck?: boolean;
  spellLanguages?: string[] | null;
  readableLineLength: boolean;
  autoCheckUpdates: boolean;
  lastSeenVersion: string | null;
  calendarSyncEnabled: boolean;
  calendarAutoAdd?: boolean;
  minutesName?: string;
  fontSize?: number;
  lineHeight?: number;
  pureBlack?: boolean;
  startupTabMode?: StartupTabMode;
  peek?: PeekConfig;
  occurrenceHint?: boolean;
  statusBarVisible?: boolean;
  earlyUpdates?: boolean;
  phoneCompanion?: boolean;
  tabLabelStyle?: TabLabelStyle;
  historyPaneShare?: number;
  actionsPaneShare?: number;
  onboardingCompleted?: boolean;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let askedToKeepStorage = false;
/** §547: by default a browser may clear a site's storage when the device runs low. Asked once per session, on the first
 * saved note (not at load: a browser may show a question). A refusal changes nothing. */
async function askToKeepStorage(): Promise<void> {
  if (askedToKeepStorage || typeof navigator === "undefined" || !navigator.storage?.persist) return;
  askedToKeepStorage = true;
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    // Not available here: storage stays as it was.
  }
}

function metadataOf(note: StoredNote | undefined): FileMetadata {
  if (!note) return { exists: false, contentHash: null, sizeBytes: null, modifiedMs: null };
  return {
    exists: true,
    contentHash: note.contentHash,
    sizeBytes: new TextEncoder().encode(note.content).length,
    modifiedMs: note.modifiedMs,
  };
}

const NO_BACKUP: BackupStatus = {
  checkedMs: null,
  sinceMs: null,
  noteCount: 0,
  unreadable: [],
  error: null,
  secondMs: null,
  secondError: null,
};

type CommandHandlers = {
  [K in keyof TauriCommands]: (
    args: CommandArgs<K>,
  ) => CommandReturn<K> | Promise<CommandReturn<K>>;
};

export class WebBackend {
  /** `plugin:app|version` / the About drawer — set by `main-webapp.ts` at
   * boot from the same build-time constant the demo uses. */
  appVersion: string;

  private dbPromise: Promise<IDBDatabase>;
  readonly syncEngine: WebOneDriveSyncEngine;

  constructor(appVersion: string) {
    this.appVersion = appVersion;
    this.dbPromise = openDb(DB_NAME, DB_VERSION, [
      STORE_NOTES,
      STORE_NOTES_BROWSER,
      STORE_NOTES_CLOUD,
      STORE_NOTES_ARCHIVE,
      STORE_CONFLICTS,
      STORE_META,
    ]);
    this.syncEngine = new WebOneDriveSyncEngine(() => this.db());
    this.syncEngine.keepVersion = (filename, content) => this.keepVersion(filename, content);
  }

  private async db(): Promise<IDBDatabase> {
    return this.dbPromise;
  }

  private migrationPromise: Promise<void> | null = null;
  private ensureMigrated(): Promise<void> {
    if (!this.migrationPromise) {
      this.migrationPromise = (async () => {
        const db = await this.db();
        const hasStoreNotes =
          db.objectStoreNames &&
          (typeof db.objectStoreNames.contains === "function"
            ? db.objectStoreNames.contains(STORE_NOTES)
            : Array.from(db.objectStoreNames).includes(STORE_NOTES));
        if (hasStoreNotes) {
          const legacyNotes = await idbGetAllEntries<StoredNote>(db, STORE_NOTES);
          if (legacyNotes.length > 0) {
            const browserKeys = await idbGetAllKeys(db, STORE_NOTES_BROWSER);
            const cloudKeys = await idbGetAllKeys(db, STORE_NOTES_CLOUD);
            if (browserKeys.length === 0 && cloudKeys.length === 0) {
              const auth = await idbGet(db, STORE_META, IDB_META_KEYS.ONEDRIVE_AUTH);
              const folder = await idbGet(db, STORE_META, IDB_META_KEYS.ONEDRIVE_FOLDER);
              const target = auth && folder ? STORE_NOTES_CLOUD : STORE_NOTES_BROWSER;
              for (const [k, v] of legacyNotes) {
                await idbPut(db, target, k, v);
              }
              await idbPut(db, STORE_META, IDB_META_KEYS.ACTIVE_WORKSPACE, auth && folder ? "onedrive" : "browser");
            }
          }
        }
      })();
    }
    return this.migrationPromise;
  }

  async getActiveWorkspace(): Promise<"browser" | "onedrive"> {
    await this.ensureMigrated();
    const db = await this.db();
    const ws = await idbGet<string>(db, STORE_META, IDB_META_KEYS.ACTIVE_WORKSPACE);
    if (ws === "onedrive" || ws === "browser") return ws;
    const auth = await idbGet(db, STORE_META, IDB_META_KEYS.ONEDRIVE_AUTH);
    const folder = await idbGet(db, STORE_META, IDB_META_KEYS.ONEDRIVE_FOLDER);
    return auth && folder ? "onedrive" : "browser";
  }

  async getActiveNotesStore(): Promise<string> {
    const ws = await this.getActiveWorkspace();
    this.lastNotesStore = ws === "onedrive" ? STORE_NOTES_CLOUD : STORE_NOTES_BROWSER;
    return this.lastNotesStore;
  }

  private lastNotesStore: string | null = null;
  /** §549: where unsaved text is kept. Works without the database too, which may be the very thing that fails. */
  private async unsavedKey(): Promise<string> {
    let store = this.lastNotesStore;
    try {
      store = await this.getActiveNotesStore();
    } catch (e) {
      if (!store) throw e;
    }
    return `chrononote.unsaved.${store}`;
  }

  async getActiveSessionKey(): Promise<string> {
    const ws = await this.getActiveWorkspace();
    return ws === "onedrive" ? IDB_META_KEYS.SESSION_CLOUD : IDB_META_KEYS.SESSION_BROWSER;
  }

  async migrateBrowserNotesToCloud(): Promise<{ migratedCount: number; conflictCount: number }> {
    await this.ensureMigrated();
    const db = await this.db();
    const browserEntries = await idbGetAllEntries<StoredNote>(db, STORE_NOTES_BROWSER);
    const validEntries = browserEntries.filter(([k]) => isValidNoteFilename(String(k)));
    if (validEntries.length === 0) return { migratedCount: 0, conflictCount: 0 };

    for (const [k, note] of validEntries) {
      await idbPut(db, STORE_NOTES_ARCHIVE, k, note);
    }

    const cache = (await idbGet<SyncCache>(db, STORE_META, IDB_META_KEYS.ONEDRIVE_CACHE)) ?? { files: {}, conflicts: {} };
    let migratedCount = 0;
    let conflictCount = 0;

    for (const [k, note] of validEntries) {
      const filename = String(k);
      const existingCloud = await idbGet<StoredNote>(db, STORE_NOTES_CLOUD, filename);

      if (!existingCloud || existingCloud.content.trim() === "") {
        await idbPut(db, STORE_NOTES_CLOUD, filename, note);
        migratedCount++;
      } else if (existingCloud.contentHash === note.contentHash || note.content.trim() === "") {
        migratedCount++;
      } else {
        // Both exist with different non-empty content: flag as conflict
        await idbPut(db, STORE_NOTES_CLOUD, filename, note);
        const cloudCached = cache.files[filename];
        cache.conflicts[filename] = {
          remoteContent: existingCloud.content,
          remoteId: cloudCached?.id ?? "",
          remoteEtag: cloudCached?.etag ?? "",
        };
        conflictCount++;
        migratedCount++;
      }
    }

    await idbPut(db, STORE_META, IDB_META_KEYS.ONEDRIVE_CACHE, cache);
    const browserSession = await idbGet(db, STORE_META, IDB_META_KEYS.SESSION_BROWSER);
    const cloudSession = await idbGet(db, STORE_META, IDB_META_KEYS.SESSION_CLOUD);
    if (browserSession && !cloudSession) {
      await idbPut(db, STORE_META, IDB_META_KEYS.SESSION_CLOUD, browserSession);
    }
    await idbClear(db, STORE_NOTES_BROWSER);
    await idbDelete(db, STORE_META, IDB_META_KEYS.SESSION_BROWSER);

    return { migratedCount, conflictCount };
  }

  /** Requests the browser not evict this origin's storage under
   * pressure. Best-effort and silent — unsupported browsers, and denied
   * requests, both just mean the ordinary eviction rules apply. Doesn't
   * help against Safari's time-based ITP purge (see the design doc); the
   * in-app messaging is what actually addresses that. */
  async requestPersistentStorage(): Promise<void> {
    try {
      await navigator.storage?.persist?.();
    } catch {
      /* not supported / denied — nothing to do */
    }
  }

  private async loadConfig(): Promise<StoredConfig> {
    const db = await this.db();
    const stored = await idbGet<StoredConfig>(db, STORE_META, CONFIG_KEY);
    return (
      stored ?? {
        schemaVersion: 1,
        colorMode: "color", // mirrors storage.rs's ColorMode::default() (§140)
        themeMode: "system",
        languageMode: "system",
        wordWrap: false,
        spellCheck: false,
        spellLanguages: null,
        readableLineLength: false,
        autoCheckUpdates: true,
        lastSeenVersion: null,
        calendarSyncEnabled: false,
        calendarAutoAdd: true,
        minutesName: "",
        fontSize: 13,
        lineHeight: 1.6,
        pureBlack: false,
        onboardingCompleted: false,
        startupTabMode: "today",
        statusBarVisible: true,
        earlyUpdates: false,
        phoneCompanion: false,
        tabLabelStyle: "iso",
        historyPaneShare: 0.30,
        actionsPaneShare: 0.30,
      }
    );
  }

  private async saveConfig(cfg: StoredConfig): Promise<void> {
    const db = await this.db();
    await idbPut(db, STORE_META, CONFIG_KEY, cfg);
  }

  private async toAppConfig(cfg: StoredConfig): Promise<AppConfig> {
    const ws = await this.getActiveWorkspace();
    let dir = "Browser storage";
    if (ws === "onedrive") {
      const db = await this.db();
      const folder = await idbGet<{ folderPath?: string }>(db, STORE_META, IDB_META_KEYS.ONEDRIVE_FOLDER);
      dir = folder?.folderPath || "OneDrive";
    }
    return {
      schemaVersion: cfg.schemaVersion ?? 1,
      notesDir: dir,
      // §328: the Legacy palette became Color; a browser may still have "legacy" stored.
      colorMode: (cfg.colorMode as string) === "legacy" ? "color" : cfg.colorMode,
      themeMode: cfg.themeMode,
      languageMode: cfg.languageMode,
      wordWrap: cfg.wordWrap,
      spellCheck: cfg.spellCheck ?? false,
      spellLanguages: cfg.spellLanguages ?? null,
      readableLineLength: cfg.readableLineLength,
      recentNotesDirs: [],
      autoCheckUpdates: cfg.autoCheckUpdates,
      lastSeenVersion: cfg.lastSeenVersion,
      calendarSyncEnabled: cfg.calendarSyncEnabled,
      calendarAutoAdd: cfg.calendarAutoAdd ?? true,
      minutesName: cfg.minutesName ?? "",
      backupSecondDir: "",
      fontSize: cfg.fontSize ?? 13,
      lineHeight: cfg.lineHeight ?? 1.6,
      pureBlack: cfg.pureBlack ?? false,
      onboardingCompleted: cfg.onboardingCompleted ?? false,
      startupTabMode: cfg.startupTabMode ?? "today",
      peek: cfg.peek ?? PEEK_DEFAULTS,
      occurrenceHint: cfg.occurrenceHint ?? false,
      statusBarVisible: cfg.statusBarVisible ?? true,
      earlyUpdates: cfg.earlyUpdates ?? false,
      phoneCompanion: cfg.phoneCompanion ?? false,
      tabLabelStyle: cfg.tabLabelStyle ?? "iso",
      historyPaneShare: cfg.historyPaneShare ?? 0.30,
      actionsPaneShare: cfg.actionsPaneShare ?? 0.30,
    };
  }

  private async listValidFilenames(): Promise<string[]> {
    const db = await this.db();
    const store = await this.getActiveNotesStore();
    const keys = await idbGetAllKeys(db, store);
    return (keys as string[]).filter(isValidNoteFilename).sort();
  }

  private formatVersionStamp(d = new Date()): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const h = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return `${y}${m}${day}-${h}${min}${s}`;
  }

  async shouldKeepVersion(
    filename: string,
    newContent: string,
    expectedHash: string | null,
    now = Date.now(),
  ): Promise<boolean> {
    if (expectedHash === null || newContent.trim().length === 0) {
      return true;
    }
    const db = await this.db();
    const vers = (await idbGet<StoredVersionEntry[]>(db, STORE_META, `versions:${filename}`)) ?? [];
    if (vers.length === 0) return true;
    return now - vers[0].savedMs > 5 * 60 * 1000;
  }

  async keepVersion(filename: string, content: string, now = Date.now()): Promise<void> {
    if (!content || !content.trim()) return;
    const norm = normalizeNoteText(content);
    const db = await this.db();
    let vers = (await idbGet<StoredVersionEntry[]>(db, STORE_META, `versions:${filename}`)) ?? [];
    if (vers.length > 0 && normalizeNoteText(vers[0].content) === norm) {
      return;
    }
    let d = new Date(now);
    let stamp = this.formatVersionStamp(d);
    while (vers.some((v) => v.name === stamp)) {
      d = new Date(d.getTime() + 1000);
      stamp = this.formatVersionStamp(d);
    }
    const entry: StoredVersionEntry = {
      name: stamp,
      savedMs: d.getTime(),
      sizeBytes: new TextEncoder().encode(norm).length,
      content: norm,
    };
    vers = [entry, ...vers];
    vers.sort((a, b) => b.savedMs - a.savedMs || b.name.localeCompare(a.name));
    await idbPut(db, STORE_META, `versions:${filename}`, vers);
  }

  async cleanUpVersionsAndTrash(now = Date.now()): Promise<void> {
    const db = await this.db();
    const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
    const todayPrefix = this.formatVersionStamp(new Date(now)).slice(0, 8);

    const metaKeys = await idbGetAllKeys(db, STORE_META);
    for (const key of metaKeys) {
      if (typeof key !== "string" || !key.startsWith("versions:")) continue;
      const vers = (await idbGet<StoredVersionEntry[]>(db, STORE_META, key)) ?? [];
      const todayVersions: StoredVersionEntry[] = [];
      const earlierByDay = new Map<string, StoredVersionEntry[]>();

      for (const v of vers) {
        if (now - v.savedMs > KEEP_MS) {
          continue;
        }
        const dayPrefix = this.formatVersionStamp(new Date(v.savedMs)).slice(0, 8);
        if (dayPrefix === todayPrefix) {
          todayVersions.push(v);
        } else {
          const list = earlierByDay.get(dayPrefix) ?? [];
          list.push(v);
          earlierByDay.set(dayPrefix, list);
        }
      }

      const kept: StoredVersionEntry[] = [...todayVersions];
      for (const [, dayList] of earlierByDay) {
        dayList.sort((a, b) => b.savedMs - a.savedMs);
        if (dayList.length > 0) {
          kept.push(dayList[0]);
        }
      }
      kept.sort((a, b) => b.savedMs - a.savedMs || b.name.localeCompare(a.name));

      if (kept.length === 0) {
        await idbDelete(db, STORE_META, key);
      } else {
        await idbPut(db, STORE_META, key, kept);
      }
    }

    await idbTransaction(db, [STORE_META], async (w) => {
      const trash = (await w.get<{ filename: string; content: string; deletedMs: number }[]>(STORE_META, "trash")) ?? [];
      const keptTrash = trash.filter((item) => now - item.deletedMs <= KEEP_MS);
      if (keptTrash.length !== trash.length) await w.put(STORE_META, "trash", keptTrash);
    });
  }

  private readonly core: CommandHandlers = {
    // The web app has no updater: a page load always serves the current version.
    check_update: async () => null,
    clean_up_versions_and_trash: () => this.cleanUpVersionsAndTrash(),
    get_config: async () => this.toAppConfig(await this.loadConfig()),

    set_notes_dir: async ({ path }) => {
      const db = await this.db();
      const ws = path === "Browser storage" || path === "browser" ? "browser" : "onedrive";
      await idbPut(db, STORE_META, IDB_META_KEYS.ACTIVE_WORKSPACE, ws);
      const cfg = await this.loadConfig();
      return this.toAppConfig(cfg);
    },
    path_exists: () => false,

    // Only the present fields change; clamps mirror `ConfigPatch::apply` in storage.rs.
    // Calendar sync and Peek are desktop-only; the web app just stores the values so the shared config shape stays whole.
    update_config: async ({ patch }) => {
      const cfg = await this.loadConfig();
      if (patch.colorMode !== undefined) cfg.colorMode = patch.colorMode;
      if (patch.themeMode !== undefined) cfg.themeMode = patch.themeMode;
      if (patch.languageMode !== undefined) cfg.languageMode = patch.languageMode;
      if (patch.startupTabMode !== undefined) cfg.startupTabMode = patch.startupTabMode;
      if (patch.wordWrap !== undefined) cfg.wordWrap = patch.wordWrap;
      if (patch.spellCheck !== undefined) cfg.spellCheck = patch.spellCheck;
      if (patch.spellLanguages !== undefined) cfg.spellLanguages = patch.spellLanguages;
      if (patch.readableLineLength !== undefined) cfg.readableLineLength = patch.readableLineLength;
      if (patch.autoCheckUpdates !== undefined) cfg.autoCheckUpdates = patch.autoCheckUpdates;
      if (patch.calendarSyncEnabled !== undefined) cfg.calendarSyncEnabled = patch.calendarSyncEnabled;
      if (patch.calendarAutoAdd !== undefined) cfg.calendarAutoAdd = patch.calendarAutoAdd;
      if (patch.minutesName !== undefined) cfg.minutesName = Array.from(patch.minutesName.trim()).slice(0, 60).join("");
      if (patch.fontSize !== undefined) cfg.fontSize = Math.min(18, Math.max(12, patch.fontSize));
      if (patch.lineHeight !== undefined) cfg.lineHeight = Math.min(1.8, Math.max(1.3, patch.lineHeight));
      if (patch.occurrenceHint !== undefined) cfg.occurrenceHint = patch.occurrenceHint;
      if (patch.statusBarVisible !== undefined) cfg.statusBarVisible = patch.statusBarVisible;
      if (patch.earlyUpdates !== undefined) cfg.earlyUpdates = patch.earlyUpdates;
      if (patch.phoneCompanion !== undefined) cfg.phoneCompanion = patch.phoneCompanion;
      if (patch.tabLabelStyle !== undefined) cfg.tabLabelStyle = patch.tabLabelStyle;
      if (patch.historyPaneShare !== undefined) cfg.historyPaneShare = Math.min(0.60, Math.max(0.18, patch.historyPaneShare));
      if (patch.actionsPaneShare !== undefined) cfg.actionsPaneShare = Math.min(0.60, Math.max(0.18, patch.actionsPaneShare));
      if (patch.pureBlack !== undefined) cfg.pureBlack = patch.pureBlack;
      if (patch.peek !== undefined) cfg.peek = clampPeek(patch.peek);
      if (patch.lastSeenVersion !== undefined) cfg.lastSeenVersion = patch.lastSeenVersion;
      if (patch.onboardingCompleted !== undefined) cfg.onboardingCompleted = patch.onboardingCompleted;
      await this.saveConfig(cfg);
      return this.toAppConfig(cfg);
    },

    list_note_files: () => this.listValidFilenames(),

    read_note: async ({ filename }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, filename);
      return note?.content ?? null;
    },

    write_note: async ({ filename, content, expectedHash, keepVersion }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const current = await idbGet<StoredNote>(db, store, filename);
      // §94: compare-and-swap, same contract as storage.rs's write_note_at.
      if (typeof expectedHash === "string") {
        // A missing note matches the empty-content hash, like storage.rs.
        if ((current?.contentHash ?? (await sha256Hex(""))) !== expectedHash) {
          throw new Error(`conflict: note changed on disk: ${filename}`);
        }
      }
      // After the compare-and-swap, as in storage.rs: a refused write keeps no version.
      if (current && current.content.trim().length > 0) {
        if (keepVersion || (await this.shouldKeepVersion(filename, content, expectedHash ?? null))) {
          try {
            await this.keepVersion(filename, current.content);
          } catch (e) {
            // §548, as in storage.rs: only a write that throws text away on purpose needs its earlier version.
            if (keepVersion || typeof expectedHash !== "string" || content.trim() === "") throw e;
            console.warn(`No earlier version kept for ${filename}`, e);
          }
        }
      }
      const text = normalizeNoteText(content);
      const note: StoredNote = { content: text, contentHash: await sha256Hex(text), modifiedMs: Date.now() };
      await idbTransaction(db, [store], async (w) => {
        // Compared again in the step that writes: a sync can have stored a newer text since the check above (§550).
        const now = await w.get<StoredNote>(store, filename);
        if (typeof expectedHash === "string" && now?.contentHash !== current?.contentHash) {
          throw new Error(`conflict: note changed on disk: ${filename}`);
        }
        await w.put(store, filename, note);
      });
      void askToKeepStorage();
      return metadataOf(note);
    },

    // #63: a missing entry is not an error — mirrors storage.rs's own
    // idempotent `delete_note_at`.
    delete_note: async ({ filename, expectedHash }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const current = await idbGet<StoredNote>(db, store, filename);
      if (typeof expectedHash === "string") {
        if (!current) return;
        if (current.contentHash !== expectedHash) throw new Error(`conflict: note changed on disk: ${filename}`);
      }
      const text = current ? normalizeNoteText(current.content) : "";
      let trashed: string | null = null;
      if (!current || text.trim().length === 0) {
        const vers = (await idbGet<StoredVersionEntry[]>(db, STORE_META, `versions:${filename}`)) ?? [];
        if (vers.length > 0) {
          const newest = vers[0];
          const versionText = normalizeNoteText(newest.content);
          if (versionText.trim().length > 0) {
            trashed = versionText;
          }
        }
      } else {
        trashed = text;
      }
      const recordDelete = store === STORE_NOTES_CLOUD ? await this.syncEngine.localDeleteRecorder(filename) : null;
      // In one step (§550): never in the trash and still there, or gone without having reached the trash.
      await idbTransaction(db, [STORE_META, store], async (w) => {
        const now = await w.get<StoredNote>(store, filename);
        if (now?.contentHash !== current?.contentHash) throw new Error(`conflict: note changed on disk: ${filename}`);
        if (trashed !== null) {
          const trash = (await w.get<{ filename: string; content: string; deletedMs: number }[]>(STORE_META, "trash")) ?? [];
          await w.put(STORE_META, "trash", [...trash, { filename, content: trashed, deletedMs: Date.now() }]);
        }
        if (current) await w.delete(store, filename);
        // Also in this step (§554): a note that is gone here without OneDrive ever hearing of it would never come back.
        await recordDelete?.(w);
      });
    },

    list_trash: async () => {
      const db = await this.db();
      const raw = (await idbGet<{ filename: string; content: string; deletedMs: number }[]>(db, STORE_META, "trash")) ?? [];
      return [...raw]
        .sort((a, b) => b.deletedMs - a.deletedMs)
        .map((item) => {
          const d = new Date(item.deletedMs);
          const y = d.getUTCFullYear();
          const m = String(d.getUTCMonth() + 1).padStart(2, "0");
          const day = String(d.getUTCDate()).padStart(2, "0");
          const h = String(d.getUTCHours()).padStart(2, "0");
          const min = String(d.getUTCMinutes()).padStart(2, "0");
          const s = String(d.getUTCSeconds()).padStart(2, "0");
          const stamp = `${y}${m}${day}-${h}${min}${s}`;
          const name = `${stamp}_${item.filename}`;
          const firstLine = item.content.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
          const preview = firstLine.slice(0, 80);
          return {
            name,
            originalFilename: item.filename,
            deletedMs: item.deletedMs,
            preview,
          };
        });
    },

    restore_from_trash: async ({ name }) => {
      if (name.includes("/") || name.includes("\\")) throw new Error("Invalid trash name");
      const parts = name.split("_");
      if (parts.length !== 2) throw new Error("Invalid trash name");
      const [stamp, orig] = parts;
      if (!/^\d{8}-\d{6}$/.test(stamp) || !isValidNoteFilename(orig)) {
        throw new Error("Invalid trash name");
      }
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const trash = (await idbGet<{ filename: string; content: string; deletedMs: number }[]>(db, STORE_META, "trash")) ?? [];
      const idx = trash.findIndex((item) => {
        const d = new Date(item.deletedMs);
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, "0");
        const day = String(d.getUTCDate()).padStart(2, "0");
        const h = String(d.getUTCHours()).padStart(2, "0");
        const min = String(d.getUTCMinutes()).padStart(2, "0");
        const s = String(d.getUTCSeconds()).padStart(2, "0");
        const itemStamp = `${y}${m}${day}-${h}${min}${s}`;
        return `${itemStamp}_${item.filename}` === name;
      });
      if (idx === -1) {
        throw new Error(`Trash item not found: ${name}`);
      }
      const item = trash[idx];
      const text = normalizeNoteText(item.content);
      const note: StoredNote = { content: text, contentHash: await sha256Hex(text), modifiedMs: Date.now() };
      const copies = new Set((await idbGetAllKeys(db, STORE_CONFLICTS)).map(String));
      let restoredAs = orig;
      await idbTransaction(db, [STORE_META, STORE_CONFLICTS, store], async (w) => {
        const there = await w.get<StoredNote>(store, orig);
        // Read again: a sync can have added notes to the trash meanwhile (§550).
        const now = (await w.get<{ filename: string; content: string; deletedMs: number }[]>(STORE_META, "trash")) ?? [];
        const at = now.findIndex((x) => x.filename === item.filename && x.deletedMs === item.deletedMs && x.content === item.content);
        if (there && there.content.trim().length > 0) {
          // §552: the note stays; the old text goes next to it, where the two can be compared.
          restoredAs = freeConflictCopyName(orig, (n) => copies.has(n));
          await w.put(STORE_CONFLICTS, restoredAs, text);
        } else {
          await w.put(store, orig, note);
        }
        await w.put(STORE_META, "trash", now.filter((_, i) => i !== at));
      });
      return restoredAs;
    },

    list_versions: async ({ filename }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const db = await this.db();
      const raw = (await idbGet<StoredVersionEntry[]>(db, STORE_META, `versions:${filename}`)) ?? [];
      return raw.map(({ name, savedMs, sizeBytes }) => ({ name, savedMs, sizeBytes }));
    },

    read_version: async ({ filename, name }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const baseName = name.endsWith(".txt") ? name.slice(0, -4) : name;
      const db = await this.db();
      const vers = (await idbGet<StoredVersionEntry[]>(db, STORE_META, `versions:${filename}`)) ?? [];
      const v = vers.find((x) => x.name === baseName);
      if (!v) throw new Error(`Version not found: ${name}`);
      return normalizeNoteText(v.content);
    },

    restore_version: async ({ filename, name }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const baseName = name.endsWith(".txt") ? name.slice(0, -4) : name;
      const db = await this.db();
      const vers = (await idbGet<StoredVersionEntry[]>(db, STORE_META, `versions:${filename}`)) ?? [];
      const v = vers.find((x) => x.name === baseName);
      if (!v) throw new Error(`Version not found: ${name}`);
      const store = await this.getActiveNotesStore();
      const current = await idbGet<StoredNote>(db, store, filename);
      if (current && current.content.trim().length > 0) {
        await this.keepVersion(filename, current.content);
      }
      const text = normalizeNoteText(v.content);
      const note: StoredNote = { content: text, contentHash: await sha256Hex(text), modifiedMs: Date.now() };
      await idbPut(db, store, filename, note);
      return metadataOf(note);
    },


    get_file_metadata: async ({ filename }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      return metadataOf(await idbGet<StoredNote>(db, store, filename));
    },

    read_note_with_metadata: async ({ filename }) => {
      if (!isValidNoteFilename(filename)) throw new Error(`Invalid note filename: ${filename}`);
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, filename);
      return { content: note?.content ?? null, metadata: metadataOf(note) };
    },

    write_conflict_copy: async ({ name, content }) => {
      if (!/^[A-Za-z0-9._-]+\.txt$/.test(name) || name.includes("..")) {
        throw new Error(`Invalid conflict-copy filename: ${name}`);
      }
      const db = await this.db();
      await idbPut(db, STORE_CONFLICTS, name, content);
      const ws = await this.getActiveWorkspace();
      const prefix = ws === "onedrive" ? "OneDrive" : NOTES_DIR_PLACEHOLDER;
      return `${prefix}/.chrononote-conflicts/${name}`;
    },

    // §551: backups are files next to a notes folder; the web app has neither.
    run_backup: async () => NO_BACKUP,
    backup_status: async () => NO_BACKUP,
    list_backups: async () => [],
    compare_backup: async () => {
      throw new Error("Backups are not available in the web app.");
    },
    read_backup_note: async () => {
      throw new Error("Backups are not available in the web app.");
    },
    restore_from_backup: async () => {
      throw new Error("Backups are not available in the web app.");
    },

    check_notes: async () => ({ noteCount: (await this.listValidFilenames()).length, unreadable: [], agendaMs: null }),

    list_conflict_copies: async () => {
      const copies = await idbGetAllEntries<string>(await this.db(), STORE_CONFLICTS);
      return copies
        .map(([key, text]) => ({ name: String(key), filename: noteOfConflictCopy(String(key)), text }))
        .filter((c): c is typeof c & { filename: string } => c.filename !== null)
        // IndexedDB keeps no time with it; the name starts with the note's day.
        .map(({ name, filename, text }) => ({ name, filename, savedMs: 0, firstLine: firstLineOf(text) }))
        .sort((a, b) => b.name.localeCompare(a.name));
    },

    read_conflict_copy: async ({ name }) => {
      const text = noteOfConflictCopy(name) && (await idbGet<string>(await this.db(), STORE_CONFLICTS, name));
      if (typeof text !== "string") throw new Error(`Conflict copy not found: ${name}`);
      return normalizeNoteText(text);
    },

    trash_conflict_copy: async ({ name }) => {
      const filename = noteOfConflictCopy(name);
      if (!filename) throw new Error(`Invalid conflict-copy filename: ${name}`);
      // In one step, as `delete_note` does: never in neither place.
      await idbTransaction(await this.db(), [STORE_CONFLICTS, STORE_META], async (w) => {
        const content = await w.get<string>(STORE_CONFLICTS, name);
        if (content === undefined) throw new Error(`Conflict copy not found: ${name}`);
        const trash = (await w.get<{ filename: string; content: string; deletedMs: number }[]>(STORE_META, "trash")) ?? [];
        await w.put(STORE_META, "trash", [...trash, { filename, content, deletedMs: freeTrashTime(filename, trash, Date.now()) }]);
        await w.delete(STORE_CONFLICTS, name);
      });
    },

    write_phone_meetings: async () => {
      throw new Error("The phone companion is not available in the web app.");
    },

    write_phone_outbox: async () => {
      throw new Error("The phone companion is not available in the web app.");
    },

    read_phone_inbox: async () => null,

    read_saved_searches: async () => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".chrononote-searches.txt");
      if (!note) return null;
      if (new TextEncoder().encode(note.content).length > 64 * 1024) {
        throw new Error("saved searches too large");
      }
      return note.content;
    },

    write_saved_searches: async ({ content }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note: StoredNote = {
        content,
        contentHash: await sha256Hex(content),
        modifiedMs: Date.now(),
      };
      await idbPut(db, store, ".chrononote-searches.txt", note);
    },

    read_phone_ledger: async () => null,

    write_phone_ledger: async () => {
      throw new Error("The phone companion is not available in the web app.");
    },

    read_all_notes: async () => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const entries = await idbGetAllEntries<StoredNote>(db, store);
      return entries
        .filter(([key]) => isValidNoteFilename(String(key)))
        .map(([key, note]) => [String(key), note.content] as [string, string])
        .sort(([a], [b]) => a.localeCompare(b));
    },

    read_tab_session: async () => {
      const db = await this.db();
      const key = await this.getActiveSessionKey();
      return (await idbGet<TabSession>(db, STORE_META, key)) ?? null;
    },

    write_tab_session: async ({ openTabs, activeTab, lastOpenedDate, autoAddedMeetings }) => {
      const db = await this.db();
      const key = await this.getActiveSessionKey();
      const pruned = pruneAutoAddedMeetings(autoAddedMeetings, lastOpenedDate);
      const session: TabSession = {
        schemaVersion: 1,
        openTabs: openTabs ?? [],
        activeTab: activeTab ?? null,
        lastOpenedDate: lastOpenedDate ?? null,
      };
      if (pruned) {
        session.autoAddedMeetings = pruned;
      }
      await idbPut(db, STORE_META, key, session);
    },

    import_notes_bundle: async ({ notes, mode }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      let imported = 0;
      let skipped = 0;
      for (const [filename, content] of Object.entries(notes)) {
        if (!isValidNoteFilename(filename)) {
          skipped++;
          continue;
        }
        if (mode === "merge" && (await idbGet(db, store, filename)) !== undefined) {
          skipped++;
          continue;
        }
        if (mode === "replace") {
          const current = await idbGet<StoredNote>(db, store, filename);
          if (current && current.content.trim().length > 0) {
            await this.keepVersion(filename, current.content);
          }
        }
        await idbPut(db, store, filename, {
          content: normalizeNoteText(content),
          contentHash: await sha256Hex(normalizeNoteText(content)),
          modifiedMs: Date.now(),
        });
        imported++;
      }
      if (mode === "replace") {
        // Only after every note is written: old notes survive a failure part-way.
        for (const key of await this.listValidFilenames()) {
          if (!Object.prototype.hasOwnProperty.call(notes, key)) {
            const current = await idbGet<StoredNote>(db, store, key);
            if (current && current.content.trim().length > 0) {
              await this.keepVersion(key, current.content);
            }
            await idbDelete(db, store, key);
          }
        }
      }
      return { imported, skipped };
    },

    // `.agenda.json` is a file in the desktop app's notes folder — the web
    // app reads it from IndexedDB once OneDrive has synced it down.
    read_agenda_for_date: async ({ date }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      return activeTitlesForDate(parseAgendaMeetings(note?.content), date);
    },

    // Peek's call note is desktop-only; the web app only implements the contract.
    read_agenda_entries_for_date: async ({ date }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      return activeEntriesForDate(parseAgendaMeetings(note?.content), date);
    },

    read_agenda_details_for_date: async ({ date }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      return activeDetailsForDate(parseAgendaMeetings(note?.content), date);
    },

    // #78: the real titles of the day's cancelled/declined/forwarded meetings.
    read_agenda_removed_for_date: async ({ date }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      return removedTitlesForDate(parseAgendaMeetings(note?.content), date);
    },

    read_agenda_after: async ({ afterDate }) => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      return activeTitlesAfterDate(parseAgendaMeetings(note?.content), afterDate);
    },

    read_agenda_dates: async () => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      if (!note || !note.content.trim()) return [];
      try {
        return activeAgendaDates(parseAgendaMeetings(note.content));
      } catch {
        return [];
      }
    },

    agenda_file_exists: async () => {
      const db = await this.db();
      const store = await this.getActiveNotesStore();
      const note = await idbGet<StoredNote>(db, store, ".agenda.json");
      return note !== undefined;
    },

    onedrive_login: () => this.syncEngine.login(),
    onedrive_logout: async ({ removeLocalData }) => {
      await this.syncEngine.logout(removeLocalData === true);
      if (removeLocalData === true) globalThis.localStorage?.removeItem(`chrononote.unsaved.${STORE_NOTES_CLOUD}`);
    },
    onedrive_get_account: () => this.syncEngine.getAccount(),
    onedrive_list_folders: ({ parentId }) => this.syncEngine.listFolders(parentId),
    onedrive_create_folder: ({ parentId, name }) => this.syncEngine.createFolder(parentId, name),
    onedrive_set_folder: ({ folderId, folderPath }) => this.syncEngine.setFolder({ folderId, folderPath }),
    onedrive_get_folder: () => this.syncEngine.getFolder(),
    onedrive_exchange_code: ({ code, state }) => this.syncEngine.exchangeCodeDirect(code, state),
    onedrive_sync_now: () => this.syncEngine.syncNow(),
    onedrive_get_conflicts: () => this.syncEngine.listConflicts(),
    onedrive_resolve_conflict: ({ name, resolution, shown }) => this.syncEngine.resolveConflict(name, resolution, shown),
    onedrive_get_sync_status: () => this.syncEngine.getStatus(),
    onedrive_get_advanced_config: () => this.syncEngine.getAdvancedConfig(),
    onedrive_set_advanced_config: ({ config }) => this.syncEngine.setAdvancedConfig(config),
    web_held_removals: () => this.syncEngine.listHeldRemovals(),
    web_resolve_removals: ({ remove }) => this.syncEngine.resolveHeldRemovals(remove),
    save_scratchpad_drafts: async ({ drafts }) => {
      const db = await this.db();
      await idbPut(db, STORE_META, "scratchpad_drafts", drafts);
    },
    // Not in IndexedDB: that is what just refused the save.
    read_unsaved_notes: async () => localStorage.getItem(await this.unsavedKey()),
    write_unsaved_notes: async ({ content }) => {
      // At once when the place is known: this may be the last thing a page does before it closes (§554).
      const now = this.lastNotesStore && `chrononote.unsaved.${this.lastNotesStore}`;
      if (now) localStorage.setItem(now, content);
      const key = await this.unsavedKey();
      if (key === now) return;
      if (now) localStorage.removeItem(now);
      localStorage.setItem(key, content);
    },
    load_scratchpad_drafts: async () => {
      const db = await this.db();
      return (await idbGet<Record<string, string>>(db, STORE_META, "scratchpad_drafts")) ?? {};
    },
    web_check_browser_notes: async () => {
      await this.ensureMigrated();
      const db = await this.db();
      const keys = await idbGetAllKeys(db, STORE_NOTES_BROWSER);
      const filenames = (keys as string[]).filter(isValidNoteFilename);
      return { count: filenames.length, filenames };
    },
    onedrive_prepare_folder_switch: ({ newFolderId }) => this.syncEngine.prepareFolderSwitch(newFolderId),
    web_migrate_browser_notes: async () => {
      return this.migrateBrowserNotesToCloud();
    },
    get_sync_health: () => this.syncEngine.getSyncHealth(),
    append_log: async ({ level, message }) => {
      const db = await this.db();
      const current = (await idbGet<string[]>(db, STORE_META, "app_log")) ?? [];
      const flat = message.replace(/\r?\n/g, " | ").slice(0, 2000);
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
      current.push(`${stamp} UTC  ${level}  ${flat}`);
      const trimmed = current.slice(-500);
      await idbPut(db, STORE_META, "app_log", trimmed);
    },
    read_log_tail: async ({ lines }) => {
      const db = await this.db();
      const current = (await idbGet<string[]>(db, STORE_META, "app_log")) ?? [];
      const count = Math.min(Math.max(0, lines), 500);
      return current.slice(-count).join("\n");
    },
    open_log_folder: async () => {},
    write_export_file: async () => {},
    spell_available_languages: async () => [],
    spell_windows_languages: async () => [],
    spell_set_languages: async ({ tags }: { tags: string[] }) => tags,
    spell_languages: async () => [],
    spell_check_lines: async ({ lines }) => lines.map(() => []),
    spell_suggest: async () => [],
    spell_add: async () => null,
    spell_ignore: async () => null,
    // Desktop window commands (Peek, Snap Layouts, Zen, installer): the web app never calls them.
    peek_set_bounds: async () => {},
    peek_set_transparent: async () => {},
    peek_dock_bottom: async () => {
      throw new Error("docking Peek is a desktop feature");
    },
    peek_undock: async () => {},
    peek_dock_state: async () => ({ docked: false, registered: false, lostPending: false, window: null, work: null, monitors: 0 }),
    peek_log: async () => {},
    snap_overlay_set_rect: async () => {},
    zen_cover_monitor: async () => {},
    zen_prepare_leave: async () => {},
    install_update: async () => {},
  };


  /** Erases everything (`notes`, `conflicts`, `config`, `session`) — the
   * "replace everything" import mode reuses the narrower per-store clear
   * inside `import_notes_bundle` instead; this is exposed separately for
   * a possible future "reset this browser's data" Settings action, not
   * currently wired to any UI. */
  async clearAll(): Promise<void> {
    const db = await this.db();
    await Promise.all([
      idbClear(db, STORE_NOTES),
      idbClear(db, STORE_NOTES_BROWSER),
      idbClear(db, STORE_NOTES_CLOUD),
      idbClear(db, STORE_NOTES_ARCHIVE),
      idbClear(db, STORE_CONFLICTS),
      idbClear(db, STORE_META),
    ]);
  }

  async invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (Object.prototype.hasOwnProperty.call(this.core, cmd)) {
      const handler = this.core[cmd as TauriCommand] as (a: unknown) => unknown;
      return handler(args);
    }
    switch (cmd) {
      case "plugin:app|version":
        return this.appVersion;
      case "plugin:opener|open_url":
        // A real link-out still makes sense in the browser — just a
        // normal new-tab navigation instead of the OS's default browser.
        window.open(String(args.url ?? (args as Record<string, unknown>).path), "_blank", "noopener");
        return null;
      case "plugin:event|listen":
        return 0; // no Tauri events ever fire in the web app; nothing to wire up
      case "plugin:event|unlisten":
        return null;
      default:
        if (cmd.startsWith("plugin:window|") || cmd.startsWith("plugin:webview|")) {
          // No OS window to introspect — same benign stand-ins the mock
          // returns, so window-chrome/title-sync code paths don't throw.
          if (cmd.endsWith("|is_fullscreen") || cmd.endsWith("|is_maximized")) return false;
          if (cmd.endsWith("|scale_factor")) return 1;
          return null;
        }
        // §update-check: `plugin:updater|*` is intentionally NOT handled
        // here — the web app's Settings/About hide the whole Updates
        // section (there's no installer to update; refreshing the page
        // always serves the latest deployed build), so nothing should
        // ever call these. Falling through to the warning below makes a
        // future gating mistake loud instead of silently returning a
        // fake "no update" answer.
        console.warn(`[WebBackend] unhandled invoke: ${cmd}`, args);
        return null;
    }
  }
}

declare global {
  interface Window {
    __CHRONO_WEBAPP__?: WebBackend;
  }
}

/** Installs `WebBackend` as `window.__TAURI_INTERNALS__`, the same shape
 * `installMockTauri` uses — see that function's doc comment for why the
 * frontend never needs to know which of the three it's talking to. */
export function installWebBackend(appVersion: string): WebBackend {
  const backend = new WebBackend(appVersion);
  void backend.requestPersistentStorage();

  let nextCallbackId = 1;
  const callbacks = new Map<number, (payload: unknown) => void>();

  window.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args?: Record<string, unknown>) => backend.invoke(cmd, args ?? {}),
    transformCallback: (cb: (payload: unknown) => void, _once = false) => {
      const id = nextCallbackId++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    convertFileSrc: (path: string) => path,
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
  };
  (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
  };

  window.__CHRONO_WEBAPP__ = backend;
  return backend;
}

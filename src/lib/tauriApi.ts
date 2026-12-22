import { invoke as coreInvoke, type Channel } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  AgendaDetails,
  AppConfig,
  ColorMode,
  ConfigPatch,
  FileMetadata,
  FolderSwitchResult,
  ImportMode,
  ImportResult,
  LanguageMode,
  NoteWithMetadata,
  OneDriveSyncResult,
  SyncHealth,
  TabSession,
  ThemeMode,
  StartupTabMode,
  PeekConfig,
} from "./types";
import type {
  BackupComparison,
  BackupFile,
  BackupRestoreResult,
  BackupStatus,
  ConflictCopy,
  NotesCheck,
  NoteVersion,
  TabLabelStyle,
  TrashItem,
} from "./generated/tauri-types";
import type {
  CommandArgs,
  CommandReturn,
  OneDriveAdvancedConfig,
  OneDriveLoginResult,
  SyncConflict,
  SyncConflictResolution,
  TauriCommand,
} from "./tauriCommands";

/** Every Rust IPC call goes through this: the command name is constrained
 * to `TauriCommands`, and the arg shape + resolved type are checked
 * against it (see `tauriCommands.ts`). A command that exists in Rust but
 * not the contract — or an arg typo — fails `svelte-check` here. */
function invoke<K extends TauriCommand>(cmd: K, args: CommandArgs<K>): Promise<CommandReturn<K>> {
  return coreInvoke(cmd, args);
}

export function getConfig(): Promise<AppConfig> {
  return invoke("get_config", {});
}

export function setNotesDir(path: string): Promise<AppConfig> {
  return invoke("set_notes_dir", { path });
}

/** Partial settings update: only the fields present change (clamps applied in the backend). */
export function updateConfig(patch: ConfigPatch): Promise<AppConfig> {
  return invoke("update_config", { patch });
}

export function setColorMode(mode: ColorMode): Promise<AppConfig> {
  return updateConfig({ colorMode: mode });
}

export function setWordWrap(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ wordWrap: enabled });
}

export function setSpellCheck(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ spellCheck: enabled });
}

export function setSpellLanguagesConfig(languages: string[] | null): Promise<AppConfig> {
  return updateConfig({ spellLanguages: languages ?? undefined });
}

export function setReadableLineLength(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ readableLineLength: enabled });
}

export function setAutoCheckUpdates(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ autoCheckUpdates: enabled });
}

export function setEarlyUpdates(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ earlyUpdates: enabled });
}

export function setThemeMode(mode: ThemeMode): Promise<AppConfig> {
  return updateConfig({ themeMode: mode });
}

export function setLanguageMode(mode: LanguageMode): Promise<AppConfig> {
  return updateConfig({ languageMode: mode });
}

export function setCalendarSyncEnabled(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ calendarSyncEnabled: enabled });
}

export function setCalendarAutoAdd(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ calendarAutoAdd: enabled });
}

export function setMinutesName(name: string): Promise<AppConfig> {
  return updateConfig({ minutesName: name });
}

export function setFontSize(fontSize: number): Promise<AppConfig> {
  return updateConfig({ fontSize });
}

export function setLineHeight(lineHeight: number): Promise<AppConfig> {
  return updateConfig({ lineHeight });
}

export function setPureBlack(pureBlack: boolean): Promise<AppConfig> {
  return updateConfig({ pureBlack });
}

export function setStartupTabMode(mode: StartupTabMode): Promise<AppConfig> {
  return updateConfig({ startupTabMode: mode });
}

export function setOccurrenceHint(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ occurrenceHint: enabled });
}

export function setPhoneCompanion(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ phoneCompanion: enabled });
}

export function setStatusBarVisible(enabled: boolean): Promise<AppConfig> {
  return updateConfig({ statusBarVisible: enabled });
}

export function setTabLabelStyle(style: TabLabelStyle): Promise<AppConfig> {
  return updateConfig({ tabLabelStyle: style });
}

export function setHistoryPaneShare(share: number): Promise<AppConfig> {
  return updateConfig({ historyPaneShare: share });
}

export function setActionsPaneShare(share: number): Promise<AppConfig> {
  return updateConfig({ actionsPaneShare: share });
}

export function setPeek(peek: PeekConfig): Promise<AppConfig> {
  return updateConfig({ peek });
}

export function setLastSeenVersion(version: string): Promise<AppConfig> {
  return updateConfig({ lastSeenVersion: version });
}

export function setOnboardingCompleted(completed: boolean): Promise<AppConfig> {
  return updateConfig({ onboardingCompleted: completed });
}

export function listNoteFiles(): Promise<string[]> {
  return invoke("list_note_files", {});
}

export function readNote(filename: string): Promise<string | null> {
  return invoke("read_note", { filename });
}

/** Write a note. `expectedHash` opts into a compare-and-swap: the write
 * is rejected (error message starting `conflict: note changed on disk`)
 * if the file's current SHA-256 isn't `expectedHash` — used only by the
 * conflict-resolution "keep my version" path (§94), never by autosave.
 * Resolves to the metadata of what was just written. */
export function writeNote(
  filename: string,
  content: string,
  expectedHash?: string | null,
  options?: { keepVersion?: boolean },
): Promise<FileMetadata> {
  const args: { filename: string; content: string; expectedHash: string | null; keepVersion?: boolean } = {
    filename,
    content,
    expectedHash: expectedHash ?? null,
  };
  if (options?.keepVersion !== undefined) {
    args.keepVersion = options.keepVersion;
  }
  return invoke("write_note", args);
}

/** #63: removes a note file from disk. A missing file is not an error —
 * see `storage.rs::delete_note_at`'s own doc comment for why. */
export function deleteNote(filename: string, expectedHash?: string): Promise<void> {
  return invoke("delete_note", { filename, expectedHash: expectedHash ?? null });
}

export function listTrash(): Promise<TrashItem[]> {
  return invoke("list_trash", {});
}

export function restoreFromTrash(name: string): Promise<string> {
  return invoke("restore_from_trash", { name });
}

export function listVersions(filename: string): Promise<NoteVersion[]> {
  return invoke("list_versions", { filename });
}

export function readVersion(filename: string, name: string): Promise<string> {
  return invoke("read_version", { filename, name });
}

export function restoreVersion(filename: string, name: string): Promise<FileMetadata> {
  return invoke("restore_version", { filename, name });
}

export function getFileMetadata(filename: string): Promise<FileMetadata> {
  return invoke("get_file_metadata", { filename });
}

export function readNoteWithMetadata(filename: string): Promise<NoteWithMetadata> {
  return invoke("read_note_with_metadata", { filename });
}

/** Write the user's in-memory version to `.chrononote-conflicts/<name>`
 * when they chose "save mine as a copy". `name` is a plain basename the
 * frontend builds from the note's date + the local time. Resolves to the
 * absolute path written, for the confirmation toast. */
export function writeConflictCopy(name: string, content: string): Promise<string> {
  return invoke("write_conflict_copy", { name, content });
}

export function writePhoneMeetings(content: string): Promise<void> {
  return invoke("write_phone_meetings", { content });
}

export function writePhoneOutbox(content: string): Promise<void> {
  return invoke("write_phone_outbox", { content });
}

export function readPhoneInbox(): Promise<string | null> {
  return invoke("read_phone_inbox", {});
}

export function readSavedSearches(): Promise<string | null> {
  return invoke("read_saved_searches", {});
}

export function writeSavedSearches(content: string): Promise<void> {
  return invoke("write_saved_searches", { content });
}

export function readPhoneLedger(): Promise<string | null> {
  return invoke("read_phone_ledger", {});
}

export function writePhoneLedger(content: string): Promise<void> {
  return invoke("write_phone_ledger", { content });
}

export function readUnsavedNotes(): Promise<string | null> {
  return invoke("read_unsaved_notes", {});
}

export function writeUnsavedNotes(content: string): Promise<void> {
  return invoke("write_unsaved_notes", { content });
}

export function setBackupSecondDir(path: string): Promise<AppConfig> {
  return updateConfig({ backupSecondDir: path });
}

export function runBackup(force: boolean): Promise<BackupStatus> {
  return invoke("run_backup", { force });
}

export function backupStatus(): Promise<BackupStatus> {
  return invoke("backup_status", {});
}

export function listBackups(): Promise<BackupFile[]> {
  return invoke("list_backups", {});
}

export function compareBackup(path: string): Promise<BackupComparison> {
  return invoke("compare_backup", { path });
}

export function readBackupNote(path: string, filename: string): Promise<string> {
  return invoke("read_backup_note", { path, filename });
}

export function restoreFromBackup(path: string, filenames: string[]): Promise<BackupRestoreResult> {
  return invoke("restore_from_backup", { path, filenames });
}

export function checkNotes(): Promise<NotesCheck> {
  return invoke("check_notes", {});
}

export function listConflictCopies(): Promise<ConflictCopy[]> {
  return invoke("list_conflict_copies", {});
}

export function readConflictCopy(name: string): Promise<string> {
  return invoke("read_conflict_copy", { name });
}

export function trashConflictCopy(name: string): Promise<void> {
  return invoke("trash_conflict_copy", { name });
}

export function readAllNotes(): Promise<[string, string][]> {
  return invoke("read_all_notes", {});
}

export function readTabSession(): Promise<TabSession | null> {
  return invoke("read_tab_session", {});
}

export function writeTabSession(
  openTabs: string[],
  activeTab: string | null,
  lastOpenedDate: string | null,
  autoAddedMeetings?: Record<string, string[]> | null,
): Promise<void> {
  return invoke("write_tab_session", {
    openTabs,
    activeTab,
    lastOpenedDate,
    ...(autoAddedMeetings !== undefined ? { autoAddedMeetings } : {}),
  });
}

export function pathExists(path: string): Promise<boolean> {
  return invoke("path_exists", { path });
}

/** Writes `notes` (filename -> content, parsed frontend-side from an
 * export file) straight into storage. `"merge"` skips any filename that
 * already exists; `"replace"` clears every existing note first. Shared by
 * the desktop app's "Import notes from a file" Settings entry and the web
 * app's importer. */
export function importNotesBundle(notes: Record<string, string>, mode: ImportMode): Promise<ImportResult> {
  return invoke("import_notes_bundle", { notes, mode });
}

/** The app's own version (from `tauri.conf.json`, kept in sync with
 * `package.json`/`Cargo.toml` at release time) — read live via Tauri's
 * core `app` module rather than baked into a JS constant, so the About
 * drawer never drifts from what's actually running. */
export function getAppVersion(): Promise<string> {
  return getVersion();
}

export function appendLog(level: string, message: string): Promise<void> {
  return invoke("append_log", { level, message });
}

export function readLogTail(lines: number): Promise<string> {
  return invoke("read_log_tail", { lines });
}

export function openLogFolder(): Promise<void> {
  return invoke("open_log_folder", {});
}

/** B1/B2: once after start; the backend collapses old versions and empties the 30-day trash. */
export function cleanUpVersionsAndTrash(): Promise<void> {
  return invoke("clean_up_versions_and_trash", {});
}

/** F1: is there a newer version? Asks the stable manifest, or the early channel's when `early` is on. */
export function checkUpdate(early: boolean): Promise<{ version: string; body: string | null } | null> {
  return invoke("check_update", { early });
}

/** Opens a URL in the OS's default browser (via `tauri-plugin-opener`)
 * rather than navigating the app's own webview to it. */
export function openExternalUrl(url: string): Promise<void> {
  return openUrl(url);
}

/** Calendar sync (`.agenda.json`, see `src-tauri/src/agenda.rs`): already date-scoped, sorted, and
 * de-duplicated titles from `.agenda.json` in the notes folder — see
 * `src-tauri/src/agenda.rs`. */
export function readAgendaRemovedForDate(date: string): Promise<string[]> {
  return invoke("read_agenda_removed_for_date", { date });
}

export function readAgendaEntriesForDate(date: string): Promise<[string, string, string][]> {
  return invoke("read_agenda_entries_for_date", { date });
}

export function readAgendaDetailsForDate(date: string): Promise<AgendaDetails[]> {
  return invoke("read_agenda_details_for_date", { date });
}

export function readAgendaForDate(date: string): Promise<string[]> {
  return invoke("read_agenda_for_date", { date });
}

/** #66: every `(date, title)` pair after `afterDate` — see
 * `src-tauri/src/agenda.rs::read_agenda_after`. */
export function readAgendaAfter(afterDate: string): Promise<[string, string][]> {
  return invoke("read_agenda_after", { afterDate });
}

export function readAgendaDates(): Promise<string[]> {
  return invoke("read_agenda_dates", {});
}

export function agendaFileExists(): Promise<boolean> {
  return invoke("agenda_file_exists", {});
}

export function oneDriveLogin(): Promise<OneDriveLoginResult> {
  return invoke("onedrive_login", {});
}

export function oneDriveLogout(removeLocalData = false): Promise<void> {
  return invoke("onedrive_logout", removeLocalData ? { removeLocalData } : {});
}

export function oneDriveGetAccount(): Promise<{ email: string; displayName: string } | null> {
  return invoke("onedrive_get_account", {});
}

export function oneDriveListFolders(parentId?: string | null): Promise<Array<{ id: string; name: string }>> {
  return invoke("onedrive_list_folders", { parentId: parentId ?? null });
}

export function oneDriveCreateFolder(name: string, parentId?: string | null): Promise<{ id: string; name: string }> {
  return invoke("onedrive_create_folder", { parentId: parentId ?? null, name });
}

export function oneDriveSetFolder(folderId: string, folderPath: string): Promise<void> {
  return invoke("onedrive_set_folder", { folderId, folderPath });
}

export function oneDrivePrepareFolderSwitch(newFolderId: string): Promise<FolderSwitchResult> {
  return invoke("onedrive_prepare_folder_switch", { newFolderId });
}

export function oneDriveGetFolder(): Promise<{ folderId: string; folderPath: string } | null> {
  return invoke("onedrive_get_folder", {});
}

export function oneDriveExchangeCode(code: string, state?: string): Promise<OneDriveLoginResult> {
  return invoke("onedrive_exchange_code", state === undefined ? { code } : { code, state });
}

export function oneDriveSyncNow(): Promise<OneDriveSyncResult> {
  return invoke("onedrive_sync_now", {});
}

export function oneDriveGetConflicts(): Promise<SyncConflict[]> {
  return invoke("onedrive_get_conflicts", {});
}

export function oneDriveResolveConflict(
  name: string,
  resolution: SyncConflictResolution,
  shown?: { local: string; remote: string },
): Promise<boolean> {
  return invoke("onedrive_resolve_conflict", { name, resolution, shown });
}

export function oneDriveGetSyncStatus(): Promise<"idle" | "syncing" | "offline" | "error"> {
  return invoke("onedrive_get_sync_status", {});
}

export function oneDriveGetAdvancedConfig(): Promise<OneDriveAdvancedConfig> {
  return invoke("onedrive_get_advanced_config", {});
}

export function oneDriveSetAdvancedConfig(config: OneDriveAdvancedConfig): Promise<void> {
  return invoke("onedrive_set_advanced_config", { config });
}

export function saveScratchpadDrafts(drafts: Record<string, string>): Promise<void> {
  return invoke("save_scratchpad_drafts", { drafts });
}

export function loadScratchpadDrafts(): Promise<Record<string, string>> {
  return invoke("load_scratchpad_drafts", {});
}

export function webHeldRemovals(): Promise<string[]> {
  return invoke("web_held_removals", {});
}

export function webResolveRemovals(remove: boolean): Promise<void> {
  return invoke("web_resolve_removals", { remove });
}

export function webCheckBrowserNotes(): Promise<{ count: number; filenames: string[] }> {
  return invoke("web_check_browser_notes", {});
}

export function webMigrateBrowserNotes(): Promise<{ migratedCount: number; conflictCount: number }> {
  return invoke("web_migrate_browser_notes", {});
}

export function getSyncHealth(): Promise<SyncHealth> {
  return invoke("get_sync_health", {});
}

export function writeExportFile(path: string, contents: string): Promise<void> {
  return invoke("write_export_file", { path, contents });
}

export function spellLanguages(): Promise<string[]> {
  return invoke("spell_languages", {});
}

export function spellAvailableLanguages(): Promise<string[]> {
  return invoke("spell_available_languages", {});
}

export function spellWindowsLanguages(): Promise<string[]> {
  return invoke("spell_windows_languages", {});
}

export function spellSetLanguages(tags: string[]): Promise<string[]> {
  return invoke("spell_set_languages", { tags });
}

export function spellCheckLines(lines: string[]): Promise<[number, number][][]> {
  return invoke("spell_check_lines", { lines });
}

export function spellSuggest(word: string): Promise<string[]> {
  return invoke("spell_suggest", { word });
}

export function spellAdd(word: string): Promise<null> {
  return invoke("spell_add", { word });
}

export function spellIgnore(word: string): Promise<null> {
  return invoke("spell_ignore", { word });
}

export function peekSetBounds(x: number, y: number, width: number, height: number): Promise<void> {
  return invoke("peek_set_bounds", { x, y, width, height });
}

export function peekSetTransparent(transparent: boolean, r: number, g: number, b: number): Promise<void> {
  return invoke("peek_set_transparent", { transparent, r, g, b });
}

export function peekDockBottom(height: number): Promise<{ x: number; y: number; width: number; height: number }> {
  return invoke("peek_dock_bottom", { height });
}

export function peekUndock(): Promise<void> {
  return invoke("peek_undock", {});
}

/** §404: what the native side holds for docked Peek, for the page's consistency check. */
export function peekDockState(): Promise<import("./peekWindow").DockState> {
  return invoke("peek_dock_state", {});
}

/** §404: docked-Peek logging: "event" to the app log, "detail" to the flight recorder, "warn", or "dump" (write the
 * flight recorder out, `message` = the reason). */
export function peekLog(kind: "event" | "detail" | "warn" | "dump", message: string): Promise<void> {
  return invoke("peek_log", { kind, message });
}

export function snapOverlaySetRect(x: number, y: number, width: number, height: number): Promise<void> {
  return invoke("snap_overlay_set_rect", { x, y, width, height });
}

export function zenCoverMonitor(): Promise<void> {
  return invoke("zen_cover_monitor", {});
}

export function zenPrepareLeave(): Promise<void> {
  return invoke("zen_prepare_leave", {});
}

/** `previous`: an earlier version to go back to (§555), instead of the newest one. */
export function installUpdate<T = unknown>(early: boolean, previous: string | null, onEvent: Channel<T>): Promise<void> {
  return invoke("install_update", { early, previous, onEvent: onEvent as Channel<unknown> });
}



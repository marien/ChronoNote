import type {
  AppError,
  FolderSwitchBlocked,
  FolderSwitchResult,
  OneDriveAccount,
  OneDriveAdvancedConfig,
  OneDriveFolderConfig,
  OneDriveFolderItem,
  OneDriveLoginResult,
  OneDriveSyncResult,
  SyncConflict,
  SyncHealth,
  SyncStatus,
} from "../types";
import type { SyncConflictResolution } from "../tauriCommands";
import { IDB_META_KEYS, IDB_STORES, idbClear, idbDelete, idbGet, idbGetAllEntries, idbPut, idbTransaction, type IdbWriter } from "./idb";
import {
  DEFAULT_CLIENT_ID,
  DEFAULT_TENANT,
  initiateLogin,
  isTokenExpired,
  loadPkceSession,
  refreshAccessToken,
  resolveClientId,
  resolveTenant,
  exchangeCode as authExchangeCode,
  type StoredAuth,
} from "./webOneDriveAuth";
import { DeltaResyncRequiredError, OneDriveClient } from "./oneDriveClient";
import { joinNewNotes, mergeSent } from "./lineMerge";
import { describeApiError, toAppError } from "../apiError";
import { normalizeNoteText } from "../noteText";

export interface FileCacheEntry {
  id: string;
  etag: string;
  localHash: string;
}

export interface PendingConflict {
  remoteContent: string;
  remoteId: string;
  remoteEtag: string;
}

export interface SentText {
  hash: string;
  text: string;
}

export interface SyncCache {
  deltaLink?: string;
  files: Record<string, FileCacheEntry>;
  conflicts: Record<string, PendingConflict>;
  /** §550: texts on their way to OneDrive, noted before the upload. When one of them turns up there, it is our own
   * text (the answer to the upload was lost), not somebody else's change. */
  uploads?: Record<string, SentText[]>;
  /** §550: notes that disappeared from OneDrive in one large removal, kept here until the user decides. */
  heldRemovals?: string[];
}

/** One note's outcome of a sync: its text here and what the sync remembers about it, stored together (§550). */
interface SyncStep {
  name: string;
  /** The new text, `null` to remove the note (it goes to the trash), left out when only the record changes. */
  note?: StoredNote | null;
  /** With `note`: the hash of the text this was based on. If the note has changed since, the step is dropped. */
  expected?: string;
  record: (cache: SyncCache, bases: Record<string, string>) => void;
}

const COMMIT_EVERY_STEPS = 25;
const COMMIT_EVERY_MS = 1500;
/** A removal of at least this many notes, and at least this share of them, is held until the user confirms it. */
const LARGE_REMOVAL_COUNT = 10;
const LARGE_REMOVAL_SHARE = 0.2;

export interface StoredNote {
  content: string;
  contentHash: string;
  modifiedMs: number;
}

import { isValidNoteFilename } from "../noteFilename";

/** i18n Phase 2 (`docs/design/i18n-roadmap.md`): this engine's own
 * `OneDriveSyncResult.message` must be shaped like Rust's `AppError`
 * (the type is shared, from `../types`), not a bare string — these two
 * helpers keep every construction site below terse. `oneDriveSyncBusy()`
 * reuses the exact code desktop's own busy-guard uses, so both platforms
 * show the identical translated message for "a sync is already
 * running." `otherError()` is for everything else this engine's own
 * code produces or catches — untranslated diagnostic text, same as
 * every raw `std::io::Error`/network error on the Rust side. */
function oneDriveSyncBusy(): AppError {
  return { code: "oneDriveSyncBusy" };
}
function otherError(detail: string): AppError {
  return { code: "other", detail };
}

export function isSyncableFile(name: string): boolean {
  return isValidNoteFilename(name) || name === ".agenda.json" || name === ".chrononote-searches.txt";
}

function unionSavedSearchLines(localText: string, remoteText: string): string {
  const localLines = localText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const seen = new Set(localLines);
  const merged = [...localLines];
  for (const line of remoteText.split(/\r?\n/)) {
    if (line.trim().length > 0 && !seen.has(line)) {
      seen.add(line);
      merged.push(line);
    }
  }
  return merged.length > 0 ? merged.join("\n") + "\n" : "";
}

export async function computeSha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export type RemoteChangeAction = "writeLocal" | "adoptRemote" | "divergent";

export function classifyRemoteChange(
  localHash: string | undefined,
  cached: FileCacheEntry | undefined,
  remoteHash: string,
): RemoteChangeAction {
  if (!localHash) return "writeLocal";
  if (localHash === remoteHash) return "adoptRemote";
  if (cached && cached.localHash === localHash) return "writeLocal";
  return "divergent";
}

export class WebOneDriveSyncEngine {
  private getDb: () => Promise<IDBDatabase>;
  private client: OneDriveClient;
  private currentStatus: SyncStatus = "offline";
  private isSyncing = false;
  private lastSyncSuccessMs: number | null = null;
  /** §413: keeps a text as an earlier version of a note (the backend's version history); set by WebBackend. */
  keepVersion: ((filename: string, content: string) => Promise<void>) | null = null;

  constructor(getDb: () => Promise<IDBDatabase>, client?: OneDriveClient) {
    this.getDb = getDb;
    this.client = client ?? new OneDriveClient();
  }

  async getStatus(): Promise<SyncStatus> {
    const auth = await this.getStoredAuth();
    const folder = await this.getFolder();
    if (!auth || !folder) {
      return "offline";
    }
    return this.currentStatus;
  }

  async getSyncHealth(): Promise<SyncHealth> {
    const status = await this.getStatus();
    const db = await this.getDb();
    const allNotes = await idbGetAllEntries<StoredNote>(db, IDB_STORES.NOTES_CLOUD);
    const validNotes = allNotes.filter(([k]) => isSyncableFile(String(k)));
    const localNoteCount = validNotes.length;

    const cache = await this.loadCache();
    let pendingUploadCount = 0;
    for (const [key, note] of validNotes) {
      const filename = String(key);
      if (cache.conflicts[filename]) continue;
      if (note.content === "" && !cache.files[filename]) continue;
      const cached = cache.files[filename];
      if (!cached || cached.localHash !== note.contentHash) {
        pendingUploadCount++;
      }
    }

    if (this.lastSyncSuccessMs === null) {
      const saved = await idbGet<number>(db, IDB_STORES.META, "onedrive_last_sync_success");
      if (saved) this.lastSyncSuccessMs = saved;
    }

    return {
      status,
      lastSyncSuccessMs: this.lastSyncSuccessMs,
      localNoteCount,
      pendingUploadCount,
    };
  }

  setStatus(status: SyncStatus): void {
    this.currentStatus = status;
  }

  async getStoredAuth(): Promise<StoredAuth | null> {
    const db = await this.getDb();
    return (await idbGet<StoredAuth>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_AUTH)) ?? null;
  }

  async saveStoredAuth(auth: StoredAuth): Promise<void> {
    const db = await this.getDb();
    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_AUTH, auth);
  }

  async clearStoredAuth(): Promise<void> {
    const db = await this.getDb();
    await idbDelete(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_AUTH);
  }

  async getAccount(): Promise<OneDriveAccount | null> {
    const auth = await this.getStoredAuth();
    return auth?.account ?? null;
  }

  async getFolder(): Promise<OneDriveFolderConfig | null> {
    const db = await this.getDb();
    return (await idbGet<OneDriveFolderConfig>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_FOLDER)) ?? null;
  }

  async setFolder(config: OneDriveFolderConfig): Promise<void> {
    const db = await this.getDb();
    const current = await this.getFolder();
    const sameFolder = current && current.folderId === config.folderId;

    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_FOLDER, config);
    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_LAST_FOLDER, config);
    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ACTIVE_WORKSPACE, "onedrive");

    let cache = sameFolder ? await this.loadCache() : this.defaultCache();
    cache.deltaLink = undefined;
    await this.saveCache(cache);
    this.setStatus("idle");
  }

  async getAdvancedConfig(): Promise<OneDriveAdvancedConfig> {
    const db = await this.getDb();
    return (await idbGet<OneDriveAdvancedConfig>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_ADVANCED)) ?? {};
  }

  async setAdvancedConfig(config: OneDriveAdvancedConfig): Promise<void> {
    const db = await this.getDb();
    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_ADVANCED, config);
  }

  /**
   * Call before pointing the app at `newFolderId`. The local copy of the notes
   * is a mirror of ONE OneDrive folder, and choosing a folder only resets the
   * sync bookkeeping - so without this, the previous folder's notes would be
   * uploaded into the new one. When the new folder differs from the one the
   * mirror belongs to: sync the old folder first, then clear the mirror.
   *
   * - Still connected to the old folder: a failed sync or held conflicts block
   *   the switch (nothing is cleared) so no unsynced edit is lost.
   * - Signed out since (the old folder is only remembered): try one last sync
   *   against it; if that can't be done, archive the notes into the
   *   `notes_archive` store before clearing, and say how many.
   */
  async prepareFolderSwitch(newFolderId: string): Promise<FolderSwitchResult> {
    const db = await this.getDb();
    const current = await this.getFolder();
    const last =
      current ?? (await idbGet<OneDriveFolderConfig>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_LAST_FOLDER)) ?? null;
    if (!last || last.folderId === newFolderId) return { ready: true, switched: false, archivedCount: 0 };

    const entries = (await idbGetAllEntries<StoredNote>(db, IDB_STORES.NOTES_CLOUD)).filter(([k]) =>
      isSyncableFile(String(k)),
    );
    const cache = await this.loadCache();
    const tombstones = (await idbGet<string[]>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES)) ?? [];
    if (entries.length === 0 && Object.keys(cache.files).length === 0 && tombstones.length === 0) {
      return { ready: true, switched: true, archivedCount: 0 };
    }

    // One last sync against the folder the mirror belongs to.
    if (!current) await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_FOLDER, last);
    let synced = false;
    let syncFailed = false;
    let syncFailureDetail: AppError | undefined;
    let heldCount = 0;
    try {
      let res = await this.syncNow();
      // A note that changed on either side during the sync waits for the next one (§550).
      for (let i = 0; i < 2 && res.success && (await this.hasNotesOnlyHere()); i++) res = await this.syncNow();
      const held = await this.listConflicts();
      synced = res.success && held.length === 0 && !(await this.hasNotesOnlyHere());
      syncFailed = !res.success;
      syncFailureDetail = res.message;
      heldCount = held.length;
    } finally {
      if (!current) await idbDelete(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_FOLDER);
    }

    let archivedCount = 0;
    if (!synced) {
      if (current) {
        // Structured, not a pre-composed English sentence — mirrors
        // `sync.rs::prepare_folder_switch` (i18n Phase 2), so the picker
        // modal translates both platforms' block reason the same way.
        const blocked: FolderSwitchBlocked | undefined = syncFailed
          ? { reason: "syncFailed", folderPath: current.folderPath, detail: syncFailureDetail }
          : heldCount > 0
            ? { reason: "heldConflicts", folderPath: current.folderPath, count: heldCount }
            : undefined; // held removals (the info bar asks about them) or a note that keeps changing
        return { ready: false, switched: true, archivedCount: 0, ...(blocked ? { blocked } : {}) };
      }
      // Signed out earlier and the old folder can't be synced now: keep a copy.
      const stamp = Date.now();
      for (const [k, note] of entries) {
        await idbPut(db, IDB_STORES.NOTES_ARCHIVE, `cloud-${stamp}/${String(k)}`, note);
        archivedCount++;
      }
    }

    await idbClear(db, IDB_STORES.NOTES_CLOUD);
    for (const key of [
      IDB_META_KEYS.ONEDRIVE_CACHE,
      IDB_META_KEYS.ONEDRIVE_BASES,
      IDB_META_KEYS.ONEDRIVE_TOMBSTONES,
      IDB_META_KEYS.SESSION_CLOUD,
    ]) {
      await idbDelete(db, IDB_STORES.META, key);
    }
    return { ready: true, switched: true, archivedCount };
  }

  async logout(removeLocalData = false): Promise<void> {
    await this.clearStoredAuth();
    const db = await this.getDb();
    await idbDelete(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_FOLDER);
    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ACTIVE_WORKSPACE, "browser");
    if (removeLocalData) {
      // Drop this browser's copy of the OneDrive notes and all sync state (shared-browser
      // hygiene). Browser-storage notes are a separate store and are left alone.
      await idbClear(db, IDB_STORES.NOTES_CLOUD);
      await idbDelete(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_LAST_FOLDER);
      for (const key of [
        IDB_META_KEYS.ONEDRIVE_CACHE,
        IDB_META_KEYS.ONEDRIVE_BASES,
        IDB_META_KEYS.ONEDRIVE_TOMBSTONES,
        IDB_META_KEYS.SESSION_CLOUD,
      ]) {
        await idbDelete(db, IDB_STORES.META, key);
      }
    }
    this.setStatus("offline");
  }

  async login(): Promise<OneDriveLoginResult> {
    try {
      const advanced = await this.getAdvancedConfig();
      await initiateLogin(advanced);
      return { success: false, pending: true };
    } catch (e) {
      return {
        success: false,
        pending: false,
        error: toAppError(e),
      };
    }
  }

  async exchangeCodeDirect(code: string, state?: string): Promise<OneDriveLoginResult> {
    try {
      const pkce = loadPkceSession();
      // Web-only — desktop's loopback-listener flow has no equivalent
      // cross-tab/cross-request state to mismatch, so this stays a plain
      // `Other` rather than a dedicated shared code.
      if (pkce && pkce.state !== state) {
        return {
          success: false,
          pending: false,
          error: otherError("Sign-in response did not match this browser's request. Please sign in again."),
        };
      }
      const advanced = await this.getAdvancedConfig();
      const clientId = pkce?.clientId || resolveClientId(advanced);
      const tenant = pkce?.tenant || resolveTenant(advanced);
      const redirectUri = pkce?.redirectUri || `${window.location.origin}${window.location.pathname}`;
      const verifier = pkce?.verifier || "";

      if (!verifier) {
        // Same real condition as desktop's manual-paste fallback — reuse
        // its translated code rather than a web-only duplicate.
        return {
          success: false,
          pending: false,
          error: { code: "oneDriveNoPendingSession" },
        };
      }

      const tokens = await authExchangeCode({
        tenant,
        clientId,
        redirectUri,
        code,
        verifier,
      });

      const profile = await this.client.getUserProfile(tokens.accessToken);
      const stored: StoredAuth = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
        account: profile,
      };

      await this.saveStoredAuth(stored);
      this.setStatus("idle");

      return {
        success: true,
        account: profile,
        pending: false,
      };
    } catch (e) {
      return {
        success: false,
        pending: false,
        error: toAppError(e),
      };
    }
  }

  private async getValidAccessToken(): Promise<string> {
    const auth = await this.getStoredAuth();
    if (!auth) {
      throw new Error("Not signed in to OneDrive");
    }

    if (!isTokenExpired(auth.expiresAt)) {
      return auth.accessToken;
    }

    const advanced = await this.getAdvancedConfig();
    const clientId = resolveClientId(advanced);
    const tenant = resolveTenant(advanced);

    const refreshed = await refreshAccessToken({
      tenant,
      clientId,
      refreshToken: auth.refreshToken,
    });

    const updated: StoredAuth = {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken,
      expiresAt: refreshed.expiresAt,
      account: auth.account,
    };

    await this.saveStoredAuth(updated);
    return updated.accessToken;
  }

  async listFolders(parentId?: string | null): Promise<OneDriveFolderItem[]> {
    const token = await this.getValidAccessToken();
    return this.client.listFolders(token, parentId);
  }

  async createFolder(parentId: string | null | undefined, name: string): Promise<OneDriveFolderItem> {
    const token = await this.getValidAccessToken();
    return this.client.createFolder(token, parentId, name);
  }

  async recordLocalDelete(name: string): Promise<void> {
    const record = await this.localDeleteRecorder(name);
    if (record) await idbTransaction(await this.getDb(), [IDB_STORES.META], record);
  }

  /** Records the deletion inside the transaction that deletes the note. `null`: nothing to record. */
  async localDeleteRecorder(name: string): Promise<((w: IdbWriter) => Promise<void>) | null> {
    if (!isSyncableFile(name) || !(await this.getFolder())) return null;
    return async (w) => {
      const tombstones = (await w.get<string[]>(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES)) ?? [];
      if (tombstones.includes(name)) return;
      await w.put(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES, [...tombstones, name]);
    };
  }

  private defaultCache(): SyncCache {
    return {
      files: {},
      conflicts: {},
    };
  }

  private async loadCache(): Promise<SyncCache> {
    const db = await this.getDb();
    const cache = await idbGet<SyncCache>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_CACHE);
    return (
      cache ?? {
        files: {},
        conflicts: {},
      }
    );
  }

  private async saveCache(cache: SyncCache): Promise<void> {
    const db = await this.getDb();
    await idbPut(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_CACHE, cache);
  }

  /** Stores `steps` and the bookkeeping in one transaction, so a note never changes without its record or the other way
   * round. Returns the notes whose text changed while the sync was working; their steps are dropped. */
  private async commit(steps: SyncStep[], cache: SyncCache, bases: Record<string, string>): Promise<string[]> {
    const { NOTES_CLOUD, META } = IDB_STORES;
    // The records go into copies first: `cache` and `bases` may only say what was really stored. Otherwise a full disk
    // here would make the next sync take the old text for a new edit.
    const nextCache: SyncCache = { ...cache, files: { ...cache.files }, conflicts: { ...cache.conflicts }, uploads: { ...cache.uploads } };
    const nextBases = { ...bases };
    const stored: SyncStep[] = [];
    const moved = await idbTransaction(await this.getDb(), [NOTES_CLOUD, META], async (w) => {
      const moved: string[] = [];
      const removed: { filename: string; content: string; deletedMs: number }[] = [];
      for (const step of steps) {
        if (step.note !== undefined) {
          const current = await w.get<StoredNote>(NOTES_CLOUD, step.name);
          if (current?.contentHash !== step.expected) {
            moved.push(step.name);
            continue;
          }
          if (step.note) {
            await w.put(NOTES_CLOUD, step.name, step.note);
          } else {
            if (current && isValidNoteFilename(step.name) && current.content.trim() !== "") {
              removed.push({ filename: step.name, content: current.content, deletedMs: Date.now() });
            }
            await w.delete(NOTES_CLOUD, step.name);
          }
        }
        step.record(nextCache, nextBases);
        stored.push(step);
      }
      if (removed.length > 0) {
        await w.put(META, IDB_META_KEYS.TRASH, [...((await w.get<unknown[]>(META, IDB_META_KEYS.TRASH)) ?? []), ...removed]);
      }
      await w.put(META, IDB_META_KEYS.ONEDRIVE_CACHE, nextCache);
      await w.put(META, IDB_META_KEYS.ONEDRIVE_BASES, nextBases);
      return moved;
    });
    for (const step of stored) step.record(cache, bases);
    return moved;
  }

  /** True while a note here is not, or not in this version, in OneDrive: clearing the local notes would lose it. */
  private async hasNotesOnlyHere(): Promise<boolean> {
    const cache = await this.loadCache();
    if ((cache.heldRemovals ?? []).length > 0) return true;
    return (await idbGetAllEntries<StoredNote>(await this.getDb(), IDB_STORES.NOTES_CLOUD)).some(([key, note]) => {
      const entry = cache.files[String(key)];
      return isSyncableFile(String(key)) && !(note.content === "" && !entry) && entry?.localHash !== note.contentHash;
    });
  }

  /** The notes of a large removal in OneDrive that waits for the user (§550). */
  async listHeldRemovals(): Promise<string[]> {
    return (await this.loadCache()).heldRemovals ?? [];
  }

  /** `remove`: they go to the trash here too. Otherwise the next sync puts them back in OneDrive. */
  async resolveHeldRemovals(remove: boolean): Promise<void> {
    if (this.isSyncing) throw oneDriveSyncBusy();
    const cache = await this.loadCache();
    const bases = await this.loadBases();
    const steps = (cache.heldRemovals ?? []).map((name): SyncStep => {
      const entry = cache.files[name];
      return {
        name,
        // A note edited since is not what was removed there: it stays, and is uploaded.
        ...(remove && entry ? { note: null, expected: entry.localHash } : {}),
        record: () => {},
      };
    });
    cache.heldRemovals = [];
    for (const { name } of steps) {
      delete cache.files[name];
      delete bases[name];
    }
    await this.commit(steps, cache, bases);
  }

  private async loadBases(): Promise<Record<string, string>> {
    const db = await this.getDb();
    return (await idbGet<Record<string, string>>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_BASES)) ?? {};
  }

  async listConflicts(): Promise<SyncConflict[]> {
    const db = await this.getDb();
    const cache = await this.loadCache();
    const result: SyncConflict[] = [];

    for (const [name, pending] of Object.entries(cache.conflicts)) {
      const note = await idbGet<StoredNote>(db, IDB_STORES.NOTES_CLOUD, name);
      result.push({
        name,
        local: note?.content ?? "",
        remote: pending.remoteContent,
      });
    }

    return result;
  }

  /** `shown`: the texts the user chose between. False, and nothing done, when one of them is another text by now. */
  async resolveConflict(
    name: string,
    resolution: SyncConflictResolution,
    shown?: { local: string; remote: string },
  ): Promise<boolean> {
    if (this.isSyncing) {
      // Thrown directly (not wrapped in an `Error`) so it round-trips through
      // `describeApiError` exactly like a real Tauri command rejection would.
      throw oneDriveSyncBusy();
    }

    const db = await this.getDb();
    const cache = await this.loadCache();
    const pending = cache.conflicts[name];
    if (!pending) {
      throw new Error(`${name} has no sync conflict to resolve`);
    }

    const localNote = await idbGet<StoredNote>(db, IDB_STORES.NOTES_CLOUD, name);
    const localContent = localNote?.content ?? "";
    if (shown && (shown.local !== localContent || shown.remote !== pending.remoteContent)) return false;
    const bases = await this.loadBases();

    // §413 (spec §6.6): the OneDrive text that "mine" overwrites on the next push is kept as an earlier version.
    if (resolution === "mine") await this.keepVersion?.(name, pending.remoteContent);

    let text: string | undefined;
    if (resolution === "theirs") text = pending.remoteContent;
    // The note was cleared and closed here, so its file is gone: "mine" means empty, also in OneDrive (§554).
    else if (resolution === "mine" && !localNote) text = "";
    else if (resolution === "both") text = `${localContent}\n\n---\n# OneDrive version\n\n${pending.remoteContent}`;
    const hash = text === undefined ? undefined : await computeSha256Hex(text);
    const remoteHash = await computeSha256Hex(pending.remoteContent);

    const moved = await this.commit(
      [
        {
          name,
          ...(text !== undefined && hash !== undefined
            ? { note: { content: text, contentHash: hash, modifiedMs: Date.now() }, expected: localNote?.contentHash }
            : {}),
          record: (c, b) => {
            // Rebase onto the remote version we held the conflict against, so the next push carries its etag
            // (If-Match). Left stale, the upload is refused and the choice never lands.
            c.files[name] = {
              id: pending.remoteId,
              etag: pending.remoteEtag,
              // What OneDrive has, not what was last synced: the note can be back at that text, and would then look
              // uploaded while OneDrive keeps the version the user turned down (§565).
              localHash: remoteHash,
            };
            b[name] = pending.remoteContent;
            delete c.conflicts[name];
            // What was sent before is settled by the choice. Kept, the same text from another device would later count as
            // sent from here (§565).
            delete c.uploads?.[name];
          },
        },
      ],
      cache,
      bases,
    );
    // The note changed while the choice was being stored: the choice was about another text, so ask again.
    return moved.length === 0;
  }

  /**
   * Main bi-directional synchronization entry point, wrapped in Web Locks API.
   */
  async syncNow(): Promise<OneDriveSyncResult> {
    if (typeof navigator !== "undefined" && navigator.locks) {
      try {
        const result = await navigator.locks.request(
          "onedrive-sync-lock",
          { ifAvailable: true },
          async (lock) => {
            // Another tab already holds the lock — reuses Rust's own
            // `oneDriveSyncBusy` code (i18n Phase 2) rather than a
            // web-only one; the "in another tab" nuance isn't worth a
            // separate translated message.
            if (!lock) {
              return { success: false, message: oneDriveSyncBusy() };
            }
            return await this.executeSync();
          },
        );
        return result;
      } catch (err) {
        return {
          success: false,
          message: otherError(err instanceof Error ? err.message : String(err)),
        };
      }
    }

    // Fallback if Web Locks not supported
    if (this.isSyncing) {
      return { success: false, message: oneDriveSyncBusy() };
    }
    return this.executeSync();
  }

  /**
   * One-time migration to the LF / no-BOM text format (marker `2`). Notes,
   * bases, held conflicts and the cache's `localHash` values were stored with
   * whatever line endings OneDrive delivered; downloads are now normalized, so
   * the old values must be normalized too or every synced note would look
   * divergent. The new values are worked out first and stored in one transaction,
   * so a failure leaves everything as it was and the next sync retries.
   */
  private async migrateTextFormat(): Promise<void> {
    const db = await this.getDb();
    const done = await idbGet<number>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TEXT_FORMAT);
    if (done === 2) return;

    const rewrites: { store: string; key: IDBValidKey; oldHash: string; note: StoredNote }[] = [];
    const cloudHashes = new Map<string, { oldHash: string; newHash: string }>();
    for (const store of [IDB_STORES.NOTES_CLOUD, IDB_STORES.NOTES_BROWSER]) {
      for (const [key, note] of await idbGetAllEntries<StoredNote>(db, store)) {
        const text = normalizeNoteText(note.content);
        if (text === note.content) continue;
        const newHash = await computeSha256Hex(text);
        rewrites.push({ store, key, oldHash: note.contentHash, note: { ...note, content: text, contentHash: newHash } });
        if (store === IDB_STORES.NOTES_CLOUD) cloudHashes.set(String(key), { oldHash: note.contentHash, newHash });
      }
    }

    const bases = await this.loadBases();
    for (const name of Object.keys(bases)) bases[name] = normalizeNoteText(bases[name]);

    const cache = await this.loadCache();
    for (const [name, entry] of Object.entries(cache.files)) {
      if (bases[name] !== undefined) {
        entry.localHash = await computeSha256Hex(bases[name]);
      } else {
        const changed = cloudHashes.get(name);
        if (changed && entry.localHash === changed.oldHash) entry.localHash = changed.newHash;
      }
    }
    for (const pending of Object.values(cache.conflicts)) {
      pending.remoteContent = normalizeNoteText(pending.remoteContent);
    }

    await idbTransaction(db, [IDB_STORES.META, IDB_STORES.NOTES_CLOUD, IDB_STORES.NOTES_BROWSER], async (w) => {
      for (const { store, key, oldHash, note } of rewrites) {
        // Edited since it was read: saved in the new format already.
        if ((await w.get<StoredNote>(store, key))?.contentHash === oldHash) await w.put(store, key, note);
      }
      await w.put(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_BASES, bases);
      await w.put(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_CACHE, cache);
      await w.put(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TEXT_FORMAT, 2);
    });
  }

  private async executeSync(): Promise<OneDriveSyncResult> {
    this.isSyncing = true;
    this.setStatus("syncing");
    // §451: every note this sync writes or deletes locally, reported back (also when a later step fails) so the
    // app can update its list of all notes for just those.
    const changed = new Set<string>();
    /** Stores what is finished so far; also called when a later step fails. */
    let flush: () => Promise<void> = async () => {};

    try {
      const db = await this.getDb();
      const folderCfg = await this.getFolder();
      if (!folderCfg) {
        throw new Error("No OneDrive folder chosen yet — pick one in Settings");
      }

      const token = await this.getValidAccessToken();
      try {
        await this.migrateTextFormat();
      } catch (e) {
        console.error("OneDrive text-format migration failed; will retry next sync", e);
      }
      const cache = await this.loadCache();
      const bases = await this.loadBases();

      // Phase 1: Replay Local Tombstones
      const tombstones = (await idbGet<string[]>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES)) ?? [];
      /** Notes deleted here that OneDrive has under a newer version tag, with the text that was deleted. */
      const deletedText = new Map<string, string>();
      if (tombstones.length > 0) {
        const settled: string[] = [];
        for (const name of tombstones) {
          const entry = cache.files[name];
          // §413: a note that is back (recreated, or restored from the trash, before this sync) or held in a conflict
          // is just forgotten, not deleted on OneDrive: the rule of the original engine (§184).
          const backLocally = (await idbGet<StoredNote>(db, IDB_STORES.NOTES_CLOUD, name)) !== undefined;
          if (backLocally || cache.conflicts[name]) {
            settled.push(name);
            continue;
          }
          if (entry) {
            try {
              const res = await this.client.deleteItem(token, entry.id, entry.etag);
              if (res === "changed") {
                // The listing below has to show what it is now, so a full one. Until then it stays on the list.
                deletedText.set(name, entry.localHash);
                cache.deltaLink = undefined;
              } else {
                delete cache.files[name];
                delete cache.uploads?.[name];
                delete bases[name];
                settled.push(name);
              }
            } catch {
              // Retry on next sync. The pull below must not bring the note back in the meantime (§554).
              deletedText.set(name, entry.localHash);
            }
          } else {
            settled.push(name);
          }
        }
        await idbTransaction(db, [IDB_STORES.META], async (w) => {
          // Read again: the user may have deleted another note while these were being sent.
          const all = (await w.get<string[]>(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES)) ?? [];
          await w.put(IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES, all.filter((t) => !settled.includes(t)));
        });
      }

      // Phase 2: Pull Remote Changes via delta query
      let deltaRes;
      try {
        deltaRes = await this.client.getFolderDelta(token, folderCfg.folderId, cache.deltaLink);
      } catch (e) {
        // §451: the saved delta link expired. Start over with a full listing: unchanged files are skipped by
        // their eTag, and the full-listing rules below sort out files that are gone.
        if (!(e instanceof DeltaResyncRequiredError) || !cache.deltaLink) throw e;
        cache.deltaLink = undefined;
        deltaRes = await this.client.getFolderDelta(token, folderCfg.folderId, undefined);
      }
      const isFullListing = !cache.deltaLink;
      const seenInListing = new Map<string, string>(); // filename -> id
      // One the user deleted here meanwhile needs no question any more.
      const held = new Set((cache.heldRemovals ?? []).filter((name) => cache.files[name]));
      const removals = new Set<string>();
      const localCount = (await idbGetAllEntries<StoredNote>(db, IDB_STORES.NOTES_CLOUD)).filter(([k]) =>
        isValidNoteFilename(String(k)),
      ).length;

      // Finished notes are stored in small groups, each with its record: often enough that an interruption costs
      // little, seldom enough that a first download of years of notes stays fast.
      let steps: SyncStep[] = [];
      let lastFlush = performance.now();
      let anyMoved = false;
      flush = async () => {
        const batch = steps;
        steps = [];
        lastFlush = performance.now();
        const moved = new Set(await this.commit(batch, cache, bases));
        if (moved.size > 0) anyMoved = true;
        for (const s of batch) if (s.note !== undefined && !moved.has(s.name)) changed.add(s.name);
      };
      const add = async (step: SyncStep): Promise<void> => {
        steps.push(step);
        if (steps.length >= COMMIT_EVERY_STEPS || performance.now() - lastFlush >= COMMIT_EVERY_MS) await flush();
      };
      const settle = (name: string, entry: FileCacheEntry, base: string) => (c: SyncCache, b: Record<string, string>) => {
        b[name] = base;
        c.files[name] = entry;
        delete c.conflicts[name];
        delete c.uploads?.[name];
      };

      for (const item of deltaRes.changes) {
        if (item.isDeleted) {
          // OneDrive often gives only the id. A note with an open question may not be among the synced ones yet (§567).
          const name =
            item.name ||
            Object.entries(cache.files).find(([, f]) => f.id === item.id)?.[0] ||
            Object.entries(cache.conflicts).find(([, c]) => c.remoteId === item.id)?.[0];
          // Replaced rather than removed: the listing also has a file with this name under another id.
          const replaced = name && seenInListing.has(name) && seenInListing.get(name) !== item.id;
          if (name && isSyncableFile(name) && !replaced) removals.add(name);
          continue;
        }

        if (!item.name || !isSyncableFile(item.name)) continue;
        const filename = item.name;
        seenInListing.set(filename, item.id);
        removals.delete(filename);
        held.delete(filename);
        // A name listed twice: the first outcome must be stored before the second one looks at it.
        if (steps.some((s) => s.name === filename)) await flush();

        const cached = cache.files[filename];
        if (cached && item.etag && cached.etag === item.etag) {
          continue;
        }

        const remoteContent = normalizeNoteText(await this.client.downloadFileContent(token, item.id));
        const remoteHash = await computeSha256Hex(remoteContent);
        const localNote = await idbGet<StoredNote>(db, IDB_STORES.NOTES_CLOUD, filename);
        const localHash = localNote?.contentHash;

        // OneDrive can give a file a new tag without its text having changed: the deletion still stands (§554).
        // Also when it was deleted here while this sync was already running (§563).
        if (!localNote && cached && !deletedText.has(filename)) {
          const now = (await idbGet<string[]>(db, IDB_STORES.META, IDB_META_KEYS.ONEDRIVE_TOMBSTONES)) ?? [];
          if (now.includes(filename)) deletedText.set(filename, cached.localHash);
        }
        // Or it is a text sent from here whose answer was lost (§565).
        const ownText =
          deletedText.has(filename) &&
          (deletedText.get(filename) === remoteHash || !!cache.uploads?.[filename]?.some((s) => s.hash === remoteHash));
        if (!localNote && ownText && item.etag) {
          if ((await this.client.deleteItem(token, item.id, item.etag)) === "deleted") {
            delete cache.files[filename];
            delete cache.uploads?.[filename];
            delete bases[filename];
            continue;
          }
        }

        const rebased: FileCacheEntry = {
          id: item.id,
          etag: item.etag ?? "",
          localHash: remoteHash,
        };

        if (localHash === remoteHash) {
          await add({ name: filename, record: settle(filename, rebased, remoteContent) });
          continue;
        }

        const holdConflict = (c: SyncCache) => {
          c.conflicts[filename] = { remoteContent, remoteId: item.id, remoteEtag: item.etag ?? "" };
        };
        if (cache.conflicts[filename]) {
          await add({ name: filename, record: holdConflict });
          continue;
        }

        // Our own earlier upload, of which the answer never arrived: what is here now was typed on top of it.
        const sentFromHere = cache.uploads?.[filename];
        if (localNote && sentFromHere?.some((s) => s.hash === remoteHash)) {
          await add({ name: filename, record: settle(filename, rebased, remoteContent) });
          continue;
        }

        const writeLocal = (content: string, contentHash: string): SyncStep => ({
          name: filename,
          note: { content, contentHash, modifiedMs: Date.now() },
          expected: localHash,
          record: settle(filename, rebased, remoteContent),
        });
        const localText = localNote?.content ?? "";
        const baseContent = bases[filename];
        // Empty because it was only opened here, unlike one the user cleared after a sync (§554): that is a change.
        const neverFilled = localText.trim() === "" && !(cached && baseContent !== undefined);
        if (classifyRemoteChange(localHash, cached, remoteHash) === "writeLocal" || neverFilled) {
          await add(writeLocal(remoteContent, remoteHash));
          continue;
        }

        const mergeResult =
          filename === ".chrononote-searches.txt"
            ? { type: "clean" as const, content: unionSavedSearchLines(localText, remoteContent) }
            : cached && baseContent !== undefined
              ? mergeSent(baseContent, (sentFromHere ?? []).map((s) => s.text), localText, remoteContent)
              : !cached && sentFromHere
                ? joinNewNotes(localText, remoteContent) // written here and elsewhere before either was synced
                : { type: "conflict" as const };

        if (mergeResult.type === "clean") {
          await add(writeLocal(mergeResult.content, await computeSha256Hex(mergeResult.content)));
        } else {
          await add({ name: filename, record: holdConflict });
        }
      }

      if (isFullListing) {
        for (const filename of [...Object.keys(cache.files), ...Object.keys(cache.conflicts)]) {
          if (!seenInListing.has(filename)) removals.add(filename);
        }
      }

      const removeHere: SyncStep[] = [];
      for (const name of removals) {
        const localNote = await idbGet<StoredNote>(db, IDB_STORES.NOTES_CLOUD, name);
        const cached = cache.files[name];
        if (localNote && !(cached && cached.localHash === localNote.contentHash)) {
          delete cache.files[name]; // edited here since: it goes back up as a new file
          delete cache.conflicts[name]; // and there is no other version left to choose (§554)
          held.delete(name);
        } else {
          removeHere.push({
            name,
            ...(localNote ? { note: null, expected: localNote.contentHash } : {}),
            record: (c, b) => {
              delete c.files[name];
              delete c.conflicts[name];
              delete b[name];
            },
          });
        }
      }
      const real = removeHere.filter((s) => s.note === null && isValidNoteFilename(s.name));
      if (real.length >= LARGE_REMOVAL_COUNT && real.length >= localCount * LARGE_REMOVAL_SHARE) {
        for (const s of real) held.add(s.name);
      }
      for (const s of removeHere) if (!held.has(s.name)) await add(s);
      cache.heldRemovals = [...held];
      await flush();

      // A note that was typed in meanwhile was left alone; without the new link the next sync gets its change again.
      if (deltaRes.deltaLink && !anyMoved) {
        cache.deltaLink = deltaRes.deltaLink;
      }

      // Phase 3: Push Local Modifications
      const allNotes = await idbGetAllEntries<StoredNote>(db, IDB_STORES.NOTES_CLOUD);
      let firstPushError: string | null = null;

      const toUpload = allNotes
        .map(([key, note]) => [String(key), note] as const)
        .filter(([filename, note]) => {
          if (!isSyncableFile(filename) || cache.conflicts[filename] || held.has(filename)) return false;
          if (note.content === "" && !cache.files[filename]) return false;
          return cache.files[filename]?.localHash !== note.contentHash;
        });
      const sentNow = new Set<string>();
      if (toUpload.length > 0) {
        const uploads = (cache.uploads ??= {});
        for (const [filename, note] of toUpload) {
          const before = uploads[filename] ?? [];
          const earlier = before.filter((s) => s.hash !== note.contentHash);
          if (earlier.length === before.length) sentNow.add(filename);
          uploads[filename] = [...earlier, { hash: note.contentHash, text: note.content }].slice(-5);
        }
      }
      await this.saveCache(cache);

      for (const [filename, note] of toUpload) {
        const cached = cache.files[filename];
        try {
          const uploadRes = await this.client.uploadFileContent(
            token,
            folderCfg.folderId,
            filename,
            note.content,
            cached?.etag,
          );

          if (uploadRes.type === "success") {
            const entry = { id: uploadRes.id, etag: uploadRes.etag, localHash: note.contentHash };
            await add({ name: filename, record: settle(filename, entry, note.content) });
          } else {
            // OneDrive has another version than the one we know. A full listing next time is sure to bring it; the
            // short one may consider it reported.
            cache.deltaLink = undefined;
            // This text certainly did not arrive. An earlier try of the same text may have: that one stays (§554).
            const sent = cache.uploads?.[filename];
            if (sent && sentNow.has(filename)) cache.uploads![filename] = sent.filter((s) => s.hash !== note.contentHash);
          }
        } catch (err) {
          if (!firstPushError) {
            firstPushError = `${filename}: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
      }

      // Phase 4: Finalize Cache & Status
      await flush();

      if (firstPushError) {
        throw new Error(firstPushError);
      }

      this.lastSyncSuccessMs = Date.now();
      await idbPut(db, IDB_STORES.META, "onedrive_last_sync_success", this.lastSyncSuccessMs);

      this.setStatus("idle");
      return { success: true, changedFiles: [...changed] };
    } catch (err) {
      await flush().catch(() => {});
      const msg = err instanceof Error ? err.message : String(err);
      const isOffline =
        msg.toLowerCase().includes("failed to fetch") ||
        msg.toLowerCase().includes("network") ||
        msg.toLowerCase().includes("timed out") ||
        msg.toLowerCase().includes("offline");

      this.setStatus(isOffline ? "offline" : "error");
      return { success: false, message: otherError(msg), ...(changed.size > 0 ? { changedFiles: [...changed] } : {}) };
    } finally {
      this.isSyncing = false;
    }
  }
}

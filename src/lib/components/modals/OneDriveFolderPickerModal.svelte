<script lang="ts">
  import { untrack } from "svelte";
  import * as api from "../../tauriApi";
  import * as controller from "../../controller";
  import { backendKind, oneDriveFolder, showToast } from "../../stores";
  import { syncOneDriveNow } from "../../oneDriveSync";
  import Icon from "../../icons/Icon.svelte";
  import { closeOnOutsideClick } from "../../actions/closeOnOutsideClick";
  import { focusTrap } from "../../actions/focusTrap";
  import MigrateNotesModal from "./MigrateNotesModal.svelte";
  import { t } from "../../i18n";
  import { get } from "svelte/store";
  import { describeFolderSwitchBlocked } from "../../apiError";

  interface Props {
    onClose: () => void;
  }

  let { onClose }: Props = $props();

  interface Breadcrumb {
    id: string | null;
    name: string;
  }

  let breadcrumbs = $state<Breadcrumb[]>([{ id: null, name: get(t)("oneDrivePicker.rootBreadcrumb", undefined) }]);
  let folders = $state<Array<{ id: string; name: string }>>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);

  let showNewFolderInput = $state(false);
  let newFolderName = $state("");
  let creatingFolder = $state(false);

  const currentFolderId = $derived(breadcrumbs[breadcrumbs.length - 1].id);
  const currentFolderPath = $derived(
    breadcrumbs.length <= 1
      ? "/"
      : "/" + breadcrumbs.slice(1).map((b) => b.name).join("/"),
  );

  async function loadFolders(parentId: string | null) {
    loading = true;
    error = null;
    try {
      folders = await api.oneDriveListFolders(parentId);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      folders = [];
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    const parentId = currentFolderId;
    untrack(() => {
      void loadFolders(parentId);
    });
  });

  function navigateTo(folder: { id: string; name: string }) {
    breadcrumbs = [...breadcrumbs, { id: folder.id, name: folder.name }];
  }

  function navigateToBreadcrumb(index: number) {
    if (index === breadcrumbs.length - 1) return;
    breadcrumbs = breadcrumbs.slice(0, index + 1);
  }

  function navigateUp() {
    if (breadcrumbs.length <= 1) return;
    breadcrumbs = breadcrumbs.slice(0, -1);
  }

  async function handleCreateFolder() {
    const name = newFolderName.trim();
    if (!name) return;
    creatingFolder = true;
    try {
      const created = await api.oneDriveCreateFolder(name, currentFolderId);
      newFolderName = "";
      showNewFolderInput = false;
      await loadFolders(currentFolderId);
      navigateTo(created);
    } catch (e) {
      showToast(`${$t("oneDrivePicker.toast.createFolderFailedPrefix")} ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      creatingFolder = false;
    }
  }

  let pendingMigration = $state<{ folderId: string; folderPath: string; noteCount: number } | null>(null);
  /** §413: true while the notes are being moved (or the folder switched): the dialog cannot be dismissed then. */
  let migrationBusy = $state(false);

  async function finalizeFolderSelection(folderId: string, folderPath: string) {
    try {
      await api.oneDriveSetFolder(folderId, folderPath);
      oneDriveFolder.set({ folderId, folderPath });
      showToast($t("oneDrivePicker.toast.folderSet", { path: folderPath }));
      if ($backendKind === "web") {
        // Close the old notes and show a scratchpad while the first sync runs, then
        // open the folder's own notes - a tab opened before the sync would sit on a
        // stale copy of a note the sync is about to download.
        const folderName = folderPath.split("/").filter(Boolean).pop() ?? "your OneDrive";
        const pad = controller.beginFolderSwitch(folderName);
        onClose();
        await syncOneDriveNow({ notify: true });
        await controller.finishFolderSwitch(folderPath, pad);
      } else {
        // The first sync of a new folder can be a big download - start it
        // visibly (status-bar spinner) and report how it ended.
        void syncOneDriveNow({ notify: true });
        onClose();
      }
    } catch (e) {
      showToast(`${$t("oneDrivePicker.toast.setFolderFailedPrefix")} ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Web only. Choosing a different folder than the one the local notes belong to:
   * sync the old folder first, then clear them, so its notes don't end up in this
   * folder. Returns false (after saying why) when the switch must not go ahead.
   * Runs only once the user has committed - not while they can still cancel. */
  async function prepareFolderSwitchOrAbort(folderId: string): Promise<boolean> {
    if ($backendKind !== "web") return true;
    try {
      if ((await controller.saveEverything()).left.length > 0) {
        showToast($t("oneDrivePicker.toast.couldntSwitchFolders"));
        return false;
      }
      const prep = await api.oneDrivePrepareFolderSwitch(folderId);
      if (!prep.ready) {
        showToast(prep.blocked ? describeFolderSwitchBlocked(prep.blocked) : $t("oneDrivePicker.toast.couldntSwitchFolders"));
        return false;
      }
      if (prep.archivedCount > 0) {
        showToast($t("oneDrivePicker.toast.archivedNotes", { count: prep.archivedCount }));
      }
      return true;
    } catch (e) {
      showToast(`${$t("oneDrivePicker.toast.switchFoldersFailedPrefix")} ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  async function handleSelectCurrentFolder() {
    const folderId = currentFolderId ?? "root";
    const folderPath = currentFolderPath;
    if ($backendKind === "web") {
      try {
        await controller.flushAllPendingSaves();
        const check = await api.webCheckBrowserNotes();
        if (check.count > 0) {
          pendingMigration = { folderId, folderPath, noteCount: check.count };
          return;
        }
      } catch (err) {
        console.error("Error checking browser notes:", err);
      }
    }
    if (!(await prepareFolderSwitchOrAbort(folderId))) return;
    await finalizeFolderSelection(folderId, folderPath);
  }

  async function handleConfirmMigration() {
    if (!pendingMigration || migrationBusy) return;
    const { folderId, folderPath } = pendingMigration;
    migrationBusy = true;
    try {
      if (!(await prepareFolderSwitchOrAbort(folderId))) return;
      const res = await api.webMigrateBrowserNotes();
      if (res.conflictCount > 0) {
        showToast($t("oneDrivePicker.toast.movedWithConflicts", { count: res.conflictCount }));
      }
      await finalizeFolderSelection(folderId, folderPath);
    } catch (e) {
      showToast(`${$t("oneDrivePicker.toast.migrationFailedPrefix")} ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      migrationBusy = false;
    }
  }

  async function handleSkipMigration() {
    if (!pendingMigration || migrationBusy) return;
    const { folderId, folderPath } = pendingMigration;
    migrationBusy = true;
    try {
      if (!(await prepareFolderSwitchOrAbort(folderId))) return;
      await finalizeFolderSelection(folderId, folderPath);
    } finally {
      migrationBusy = false;
    }
  }

  function handleCancelMigration() {
    if (migrationBusy) return; // a click outside while moving does nothing
    pendingMigration = null;
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (pendingMigration) {
        // §413: Escape belongs to the "Move notes" prompt: it closes only that (like Cancel), or nothing while the
        // notes are moving. Stopped here, in the capture phase, so App's Escape does not close this picker too.
        e.stopImmediatePropagation();
        if (!migrationBusy) pendingMigration = null;
      } else {
        onClose();
      }
    }
  }
</script>

<svelte:window onkeydowncapture={handleKeydown} />

<div class="overlay" role="presentation" use:closeOnOutsideClick={onClose}>
  <div
    class="modal-card settings-modal-card onedrive-picker-card modal-lg sheet-full"
    role="dialog"
    aria-modal="true"
    use:focusTrap
    aria-label={$t("oneDrivePicker.ariaLabel")}
  >
    <div class="modal-input-wrap modal-title" style="justify-content: space-between;">
      <div style="display: flex; align-items: center; gap: 8px;">
        <Icon name="cloud" size={16} />
        <span>{$t("oneDrivePicker.title")}</span>
      </div>
      <button type="button" class="icon-btn modal-close-btn" aria-label={$t("common.closeDialog")} onclick={onClose}>
        <Icon name="close" size={14} />
      </button>
    </div>

    <!-- Breadcrumb navigation bar -->
    <div class="onedrive-breadcrumbs">
      {#if breadcrumbs.length > 1}
        <button
          type="button"
          class="icon-btn onedrive-back-btn"
          title={$t("oneDrivePicker.goUpFolder")}
          onclick={navigateUp}
        >
          <Icon name="chevron-left" size={14} />
        </button>
      {/if}
      <div class="onedrive-breadcrumb-trail">
        {#each breadcrumbs as crumb, i}
          {#if i > 0}
            <span class="onedrive-breadcrumb-sep">/</span>
          {/if}
          <button
            type="button"
            class="onedrive-breadcrumb-item"
            class:active={i === breadcrumbs.length - 1}
            onclick={() => navigateToBreadcrumb(i)}
          >
            {crumb.name}
          </button>
        {/each}
      </div>
    </div>

    <!-- Folder list or state -->
    <div class="onedrive-folder-list">
      {#if loading}
        <div class="onedrive-empty-hint">{$t("oneDrivePicker.loadingFolders")}</div>
      {:else if error}
        <div class="onedrive-error-box">
          <div>{error}</div>
          <button class="icon-btn" style="margin-top: 8px;" onclick={() => loadFolders(currentFolderId)}>
            {$t("oneDrivePicker.retry")}
          </button>
        </div>
      {:else}
        {#if folders.length === 0}
          <div class="onedrive-empty-hint">
            {$t("oneDrivePicker.noSubfolders")}
          </div>
        {:else}
          {#each folders as folder (folder.id)}
            <button
              type="button"
              class="onedrive-folder-row"
              onclick={() => navigateTo(folder)}
            >
              <div class="onedrive-folder-icon">
                <Icon name="folder" size={16} />
              </div>
              <span class="onedrive-folder-name">{folder.name}</span>
              <Icon name="chevron-right" size={14} />
            </button>
          {/each}
        {/if}
      {/if}
    </div>

    <!-- Inline create new folder -->
    {#if showNewFolderInput}
      <form
        class="onedrive-new-folder-form"
        onsubmit={(e) => {
          e.preventDefault();
          void handleCreateFolder();
        }}
      >
        <input
          type="text"
          class="find-input"
          style="flex: 1; height: 32px;"
          placeholder={$t("oneDrivePicker.newFolderPlaceholder")}
          bind:value={newFolderName}
        />
        <button
          type="submit"
          class="icon-btn btn-primary"
          style="height: 32px; padding: 0 12px;"
          disabled={creatingFolder || !newFolderName.trim()}
        >
          {creatingFolder ? $t("oneDrivePicker.creating") : $t("oneDrivePicker.create")}
        </button>
        <button
          type="button"
          class="icon-btn"
          style="height: 32px; padding: 0 8px;"
          onclick={() => {
            showNewFolderInput = false;
            newFolderName = "";
          }}
        >
          {$t("common.cancel")}
        </button>
      </form>
    {:else}
      <div style="padding: 4px 0 8px;">
        <button
          type="button"
          class="icon-btn"
          style="font-size: 12px; gap: 4px;"
          onclick={() => (showNewFolderInput = true)}
        >
          <span>+ {$t("oneDrivePicker.newSubfolder")}</span>
        </button>
      </div>
    {/if}

    <!-- Footer actions -->
    <div class="onedrive-picker-footer">
      <div class="onedrive-selection-label">
        {$t("oneDrivePicker.currentTarget")} <strong>{currentFolderPath}</strong>
      </div>
      <div style="display: flex; gap: 8px;">
        <button type="button" class="icon-btn" onclick={onClose}>
          {$t("common.cancel")}
        </button>
        <button
          type="button"
          class="icon-btn btn-primary"
          onclick={handleSelectCurrentFolder}
        >
          {$t("oneDrivePicker.useThisFolder")}
        </button>
      </div>
    </div>
  </div>
</div>

{#if pendingMigration}
  <MigrateNotesModal
    noteCount={pendingMigration.noteCount}
    targetFolder={pendingMigration.folderPath}
    onMigrate={handleConfirmMigration}
    onSkip={handleSkipMigration}
    onCancel={handleCancelMigration}
  />
{/if}

<style>
  .onedrive-picker-card {
    width: 480px;
    max-width: 92vw;
    display: flex;
    flex-direction: column;
    max-height: 80vh;
  }
  .onedrive-breadcrumbs {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 10px;
    background: var(--surface-canvas);
    border: 1px solid var(--edge-soft);
    border-radius: var(--radius-control);
    margin-bottom: 8px;
    overflow-x: auto;
  }
  .onedrive-breadcrumb-trail {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--type-caption);
    white-space: nowrap;
  }
  .onedrive-breadcrumb-item {
    background: none;
    border: none;
    color: var(--muted);
    font-family: inherit;
    font-size: var(--type-caption);
    cursor: pointer;
    padding: 2px 4px;
    border-radius: var(--radius-control);
  }
  .onedrive-breadcrumb-item:hover {
    color: var(--text);
    background: var(--surface-overlay);
  }
  .onedrive-breadcrumb-item.active {
    color: var(--primary-accent, #38bdf8);
    font-weight: bold;
  }
  .onedrive-breadcrumb-sep {
    color: var(--edge-strong);
  }
  .onedrive-back-btn {
    padding: 2px 4px;
    height: 24px;
  }
  .onedrive-folder-list {
    flex: 1;
    min-height: 180px;
    max-height: 280px;
    overflow-y: auto;
    border: 1px solid var(--edge-soft);
    border-radius: var(--radius-control);
    background: var(--surface-canvas);
    margin-bottom: 8px;
  }
  .onedrive-folder-row {
    display: flex;
    align-items: center;
    width: 100%;
    padding: 10px 12px;
    min-height: 44px;
    background: none;
    border: none;
    border-bottom: 1px solid var(--edge-soft);
    color: var(--text);
    text-align: left;
    cursor: pointer;
    gap: 10px;
    font-family: inherit;
    font-size: 13px;
  }
  .onedrive-folder-row:last-child {
    border-bottom: none;
  }
  .onedrive-folder-row:hover,
  .onedrive-folder-row:focus-visible {
    background: var(--surface-overlay);
  }
  .onedrive-folder-icon {
    color: var(--primary-accent, #38bdf8);
    display: flex;
    align-items: center;
  }
  .onedrive-folder-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .onedrive-empty-hint {
    padding: 32px 16px;
    text-align: center;
    color: var(--muted);
    font-size: 12px;
  }
  .onedrive-error-box {
    padding: 16px;
    color: var(--state-error);
    font-size: 12px;
    text-align: center;
  }
  .onedrive-new-folder-form {
    display: flex;
    gap: 6px;
    align-items: center;
    margin-bottom: 8px;
  }
  .onedrive-picker-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 10px;
    border-top: 1px solid var(--edge-soft);
    margin-top: 4px;
  }
  .onedrive-selection-label {
    font-size: 12px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 220px;
  }
</style>

<script lang="ts">
  /** §551: pick a backup, see only the notes that differ from now, choose which come back. */
  import { onMount, tick } from "svelte";
  import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
  import * as controller from "../../controller";
  import * as api from "../../tauriApi";
  import { closeOnOutsideClick } from "../../actions/closeOnOutsideClick";
  import { focusTrap } from "../../actions/focusTrap";
  import { restoreNotes } from "../../backup";
  import { currentNoteText } from "../../conflictCopies";
  import type { BackupComparison, BackupDifference, BackupFile } from "../../generated/tauri-types";
  import { whenLabel } from "../../health";
  import { flushAllPendingSaves } from "../../persistence";
  import Icon from "../../icons/Icon.svelte";
  import { diffLines } from "../../lineDiff";
  import { locale, t } from "../../i18n";

  let backups = $state<BackupFile[] | null>(null);
  let path = $state<string | null>(null);
  let comparison = $state<BackupComparison | null>(null);
  let cantRead = $state(false);
  let chosen = $state<Record<string, boolean>>({});
  let compared = $state<{ filename: string; then: string; now: string } | null>(null);
  let restoring = $state(false);

  onMount(async () => {
    await flushAllPendingSaves().catch(() => {}); // compare with what is on the screen
    backups = await api.listBackups().catch(() => []);
    if (backups.length > 0) await pick(backups[0].path);
  });

  async function pick(next: string) {
    path = next;
    comparison = null;
    compared = null;
    cantRead = false;
    try {
      const result = await api.compareBackup(next);
      if (path !== next) return; // another one was picked meanwhile
      comparison = result;
      // Only what is gone comes back by itself; nothing that is there now is replaced without a tick.
      chosen = Object.fromEntries(result.differences.map((d) => [d.filename, d.kind === "missing"]));
    } catch {
      if (path === next) cantRead = true;
    }
  }

  async function openFile() {
    const picked = await openFileDialog({ multiple: false, filters: [{ name: "ChronoNote", extensions: ["zip"] }] });
    if (typeof picked === "string") await pick(picked);
  }

  let backButton = $state<HTMLButtonElement>();
  let list = $state<HTMLElement>();

  /** The button that had the focus goes away with the view; without a new place Escape and Tab leave the window. */
  async function backToList() {
    const filename = compared?.filename;
    compared = null;
    await tick();
    list?.querySelector<HTMLElement>(`[data-compare="${filename}"]`)?.focus();
  }

  async function compare(d: BackupDifference) {
    if (!path) return;
    const then = await api.readBackupNote(path, d.filename).catch(() => "");
    const now = d.kind === "different" ? await currentNoteText(d.filename).catch(() => "") : "";
    compared = { filename: d.filename, then, now };
    await tick();
    backButton?.focus();
  }

  const label = (filename: string) => filename.replace(/\.txt$/, "");
  const selected = $derived((comparison?.differences ?? []).filter((d) => chosen[d.filename]).map((d) => d.filename));
  const all = $derived(comparison !== null && selected.length === comparison.differences.length);
  const diff = $derived(compared ? diffLines(compared.then, compared.now) : null);

  function toggleAll() {
    const next = !all;
    chosen = Object.fromEntries((comparison?.differences ?? []).map((d) => [d.filename, next]));
  }

  async function restore() {
    if (!path || restoring || selected.length === 0) return;
    restoring = true;
    try {
      await restoreNotes(path, selected);
    } finally {
      restoring = false;
    }
  }

  /** Not while notes are being put back: the window would be gone, and the result with it. */
  function close() {
    if (!restoring) controller.closeAllModals();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    if (compared) void backToList();
    else close();
  }

  function size(bytes: number): string {
    const inMB = bytes >= 1024 * 1024;
    const n = bytes / (inMB ? 1024 * 1024 : 1024);
    return `${new Intl.NumberFormat($locale, { maximumFractionDigits: inMB ? 1 : 0 }).format(n)} ${inMB ? "MB" : "KB"}`;
  }
</script>

<!-- Also when the focus is no longer in the window (a click beside it): the app closes windows on Escape itself. -->
<svelte:window
  onkeydowncapture={(e) => {
    if (e.key === "Escape" && restoring) e.stopPropagation();
  }}
/>

<div class="overlay" role="presentation" use:closeOnOutsideClick={close}>
  <div
    class="modal-card restore-card dialog-card"
    role="dialog"
    aria-modal="true"
    use:focusTrap
    aria-label={$t("restoreBackup.title")}
    onkeydown={onKeydown}
    tabindex="-1"
  >
    <div class="modal-input-wrap modal-title">
      <Icon name="section-history" size={15} />
      <span>{$t("restoreBackup.title")}</span>
      <button type="button" class="icon-btn modal-close-btn" aria-label={$t("common.closeDialog")} onclick={close}>
        <Icon name="close" size={14} />
      </button>
    </div>

    <div class="restore-layout">
      <div class="restore-files">
        <div class="restore-list" role="group" aria-label={$t("restoreBackup.backups")}>
          {#each backups ?? [] as b (b.path)}
            <button type="button" class="restore-file" aria-pressed={path === b.path} onclick={() => void pick(b.path)}>
              <span>{$whenLabel(b.savedMs)}</span>
              <span class="restore-meta">{size(b.sizeBytes)}{b.secondOnly ? ` · ${$t("restoreBackup.secondOnly")}` : ""}</span>
            </button>
          {/each}
          {#if backups?.length === 0}
            <div class="settings-hint">{$t("restoreBackup.empty")}</div>
          {/if}
        </div>
        <button type="button" class="settings-btn" onclick={() => void openFile()}>{$t("restoreBackup.openFile")}</button>
      </div>

      <div class="restore-notes" bind:this={list} aria-busy={path !== null && !comparison && !cantRead}>
        {#if cantRead}
          <div class="s-note error" role="alert">{$t("restoreBackup.cantRead")}</div>
        {:else if compared && diff}
          <div class="restore-compare-head">
            <button type="button" class="settings-btn" bind:this={backButton} onclick={() => void backToList()}>{$t("restoreBackup.backToList")}</button>
            <strong>{label(compared.filename)}</strong>
          </div>
          <div class="conflict-versions restore-compare">
            <div class="conflict-version">
              <div class="conflict-version-label"><span class="conflict-badge">{$t("restoreBackup.column.then")}</span></div>
              <div class="conflict-text" data-testid="restore-then">
                {#each diff.left as row}<div class="conflict-line" class:changed={row.changed}>{row.text}</div>{/each}
              </div>
            </div>
            <div class="conflict-version">
              <div class="conflict-version-label"><span class="conflict-badge">{$t("restoreBackup.column.now")}</span></div>
              <div class="conflict-text" data-testid="restore-now">
                {#each diff.right as row}<div class="conflict-line" class:changed={row.changed}>{row.text}</div>{/each}
              </div>
            </div>
          </div>
        {:else if comparison}
          {#if comparison.differences.length === 0}
            <div class="settings-hint" data-testid="restore-same">{$t("restoreBackup.same")}</div>
          {:else}
            <table class="restore-table">
              <thead>
                <tr>
                  <th class="restore-tick">
                    <input type="checkbox" aria-label={$t("restoreBackup.all")} checked={all} onchange={toggleAll} />
                  </th>
                  <th>{$t("restoreBackup.column.note")}</th>
                  <th>{$t("restoreBackup.column.now")}</th>
                  <th>{$t("restoreBackup.column.then")}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {#each comparison.differences as d (d.filename)}
                  <tr data-testid="restore-row">
                    <td class="restore-tick">
                      <input
                        type="checkbox"
                        id={`restore-${d.filename}`}
                        checked={chosen[d.filename] ?? false}
                        onchange={(e) => (chosen[d.filename] = e.currentTarget.checked)}
                      />
                    </td>
                    <td><label for={`restore-${d.filename}`}>{label(d.filename)}</label></td>
                    <td>
                      {d.kind === "missing"
                        ? $t("restoreBackup.missing")
                        : d.kind === "unreadable"
                          ? $t("restoreBackup.unreadable")
                          : $t("restoreBackup.lines", { count: d.linesNow })}
                    </td>
                    <td>{$t("restoreBackup.lines", { count: d.linesThen })}</td>
                    <td class="restore-action">
                      <button
                        type="button"
                        class="settings-btn"
                        data-compare={d.filename}
                        aria-label={`${$t("restoreBackup.compare")} ${label(d.filename)}`}
                        onclick={() => void compare(d)}
                      >
                        {$t("restoreBackup.compare")}
                      </button>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          {/if}
          {#if comparison.onlyNow > 0}
            <div class="settings-hint">{$t("restoreBackup.onlyNow", { count: comparison.onlyNow })}</div>
          {/if}
        {:else if path}
          <div class="settings-hint">{$t("health.checking")}</div>
        {/if}
      </div>
    </div>

    <div class="restore-footer">
      <div class="settings-hint">{$t("restoreBackup.hint")}</div>
      <div class="restore-buttons">
        <button type="button" class="icon-btn btn-primary" disabled={selected.length === 0} aria-disabled={restoring} onclick={() => void restore()}>
          {$t("restoreBackup.restore", { count: selected.length })}
        </button>
        <button type="button" class="icon-btn" aria-disabled={restoring} onclick={close}>{$t("common.cancel")}</button>
      </div>
    </div>
  </div>
</div>

<style>
  .restore-card {
    --modal-width: 960px;
  }
  .restore-layout {
    display: flex;
    gap: 12px;
    padding: 8px 12px 0;
    height: min(440px, 60vh);
  }
  .restore-files {
    width: 190px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-right: 1px solid var(--edge-soft);
    padding-right: 8px;
  }
  .restore-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .restore-file {
    display: flex;
    flex-direction: column;
    text-align: left;
    padding: 6px 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--type-body);
    cursor: pointer;
  }
  .restore-file:hover {
    background: var(--surface-raised);
  }
  .restore-file[aria-pressed="true"] {
    background: var(--surface-raised);
    border-color: var(--edge-strong);
  }
  .restore-meta {
    font-size: var(--type-caption);
    color: var(--muted);
  }
  .restore-notes {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .restore-table {
    border-collapse: collapse;
    font-size: var(--type-body);
    width: 100%;
  }
  .restore-table th {
    text-align: left;
    font-weight: 600;
    font-size: var(--type-caption);
    color: var(--muted);
  }
  .restore-table th,
  .restore-table td {
    padding: 4px 8px;
    border-bottom: 1px solid var(--edge-soft);
  }
  .restore-table label {
    white-space: nowrap;
  }
  .restore-tick {
    width: 24px;
  }
  .restore-action {
    text-align: right;
  }
  .restore-compare-head {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .restore-compare {
    padding: 0;
    flex: 1;
    min-height: 0;
  }
  .restore-compare .conflict-text {
    max-height: none;
    flex: 1;
  }
  .restore-footer {
    padding: 12px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }
  .restore-buttons {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  @media (max-width: 700px) {
    .restore-layout {
      flex-direction: column;
    }
    .restore-files {
      width: auto;
      max-height: 35%;
      border-right: none;
      padding-right: 0;
    }
  }
</style>

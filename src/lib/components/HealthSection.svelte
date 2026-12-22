<script lang="ts">
  /** §552: About → Health: one line per subject, a green dot when there is nothing to do. */
  import { onMount } from "svelte";
  import {
    backendKind,
    backupRunning,
    backupStatus,
    calendarSyncEnabled,
    conflictCopies,
    oneDriveAccount,
    syncConflicts,
    syncHealth,
  } from "../stores";
  import { backUpNow } from "../backup";
  import { openConflictCopies } from "../conflictCopies";
  import { healthRequested, isBackupTooOld, notesCheck, refreshHealth, whenLabel } from "../health";
  import { refreshSyncHealth } from "../boot";
  import { backupProblem } from "../backupText";
  import { saveFigures } from "../saveFigures";
  import SettingRow from "./SettingRow.svelte";
  import { locale, t } from "../i18n";

  let section = $state<HTMLElement>();
  let checking = $state(true);
  let storageKept = $state<boolean | null>(null);
  const figures = saveFigures();

  onMount(() => {
    void refreshHealth().finally(() => (checking = false));
    if ($backendKind === "web") {
      void refreshSyncHealth();
      void navigator.storage?.persisted?.().then((kept) => (storageKept = kept), () => {});
    }
  });

  // Asked for by name (status bar, command palette), also while this page is already open.
  $effect(() => {
    if (!$healthRequested || !section) return;
    healthRequested.set(false);
    section.scrollIntoView({ block: "nearest" });
    section.focus();
  });

  const shown = (n: number) => new Intl.NumberFormat($locale).format(n);
  const day = (name: string) => name.replace(/^.*\//, "").replace(/\.txt$/, "");
  const problem = $derived(backupProblem($backupStatus, $t));
</script>

{#snippet line(ok: boolean, text: string)}
  <span class="health-line"><span class="health-dot" class:attention={!ok} aria-hidden="true"></span><span>{text}</span></span>
{/snippet}

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<section class="s-group" data-testid="health" bind:this={section} tabindex="-1" aria-label={$t("health.title")}>
  <div class="settings-section-label">{$t("health.title")}</div>

  <SettingRow label={$t("health.notes.label")}>
    {#snippet description()}
      {#if $notesCheck}
        {#if $notesCheck.unreadable.length > 0}
          {@render line(
            false,
            $t("health.notes.unreadable", {
              count: $notesCheck.unreadable.length,
              names: $notesCheck.unreadable.slice(0, 5).map(day).join(", ") + ($notesCheck.unreadable.length > 5 ? "…" : ""),
            }),
          )}
        {:else}
          {@render line(true, $t("health.notes.ok", { count: $notesCheck.noteCount, shown: shown($notesCheck.noteCount) }))}
        {/if}
      {:else if checking}
        {$t("health.checking")}
      {:else}
        {@render line(false, $t("health.notes.failed"))}
      {/if}
    {/snippet}
  </SettingRow>

  <SettingRow label={$t("health.saving.label")}>
    {#snippet description()}
      {#if figures.failed > 0}
        {@render line(false, $t("health.saving.failed", { count: figures.failed }))}
      {:else if figures.saves > 0}
        {@render line(true, $t("health.saving.ok", { ms: shown(figures.slowestMs) }))}
      {:else}
        {@render line(true, $t("health.saving.none"))}
      {/if}
    {/snippet}
  </SettingRow>

  <SettingRow label={$t("health.copies.label")}>
    {#snippet description()}
      {@render line(
        $conflictCopies.length === 0,
        $conflictCopies.length === 0 ? $t("health.copies.none") : $t("health.copies.waiting", { count: $conflictCopies.length }),
      )}
    {/snippet}
    {#if $conflictCopies.length > 0}
      <button type="button" class="settings-btn" onclick={() => void openConflictCopies()}>{$t("health.copies.show")}</button>
    {/if}
  </SettingRow>

  {#if $backendKind === "desktop"}
    <SettingRow label={$t("backup.sectionLabel")}>
      {#snippet description()}
        {#if $backupStatus?.checkedMs}
          {@render line(
            !problem && !isBackupTooOld($backupStatus),
            $t("backup.done", {
              when: $whenLabel($backupStatus.checkedMs),
              count: $backupStatus.noteCount,
              shown: shown($backupStatus.noteCount),
            }) + (problem ? ` · ${problem}` : ""),
          )}
        {:else}
          {@render line(!problem && !isBackupTooOld($backupStatus), problem ?? $t("backup.none"))}
        {/if}
      {/snippet}
      <button type="button" class="settings-btn" disabled={$backupRunning} onclick={() => void backUpNow()}>
        {$backupRunning ? $t("backup.busy") : $t("backup.now")}
      </button>
    </SettingRow>
    {#if $calendarSyncEnabled && $notesCheck}
      <SettingRow label={$t("health.calendar.label")}>
        {#snippet description()}
          {@render line(
            $notesCheck?.agendaMs != null,
            $notesCheck?.agendaMs != null
              ? $t("health.calendar.updated", { when: $whenLabel($notesCheck.agendaMs) })
              : $t("health.calendar.missing"),
          )}
        {/snippet}
      </SettingRow>
    {/if}
  {:else if $backendKind === "web"}
    {#if $oneDriveAccount}
      <SettingRow label={$t("health.sync.label")}>
        {#snippet description()}
          {@const waiting = $syncHealth?.pendingUploadCount ?? 0}
          {@render line(
            $syncConflicts.length === 0 && $syncHealth?.lastSyncSuccessMs != null,
            [
              $syncHealth?.lastSyncSuccessMs != null
                ? $t("health.sync.last", { when: $whenLabel($syncHealth.lastSyncSuccessMs) })
                : $t("health.sync.never"),
              ...(waiting > 0 ? [$t("health.sync.waiting", { count: waiting })] : []),
              ...($syncConflicts.length > 0 ? [$t("statusBar.conflicts.count", { count: $syncConflicts.length })] : []),
            ].join(", "),
          )}
        {/snippet}
      </SettingRow>
    {/if}
    {#if storageKept !== null}
      <SettingRow label={$t("health.storage.label")}>
        {#snippet description()}
          {@render line(storageKept === true, storageKept ? $t("health.storage.kept") : $t("health.storage.notKept"))}
        {/snippet}
      </SettingRow>
    {/if}
  {/if}
</section>

<style>
  .health-line {
    display: inline-flex;
    align-items: baseline;
    gap: 6px;
  }
  .health-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--state-ok);
  }
  /* A different shape too, not only a different colour. */
  .health-dot.attention {
    border-radius: 0;
    transform: rotate(45deg);
    background: var(--state-warn);
  }
  section:focus {
    outline: none;
  }
</style>

<script lang="ts">
  /** §551: Settings → Notes & Sync → Backup. Desktop only. */
  import { onMount } from "svelte";
  import {
    backUpNow,
    pickBackupSecondDir,
    refreshBackupStatus,
    removeBackupSecondDir,
  } from "../../../backup";
  import { backupProblem, secondCopyProblem } from "../../../backupText";
  import { whenLabel } from "../../../health";
  import { backupRunning, backupSecondDir, backupStatus, modal } from "../../../stores";
  import SettingRow from "../../SettingRow.svelte";
  import { locale, t } from "../../../i18n";

  onMount(() => void refreshBackupStatus());

  const problem = $derived(backupProblem($backupStatus, $t));
  const secondProblem = $derived($backupSecondDir ? secondCopyProblem($backupStatus, $t) : null);
</script>

<section class="s-group" data-testid="backup-section">
  <div class="settings-section-label">{$t("backup.sectionLabel")}</div>
  <SettingRow label={$t("backup.last")}>
    {#snippet description()}
      <div role="status">
        {$backupStatus?.checkedMs
          ? $t("backup.done", {
              when: $whenLabel($backupStatus.checkedMs),
              count: $backupStatus.noteCount,
              shown: new Intl.NumberFormat($locale).format($backupStatus.noteCount),
            })
          : $t("backup.none")}
      </div>
      <div>{$t("backup.hint")}</div>
    {/snippet}
    <div class="s-actions inline">
      <button type="button" class="settings-btn" disabled={$backupRunning} onclick={() => void backUpNow()}>
        {$backupRunning ? $t("backup.busy") : $t("backup.now")}
      </button>
      <button type="button" class="settings-btn" onclick={() => modal.set("restoreBackup")}>{$t("backup.restore")}</button>
    </div>
  </SettingRow>
  {#if problem}
    <div class="s-note warn">{problem}</div>
  {/if}
  <SettingRow label={$t("backup.second.label")}>
    {#snippet description()}
      {#if $backupSecondDir}<div class="backup-path">{$backupSecondDir}</div>{:else}{$t("backup.second.hint")}{/if}
    {/snippet}
    <div class="s-actions inline">
      <button
        type="button"
        class="settings-btn"
        aria-label={`${$t("common.browse")} ${$t("backup.second.label")}`}
        disabled={$backupRunning}
        onclick={() => void pickBackupSecondDir()}
      >
        {$t("common.browse")}
      </button>
      {#if $backupSecondDir}
        <button type="button" class="settings-btn quiet" disabled={$backupRunning} onclick={() => void removeBackupSecondDir()}>
          {$t("backup.second.remove")}
        </button>
      {/if}
    </div>
  </SettingRow>
  {#if secondProblem}
    <div class="s-note warn">{secondProblem}</div>
  {/if}
</section>

<style>
  .backup-path {
    overflow-wrap: anywhere;
  }
</style>

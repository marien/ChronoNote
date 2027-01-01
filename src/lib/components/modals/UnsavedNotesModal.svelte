<script lang="ts">
  import { onMount } from "svelte";
  import { focusTrap } from "../../attachments/focusTrap";
  import { t } from "../../i18n";
  import { leaveUnsaved, retryUnsaved, saveUnsavedCopy, stayWithUnsaved, unsavedGate } from "../../unsavedGate";

  let retryBtn = $state<HTMLButtonElement>();
  let busy = $state(false);
  onMount(() => retryBtn?.focus());

  const gate = $derived($unsavedGate);
  const names = $derived((gate?.notes ?? []).map((n) => n.filename.replace(/\.txt$/, "")));

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try {
      await action();
    } finally {
      busy = false;
    }
  }
</script>

{#if gate}
  <div class="overlay">
    <div class="modal-card modal-sm dialog-card" role="dialog" aria-modal="true" {@attach focusTrap} aria-label={$t("unsavedNotes.title")}>
      <div class="dialog-body">
        <h2 class="dialog-title">{$t("unsavedNotes.title")}</h2>
        <div>
          {$t("unsavedNotes.lead")}
          <ul class="dialog-list">
            {#each names as name}
              <li>{name}</li>
            {/each}
          </ul>
          {!gate.kept
            ? $t("unsavedNotes.notKept")
            : gate.reason === "goBack"
              ? $t("unsavedNotes.keptGoBack")
              : $t("unsavedNotes.kept")}
          <div role="status">{gate.retries > 0 ? $t("unsavedNotes.stillFailing", { count: gate.retries }) : ""}</div>
        </div>
      </div>
      <div class="dialog-buttons">
        <button class="btn main" bind:this={retryBtn} aria-disabled={busy} onclick={() => run(retryUnsaved)}>
          {$t("unsavedNotes.retry")}
        </button>
        <button class="btn" aria-disabled={busy} onclick={() => run(saveUnsavedCopy)}>
          {$t("unsavedNotes.saveCopy")}
        </button>
        <button class="btn" onclick={leaveUnsaved}>
          {gate.reason === "close"
            ? $t("unsavedNotes.closeAnyway")
            : gate.reason === "update"
              ? $t("unsavedNotes.updateAnyway")
              : gate.reason === "goBack"
                ? $t("unsavedNotes.goBackAnyway")
                : $t("unsavedNotes.switchAnyway")}
        </button>
        <button class="btn" onclick={stayWithUnsaved}>
          {$t("common.cancel")}
        </button>
      </div>
    </div>
  </div>
{/if}

<script lang="ts">
  import { onMount } from "svelte";
  import { focusTrap } from "../../actions/focusTrap";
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
    <div class="modal-card modal-sm dialog-card" role="dialog" aria-modal="true" use:focusTrap aria-label={$t("unsavedNotes.title")}>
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
      <div class="dialog-buttons fit-labels">
        <button class="dialog-btn accent" bind:this={retryBtn} aria-disabled={busy} onclick={() => run(retryUnsaved)}>
          {$t("unsavedNotes.retry")}
        </button>
        <button class="dialog-btn" aria-disabled={busy} onclick={() => run(saveUnsavedCopy)}>
          {$t("unsavedNotes.saveCopy")}
        </button>
        <button class="dialog-btn" onclick={leaveUnsaved}>
          {gate.reason === "close"
            ? $t("unsavedNotes.closeAnyway")
            : gate.reason === "update"
              ? $t("unsavedNotes.updateAnyway")
              : gate.reason === "goBack"
                ? $t("unsavedNotes.goBackAnyway")
                : $t("unsavedNotes.switchAnyway")}
        </button>
        <button class="dialog-btn" onclick={stayWithUnsaved}>
          {$t("common.cancel")}
        </button>
      </div>
    </div>
  </div>
{/if}

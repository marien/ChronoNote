<script lang="ts">
  import { onMount } from "svelte";
  import * as controller from "../../controller";
  import { heldRemovals, modal } from "../../stores";
  import { focusTrap } from "../../actions/focusTrap";
  import { t } from "../../i18n";

  const SHOWN = 8;
  let keepBtn = $state<HTMLButtonElement>();
  let busy = $state(false);
  onMount(() => keepBtn?.focus());

  const names = $derived([...$heldRemovals].sort().reverse().map((f) => f.replace(/\.txt$/, "")));

  async function choose(remove: boolean) {
    if (busy) return;
    busy = true;
    await controller.resolveHeldRemovals($heldRemovals, remove);
    busy = false;
  }
</script>

<div class="overlay">
  <div class="modal-card modal-sm dialog-card" role="dialog" aria-modal="true" use:focusTrap aria-label={$t("heldRemovals.title")}>
    <div class="dialog-body">
      <h2 class="dialog-title">{$t("heldRemovals.title")}</h2>
      <div>
        {$t("heldRemovals.lead")}
        <ul class="dialog-list">
          {#each names.slice(0, SHOWN) as name}
            <li>{name}</li>
          {/each}
          {#if names.length > SHOWN}
            <li>{$t("heldRemovals.more", { count: names.length - SHOWN })}</li>
          {/if}
        </ul>
      </div>
    </div>
    <div class="dialog-buttons fit-labels">
      <button class="dialog-btn accent" bind:this={keepBtn} aria-disabled={busy} onclick={() => choose(false)}>
        {$t("heldRemovals.keep")}
      </button>
      <button class="dialog-btn" aria-disabled={busy} onclick={() => choose(true)}>
        {$t("heldRemovals.remove")}
      </button>
      <button class="dialog-btn" onclick={() => modal.set("none")}>
        {$t("common.cancel")}
      </button>
    </div>
  </div>
</div>

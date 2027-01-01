<script lang="ts">
  import { onMount } from "svelte";
  import * as controller from "../../controller";
  import { focusTrap } from "../../attachments/focusTrap";
  import { safetyMessage } from "../../controller";
  import { t } from "../../i18n";

  let cancelBtn: HTMLButtonElement;
  onMount(() => cancelBtn?.focus());
</script>

<div class="overlay">
  <div class="modal-card modal-sm dialog-card" role="dialog" aria-modal="true" {@attach focusTrap} aria-label={$t("safetyModal.ariaLabel")}>
    <div class="dialog-body">
      <h2 class="dialog-title">{$t("safetyModal.title")}</h2>
      <div>{$safetyMessage}</div>
    </div>
    <div class="dialog-buttons">
      <button class="btn" onclick={controller.confirmSafetyClose}>
        {$t("safetyModal.closeAnyway")}
      </button>
      <button class="btn main" bind:this={cancelBtn} onclick={controller.cancelSafetyClose}>
        {$t("common.cancel")}
      </button>
    </div>
  </div>
</div>

<script lang="ts">
  import * as controller from "../../controller";
  import { closeOnOutsideClick } from "../../actions/closeOnOutsideClick";
  import { focusTrap } from "../../actions/focusTrap";
  import { sheetSwipe } from "../../actions/sheetSwipe";
  import PaneHeader from "../PaneHeader.svelte";
  import { isMobile } from "../../controller";
  import { t } from "../../i18n";
  import AboutPanel from "../AboutPanel.svelte";
</script>

<div class="overlay" role="presentation" use:closeOnOutsideClick={controller.closeAllModals}>
  <div class="modal-card modal-sm about-modal-card" role="dialog" aria-modal="true" use:focusTrap use:sheetSwipe aria-label={$t("shortcuts.openAbout.label")}>
    <PaneHeader icon="about" title={$t("shortcuts.openAbout.label")} onClose={controller.closeAllModals} />
    <div class="settings-section">
      <AboutPanel />
    </div>
    {#if !$isMobile}
      <div class="modal-footer" style="justify-content: flex-end;">
        <button class="btn" onclick={controller.closeAllModals}>{$t("common.close")}</button>
      </div>
    {/if}
  </div>
</div>

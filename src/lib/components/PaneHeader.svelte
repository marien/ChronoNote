<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "../icons/Icon.svelte";
  import type { IconName } from "../icons/paths";
  import { t } from "../i18n";

  /** C6: the one header of every pane, dialog and sheet that has a title: icon, title, then whatever the pane adds
   * (a count, its own icon buttons), then the cross. Search and the command palette have their input as header. */
  interface Props {
    icon: IconName;
    title: string;
    onClose: () => void;
    /** What the cross says to a screen reader; "Close dialog" unless given. */
    closeLabel?: string;
    children?: Snippet;
  }
  let { icon, title, onClose, closeLabel, children }: Props = $props();
</script>

<div class="modal-input-wrap modal-title pane-header">
  <Icon name={icon} size={16} />
  <span class="pane-header-title" {title}>{title}</span>
  {@render children?.()}
  <button type="button" class="icon-btn modal-close-btn" aria-label={closeLabel ?? $t("common.closeDialog")} onclick={onClose}>
    <Icon name="close" size={14} />
  </button>
</div>

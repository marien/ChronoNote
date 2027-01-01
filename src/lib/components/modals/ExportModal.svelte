<script lang="ts">
  import { onMount } from "svelte";
  import { focusTrap } from "../../attachments/focusTrap";
  import { closeOnOutsideClick } from "../../attachments/closeOnOutsideClick";
  import Segmented from "../Segmented.svelte";
  import CompactDatePicker from "../CompactDatePicker.svelte";
  import Icon from "../../icons/Icon.svelte";
  import { t } from "../../i18n";
  import { activeTabId, tabs } from "../../stores";
  import {
    closeExportModal,
    copyExportMarkdown,
    exportTargetTab,
    saveExport,
  } from "../../exportNotes";
  import { todayISO } from "../../date";

  let saveBtn = $state<HTMLButtonElement>();

  let scope = $state<"note" | "range">("note");
  let format = $state<"md" | "html">("md");

  const currentTargetTab = $derived(
    $exportTargetTab ?? $tabs.find((t) => t.id === $activeTabId) ?? $tabs[0],
  );

  function computeInitialRange(): { from: string; to: string } {
    const fn = currentTargetTab?.filename ?? "";
    const m = fn.match(/^(\d{4})-(\d{2})/);
    const dateStr = m ? `${m[1]}-${m[2]}-01` : todayISO();
    const [yStr, mStr] = dateStr.slice(0, 7).split("-");
    const year = parseInt(yStr, 10);
    const month = parseInt(mStr, 10);
    const lastDay = new Date(year, month, 0).getDate();
    return {
      from: `${year}-${String(month).padStart(2, "0")}-01`,
      to: `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    };
  }

  const initialRange = computeInitialRange();
  let fromDate = $state(initialRange.from);
  let toDate = $state(initialRange.to);

  let activePicker = $state<"from" | "to" | null>(null);
  let pickerAnchor = $state<{ left: number; top: number; bottom: number } | null>(null);

  function openPicker(field: "from" | "to", el: HTMLElement) {
    const rect = el.getBoundingClientRect();
    pickerAnchor = { left: rect.left, top: rect.top, bottom: rect.bottom };
    activePicker = field;
  }

  function handlePick(iso: string | null) {
    if (!iso) return;
    if (activePicker === "from") {
      fromDate = iso;
      if (fromDate > toDate) {
        toDate = iso;
      }
    } else if (activePicker === "to") {
      toDate = iso;
      if (toDate < fromDate) {
        fromDate = iso;
      }
    }
    activePicker = null;
    pickerAnchor = null;
  }

  function closePicker() {
    activePicker = null;
    pickerAnchor = null;
  }

  onMount(() => {
    saveBtn?.focus();
  });

  const scopeOptions = $derived([
    { value: "note", label: $t("export.scope.note") },
    { value: "range", label: $t("export.scope.range") },
  ]);

  const formatOptions = [
    { value: "md", label: "Markdown" },
    { value: "html", label: "HTML" },
  ];

  async function handleSave() {
    await saveExport({
      scope,
      format,
      fromDate,
      toDate,
      targetTab: currentTargetTab,
    });
  }

  async function handleCopy() {
    await copyExportMarkdown({
      scope,
      fromDate,
      toDate,
      targetTab: currentTargetTab,
    });
  }
</script>

<div class="overlay" role="presentation" {@attach closeOnOutsideClick(closeExportModal)}>
  <div
    class="modal-card modal-sm dialog-card export-modal"
    role="dialog"
    aria-modal="true"
    {@attach focusTrap}
    aria-label={$t("export.title")}
  >
    <div class="dialog-body">
      <h2 class="dialog-title">{$t("export.title")}</h2>

      <div class="export-section">
        <Segmented
          options={scopeOptions}
          value={scope}
          onChange={(v) => (scope = v as "note" | "range")}
        />
      </div>

      {#if scope === "range"}
        <div class="export-range-inputs">
          <label class="export-date-field">
            <span class="export-label">{$t("export.from")}</span>
            <button
              type="button"
              class="modal-input export-date-button"
              aria-label={$t("export.from")}
              onclick={(e) => openPicker("from", e.currentTarget)}
            >
              <Icon name="date-note" size={14} />
              <span>{fromDate}</span>
            </button>
          </label>
          <label class="export-date-field">
            <span class="export-label">{$t("export.to")}</span>
            <button
              type="button"
              class="modal-input export-date-button"
              aria-label={$t("export.to")}
              onclick={(e) => openPicker("to", e.currentTarget)}
            >
              <Icon name="date-note" size={14} />
              <span>{toDate}</span>
            </button>
          </label>
        </div>
      {/if}

      <div class="export-section">
        <span class="export-label">{$t("export.format")}</span>
        <Segmented
          options={formatOptions}
          value={format}
          onChange={(v) => (format = v as "md" | "html")}
        />
      </div>

      <div class="export-section export-copy-row">
        <button type="button" class="btn export-copy-btn" onclick={handleCopy}>{$t("export.copyMarkdown")}</button>
      </div>
    </div>

    <div class="dialog-buttons">
      <button
        type="button"
        class="btn main"
        bind:this={saveBtn}
        onclick={handleSave}
      >
        {$t("export.save")}
      </button>
      <button
        type="button"
        class="btn"
        onclick={closeExportModal}
      >
        {$t("common.cancel")}
      </button>
    </div>

    {#if activePicker && pickerAnchor}
      <CompactDatePicker
        anchor={pickerAnchor}
        value={activePicker === "from" ? fromDate : toDate}
        range={{ from: fromDate, to: toDate }}
        onPick={handlePick}
        onClose={closePicker}
      />
    {/if}
  </div>
</div>

<style>
  .export-section {
    margin-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .export-range-inputs {
    display: flex;
    gap: 10px;
    margin-top: 10px;
  }

  .export-date-field {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .export-label {
    font-size: var(--type-caption);
    color: var(--muted);
    font-weight: 400;
  }

  .export-copy-row {
    align-items: flex-start;
  }
  .export-copy-btn {
    flex: 0 0 auto;
    width: auto;
    padding-inline: 16px;
  }

  .export-date-button {
    display: flex;
    align-items: center;
    gap: 8px;
    font-family: var(--font-mono);
    cursor: pointer;
    text-align: left;
  }

  /* The app's own colour tokens; the native date parts (calendar icon, picker) follow the app's theme, which can
     differ from Windows' (an explicit Light/Dark choice in Settings). */
  .modal-input {
    width: 100%;
    box-sizing: border-box;
    padding: 6px 8px;
    border-radius: var(--radius-control);
    border: 1px solid var(--edge-strong);
    background: var(--surface-canvas);
    color: var(--text);
    font-family: inherit;
    font-size: var(--type-list);
    color-scheme: light dark;
  }
  :global(:root[data-theme="dark"]) .modal-input {
    color-scheme: dark;
  }
  :global(:root[data-theme="light"]) .modal-input {
    color-scheme: light;
  }
</style>

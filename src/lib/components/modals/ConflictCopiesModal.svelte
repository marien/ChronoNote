<script lang="ts">
  /** §552: the copies kept when a note changed in two places, next to the note as it is now. */
  import * as controller from "../../controller";
  import * as api from "../../tauriApi";
  import { closeOnOutsideClick } from "../../actions/closeOnOutsideClick";
  import { focusTrap } from "../../actions/focusTrap";
  import { currentNoteText, putOver, trashCopy } from "../../conflictCopies";
  import { conflictCopies } from "../../stores";
  import Icon from "../../icons/Icon.svelte";
  import { diffLines } from "../../lineDiff";
  import { t } from "../../i18n";

  let selectedName = $state("");
  // Falls back to the first when the selected one has just gone to the trash.
  const current = $derived($conflictCopies.find((c) => c.name === selectedName) ?? $conflictCopies[0]);
  const currentName = $derived(current?.name);

  let texts = $state<{ name: string; copy: string; note: string } | null>(null);
  let cantRead = $state(false);
  let busy = $state(false);

  $effect(() => {
    const name = currentName;
    if (!name) return;
    const filename = `${name.slice(0, 10)}.txt`;
    cantRead = false;
    void Promise.all([api.readConflictCopy(name), currentNoteText(filename)]).then(
      ([copy, note]) => {
        if (currentName === name) texts = { name, copy, note };
      },
      () => {
        if (currentName === name) cantRead = true;
      },
    );
  });

  const loaded = $derived(texts !== null && texts.name === currentName ? texts : null);
  const diff = $derived(loaded ? diffLines(loaded.copy, loaded.note) : null);
  const missing = $derived(diff !== null && diff.left.some((r) => r.changed));

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try {
      await action();
    } finally {
      busy = false;
    }
  }

  const put = (index: number) =>
    run(async () => {
      if (!loaded || !current) return;
      const { name, copy } = loaded;
      const note = await putOver(current.filename, copy, index);
      if (note !== null) texts = { name, copy, note };
    });

  const label = (filename: string) => filename.replace(/\.txt$/, "");
  /** `2026-09-07-143022.txt` -> `14:30`, when the name has a time. */
  const timeOf = (name: string) => /^.{11}(\d\d)(\d\d)\d\d\.txt$/.exec(name)?.slice(1).join(":") ?? "";
</script>

<div class="overlay" role="presentation" use:closeOnOutsideClick={controller.closeAllModals}>
  <div class="modal-card copies-card" role="dialog" aria-modal="true" use:focusTrap aria-label={$t("conflictCopies.title")}>
    <div class="modal-input-wrap modal-title">
      <Icon name="section-history" size={15} />
      <span>{$t("conflictCopies.title")}</span>
      <button type="button" class="icon-btn modal-close-btn" aria-label={$t("common.closeDialog")} onclick={controller.closeAllModals}>
        <Icon name="close" size={14} />
      </button>
    </div>

    {#if current}
      <div class="settings-hint copies-lead">{$t("conflictCopies.lead")}</div>
      <div class="copies-list" role="group" aria-label={$t("conflictCopies.title")}>
        {#each $conflictCopies as c (c.name)}
          <button
            type="button"
            class="copies-item"
            data-testid="conflict-copy"
            aria-pressed={c.name === current.name}
            onclick={() => (selectedName = c.name)}
          >
            <span class="copies-day">{label(c.filename)} {timeOf(c.name)}</span>
            <span class="copies-first">{c.firstLine}</span>
          </button>
        {/each}
      </div>

      {#if cantRead}
        <div class="s-note error copies-lead" role="alert">{$t("conflictCopies.cantRead")}</div>
      {:else if diff}
        <div class="conflict-versions">
          <div class="conflict-version">
            <div class="conflict-version-label"><span class="conflict-badge">{$t("conflictCopies.copy")}</span></div>
            <div class="conflict-text" data-testid="copy-text">
              {#each diff.left as row, i}
                <div class="conflict-line copies-line" class:changed={row.changed}>
                  <span>{row.text}</span>
                  {#if row.changed && !diff.left[i - 1]?.changed}
                    <button type="button" class="settings-btn copies-put" aria-disabled={busy} onclick={() => void put(i)}>
                      {$t("conflictCopies.putOver")}
                    </button>
                  {/if}
                </div>
              {/each}
            </div>
          </div>
          <div class="conflict-version">
            <div class="conflict-version-label"><span class="conflict-badge">{$t("conflictCopies.note")}</span></div>
            <div class="conflict-text" data-testid="note-text">
              {#each diff.right as row}<div class="conflict-line" class:changed={row.changed}>{row.text}</div>{/each}
            </div>
          </div>
        </div>
        <div class="settings-hint copies-lead" role="status">
          {missing ? $t("conflictCopies.missingHint") : $t("conflictCopies.nothingMissing")}
        </div>
      {/if}

      <div class="conflict-actions">
        <button
          type="button"
          class="icon-btn"
          class:btn-primary={diff !== null && !missing}
          aria-disabled={busy}
          onclick={(e) => {
            // Not the second click of a double-click: that would be the next copy, unseen.
            if (e.detail < 2 && (loaded || cantRead)) void run(() => trashCopy(current.name));
          }}
        >
          {$t("conflictCopies.toTrash")}
        </button>
        <button type="button" class="icon-btn" onclick={controller.closeAllModals}>{$t("common.close")}</button>
      </div>
    {:else}
      <div class="settings-hint copies-empty">{$t("conflictCopies.empty")}</div>
    {/if}
  </div>
</div>

<style>
  .copies-card {
    --modal-width: 860px;
  }
  .copies-lead {
    padding: 8px 12px;
    margin: 0;
  }
  .copies-empty {
    padding: 24px 16px;
    text-align: center;
  }
  .copies-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 20vh;
    overflow-y: auto;
    padding: 0 12px 8px;
  }
  .copies-item {
    display: flex;
    gap: 12px;
    flex: none;
    text-align: left;
    padding: 5px 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: var(--type-body);
    cursor: pointer;
  }
  .copies-item:hover {
    background: var(--surface-raised);
  }
  .copies-item[aria-pressed="true"] {
    background: var(--surface-raised);
    border-color: var(--edge-strong);
  }
  .copies-day {
    flex: none;
    font-variant-numeric: tabular-nums;
  }
  .copies-first {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .copies-line {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }
  .copies-line .copies-put {
    flex: none;
    padding: 1px 8px;
    font-family: var(--font-ui);
    background: var(--surface-base, transparent);
  }
</style>

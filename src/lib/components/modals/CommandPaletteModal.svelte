<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import * as controller from "../../controller";
  import type { PaletteItem } from "../../commandPalette";
  import { splitHighlighted, COMMAND_PALETTE_GROUP_KEYS } from "../../commandPalette";
  import { focusTrap } from "../../attachments/focusTrap";
  import { sheetSwipe } from "../../attachments/sheetSwipe";
  import { closeOnOutsideClick } from "../../attachments/closeOnOutsideClick";
  import Icon from "../../icons/Icon.svelte";
  import EmptyState from "../EmptyState.svelte";
  import { t } from "../../i18n";
  import { isMobile } from "../../stores";
  import { formatCombo, shortcutById } from "../../shortcuts";

  const allKeysShortcut = formatCombo(shortcutById("openShortcutsHelp").combos[0]);

  let query = $state(controller.paletteInitialQuery || "");
  let items = $state<PaletteItem[]>([]);
  /** The query `items` were actually built for — `commit()` refuses to
   * run against a result set that's a keystroke or two stale (the `!`/`@`
   * modes resolve async). */
  let itemsQuery = "\0";
  let selected = $state(0);
  let inputEl: HTMLInputElement;
  let listEl: HTMLDivElement;
  let seq = 0;
  let debounce: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    inputEl?.focus();
    if (query) {
      inputEl?.setSelectionRange(query.length, query.length);
    }
    controller.setPaletteInitialQuery("");
    void controller.loadSavedSearches().then(() => runRefresh(query));
    void runRefresh(query);
  });

  async function runRefresh(q: string) {
    const mine = ++seq;
    const next = await controller.buildPaletteResults(q);
    if (mine !== seq) return; // a newer keystroke already superseded this
    items = next;
    itemsQuery = q;
    selected = 0;
  }

  // The `!`/`@` prefixes scan the whole notes cache, so those are
  // debounced; plain command / tab / section filtering is cheap and runs at once.
  function scheduleRefresh(q: string) {
    clearTimeout(debounce);
    if (/^\s*[!@]/.test(q)) {
      debounce = setTimeout(() => runRefresh(q), 120);
    } else {
      void runRefresh(q);
    }
  }
  $effect(() => {
    const q = query;
    untrack(() => {
      scheduleRefresh(q);
    });
    return () => {
      clearTimeout(debounce);
    };
  });

  // Group headers are derived so the list stays a flat keyboard target.
  const rows = $derived.by(() => {
    const out: Array<{ header: string } | { item: PaletteItem; idx: number }> = [];
    let lastGroup = "";
    items.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        out.push({ header: item.group });
        lastGroup = item.group;
      }
      out.push({ item, idx });
    });
    return out;
  });

  async function commit(idx: number) {
    const item = items[idx];
    if (!item || item.disabled) return;
    controller.closeAllModals();
    await tick();
    await item.run();
  }

  /** Enter from the input: if a debounced refresh is still pending (the
   * `!`/`@` modes resolve async), run it now and *don't* fire a stale
   * command — the user presses Enter again once results show. */
  async function commitFromInput() {
    if (query.trim() !== itemsQuery.trim()) {
      clearTimeout(debounce);
      await runRefresh(query);
      return;
    }
    commit(selected);
  }

  function move(delta: number) {
    if (items.length === 0) return;
    selected = (selected + delta + items.length) % items.length;
    scrollSelectedIntoView();
  }

  async function scrollSelectedIntoView() {
    await tick();
    listEl?.querySelector<HTMLElement>(`[data-idx="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      commitFromInput();
    }
  }

  function setPrefix(p: string) {
    const trimmed = query.trim();
    if (trimmed.startsWith(p)) {
      query = trimmed.slice(p.length).trimStart();
    } else {
      const existing = [">", "!", "#", "@", "?"].find((x) => trimmed.startsWith(x));
      const rest = existing ? trimmed.slice(existing.length).trimStart() : trimmed;
      query = rest ? `${p} ${rest}` : p;
    }
    inputEl?.focus();
  }

</script>

<div class="overlay" role="presentation" {@attach closeOnOutsideClick(controller.closeAllModals)}>
  <div class="modal-card modal-md" role="dialog" aria-modal="true" {@attach focusTrap} {@attach sheetSwipe} aria-label={$t("commandPalette.modal.ariaLabel")}>
    <div class="modal-input-wrap">
      <Icon name="command" size={15} />
      <input
        class="modal-input"
        placeholder={$t("commandPalette.modal.placeholder")}
        bind:value={query}
        bind:this={inputEl}
        onkeydown={onKeydown}
        autocomplete="off"
        aria-label={$t("commandPalette.modal.queryAriaLabel")}
      />
      <button
        type="button"
        class="icon-btn modal-close-btn"
        aria-label={$t("common.closeDialog")}
        onclick={controller.closeAllModals}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
    <!-- §127 (finding J): the prefix legend used to live only in the
         placeholder, which vanishes on the first keystroke — kept visible
         here instead. §194: interactive tap-chips for mobile & touch. -->
    <div class="palette-legend">
      <button
        type="button"
        class={["palette-chip", { active: query.trim().startsWith(">") }]}
        onclick={() => setPrefix(">")}
      ><kbd>&gt;</kbd> {$t("commandPalette.legend.commands")}</button>
      <button
        type="button"
        class={["palette-chip", { active: query.trim().startsWith("!") }]}
        onclick={() => setPrefix("!")}
      ><kbd>!</kbd> {$t("commandPalette.legend.actions")}</button>
      <button
        type="button"
        class={["palette-chip", { active: query.trim().startsWith("@") }]}
        onclick={() => setPrefix("@")}
      ><kbd>@</kbd> {$t("commandPalette.legend.dates")}</button>
      <button
        type="button"
        class={["palette-chip", { active: query.trim().startsWith("?") }]}
        onclick={() => setPrefix("?")}
      ><kbd>?</kbd> {$t("commandPalette.legend.shortcuts")}</button>
    </div>
    <div class="modal-list" bind:this={listEl} role="listbox" aria-label={$t("commandPalette.modal.resultsAriaLabel")}>
      {#each rows as row (("header" in row ? "h:" + row.header : "i:" + row.item.id))}
        {#if "header" in row}
          {const groupKey = $derived(COMMAND_PALETTE_GROUP_KEYS[row.header])}
          <div class="modal-group-header">{groupKey ? $t(groupKey) : row.header}</div>
        {:else}
          <div
            class={[
              `modal-item ${row.idx === selected ? 'selected' : ''}`,
              {
                "muted-row": row.item.id === "no-sections" || row.item.disabled,
              },
            ]}
            role="option"
            aria-selected={row.idx === selected}
            aria-disabled={row.item.disabled ? "true" : undefined}
            data-idx={row.idx}
            tabindex="0"
            onclick={() => commit(row.idx)}
            onmouseenter={() => (selected = row.idx)}
            onkeydown={(e) => e.key === "Enter" && commit(row.idx)}
          >
            <div class="modal-item-main">
              {#if row.item.matchedIndices && row.item.matchedIndices.length > 0}
                <span class="modal-item-text">
                  {#each splitHighlighted(row.item.label, row.item.matchedIndices) as segment}
                    {#if segment.highlight}
                      <span class="palette-match">{segment.text}</span>
                    {:else}
                      {segment.text}
                    {/if}
                  {/each}
                </span>
              {:else}
                <span>{row.item.label}</span>
              {/if}
            </div>
            {#if row.item.hint}<div class={["item-tag", { "is-shortcut": row.item.group === "Commands" || row.item.group === "Current line" || row.item.group === "Help" }]}>{row.item.hint}</div>{/if}
          </div>
        {/if}
      {/each}
      {#if items.length === 0}
        <EmptyState
          icon="command"
          title={$t("commandPalette.noMatches")}
          subtitle={$t("commandPalette.emptySubtitle")}
        />
      {/if}
    </div>
    {#if !$isMobile}
      <div class="modal-footer">
        <div class="modal-footer-hints">
          <kbd>Enter</kbd> {$t("commandPalette.footer.run")} · <kbd>↑/↓</kbd> {$t("commandPalette.footer.select")} · <kbd>&gt;</kbd> <kbd>@</kbd> <kbd>!</kbd> <kbd>?</kbd> {$t("commandPalette.footer.filters")}
        </div>
        <div class="modal-footer-all-keys">
          <kbd>{allKeysShortcut}</kbd> {$t("common.allKeys")}
        </div>
      </div>
    {/if}
  </div>
</div>

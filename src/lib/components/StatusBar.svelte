<script lang="ts">
  import { onMount } from "svelte";
  import {
    backendKind,
    folderNameFromPath,
    notesDir,
    oneDriveAccount,
    LONG_TOAST_CHARS,
    isMobile,
    statusCounts,
    statusPos,
    statusSelection,
    statusWordCount,
    syncConflicts,
    currentDateISO,
    toastAction,
    toastMessage,
    updateStatus,
  } from "../controller";
  import { actionDrawerShowOnlyOpen, editorApi } from "../stores";
  import * as controller from "../controller";
  import { dueSummary } from "../dueOverview";
  import { openActionDrawerDueView } from "../actions";
  import { friendlyDayLabel } from "../noteDateLabel";
  import { parseISODateLocal } from "../date";
  import Icon from "../icons/Icon.svelte";
  import CloudStatusButton from "./CloudStatusButton.svelte";
  import { healthNeeds, openHealth } from "../health";
  import { formatCombo, formatShortcut, shortcutById } from "../shortcuts";
  import { locale, t } from "../i18n";

  function jumpToNextOpen() {
    editorApi?.jumpAdjacentOpenAction?.(1);
    editorApi?.focus();
  }

  function openAllActions() {
    actionDrawerShowOnlyOpen.set(false);
    controller.openActionDrawer();
  }

  // #37/#38: how many lines the selection covers (not a character count).
  const selectionLabel = $derived($statusSelection ? $t("statusBar.selection", { count: $statusSelection.lines }) : "");

  // §merged-titlebar: which notes folder is active — moved here from
  // "Settings-only" now that the window title itself no longer renders
  // visibly (the merged title bar has no title text). Meaningless for the
  // web backend (no `notesDir`, IndexedDB-backed instead — the "Browser
  // storage" badge in the right zone already covers that case).
  const folderName = $derived($notesDir ? folderNameFromPath($notesDir) : "");

  const hasCentreMessage = $derived(Boolean(
    $toastMessage && !$isMobile && $toastMessage.length <= LONG_TOAST_CHARS,
  ));

  // §552: one item, only when something needs the user; the most pressing one gives the words, the tooltip lists all.
  const healthTexts = $derived([
    ...($healthNeeds.unreadable > 0 ? [$t("statusBar.health.unreadable", { count: $healthNeeds.unreadable })] : []),
    ...($healthNeeds.backupTooOld ? [$t("statusBar.health.backup")] : []),
    ...($healthNeeds.copies > 0 ? [$t("statusBar.health.copies", { count: $healthNeeds.copies })] : []),
  ]);

  let barEl = $state<HTMLDivElement>();
  let leftEl = $state<HTMLDivElement>();
  let centreEl = $state<HTMLDivElement>();
  let rightEl = $state<HTMLDivElement>();
  let msgCollapseLevel = $state(0);

  function measureCentreFit() {
    if (!barEl || !leftEl || !centreEl || !rightEl) return;
    if (!hasCentreMessage) {
      msgCollapseLevel = 0;
      delete barEl.dataset.msgCollapse;
      return;
    }
    if (barEl.clientWidth === 0) return;

    const msgEl = centreEl.querySelector<HTMLElement>("#stat-message");
    if (!msgEl) {
      msgCollapseLevel = 0;
      delete barEl.dataset.msgCollapse;
      return;
    }

    let found = 4;
    for (let level = 0; level <= 4; level++) {
      if (level === 0) delete barEl.dataset.msgCollapse;
      else barEl.dataset.msgCollapse = String(level);

      const fits =
        msgEl.scrollWidth <= centreEl.clientWidth + 1 &&
        leftEl.scrollWidth <= leftEl.clientWidth + 1 &&
        rightEl.scrollWidth <= rightEl.clientWidth + 1 &&
        barEl.scrollWidth <= barEl.clientWidth + 1;
      if (fits) {
        found = level;
        break;
      }
    }
    msgCollapseLevel = found;
  }

  onMount(() => {
    if (!barEl || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureCentreFit());
    ro.observe(barEl);
    return () => ro.disconnect();
  });

  $effect(() => {
    void hasCentreMessage;
    void $toastMessage;
    void $statusCounts;
    void $dueSummary;
    void $statusPos;
    void $statusSelection;
    void $statusWordCount;
    void folderName;
    void $syncConflicts;
    void healthTexts;
    void $locale;
    measureCentreFit();
  });

  const dueAriaLabel = $derived.by(() => {
    const parts: string[] = [];
    if ($dueSummary.overdue > 0) {
      parts.push($t("statusBar.labelOverdue", { count: $dueSummary.overdue }));
    }
    if ($dueSummary.upcoming > 0) {
      parts.push($t("statusBar.labelUpcoming", { count: $dueSummary.upcoming }));
    }
    return parts.join(", ");
  });

  const dueTooltipText = $derived.by(() => {
    const lines = [$t("statusBar.dueTitle")];
    const itemsToShow = $dueSummary.items.slice(0, 8);
    for (const item of itemsToShow) {
      const day = $friendlyDayLabel(item.date);
      let line = `${day} · ${item.text}`;
      if (item.section) {
        line += ` (${item.section})`;
      }
      if (item.date < $currentDateISO) {
        const days = Math.max(1, Math.round((parseISODateLocal($currentDateISO).getTime() - parseISODateLocal(item.date).getTime()) / 86400000));
        line += ` · ${$t("dueDate.pill.daysLate", { count: days })}`;
      }
      lines.push(line);
    }
    if ($dueSummary.items.length > 8) {
      lines.push($t("statusBar.dueMore", { count: $dueSummary.items.length - 8 }));
    }
    return lines.join("\n");
  });
</script>

<div
  id="status-bar"
  class={{ "has-centre-message": hasCentreMessage }}
  data-msg-collapse={hasCentreMessage && msgCollapseLevel > 0 ? msgCollapseLevel : undefined}
  bind:this={barEl}
>
  <div class="status-zone status-left" bind:this={leftEl}>
    <!-- §B4: the action counts lead, as buttons: open jumps to the next open action (Ctrl+J), the other two open
         the Action Drawer with every state listed. -->
    <button
      type="button"
      id="stat-open"
      class="stat-count"
      aria-label={$t("statusBar.labelOpen", { count: $statusCounts.open })}
      title={$t("statusBar.jumpNextActionTooltip", { combo: formatShortcut("jumpAction") })}
      onclick={jumpToNextOpen}
    >
      <span class="stat-line" aria-hidden="true"><span class="stat-glyph glyph-open" aria-hidden="true">☐</span><span class="stat-full" aria-hidden="true">{$t("statusBar.labelOpen", { count: $statusCounts.open })}</span><span class="stat-compact" aria-hidden="true">{$statusCounts.open}</span></span>
    </button>
    {#if $statusCounts.forwarded > 0}
      <button
        type="button"
        id="stat-forwarded"
        class="stat-count"
        aria-label={$t("statusBar.labelDeferred", { count: $statusCounts.forwarded })}
        title={$t("statusBar.allActionsTooltip")}
        onclick={openAllActions}
      >
        <span class="stat-line" aria-hidden="true"><span class="stat-glyph glyph-progress" aria-hidden="true">☐</span><span class="stat-full" aria-hidden="true">{$t("statusBar.labelDeferred", { count: $statusCounts.forwarded })}</span><span class="stat-compact" aria-hidden="true">{$statusCounts.forwarded}</span></span>
      </button>
    {/if}
    {#if $statusCounts.closed > 0}
      <button
        type="button"
        id="stat-closed"
        class="stat-count"
        aria-label={$t("statusBar.labelDone", { count: $statusCounts.closed })}
        title={$t("statusBar.allActionsTooltip")}
        onclick={openAllActions}
      >
        <span class="stat-line" aria-hidden="true"><span class="stat-glyph glyph-done" aria-hidden="true">☑</span><span class="stat-full" aria-hidden="true">{$t("statusBar.labelDone", { count: $statusCounts.closed })}</span><span class="stat-compact" aria-hidden="true">{$statusCounts.closed}</span></span>
      </button>
    {/if}
    {#if $dueSummary.overdue > 0 || $dueSummary.upcoming > 0}
      <button
        type="button"
        id="stat-due"
        class="stat-count"
        aria-label={dueAriaLabel}
        title={dueTooltipText}
        onclick={openActionDrawerDueView}
      >
        <span class="stat-line" aria-hidden="true">
          <span
            class={[
              "stat-glyph stat-due-flag",
              {
                "is-overdue": $dueSummary.overdue > 0,
                "is-today": $dueSummary.overdue === 0 && $dueSummary.dueToday > 0,
              },
            ]}
            aria-hidden="true">⚑</span><!-- No whitespace between the parts: the flag's margin is the only gap.
          -->{#if $dueSummary.overdue > 0}<span class="stat-due-overdue"><span class="stat-full" aria-hidden="true">{$t("statusBar.labelOverdue", { count: $dueSummary.overdue })}</span><span class="stat-compact" aria-hidden="true">{$dueSummary.overdue}</span></span>{/if}<!--
          -->{#if $dueSummary.overdue > 0 && $dueSummary.upcoming > 0}<span class="stat-due-sep" aria-hidden="true">·</span>{/if}<!--
          -->{#if $dueSummary.upcoming > 0}<span class={["stat-due-upcoming", { "has-today": $dueSummary.dueToday > 0 }]}><span class="stat-full" aria-hidden="true">{$t("statusBar.labelUpcoming", { count: $dueSummary.upcoming })}</span><span class="stat-compact" aria-hidden="true">{$dueSummary.upcoming}</span></span>{/if}</span>
      </button>
    {/if}
  </div>

  <div class="status-zone status-centre" bind:this={centreEl}>
    {#if $toastAction && $toastMessage && !$isMobile && $toastMessage.length <= LONG_TOAST_CHARS}
      <button type="button" id="stat-message" class="status-link" onclick={controller.runToastAction}>
        {$toastMessage}
      </button>
    {:else if $toastMessage && !$isMobile && $toastMessage.length <= LONG_TOAST_CHARS}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <span
        id="stat-message"
        role="status"
        class="stat-dismissible"
        title={$t("common.close")}
        onclick={controller.dismissToast}
      >{$toastMessage}</span>
    {/if}
  </div>

  <div class="status-zone status-right" bind:this={rightEl}>
    <!-- §B4: Notepad's order, divided by thin rules. The version moved out (About shows it). -->
    <span id="stat-pos" class="stat-tier2">{$t("statusBar.position", { line: $statusPos.line, col: $statusPos.col })}</span>
    {#if selectionLabel}
      <span class="status-sep stat-tier2" aria-hidden="true"></span>
      <span id="stat-selection" class="stat-tier2">{selectionLabel}</span>
    {/if}
    <span class="status-sep stat-tier1" aria-hidden="true"></span>
    <span id="stat-words" class="stat-tier1">{$t("statusBar.wordCount", { count: $statusWordCount })}</span>
    <span class="status-sep" aria-hidden="true"></span>
    {#if healthTexts.length > 0}
      <button
        id="stat-health"
        class="status-folder-btn"
        title={[...healthTexts, $t("statusBar.health.open")].join("\n")}
        onclick={openHealth}
      >
        ⚠ {healthTexts[0]}
      </button>
      <span class="status-sep" aria-hidden="true"></span>
    {/if}
    {#if $backendKind === "web" && $oneDriveAccount}
      <CloudStatusButton />
      {#if $syncConflicts.length > 0}
        <button
          id="stat-conflicts"
          class="status-folder-btn stat-conflicts"
          title={$t("statusBar.conflicts.title")}
          onclick={controller.openSyncConflicts}
        >
          ⚠ {$t("statusBar.conflicts.count", { count: $syncConflicts.length })}
        </button>
      {/if}
    {:else if $backendKind === "web"}
      <button
        id="stat-storage"
        class="status-folder-btn"
        title={$t("statusBar.browserStorage.title")}
        aria-label={$t("statusBar.browserStorage.label")}
        onclick={controller.openSettingsOnNotesFolder}
      >
        <Icon name="folder" size={12} />
        <span class="stat-tier0 status-folder-name">{$t("statusBar.browserStorage.label")}</span>
      </button>
    {:else if folderName}
      <button
        id="stat-folder"
        class="status-folder-btn"
        title={$notesDir}
        aria-label={$t("statusBar.changeFolderAriaLabel")}
        onclick={controller.openSettingsOnNotesFolder}
      >
        <Icon name="folder" size={12} />
        <span class="stat-tier0 status-folder-name">{folderName}</span>
      </button>
    {/if}
    <span class="status-sep" aria-hidden="true"></span>
    <button
      type="button"
      class="status-help"
      title={$t("statusBar.shortcutsTitle", { combo: formatCombo(shortcutById('openShortcutsHelp').combos[0]) })}
      onclick={controller.openShortcutsHelp}
    >
      ?
    </button>
  </div>

</div>

<style>
/* Status Bar — three zones (§100, reordered in §B4): action counts ·
   ambient save state · position, words, folder and help. A 1fr / auto / 1fr grid so the centre zone is
   optically centred regardless of how wide the side zones get. */

#status-bar {
  height: 25px;
  background: var(--tab-bg);
  color: var(--status-fg);
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  /* §147: keeps the left/right zones from ever visually touching — the
     centre column collapses to 0 width whenever there's no transient
     message, and without a floor gap here the two side zones' clipped
     text runs straight into each other with no separation at all. */
  column-gap: 16px;
  align-items: center;
  padding: 0 12px;
  font-size: var(--type-caption);
  border-top: 1px solid var(--border);
  /* Stays lit above a modal's `.overlay` (z-index 200) so the save state
     and transient messages (§102, e.g. "Sections imported" fired from a
     drawer that stays open) are always visible. */
  position: relative;
  z-index: 250;
}

.status-zone {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
}

.status-left {
  font-variant-numeric: tabular-nums;
}

.status-centre {
  justify-content: center;
  gap: 6px;
  color: var(--muted);
}

.status-right {
  justify-content: flex-end;
  color: var(--muted);
}

/* §B4: Notepad-style segment divider instead of a middle dot. */
.status-sep {
  flex: 0 0 1px;
  width: 1px;
  height: 14px;
  background: var(--edge-strong);
}

.stat-count {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  /* S2: the whole height of the bar is the target. */
  height: 24px;
  min-width: 24px;
  padding: 0 4px;
  background: transparent;
  border: none;
  border-radius: var(--radius-control);
  color: var(--muted);
  font: inherit;
  cursor: pointer;
}

.stat-count:hover {
  background: var(--surface-raised);
  color: var(--text);
}

.stat-due-overdue {
  color: var(--glyph-open-color);
}

:global([data-color-mode="grayscale"]) .stat-due-overdue {
  color: var(--text);
  font-weight: 600;
}

.stat-due-upcoming.has-today {
  color: var(--state-warn);
}

:global([data-color-mode="grayscale"]) .stat-due-upcoming.has-today {
  color: inherit;
}

.stat-glyph {
  font-family: var(--font-mono);
  font-weight: 600;
  /* Inside `.stat-line`, plain text: the box stands on the baseline next to its label. */
  margin-right: 5px;
}

/* §449: the due date's flag (the editor's `.cm-due-flag` drawing) in the action squares' box: the same
   `--glyph-outside-size`, bottom on the text baseline, the character kept but transparent and moved out. Coloured
   by the most pressing part: red with something overdue, amber with something due today. */
.stat-due-flag {
  --flag-ink: var(--text);
  display: inline-block;
  width: var(--glyph-outside-size);
  height: var(--glyph-outside-size);
  overflow: hidden;
  vertical-align: baseline;
  line-height: 1;
  text-indent: -2em;
  white-space: nowrap;
  color: transparent;
  background-color: var(--flag-ink);
  -webkit-mask: var(--stat-due-flag-icon) center / contain no-repeat;
  mask: var(--stat-due-flag-icon) center / contain no-repeat;
  --stat-due-flag-icon: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='black' stroke-width='1.6' stroke-linejoin='round'%3E%3Cpath d='M3.5 14.5V2M3.5 2.5h8.5l-2 3 2 3H3.5'/%3E%3C/svg%3E");
}

/* Spaced by margin: the template has no whitespace between the parts. */
.stat-due-sep {
  margin: 0 0.4em;
  color: var(--muted);
}

.stat-due-flag.is-overdue {
  --flag-ink: var(--glyph-open-color);
}

.stat-due-flag.is-today {
  --flag-ink: var(--state-warn);
}

:global([data-color-mode="grayscale"]) .stat-due-flag {
  --flag-ink: var(--text);
}
/* Glyph and label in one line of text so they share a baseline (a flex row centres each item instead). */
.stat-line {
  white-space: nowrap;
}

/* #71: a plain-text-look button (`#stat-version`'s own pattern), so the
   folder name/icon doesn't read as a bigger control than it is — opens
   Settings landed on the notes-folder control. The icon (`.cn-icon`,
   `currentColor`) isn't itself gated by `stat-tier0`, so it survives the
   folder-name collapse below and stays a click target even at the
   narrowest width the name is shown at all. */

#stat-folder,
#stat-storage,
#stat-health,
#stat-conflicts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  border: none;
  color: inherit;
  font: inherit;
  height: 24px;
  min-width: 24px;
  padding: 0 4px;
  margin: 0 -4px;
  cursor: pointer;
}

#stat-folder:hover,
#stat-storage:hover,
#stat-health:hover,
#stat-conflicts:hover {
  color: var(--text);
}

/* OneDrive sync: a held conflict needs the user, so it's the one
   status-bar item that draws the eye. */

#stat-health,
#stat-conflicts {
  /* Mixed towards the text colour: the plain amber is 3.4:1 on the light bar. */
  color: color-mix(in srgb, var(--state-warn) 70%, var(--text));
  white-space: nowrap;
}

/* §merged-titlebar: the folder name shouldn't be able to crowd out
   everything else on a merely-medium-width window if it's a long one —
   the full name is always still one hover away via the `title` attribute. */

.status-folder-name {
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* §147: narrow-window collapse, least-useful info first. Pure CSS
   breakpoints rather than a settleLayout-style measurement system (like
   §144's top-bar collapse) — this bar's content is a fixed, known set
   of text spans, not an unbounded tab list, so there's nothing here
   that actually needs JS-driven measurement. The Open/Closed/Forwarded
   counts and the help button never disappear — they stay pinned the
   same way New Scratchpad/Open Date do in the top bar's own collapse —
   they just switch to compact glyph/dot form at the narrowest tier
   instead of vanishing. */

/* §merged-titlebar: the notes folder name — lowest priority of everything
   in the left zone (it's supplementary context, not working info), so it
   drops before word count does. */

@media (max-width: 860px) {
  .stat-tier0 {
    display: none;
  }
}

@media (max-width: 960px) {
  :global(:root:lang(de)) .stat-tier0,
  :global(:root:lang(nl)) .stat-tier0 {
    display: none;
  }
}

@media (max-width: 680px) {
  .stat-tier1 {
    display: none;
  }
}

@media (max-width: 720px) {
  :global(:root:lang(de)) .stat-tier1,
  :global(:root:lang(nl)) .stat-tier1 {
    display: none;
  }
}

@media (max-width: 520px) {
  .stat-tier2 {
    display: none;
  }
}

@media (max-width: 560px) {
  :global(:root:lang(de)) .stat-tier2,
  :global(:root:lang(nl)) .stat-tier2 {
    display: none;
  }
}

.stat-compact {
  display: none;
}

@media (max-width: 420px) {
  .stat-full {
    display: none;
  }
  .stat-compact {
    display: inline;
  }
}

/* In German & Dutch, long count words ("Doorgeschoven", "Weitergeleitet")
   collapse to compact glyph form earlier so the left zone never overflows. */

@media (max-width: 780px) {
  :global(:root:lang(de)) .stat-full,
  :global(:root:lang(nl)) .stat-full {
    display: none;
  }
  :global(:root:lang(de)) .stat-compact,
  :global(:root:lang(nl)) .stat-compact {
    display: inline;
  }
}

/* Centre message active (e.g. "Updated to v...", toast message):
   The message takes the free space in the middle (`auto minmax(0, 1fr) auto`), keeping full counts and folder
   name whenever there is room; `measureCentreFit()` applies progressive `data-msg-collapse` tiers only when
   the bar with the message present would otherwise overflow. */

#status-bar.has-centre-message {
  grid-template-columns: auto minmax(0, 1fr) auto;
}

#status-bar.has-centre-message[data-msg-collapse="1"] .stat-tier0,
#status-bar.has-centre-message[data-msg-collapse="2"] .stat-tier0,
#status-bar.has-centre-message[data-msg-collapse="3"] .stat-tier0,
#status-bar.has-centre-message[data-msg-collapse="4"] .stat-tier0 {
  display: none;
}

#status-bar.has-centre-message[data-msg-collapse="2"] .stat-full,
#status-bar.has-centre-message[data-msg-collapse="3"] .stat-full,
#status-bar.has-centre-message[data-msg-collapse="4"] .stat-full {
  display: none;
}

#status-bar.has-centre-message[data-msg-collapse="2"] .stat-compact,
#status-bar.has-centre-message[data-msg-collapse="3"] .stat-compact,
#status-bar.has-centre-message[data-msg-collapse="4"] .stat-compact {
  display: inline;
}

#status-bar.has-centre-message[data-msg-collapse="3"] .stat-tier1,
#status-bar.has-centre-message[data-msg-collapse="4"] .stat-tier1 {
  display: none;
}

#status-bar.has-centre-message[data-msg-collapse="4"] .stat-tier2 {
  display: none;
}

/* §102/§110: transient messages (the former floating toast) — the centre
   zone is otherwise empty; the ambient save state moved to a quiet dot on
   the tab itself. */

#stat-message {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  overflow: hidden;
  color: var(--status-fg);
  font-weight: 400;
}

#stat-message::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text);
  flex-shrink: 0;
  opacity: 0.55;
}


.status-link {
  background: none;
  border: none;
  padding: 0;
  margin: 0;
  min-height: 24px;
  color: var(--status-fg);
  font-size: inherit;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.status-link:hover {
  color: var(--text);
}

.stat-dismissible {
  cursor: pointer;
}

.stat-dismissible:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

/* S2: drawn 16 px, 24 px to click. */
.status-help {
  position: relative;
  isolation: isolate;
  background: transparent;
  border: none;
  color: var(--status-fg);
  border-radius: var(--radius-control);
  width: 24px;
  height: 24px;
  line-height: 1;
  font-size: var(--type-caption);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.status-help::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
}

.status-help:hover::before {
  background: var(--surface-raised);
  border-color: var(--muted);
}

/* The zones clip what sticks out, so the focus ring is drawn inside. */
#status-bar :global(button:focus-visible) {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--text);
}
</style>

<script lang="ts">
  import * as controller from "../../controller";
  import { focusTrap } from "../../attachments/focusTrap";
  import { sheetSwipe } from "../../attachments/sheetSwipe";
  import { closeOnOutsideClick } from "../../attachments/closeOnOutsideClick";
  import { focusScrollableList, scrollableListKeys } from "../../attachments/focusScrollableList";
  import PaneHeader from "../PaneHeader.svelte";
  import { get } from "svelte/store";
  import { isMobile } from "../../controller";
  import { symbolsFirst } from "../../phoneKeyboard";
  import { t } from "../../i18n";
  import { DRAWER_ROWS, SHORTCUT_LABEL_KEYS, formatShortcut } from "../../shortcuts";

  // Built from the shared registry (`shortcuts.ts`), in the same order
  // this list has always read in — a plain id (or a tuple's pseudo-id)
  // looks up its translated label via `SHORTCUT_LABEL_KEYS`, alongside
  // the platform-correct combo text (never translated — see shortcuts.ts).
  // An id with no combo on this platform (`caretLineNav` on Mac — see
  // that entry's comment) is dropped rather than shown as an empty row.
  // Reactive on `$t` so a language change re-renders every row.
  const shortcuts = $derived(
    DRAWER_ROWS.map((row): [string, string] =>
      Array.isArray(row)
        ? [row[0], $t(SHORTCUT_LABEL_KEYS[row[1] as keyof typeof SHORTCUT_LABEL_KEYS])]
        : [formatShortcut(row, (k) => $t(k as never)), $t(SHORTCUT_LABEL_KEYS[row as keyof typeof SHORTCUT_LABEL_KEYS])],
    ).filter(([keys]) => keys !== ""),
  );

  // Same `.glyph-*` classes the editor uses, so this follows the
  // colour/grayscale toggle for free.
  const glyphs = $derived<[string, string, string, string][]>([
    ["# ", "☐", "glyph-open", $t("shortcuts.modal.glyph.open")],
    ["v ", "☑", "glyph-done", $t("shortcuts.modal.glyph.done")],
    ["> ", "☐", "glyph-progress", $t("shortcuts.modal.glyph.deferred")],
    ["x ", "☒", "glyph-cancelled", $t("shortcuts.modal.glyph.wontDo")],
    ["o ", "○", "glyph-topic-open", $t("shortcuts.modal.glyph.toDiscuss")],
    [". ", "◉", "glyph-topic-done", $t("shortcuts.modal.glyph.discussed")],
    [", ", "◌", "glyph-topic-skipped", $t("shortcuts.modal.glyph.notDiscussed")],
    ["- / * ", "•", "glyph-bullet", $t("shortcuts.modal.glyph.bullet")],
    ["=> ", "➔", "glyph-followup", $t("shortcuts.modal.glyph.followUp")],
    ["-> ", "\u2192", "glyph-followup glyph-arrow-narrow", $t("shortcuts.modal.glyph.followUp")],
  ]);

  // i18n roadmap: the consequence-action explanation embeds a live
  // formatted shortcut hint mid-sentence — a genuine parameter, not
  // static text.
  const consequenceActionHint = $derived(formatShortcut("setActionOpen").replace(/1$/, "1-4"));

  let shortcutsTab = $state<"shortcuts" | "glyphs">(get(symbolsFirst) ? "glyphs" : "shortcuts");
</script>

<!-- #47: side-by-side columns instead of one long scrolling list, so the
     shortcuts and the symbols are both visible at once — each column
     scrolls independently, at a fixed height, rather than the whole
     drawer growing until you scroll past everything to reach the second
     half. -->
<div class="overlay" role="presentation" {@attach closeOnOutsideClick(controller.closeAllModals)}>
  <div
    class="modal-card modal-xl"
    role="dialog"
    aria-modal="true"
    {@attach focusTrap}
    {@attach sheetSwipe}
    aria-label="Keyboard shortcuts"
  >
    <PaneHeader icon="keyboard" title={$t("shortcuts.modal.title")} onClose={controller.closeAllModals} />
    <!-- §194: Mobile tab switcher for viewports <= 680px -->
    <div class="segmented shortcuts-mobile-tabs">
      <button
        type="button"
        class={["segmented-option shortcuts-tab-btn", { active: shortcutsTab === "shortcuts" }]}
        onclick={() => (shortcutsTab = "shortcuts")}
      >
        {$t("shortcuts.modal.tab.shortcuts")}
      </button>
      <button
        type="button"
        class={["segmented-option shortcuts-tab-btn", { active: shortcutsTab === "glyphs" }]}
        onclick={() => (shortcutsTab = "glyphs")}
      >
        {$t("shortcuts.modal.tab.glyphs")}
      </button>
    </div>
    <div class={["shortcuts-body", { "show-shortcuts": shortcutsTab === "shortcuts", "show-glyphs": shortcutsTab === "glyphs" }]}>
      <div class="shortcuts-col shortcuts-list" {@attach focusScrollableList} style="outline: none;">
        <div class="modal-group-header">{$t("shortcuts.modal.group.keyboardShortcuts")}</div>
        {#each shortcuts as [keys, label]}
          <div class="modal-item" style="cursor: default;">
            <div class="modal-item-main">
              <span>{label}</span>
            </div>
            <div class="item-tag"><kbd>{keys}</kbd></div>
          </div>
        {/each}
      </div>

      <div class="shortcuts-col shortcuts-list" {@attach scrollableListKeys} style="outline: none;">
        <div class="modal-group-header">{$t("shortcuts.modal.group.symbolsToGlyphs")}</div>
        {#each glyphs as [token, glyph, glyphClass, explanation]}
          <div class="modal-item" style="cursor: default;">
            <div class="modal-item-main"><span>{explanation}</span></div>
            <div class="item-tag">
              <kbd>{token}</kbd>&nbsp;→&nbsp;<span class={glyphClass}>{glyph}</span>
            </div>
          </div>
        {/each}
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main">
            <span>{$t("shortcuts.modal.numberedList")} <kbd>1.1.</kbd>, <kbd>1.2.</kbd></span>
          </div>
          <div class="item-tag"><kbd>1. </kbd>&nbsp;/&nbsp;<kbd>2) </kbd>&nbsp;/&nbsp;<kbd>1.1. </kbd></div>
        </div>
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main">
            <span
              >{$t("shortcuts.modal.delegated.part1")}<kbd>@name</kbd>{$t("shortcuts.modal.delegated.part2")}
              <kbd>=&gt;</kbd>{$t("shortcuts.modal.delegated.part3")}<kbd>(@ana, @ben)</kbd></span
            >
          </div>
          <div class="item-tag">
            <kbd>=&gt; @name</kbd>&nbsp;→&nbsp;<span class="glyph-followup">➔</span>&nbsp;<span
              class="glyph-assignee">@name</span
            >
          </div>
        </div>
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main">
            <span>{$t("shortcuts.modal.topicTag")}</span>
          </div>
          <div class="item-tag"><kbd># (topic)</kbd>&nbsp;→&nbsp;<span class="glyph-topic">(topic)</span></div>
        </div>
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main">
            <span>{$t("shortcuts.modal.dueDate")}</span>
          </div>
          <!-- The editor's own classes (§421), so the legend shows exactly what a note shows. -->
          <div class="item-tag">
            <kbd>by:fri</kbd>&nbsp;→&nbsp;<span class="cm-due cm-due-later" style="font-family: var(--font-mono); cursor: default;"
              ><span class="cm-due-flag">by:</span>2026-10-30</span
            >
          </div>
        </div>
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main">
            <span>{$t("shortcuts.modal.consequenceAction", { shortcutHint: consequenceActionHint })}</span>
          </div>
          <div class="item-tag">
            <kbd>=&gt; #/v/&gt;/x </kbd>&nbsp;→&nbsp;<span class="glyph-followup">➔</span>&nbsp;<span
              class="glyph-open">☐</span
            >
          </div>
        </div>
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main">
            <span>{$t("shortcuts.modal.dimmedLines")}</span>
          </div>
          <div class="item-tag"><span class="glyph-done">☑</span>&nbsp;<span class="glyph-progress">☐</span>&nbsp;<span class="glyph-cancelled">☒</span>&nbsp;<span class="glyph-topic-done">◉</span>&nbsp;<span class="glyph-topic-skipped">◌</span></div>
        </div>
        <div class="modal-item" style="cursor: default;">
          <div class="modal-item-main"><span>{$t("shortcuts.modal.boldEmphasis")}</span></div>
          <div class="item-tag"><kbd>! </kbd>&nbsp;→&nbsp;<span class="glyph-emphasis-line">like this</span></div>
        </div>

        <div class="modal-group-header">{$t("shortcuts.modal.group.sectionHeaders")}</div>
        <div class="modal-item" style="cursor: default; display: block;">
          <div class="settings-hint" style="margin-top: 0;">
            {$t("shortcuts.modal.sectionHeaderHint.part1")}<kbd>=</kbd>{$t("shortcuts.modal.sectionHeaderHint.part2")}<kbd
              >{$t("shortcuts.modal.sectionHeaderHint.exampleTitle")}</kbd
            >{$t("shortcuts.modal.sectionHeaderHint.part3")}<kbd>====</kbd>{$t(
              "shortcuts.modal.sectionHeaderHint.part4",
            )}
          </div>
        </div>
        <div class="modal-item" style="cursor: default; display: block;">
          <div class="settings-hint" style="margin-top: 0;">{$t("shortcuts.modal.adhocSection")}</div>
        </div>
      </div>
    </div>
    {#if !$isMobile}
      <div class="modal-footer" style="justify-content: flex-end;">
        <button class="btn" onclick={controller.closeAllModals}>{$t("common.close")}</button>
      </div>
    {/if}
  </div>
</div>

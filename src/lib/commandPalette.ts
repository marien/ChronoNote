/** §107: the unified command palette (Ctrl/Cmd+K). A fast-path layer over
 * the features that already have their own shortcuts and drawers —
 * nothing here is the *only* way to do anything. Split out of
 * `controller.ts` like the other feature modules.
 *
 * Prefix routing on the query:
 *   (none)  commands + open-tab titles
 *   >       application commands only
 *   !       open actions across every daily note
 *   #       sections in this note
 *   @       date navigation (the `parseDateQuery` grammar + recent dates)
 *   ?       hand off to the keyboard-shortcuts drawer
 */
import { get } from "svelte/store";
import {
  activeTabId,
  agendaFileExists,
  backendKind,
  calendarSyncEnabled,
  colorMode,
  closeAllModals,
  editorApi,
  isZenMode,
  type EditorApi,
  modal,
  oneDriveAccount,
  oneDriveFolder,
  readableLineLength,
  spellCheck,
  statusBarVisible,
  tabs,
  wordWrap,
} from "./stores";
import { ensureLoaded, notesIndex, type NoteEntry } from "./notesIndex";
import { isScratchpadKey } from "./notesIndex/entries";
import { linesOf } from "./notesIndex/facets";
import { sortFilenamesByRecency } from "./tabSort";
import { listSections, openActionLineIndices, stripLeadingToken } from "./tokens";
import { parseDateQuery } from "./date";
import { navigateBack, navigateForward } from "./dateLinks";
import {
  commitDatePick,
  createScratchpad,
  cycleTab,
  jumpToFileLine,
  openDatePicker,
  reopenLastClosedTab,
  requestTabClose,
  switchTab,
} from "./tabs";
import { openActionDrawer } from "./actions";
import { phoneCompanionActive } from "./phoneCompanion";
import { applyPhoneChangesNow } from "./phoneInboxUi";
import { openDueDatePicker } from "./dueDateCommands";
import { openMeetingHistory } from "./history";
import { openHealth } from "./health";
import { openWeekReview } from "./weekReview";
import { knownPeople, openPersonView } from "./personView";
import { openRenameModal, renameTargetsForCursor } from "./renameEverywhere";
import { peekSettings, togglePeek } from "./peek";
import { newCall, noteCall } from "./callNote";
import { openCrossTabSearch } from "./search";
import { savedSearches } from "./savedSearches";
import { canSyncCalendarForActiveTab, syncCalendarFromFile } from "./calendarSyncActions";
import { openAbout, openGlyphLegend, openSettings, openShortcutsHelp } from "./menu";
import { setColorMode, setReadableLineLength, setSpellCheck, setStatusBarVisible, setWordWrap } from "./boot";
import { checkForUpdates } from "./updates";
import { formatCombo, formatShortcut, shortcutById } from "./shortcuts";
import { exportAllNotesToFile } from "./exportImport";
import { openExportModal, printActiveNote } from "./exportNotes";
import { copyAsMinutes } from "./minutesActions";
import { t } from "./i18n";
import type { TranslationKey } from "./i18n/schema";

/** Display text for each internal `PaletteItem.group` value — the group
 * itself stays an untranslated English identifier (compared for logic,
 * e.g. `CommandPaletteModal.svelte`'s `is-shortcut` styling check, not
 * just displayed), so this is a display-only lookup, the same pattern
 * `SHORTCUT_LABEL_KEYS` (`shortcuts.ts`) uses for shortcut ids. "Settings"
 * reuses `settings.modal.title` rather than a duplicate identical string. */
export const COMMAND_PALETTE_GROUP_KEYS: Record<string, TranslationKey> = {
  Commands: "commandPalette.group.commands",
  "Current line": "commandPalette.group.currentLine",
  Settings: "settings.modal.title",
  Help: "commandPalette.group.help",
  "Open tabs": "commandPalette.group.openTabs",
  "Saved searches": "commandPalette.group.savedSearches",
  "Open actions": "commandPalette.group.openActions",
  Dates: "commandPalette.group.dates",
  People: "commandPalette.group.people",
  Sections: "commandPalette.sectionsGroup",
};

export interface PaletteItem {
  /** Stable key for keyed `{#each}`. */
  id: string;
  /** Left-hand label. */
  label: string;
  /** Right-hand hint (a shortcut, a filename, a date…). */
  hint?: string;
  /** Grouping header this item sits under. */
  group: string;
  /** Matched character indices within `label` for highlight rendering. */
  matchedIndices?: number[];
  /** True when the command currently has nothing to act on. */
  disabled?: boolean;
  /** Run it. The palette closes first. */
  run: () => void | Promise<void>;
}

export interface FuzzyMatchResult {
  matches: boolean;
  score: number;
  indices: number[];
}

export function fuzzyMatchWithIndices(haystack: string, needle: string): FuzzyMatchResult | null {
  if (!needle) return { matches: true, score: 0, indices: [] };
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  const indices: number[] = [];
  let i = 0;
  for (let j = 0; j < h.length; j++) {
    if (h[j] === n[i]) {
      indices.push(j);
      i++;
      if (i === n.length) break;
    }
  }
  if (i < n.length) return null;
  return { matches: true, score: indices.length, indices };
}

export function splitHighlighted(
  text: string,
  indices?: number[],
): Array<{ text: string; highlight: boolean }> {
  if (!text) return [];
  if (!indices || indices.length === 0) return [{ text, highlight: false }];

  const indexSet = new Set(indices.filter((idx) => idx >= 0 && idx < text.length));
  if (indexSet.size === 0) return [{ text, highlight: false }];

  const segments: Array<{ text: string; highlight: boolean }> = [];
  let currentHighlight = indexSet.has(0);
  let currentText = text[0];

  for (let i = 1; i < text.length; i++) {
    const isHi = indexSet.has(i);
    if (isHi === currentHighlight) {
      currentText += text[i];
    } else {
      segments.push({ text: currentText, highlight: currentHighlight });
      currentHighlight = isHi;
      currentText = text[i];
    }
  }
  segments.push({ text: currentText, highlight: currentHighlight });
  return segments;
}

export let paletteSelectionSnapshot: { anchor: number; head: number } | null = null;
export let paletteInitialQuery = "";

export function setPaletteInitialQuery(q: string) {
  paletteInitialQuery = q;
}

export function openCommandPalette(initialQuery = "") {
  paletteSelectionSnapshot = editorApi?.getSelectionRange ? editorApi.getSelectionRange() : null;
  paletteInitialQuery = initialQuery;
  modal.set("commandPalette");
}

export function runPaletteLineAction(actionFn: (api: EditorApi) => boolean | void): boolean {
  closeAllModals();
  const api = editorApi;
  if (!api) return false;
  api.focus();
  if (paletteSelectionSnapshot && api.setSelectionRange) {
    api.setSelectionRange(paletteSelectionSnapshot);
  }
  return !!actionFn(api);
}

/** Every static "do a thing" command. Rebuilt on each call so the
 * toggle labels reflect current state. */
function commandItems(): PaletteItem[] {
  const wrap = get(wordWrap);
  const spell = get(spellCheck);
  const readable = get(readableLineLength);
  const color = get(colorMode);
  const translate = get(t);
  const activeContent = editorApi?.getContent
    ? editorApi.getContent()
    : (get(tabs).find((tab) => tab.id === get(activeTabId))?.content ?? "");
  const caretOffset = (paletteSelectionSnapshot ?? editorApi?.getSelectionRange?.())?.head ?? 0;
  const renameTargets = renameTargetsForCursor(activeContent, caretOffset);
  return [
    {
      id: "cmd-set-due-date",
      label: translate("shortcuts.setDueDate.label", undefined),
      hint: formatShortcut("setDueDate"),
      group: "Commands",
      run: openDueDatePicker,
    },
    {
      id: "cmd-scratch",
      label: translate("shortcuts.newScratchpad.label", undefined),
      hint: formatShortcut("newScratchpad"),
      group: "Commands",
      run: createScratchpad,
    },
    {
      id: "cmd-reopen",
      label: translate("commandPalette.reopenLastClosedTab", undefined),
      hint: formatShortcut("reopenClosedTab"),
      group: "Commands",
      run: reopenLastClosedTab,
    },
    {
      id: "cmd-close",
      label: translate("commandPalette.closeCurrentTab", undefined),
      // Just the key combo here, not `formatShortcut`'s "/ middle-click"
      // — that's the Shortcuts drawer's fuller description; a palette
      // hint tag wants to stay terse.
      hint: formatCombo(shortcutById("closeTab").combos[0]),
      group: "Commands",
      run: () => requestTabClose(get(activeTabId)),
    },
    // `cycleTab`'s two combos (plain / Shift, next / previous) each need
    // their own hint here — `formatShortcut` joins both together for the
    // Shortcuts drawer's one combined row, which isn't what either of
    // these two separate palette rows wants.
    {
      id: "cmd-next-tab",
      label: translate("commandPalette.nextTab", undefined),
      hint: formatCombo(shortcutById("cycleTab").combos[0]),
      group: "Commands",
      run: () => cycleTab(1),
    },
    {
      id: "cmd-prev-tab",
      label: translate("commandPalette.previousTab", undefined),
      hint: formatCombo(shortcutById("cycleTab").combos[1]),
      group: "Commands",
      run: () => cycleTab(-1),
    },
    {
      id: "cmd-back",
      label: translate("shortcuts.navigateBack.label", undefined),
      hint: formatShortcut("navigateBack"),
      group: "Commands",
      run: navigateBack,
    },
    {
      id: "cmd-forward",
      label: translate("shortcuts.navigateForward.label", undefined),
      hint: formatShortcut("navigateForward"),
      group: "Commands",
      run: navigateForward,
    },
    {
      id: "cmd-date",
      label: translate("commandPalette.openDatedNote", undefined),
      hint: formatShortcut("openDateNote"),
      group: "Commands",
      run: openDatePicker,
    },
    {
      id: "cmd-actions",
      label: translate("actionDrawer.modal.ariaLabel", undefined),
      hint: formatShortcut("openActions"),
      group: "Commands",
      run: openActionDrawer,
    },
    {
      id: "cmd-history",
      label: translate("history.modal.ariaLabel", undefined),
      hint: formatShortcut("openHistory"),
      group: "Commands",
      run: openMeetingHistory,
    },
    {
      id: "cmd-copy-minutes",
      label: translate("minutes.command", undefined),
      group: "Commands",
      run: async () => {
        await copyAsMinutes();
      },
    },
    {
      id: "cmd-week-review",
      label: translate("weekReview.modal.title", undefined),
      hint: formatShortcut("openWeekReview"),
      group: "Commands",
      run: openWeekReview,
    },
    {
      id: "cmd-search",
      label: translate("shortcuts.crossTabSearch.label", undefined),
      hint: formatShortcut("crossTabSearch"),
      group: "Commands",
      run: openCrossTabSearch,
    },
    // Only listed at all once the feature's turned on in Settings, not
    // available in the web app (no local file to read), and only runnable
    // once the date and agenda-file-existence gates both pass.
    ...(get(calendarSyncEnabled) &&
    (get(backendKind) !== "web" || (!!get(oneDriveAccount) && !!get(oneDriveFolder))) &&
    canSyncCalendarForActiveTab() &&
    get(agendaFileExists)
      ? [
          {
            id: "cmd-sync-calendar",
            label: translate("shortcuts.syncCalendar.label", undefined),
            hint: formatShortcut("syncCalendar"),
            group: "Commands",
            run: syncCalendarFromFile,
          },
        ]
      : []),
    ...(phoneCompanionActive()
      ? [
          {
            id: "cmd-apply-phone-changes",
            label: translate("commandPalette.applyPhoneChanges.label", undefined),
            group: "Commands",
            run: applyPhoneChangesNow,
          },
        ]
      : []),
    {
      id: "cmd-export-notes",
      label: translate("commandPalette.exportNotes.label", undefined),
      hint: translate("commandPalette.exportNotes.hint", undefined),
      group: "Commands",
      run: async () => {
        await exportAllNotesToFile();
      },
    },
    {
      id: "cmd-export",
      label: translate("export.menuItem", undefined),
      group: "Commands",
      run: () => {
        openExportModal();
      },
    },
    {
      id: "cmd-print",
      label: translate("print.menuItem", undefined),
      hint: formatShortcut("printNote"),
      group: "Commands",
      run: () => {
        printActiveNote();
      },
    },
    {
      id: "cmd-toggle-zen",
      label: translate("commandPalette.toggleZenMode", undefined),
      hint: formatShortcut("toggleZenMode"),
      group: "Commands",
      run: () => {
        isZenMode.update((v) => !v);
      },
    },
    {
      id: "cmd-toggle-status-bar",
      label: translate("commandPalette.toggleStatusBar", undefined),
      group: "Commands",
      run: () => {
        void setStatusBarVisible(!get(statusBarVisible));
      },
    },
    ...(get(backendKind) === "desktop"
      ? [
          {
            id: "cmd-toggle-peek",
            label: translate("commandPalette.togglePeekMode", undefined),
            hint: formatShortcut("togglePeekMode"),
            group: "Commands" as const,
            run: () => togglePeek(),
          },
          {
            id: "cmd-peek-call",
            label: translate("commandPalette.peekCall", undefined),
            hint: get(peekSettings).callShortcut,
            group: "Commands" as const,
            run: () => void noteCall(),
          },
          {
            id: "cmd-new-call",
            label: translate("commandPalette.newCall", undefined),
            hint: formatShortcut("newCall"),
            group: "Commands" as const,
            run: () => void newCall(),
          },
        ]
      : []),
    {
      id: "cmd-line-close-open",
      label: translate("commandPalette.line.closeOpenAction", undefined),
      hint: formatCombo(shortcutById("cycleLineState").combos[0]),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.closeCurrentOpenAction?.()),
    },
    {
      id: "cmd-line-reopen-done",
      label: translate("commandPalette.line.reopenDoneAction", undefined),
      hint: formatCombo(shortcutById("cycleLineStateReverse").combos[0]),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.reopenCurrentDoneAction?.()),
    },
    {
      id: "cmd-line-section",
      label: translate("shortcuts.convertToSection.label", undefined),
      hint: formatShortcut("convertToSection"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.convertCurrentLineToSection?.()),
    },
    {
      id: "cmd-line-set-open",
      label: translate("commandPalette.line.setOpen", undefined),
      hint: formatShortcut("setActionOpen"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setActionStateOnSelection?.("#")),
    },
    {
      id: "cmd-line-set-done",
      label: translate("commandPalette.line.setDone", undefined),
      hint: formatShortcut("setActionDone"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setActionStateOnSelection?.("v")),
    },
    {
      id: "cmd-line-set-deferred",
      label: translate("commandPalette.line.setDeferred", undefined),
      hint: formatShortcut("setActionDeferred"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setActionStateOnSelection?.(">")),
    },
    {
      id: "cmd-line-set-wontdo",
      label: translate("commandPalette.line.setWontDo", undefined),
      hint: formatShortcut("setActionWontDo"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setActionStateOnSelection?.("x")),
    },
    {
      id: "cmd-line-set-topic-open",
      label: translate("commandPalette.line.setTopicToDiscuss", undefined),
      hint: formatShortcut("setTopicToDiscuss"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setTopicStateOnSelection?.("o")),
    },
    {
      id: "cmd-line-set-topic-done",
      label: translate("commandPalette.line.setTopicDiscussed", undefined),
      hint: formatShortcut("setTopicDiscussed"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setTopicStateOnSelection?.(".")),
    },
    {
      id: "cmd-line-set-topic-skipped",
      label: translate("commandPalette.line.setTopicNotDiscussed", undefined),
      hint: formatShortcut("setTopicNotDiscussed"),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.setTopicStateOnSelection?.(",")),
    },
    {
      id: "cmd-line-jump-next",
      label: translate("commandPalette.line.jumpNext", undefined),
      hint: formatCombo(shortcutById("jumpAction").combos[0]),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.jumpAdjacentOpenAction?.(1)),
    },
    {
      id: "cmd-line-jump-prev",
      label: translate("commandPalette.line.jumpPrev", undefined),
      hint: formatCombo(shortcutById("jumpAction").combos[1]),
      group: "Current line",
      run: () => runPaletteLineAction((api) => api.jumpAdjacentOpenAction?.(-1)),
    },
    {
      id: "cmd-rename-section",
      label: translate("rename.command.section", undefined),
      group: "Current line",
      disabled: !renameTargets.section,
      run: () => {
        if (renameTargets.section) openRenameModal(renameTargets.section);
      },
    },
    {
      id: "cmd-rename-name",
      label: translate("rename.command.name", undefined),
      group: "Current line",
      disabled: !renameTargets.name,
      run: () => {
        if (renameTargets.name) openRenameModal(renameTargets.name);
      },
    },
    {
      id: "cmd-rename-topic",
      label: translate("rename.command.topic", undefined),
      group: "Current line",
      disabled: !renameTargets.topic,
      run: () => {
        if (renameTargets.topic) openRenameModal(renameTargets.topic);
      },
    },
    {
      id: "cmd-wrap",
      label: translate(wrap ? "commandPalette.wrap.disable" : "commandPalette.wrap.enable", undefined),
      group: "Settings",
      run: () => setWordWrap(!wrap),
    },
    {
      id: "cmd-spell-check",
      label: translate(spell ? "commandPalette.spellCheck.disable" : "commandPalette.spellCheck.enable", undefined),
      group: "Settings",
      run: () => setSpellCheck(!spell),
    },
    {
      id: "cmd-readable",
      label: translate(readable ? "commandPalette.readable.disable" : "commandPalette.readable.enable", undefined),
      group: "Settings",
      run: () => setReadableLineLength(!readable),
    },
    {
      id: "cmd-color",
      // Toggles grayscale <-> color. The label names the *other* palette so
      // it reads as an action.
      label:
        color === "grayscale"
          ? translate("commandPalette.color.toColor", undefined)
          : translate("commandPalette.color.toGrayscale", undefined),
      group: "Settings",
      run: () => setColorMode(color === "grayscale" ? "color" : "grayscale"),
    },
    {
      id: "cmd-settings",
      label: translate("settings.modal.title", undefined),
      hint: formatShortcut("openSettings"),
      group: "Settings",
      run: openSettings,
    },
    // Same "two combos, one id" situation as cycleTab above.
    {
      id: "cmd-shortcuts",
      label: translate("commandPalette.keyboardShortcuts", undefined),
      hint: formatCombo(shortcutById("openShortcutsHelp").combos[0]),
      group: "Help",
      run: openShortcutsHelp,
    },
    {
      id: "cmd-legend",
      label: translate("commandPalette.symbolsLegend", undefined),
      hint: formatCombo(shortcutById("openShortcutsHelp").combos[1]),
      group: "Help",
      run: openGlyphLegend,
    },
    {
      id: "cmd-about",
      label: translate("shortcuts.openAbout.label", undefined),
      hint: formatShortcut("openAbout"),
      group: "Help",
      run: openAbout,
    },
    ...(get(backendKind) === "demo"
      ? []
      : [
          {
            id: "cmd-health",
            label: translate("commandPalette.health", undefined),
            group: "Help" as const,
            run: openHealth,
          },
        ]),
    {
      id: "cmd-check-updates",
      label: translate("commandPalette.checkForUpdates", undefined),
      group: "Help",
      run: () => {
        openAbout();
        void checkForUpdates();
      },
    },
  ];
}

function openTabItems(): PaletteItem[] {
  const translate = get(t);
  return get(tabs).map((tab) => ({
    id: `tab-${tab.id}`,
    label: tab.isScratchpad ? tab.filename : tab.filename.replace(/\.txt$/, ""),
    hint: tab.isScratchpad
      ? translate("commandPalette.openTabs.scratchpadHint", undefined)
      : translate("commandPalette.openTabs.openTabHint", undefined),
    group: "Open tabs",
    run: () => switchTab(tab.id),
  }));
}

function savedSearchItems(): PaletteItem[] {
  const translate = get(t);
  const hint = translate("commandPalette.savedSearchHint", undefined);
  return get(savedSearches).map((query, idx) => ({
    id: `saved-search-${idx}-${query}`,
    label: query,
    hint,
    group: "Saved searches",
    run: () => openCrossTabSearch({ query, scope: "all" }),
  }));
}

export function fuzzyMatch(haystack: string, needle: string): boolean {
  return fuzzyMatchWithIndices(haystack, needle) !== null;
}

/** Non-scratchpad index keys ordered most-recent-first. */
function nonScratchpadKeysByRecency(entries: ReadonlyMap<string, NoteEntry>): string[] {
  return sortFilenamesByRecency(Array.from(entries.keys()).filter((key) => !isScratchpadKey(key)));
}

/** Build the visible result list for `query`. Async because the `!`/`#`
 * and `@` modes need the notes index. */
export async function buildPaletteResults(query: string): Promise<PaletteItem[]> {
  const q = query.trim();
  const translate = get(t);

  if (q.startsWith("?")) {
    return [
      {
        id: "help-open",
        label: translate("commandPalette.help.openShortcutsDrawer", undefined),
        group: "Help",
        run: openShortcutsHelp,
      },
    ];
  }

  if (q.startsWith("#")) {
    const term = q.slice(1).trim().toLowerCase();
    const content = editorApi?.getContent
      ? editorApi.getContent()
      : (get(tabs).find((t) => t.id === get(activeTabId))?.content ?? "");
    const sections = listSections(content);
    if (sections.length === 0) {
      return [
        {
          id: "no-sections",
          label: translate("commandPalette.noSections", undefined),
          group: "Sections",
          run: () => {},
        },
      ];
    }
    const out: PaletteItem[] = [];
    for (let idx = 0; idx < sections.length; idx++) {
      const s = sections[idx];
      const lower = s.title.toLowerCase();
      if (term) {
        const matchIdx = lower.indexOf(term);
        if (matchIdx < 0) continue;
        const matchedIndices = Array.from({ length: term.length }, (_, k) => matchIdx + k);
        out.push({
          id: `section-${idx}-${s.lineIdx}`,
          label: s.title,
          hint: s.open > 0 ? `☐ ${s.open}` : undefined,
          group: "Sections",
          matchedIndices,
          run: () => {
            editorApi?.jumpToLine(s.lineIdx);
          },
        });
      } else {
        out.push({
          id: `section-${idx}-${s.lineIdx}`,
          label: s.title,
          hint: s.open > 0 ? `☐ ${s.open}` : undefined,
          group: "Sections",
          matchedIndices: [],
          run: () => {
            editorApi?.jumpToLine(s.lineIdx);
          },
        });
      }
    }
    return out;
  }

  if (q.startsWith("!")) {
    const term = q.slice(1).trim();
    await ensureLoaded();
    const entries = get(notesIndex).entries;
    const out: PaletteItem[] = [];
    for (const filename of nonScratchpadKeysByRecency(entries)) {
      const entry = entries.get(filename)!;
      const lines = linesOf(entry);
      for (const lineIdx of openActionLineIndices(entry.text)) {
        const text = stripLeadingToken(lines[lineIdx]).trim();
        const label = text || translate("commandPalette.emptyActionFallback", undefined);
        const match = fuzzyMatchWithIndices(label, term);
        if (!match) continue;
        out.push({
          id: `act-${filename}-${lineIdx}`,
          label,
          hint: filename.replace(/\.txt$/, ""),
          group: "Open actions",
          matchedIndices: match.indices,
          run: () => jumpToFileLine({ filename, lineIdx }),
        });
      }
    }
    return out.slice(0, 200);
  }

  if (q.startsWith("@")) {
    const term = q.slice(1).trim();
    const out: PaletteItem[] = [];
    const parsed = parseDateQuery(term);
    if (parsed) {
      const label = translate("commandPalette.jumpToDate", { date: parsed });
      const match = fuzzyMatchWithIndices(label, term);
      out.push({
        id: `date-${parsed}`,
        label,
        hint: translate("commandPalette.dateHint", undefined),
        group: "Dates",
        matchedIndices: match ? match.indices : [],
        run: () => commitDatePick(parsed),
      });
    }
    await ensureLoaded();
    const entries = get(notesIndex).entries;
    for (const filename of nonScratchpadKeysByRecency(entries)) {
      const d = filename.replace(/\.txt$/, "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      if (out.some((i) => i.id === `date-${d}`)) continue;
      // Date query (@) maintains strict substring matching rather than fuzzy matching
      if (term && !d.includes(term)) continue;
      const idx = term ? d.indexOf(term) : -1;
      const matchedIndices = idx >= 0 ? Array.from({ length: term.length }, (_, k) => idx + k) : [];
      out.push({
        id: `date-${d}`,
        label: d,
        hint: translate("commandPalette.existingNoteHint", undefined),
        group: "Dates",
        matchedIndices,
        run: () => commitDatePick(d),
      });
    }
    const dateOut = out.slice(0, 100);
    const nameTerm = term.replace(/^@+/, "").toLowerCase();
    const people = knownPeople(entries)
      .filter((name) => !nameTerm || name.toLowerCase().startsWith(nameTerm))
      .slice(0, 20);
    for (const name of people) {
      const matchedIndices = nameTerm
        ? Array.from({ length: nameTerm.length }, (_, k) => 1 + k)
        : [];
      dateOut.push({
        id: `person-${name.toLowerCase()}`,
        label: `@${name}`,
        group: "People",
        matchedIndices,
        run: () => openPersonView(name),
      });
    }
    return dateOut;
  }

  const commandsOnly = q.startsWith(">");
  const term = commandsOnly ? q.slice(1).trim() : q;
  const pool = commandsOnly ? commandItems() : [...commandItems(), ...openTabItems(), ...savedSearchItems()];
  // Order (stable within each group): labels that contain the query as typed, then other label matches, then matches
  // through the hint. "new call" also matched "New scratchpad Ctrl+N, Ctrl+T" and the call shortcut's longer label,
  // which both came first, so Enter did the wrong thing.
  const exact: PaletteItem[] = [];
  const out: PaletteItem[] = [];
  const hintOnly: PaletteItem[] = [];
  const typed = term.trim().toLowerCase();
  for (const it of pool) {
    const at = typed ? it.label.toLowerCase().indexOf(typed) : -1;
    if (at >= 0) {
      exact.push({ ...it, matchedIndices: Array.from({ length: typed.length }, (_, k) => at + k) });
      continue;
    }
    const labelMatch = fuzzyMatchWithIndices(it.label, term);
    if (labelMatch) {
      out.push({ ...it, matchedIndices: labelMatch.indices });
    } else {
      // Pre-existing behaviour: items also match when the query appears across `label + hint`.
      // When matched solely via the hint text, `matchedIndices` is deliberately kept empty so
      // spurious character underlines are not rendered across the label text.
      const fullMatch = fuzzyMatchWithIndices(`${it.label} ${it.hint ?? ""}`, term);
      if (fullMatch) {
        hintOnly.push({ ...it, matchedIndices: [] });
      }
    }
  }
  // Within each group only: the palette draws a header where the group changes, so the groups keep their order.
  const groupOrder = new Map<string, number>();
  for (const it of pool) if (!groupOrder.has(it.group)) groupOrder.set(it.group, groupOrder.size);
  return [...exact, ...out, ...hintOnly].sort((a, b) => groupOrder.get(a.group)! - groupOrder.get(b.group)!);
}

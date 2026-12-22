import { describe, expect, test } from "vitest";
import { en } from "./locales/en";
import { nl } from "./locales/nl";
import { de } from "./locales/de";
import { fr } from "./locales/fr";
import { pl } from "./locales/pl";
import { es } from "./locales/es";
import { it } from "./locales/it";
import type { Dictionary, TranslationKey, TranslationParams } from "./schema";
import { formatVersionRelativeTime } from "../versions";
import { formatShortcut } from "../shortcuts";

/** Sample params for the (currently few) keys whose dictionary function
 * takes a real argument — everything else is called with `undefined`.
 * Add an entry here whenever a new parameterized key is added, or the
 * completeness test below throws instead of silently passing. */
const SAMPLE_PARAMS: Partial<Record<TranslationKey, unknown>> = {
  "settings.oneDrive.connectedAs.after": { email: "a@example.com" },
  "settings.data.noteCountInFile": { count: 3 },
  "backup.done": { when: "Today 08:14", count: 3, shown: "1,253" },
  "backup.second.failed": { detail: "disk full" },
  "backup.failed.other": { detail: "disk full" },
  "backup.unreadable": { count: 3 },
  "restoreBackup.lines": { count: 3 },
  "restoreBackup.onlyNow": { count: 3 },
  "restoreBackup.restore": { count: 3 },
  "toast.backup.restored": { count: 3 },
  "toast.backup.restoreFailed": { count: 3 },
  "health.notes.ok": { count: 3, shown: "1,253" },
  "health.notes.unreadable": { count: 3, names: "2026-09-26" },
  "health.saving.ok": { ms: "41" },
  "health.saving.failed": { count: 3 },
  "health.copies.waiting": { count: 3 },
  "health.calendar.updated": { when: "Today 08:14" },
  "health.sync.last": { when: "Today 08:14" },
  "health.sync.waiting": { count: 3 },
  "statusBar.health.unreadable": { count: 3 },
  "statusBar.health.copies": { count: 3 },
  "shortcuts.modal.consequenceAction": { shortcutHint: "Ctrl+1-4" },
  "actionDrawer.counter": { open: 3, listed: 7 },
  "actionDrawer.counterShort": { open: 3, listed: 7 },
  "actionDrawer.group.progressTitle": { resolved: 1, total: 3 },
  "call.adhocTitle": { time: "09:30" },
  "actionDrawer.empty.noMatch": { filter: "meeting" },
  "actionDrawer.item.lineTag": { line: 5 },
  "history.modal.titlePrefix": { header: "Weekly Sync" },
  "history.modal.dateCount": { count: 3 },
  "history.occ.title.hasContent": { date: "2026-09-26" },
  "history.occ.title.empty": { date: "2026-09-26" },
  "history.destination.addToQuoted": { name: "Scratchpad 1" },
  "history.destination.addToDate": { date: "2026-09-26" },
  "history.destination.addToNextOccurrence": { date: "2026-10-03" },
  "commandPalette.jumpToDate": { date: "2026-09-26" },
  "topBar.openTabsList.ariaLabel": { count: 3 },
  "topBar.activeTabAriaLabel": { label: "2026-09-26" },
  "topBar.newScratchpad.title": { combo: "Ctrl+N" },
  "topBar.openDateNote.title": { combo: "Ctrl+O" },
  "topBar.actions.title": { combo: "Ctrl+Shift+A" },
  "topBar.history.title": { combo: "Ctrl+Shift+H" },
  "topBar.search.title": { combo: "Ctrl+Shift+F" },
  "topBar.calendarSync.titleReady": { combo: "Ctrl+Shift+C" },
  "topBar.settings.title": { combo: "Ctrl+," },
  "statusBar.oneDrive.statusTitle": { path: "/Notes", status: "synced" },
  "statusBar.conflicts.count": { count: 2 },
  "infoBar.heldRemovals": { count: 12 },
  "heldRemovals.more": { count: 4 },
  "unsavedNotes.stillFailing": { count: 2 },
  "toast.boot.unsavedPutBack": { filenames: "2026-12-01" },
  "statusBar.position": { line: 5, col: 12 },
  "statusBar.selection": { count: 3 },
  "statusBar.wordCount": { count: 42 },
  "statusBar.openCount": { count: 2 },
  "statusBar.closedCount": { count: 1 },
  "statusBar.forwardedCount": { count: 0 },
  "statusBar.labelOpen": { count: 3 },
  "statusBar.labelDeferred": { count: 1 },
  "statusBar.labelDone": { count: 4 },
  "statusBar.labelOverdue": { count: 3 },
  "statusBar.labelUpcoming": { count: 3 },
  "statusBar.dueMore": { count: 2 },
  "statusBar.jumpNextActionTooltip": { combo: "Ctrl+J" },
  "infoBar.updateAvailable": { version: "0.14.2" },
  "infoBar.updated": { version: "0.14.2" },
  "statusBar.aboutTitleWithCombo": { combo: "Ctrl+Shift+," },
  "statusBar.shortcutsTitle": { combo: "Ctrl+/" },
  "about.goBack": { version: "0.40.5" },
  "about.checkedMinutesAgo": { minutes: 3 },
  "about.checkedHoursAgo": { hours: 2 },
  "conflictModal.title": { filename: "2026-09-26.txt" },
  "toast.boot.couldntOpenNotes": { filenames: "2026-09-02.txt" },
  "droppedNotes.keepBothHint": { keepBothLabel: "Keep both" },
  "migrateNotes.noteCount": { count: 5 },
  "findBar.countOf": { current: "2", total: 8 },
  "calendarSyncReview.reorderedItem": { title: "Weekly Sync" },
  "calendarSyncReview.removedItem": { title: "Standup" },
  "syncConflicts.keepBothHint": { keepBothLabel: "Keep both" },
  "safetyModal.reason.dueOpen": { count: 2 },
  "safetyModal.message": { filename: "2026-09-26", reasons: "has 2 open actions" },
  "safetyModal.batchCloseMessage": { count: 3 },
  "versions.ago.minutes": { count: 45 },
  "versions.ago.hours": { count: 1 },
  "versions.ago.days": { count: 2 },
  "weekReview.count.open": { count: 3 },
  "searchModal.matchCount": { count: 5 },
  "searchModal.removeFilterAriaLabel": { label: "is:open" },
  "searchModal.noMatches": { query: "meeting" },
  "searchModal.savedSearchChip": { query: "is:open" },
  "searchModal.removeSavedSearchAriaLabel": { query: "is:open" },
  "syncHealth.relativeTime.justNow": { time: "14:32" },
  "syncHealth.notesCount": { count: 12 },
  "oneDrivePicker.toast.folderSet": { path: "/Notes" },
  "oneDrivePicker.toast.archivedNotes": { count: 3 },
  "oneDrivePicker.toast.movedWithConflicts": { count: 2 },
  "oneDrivePicker.toast.couldntSwitchBeforeSwitching": { folderPath: "/Notes", reason: "the sync failed" },
  "oneDrivePicker.toast.heldConflictsReason": { count: 2 },
  "mobileTabDrawer.closeTab": { label: "2026-09-26" },
  "toast.calendarSync.noMeetingsOn": { date: "2026-09-26" },
  "toast.copyForward.destToDate": { date: "2026-10-03" },
  "toast.copyForward.copied": { dest: "here" },
  "toast.copyForward.copiedWithCount": { dest: "here", count: 2 },
  "toast.copyForward.changedTryAgain": { filename: "2026-10-03.txt" },
  "toast.copyForward.sourceChanged": { dest: "here", filename: "2026-10-03.txt" },
  "toast.directory.switched": { path: "C:/Notes" },
  "directory.folderSwitchNote": { folderName: "OneDrive" },
  "toast.persistence.keptChangedNote": { filename: "2026-09-26.txt" },
  "toast.drift.deletedOnDisk": { filename: "2026-09-26.txt" },
  "toast.drift.reloadedChanged": { filename: "2026-09-26.txt" },
  "toast.drift.reloadedFromDisk": { filename: "2026-09-26.txt" },
  "toast.drift.keptYourVersion": { filename: "2026-09-26.txt" },
  "toast.drift.changedAgain": { filename: "2026-09-26.txt" },
  "toast.drift.savedAs": { name: "2026-09-26-1430.txt" },
  "toast.exportImport.importedNoteCount": { count: 3 },
  "toast.exportImport.skippedCount": { count: 1 },
  "toast.exportImport.differsFromWhatYouHave": { count: 2 },
  "toast.exportImport.couldntSavePrefix": { name: "2026-09-26.txt" },
  "toast.paste.deferRestored": { count: 2, filename: "2026-09-26.txt" },
  "toast.paste.deferredAgain": { count: 1, filename: "2026-09-26.txt" },
  "toast.paste.originalMarkedDeferred": { count: 3, filename: "2026-09-26.txt" },
  "toast.tabs.promotedScratchpad": { filename: "2026-09-26.txt" },
  "toast.tabs.scratchpadRenamed": { name: "Scratchpad" },
  "toast.tabs.copiedToClipboard": { text: "sample text" },
  "toast.syncConflicts.changedAgain": { name: "2026-09-26.txt" },
  "toast.syncConflicts.couldntResolvePrefix": { name: "2026-09-26.txt", message: "network error" },
  "toast.syncConflicts.keptOneDriveVersion": { name: "2026-09-26.txt" },
  "toast.syncConflicts.keptBothVersions": { name: "2026-09-26.txt" },
  "toast.syncConflicts.keptThisDeviceVersion": { name: "2026-09-26.txt" },
  "toast.oneDriveSync.syncFailedPrefix": { message: "network error" },
  "toast.oneDriveSync.couldntStartSignInPrefix": { message: "network error" },
  "error.oneDriveTokenRequestFailed": { detail: "network error" },
  "error.oneDriveTokenExchangeRejected": { detail: "invalid_grant" },
  "weekReview.header.weekTitle": { week: 44, range: "27 Oct - 2 Nov 2026" },
  "weekReview.header.weekTitleCompact": { week: 44, range: "27 Oct \u2013 2 Nov" },
  "weekReview.prevWeekLabel": { week: 43 },
  "weekReview.nextWeekLabel": { week: 45 },
  "weekReview.count.openAction": { count: 1 },
  "weekReview.count.openActions": { count: 12 },
  "weekReview.count.overdue": { count: 4 },
  "weekReview.earlierWeeks": { count: 5 },
  "weekReview.earlierWeeksSingle": { count: 1 },
  "weekReview.sectionAllDone": { section: "Standup" },
  "weekReview.openWeek": { week: 44 },
  "toast.calendarSync.autoAdded": { title: "Design review" },
  "toast.calendarSync.autoAddedMore": { title: "Design review", count: 2 },
  "toast.calendarSync.autoRemoved": { title: "1:1 Dana" },
  "toast.calendarSync.autoRemovedMore": { title: "1:1 Dana", count: 2 },
  "listCopy.toast.copied": { count: 3 },
  "personView.openActions": { name: "Dana" },
  "personView.delegated": { name: "Dana" },
  "personView.lines": { count: 2 },
  "personView.ariaLabel": { name: "Dana" },
  "lineMenu.showPerson": { name: "Dana" },
  "peek.joinLabel": { title: "Design review" },
  "rename.modal.summary": { lines: 3, notes: 2 },
  "rename.modal.confirm": { count: 2 },
  "rename.toast.renamed": { count: 2 },
  "rename.toast.undone": { count: 2 },
  "rename.toast.skipped": { count: 1, dates: "2026-11-16" },
};

/** Defense in depth beyond the `satisfies Dictionary` compile-time check
 * (`docs/design/i18n-roadmap.md`) — catches the case where a future
 * refactor loosens that type and a key silently goes missing from one
 * locale. */
describe("i18n dictionaries", () => {
  test("nl, de, fr, pl, es, and it have exactly the same keys as en", () => {
    const keys = (d: object) => Object.keys(d).sort();
    expect(keys(nl)).toEqual(keys(en));
    expect(keys(de)).toEqual(keys(en));
    expect(keys(fr)).toEqual(keys(en));
    expect(keys(pl)).toEqual(keys(en));
    expect(keys(es)).toEqual(keys(en));
    expect(keys(it)).toEqual(keys(en));
  });

  test("every entry in every locale returns a non-empty string", () => {
    for (const dict of [en, nl, de, fr, pl, es, it]) {
      for (const [key, fn] of Object.entries(dict)) {
        const params = SAMPLE_PARAMS[key as TranslationKey];
        const result = (fn as (params: unknown) => string)(params);
        expect(result.length, `${key} returned an empty string`).toBeGreaterThan(0);
      }
    }
  });

  test("F3: version age, middle-click shortcut extra, and week review open count translate in nl and de", () => {
    const trFor = (dict: object) => <K extends TranslationKey>(key: K, params?: TranslationParams[K]) =>
      (dict as Dictionary)[key](params as never);
    const trEn = trFor(en);
    const trNl = trFor(nl);
    const trDe = trFor(de);
    const now = 1_700_000_000_000;

    expect(formatVersionRelativeTime(now - 45 * 60_000, trEn, now)).toBe("45 min ago");
    expect(formatVersionRelativeTime(now - 60 * 60_000, trEn, now)).toBe("1 h ago");

    const nlMin = formatVersionRelativeTime(now - 45 * 60_000, trNl, now);
    const nlHr = formatVersionRelativeTime(now - 60 * 60_000, trNl, now);
    expect(nlMin).toBe("45 min geleden");
    expect(nlHr).toBe("1 uur geleden");
    expect(nlMin).not.toBe("45 min ago");
    expect(nlHr).not.toBe("1 h ago");

    const deMin = formatVersionRelativeTime(now - 45 * 60_000, trDe, now);
    const deHr = formatVersionRelativeTime(now - 60 * 60_000, trDe, now);
    expect(deMin).toBe("vor 45 Min.");
    expect(deHr).toBe("vor 1 Std.");
    expect(deMin).not.toBe("45 min ago");
    expect(deHr).not.toBe("1 h ago");

    const closeEn = formatShortcut("closeTab", (k) => trEn(k as TranslationKey));
    const closeNl = formatShortcut("closeTab", (k) => trNl(k as TranslationKey));
    const closeDe = formatShortcut("closeTab", (k) => trDe(k as TranslationKey));
    expect(closeEn).toContain("middle-click");
    expect(closeNl).toContain("middelklik");
    expect(closeNl).not.toContain("middle-click");
    expect(closeDe).toContain("Mittelklick");
    expect(closeDe).not.toContain("middle-click");

    expect(trEn("weekReview.count.open", { count: 3 })).toBe("3 open");
    expect(trNl("weekReview.count.open", { count: 3 })).toBe("3 open");
    expect(trDe("weekReview.count.open", { count: 3 })).toBe("3 offen");
    expect(trDe("weekReview.count.open", { count: 3 })).not.toBe("3 open");
  });
});

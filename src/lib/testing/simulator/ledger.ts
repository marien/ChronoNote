/** §553: what the simulated user typed, and what must therefore still exist. Every line carries its own mark (`L12r3`:
 * line 12, third version), so a lost or doubled line is found by counting marks. */

interface Entry {
  mark: string;
  /** What removed it: the user deleting or replacing it, or choosing another version of the note over it. */
  removedBy: Set<Change | Choice | "settled">;
  /** Any of these will do instead: typed over this line just before the app was killed. */
  alternatives: string[];
  /** Typed just before the app was killed: may be there or not. */
  uncertain: boolean;
}

interface Change {
  at: number;
  device: string;
  removed: string[];
  added: string[];
  /** The app was killed right after it: it may never have been saved. */
  unsure?: boolean;
}

/** One answer to "which version?". Two devices can choose over the same line, and one of those can fail (§563). */
interface Choice {
  kept: string;
}

export const marksIn = (text: string): string[] => text.match(/L\d+r\d+/g) ?? [];

export class Ledger {
  private entries = new Map<string, Entry>();
  private changes: Change[] = [];
  private lines = 0;
  /** Notes the user put two versions of together: their lines may be in there twice. */
  joined = new Set<string>();
  /** Notes that had two versions: a line removed in one of them may come back with the other. */
  hadTwoVersions = new Set<string>();
  /** Notes sent to OneDrive without an answer. When another device then changes a line that arrived, this one can't know
   * that it had: it puts its own version of that line back. Rather one line too many than one too few. */
  answerLost = new Map<string, number>();

  newLine(): string {
    return this.enter(`L${++this.lines}r0`);
  }

  private enter(mark: string): string {
    this.entries.set(mark, { mark, removedBy: new Set(), alternatives: [], uncertain: false });
    return mark;
  }

  nextVersion(mark: string): string {
    const line = mark.slice(0, mark.indexOf("r"));
    let version = 1;
    while (this.entries.has(`${line}r${version}`)) version++;
    return this.enter(`${line}r${version}`);
  }

  /** Whether this line arrives is up to the app; `sure` once it said so. */
  unsure(mark: string): void {
    this.entries.get(mark)!.uncertain = true;
  }

  sure(mark: string): void {
    this.entries.get(mark)!.uncertain = false;
  }

  /** The user saw this line and it is gone on purpose. What it had replaced is settled with it. */
  private remove(mark: string, by: Change | Choice): void {
    const entry = this.entries.get(mark)!;
    entry.removedBy.add(by);
    entry.uncertain = false;
    for (const e of this.entries.values()) if (e.alternatives.includes(mark)) e.removedBy.add("kept" in by ? by : "settled");
  }

  changed(device: string, at: number, removed: string[], added: string[]): void {
    const change = { at, device, removed, added };
    for (const m of removed) this.remove(m, change);
    this.changes.push(change);
  }

  /** The user chose `kept` over `dropped`. Returns how to take that back, for a choice the app did not apply. */
  chose(dropped: string, kept: string): () => void {
    const choice: Choice = { kept };
    const before = [...this.entries.values()].map((e) => ({ e, uncertain: e.uncertain }));
    const there = new Set(marksIn(kept));
    for (const m of marksIn(dropped)) if (!there.has(m)) this.remove(m, choice);
    const now = before.filter(({ e }) => e.removedBy.has(choice));
    return () => {
      for (const { e, uncertain } of now) {
        e.removedBy.delete(choice);
        e.uncertain = uncertain;
      }
    };
  }

  /** The app on `device` was stopped without warning: what was typed since `since` may not have been saved yet. */
  killed(device: string, since: number): void {
    for (const c of this.changes.filter((c) => c.device === device && c.at >= since).reverse()) {
      c.unsure = true;
      for (const m of c.added) this.entries.get(m)!.uncertain = true;
      for (const m of c.removed) {
        const entry = this.entries.get(m)!;
        const replacedBy = c.added.flatMap((a) => [a, ...this.entries.get(a)!.alternatives]);
        if (replacedBy.length === 0 || c.added.some((a) => this.entries.get(a)!.removedBy.size > 0)) entry.uncertain = true;
        else if (!entry.uncertain) {
          entry.removedBy.delete(c);
          // Removed just before an earlier kill too, and that did not land either (§563).
          if (entry.removedBy.size > 0 && [...entry.removedBy].every((by) => typeof by === "object" && "at" in by && by.unsure)) entry.uncertain = true;
        }
        entry.alternatives.push(...replacedBy);
      }
    }
  }

  /** Marks that should exist and are nowhere in `texts`. */
  missingFrom(texts: string[]): string[] {
    const there = new Set(texts.flatMap(marksIn));
    return [...this.entries.values()]
      .filter((e) => e.removedBy.size === 0 && !e.uncertain && ![e.mark, ...e.alternatives].some((m) => there.has(m)))
      .map((e) => e.mark);
  }

  doubledIn(note: string, text: string): string[] {
    if (this.joined.has(note)) return [];
    const seen = new Set<string>();
    // After a lost answer an old version of a line may come back (see `answerLost`). The device that changed it then
    // changes it again, so a changed line can be there twice (§563). A line as it was first typed never may, nor one
    // that was changed before the first lost answer (§565).
    const lost = this.answerLost.get(note);
    const mayRepeat = (m: string) =>
      lost !== undefined && !m.endsWith("r0") && this.changes.some((c) => c.at >= lost && c.added.includes(m));
    return marksIn(text).filter((m) => (seen.has(m) || !seen.add(m)) && !mayRepeat(m));
  }

  returnedIn(note: string, text: string): string[] {
    if (this.hadTwoVersions.has(note) || this.answerLost.has(note)) return [];
    return marksIn(text).filter((m) => {
      const e = this.entries.get(m)!;
      return e.removedBy.size > 0 && !e.uncertain;
    });
  }
}

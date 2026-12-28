import { describe, it, expect } from 'vitest';
import { merge3, mergeSent } from './lineMerge';

describe('lineMerge (3-way merge)', () => {
  it('both_sides_appending_keeps_both', () => {
    const m = merge3("a\nb\n", "a\nb\nphone\n", "a\nb\npc\n");
    expect(m).toEqual({ type: 'clean', content: "a\nb\npc\nphone\n" });
  });

  it('appending_to_a_file_without_a_trailing_newline_is_not_a_conflict', () => {
    const m = merge3("a\nb", "a\nb\nphone", "a\nb\npc");
    expect(m).toEqual({ type: 'clean', content: "a\nb\npc\nphone\n" });
  });

  it('edits_to_different_lines_merge', () => {
    const m = merge3("one\ntwo\nthree\n", "ONE\ntwo\nthree\n", "one\ntwo\nTHREE\n");
    expect(m).toEqual({ type: 'clean', content: "ONE\ntwo\nTHREE\n" });
  });

  it('editing_the_same_line_differently_is_a_conflict', () => {
    expect(merge3("one\ntwo\n", "one\nphone\n", "one\npc\n")).toEqual({ type: 'conflict' });
  });

  it('identical_edits_on_both_sides_merge_once', () => {
    const m = merge3("one\ntwo\n", "one\nsame\n", "one\nsame\n");
    expect(m).toEqual({ type: 'clean', content: "one\nsame\n" });
  });

  it('one_side_deleting_a_line_the_other_did_not_touch_merges', () => {
    const m = merge3("a\nb\nc\n", "a\nc\n", "a\nb\nc\nd\n");
    expect(m).toEqual({ type: 'clean', content: "a\nc\nd\n" });
  });

  it('deleting_a_line_the_other_side_edited_is_a_conflict', () => {
    expect(merge3("a\nb\nc\n", "a\nc\n", "a\nB\nc\n")).toEqual({ type: 'conflict' });
  });

  it('insertion_inside_a_range_the_other_side_rewrote_is_a_conflict', () => {
    expect(merge3("a\nb\nc\nd\n", "a\nb\nX\nc\nd\n", "a\nNEW\nd\n")).toEqual({ type: 'conflict' });
  });

  it('insertion_right_at_the_edge_of_a_rewritten_range_merges', () => {
    const m = merge3("a\nb\nc\nd\n", "a\nX\nb\nc\nd\n", "a\nNEW\nd\n");
    expect(m).toEqual({ type: 'clean', content: "a\nX\nNEW\nd\n" });
  });

  it('merging_into_an_empty_base_keeps_both', () => {
    const m = merge3("", "phone\n", "pc\n");
    expect(m).toEqual({ type: 'clean', content: "pc\nphone\n" });
  });

  it('an_unchanged_side_takes_the_others_edit', () => {
    const m = merge3("a\nb\n", "a\nb\n", "a\nB\n");
    expect(m).toEqual({ type: 'clean', content: "a\nB\n" });
  });
});

describe('a note that was emptied, with text on both sides since (§568)', () => {
  it('asks when both have the same older lines, instead of doubling them', () => {
    expect(mergeSent("", [], "mine\none\ntwo\n", "theirs\none\ntwo\n")).toEqual({ type: 'conflict' });
    expect(mergeSent("\n", [], "mine\none\n", "theirs\none\n")).toEqual({ type: 'conflict' });
  });

  it('keeps both when they have nothing in common', () => {
    expect(mergeSent("", [], "phone\n", "pc\n")).toEqual({ type: 'clean', content: "pc\nphone\n" });
  });
});

describe('the common ancestor after an upload without an answer (§554)', () => {
  const merged = (base: string, sent: string[], local: string, remote: string) => mergeSent(base, sent, local, remote);

  it('a line that arrived and got a neighbour from another device is not doubled', () => {
    expect(merged('a\n', ['a\nmine\n'], 'a\nmine\n', 'a\ntheirs\nmine\n')).toEqual({ type: 'clean', content: 'a\ntheirs\nmine\n' });
    expect(merged('a\n', ['a\nmine\n'], 'a\nmine\nmore\n', 'a\ntheirs\nmine\n')).toEqual({ type: 'clean', content: 'a\ntheirs\nmine\nmore\n' });
  });

  it('sent lines are not doubled when a blank line stayed in a note that was rewritten (§563)', () => {
    const sent = 'a\n\nb\nmine\nmore\n';
    expect(merged('a\n\nb\n', [sent], sent, 'mine\nmore\n\ntheirs\n')).toEqual({ type: 'conflict' });
    const above = 'mine\nmore\na\n\nb\n';
    expect(merged('a\n\nb\n', [above], above, 'theirs\n\nmine\nmore\n')).toEqual({ type: 'conflict' });
  });

  it('a sent line is not doubled when a blank line was added above it (§565)', () => {
    const sent = 'topic\ncall Jan\n\nnext\n';
    expect(merged('topic\n\nnext\n', [sent], sent, 'topic\n\ncall Jan\n\nnext\n')).toEqual({ type: 'conflict' });
  });

  it('a line that never arrived is still sent', () => {
    expect(merged('a\nb\n', ['a\nmine\nb\n'], 'a\nmine\nb\n', 'a\nb\ntheirs\n')).toEqual({ type: 'clean', content: 'a\nmine\nb\ntheirs\n' });
  });

  it('the same short line under another topic does not count as arrived', () => {
    const base = '# one\na\n# two\nb\n';
    const mine = '# one\na\n- yes\n# two\nb\n';
    const theirs = '# one\na\n# two\nb\n- yes\n';
    expect(merged(base, [mine], mine, theirs)).toEqual({ type: 'clean', content: '# one\na\n- yes\n# two\nb\n- yes\n' });
  });

  it('a line that arrived is not doubled when the line next to it changed there later', () => {
    expect(merged('a\nb\n', ['a\nmine\nb\n'], 'a\nmine\nb\n', 'a\nmine\ntheirs\n')).toEqual({ type: 'clean', content: 'a\nmine\ntheirs\n' });
    expect(merged('a\nb\n', ['a\nmine\nb\n'], 'a\nmine\nb\n', 'theirs\nmine\nb\n')).toEqual({ type: 'clean', content: 'theirs\nmine\nb\n' });
  });

  it('asks when the line is further inside a rewritten part next to it', () => {
    expect(merged('b\n', ['mine\nb\n'], 'mine\nb\n', 'theirs\nmine\nmore\n')).toEqual({ type: 'conflict' });
  });

  it('nor does the same line somewhere in a part that was rewritten as a whole', () => {
    const base = '# Garden\na\n# Money\nb\n';
    const mine = '# Garden\na\n- call Jan\n# Money\nb\n';
    const theirs = '# Tuin\nx\n# Geld\n- call Jan\ny\n';
    expect(merged(base, [mine], mine, theirs)).toEqual({ type: 'conflict' });
  });

  it('a second copy of a line that is already in the note is kept', () => {
    expect(merged('a\nyes\nb\n', ['a\nyes\nb\nyes\n'], 'a\nyes\nb\nyes\n', 'x\na\nyes\nb\n')).toEqual({ type: 'clean', content: 'x\na\nyes\nb\nyes\n' });
  });

  it('several uploads without an answer, of which only the first arrived', () => {
    expect(merged('a\n', ['a\n1\n', 'a\n1\n2\n'], 'a\n1\n2\n', 'top\na\n1\n')).toEqual({ type: 'clean', content: 'top\na\n1\n2\n' });
  });
});

// @vitest-environment jsdom
import { expect, it } from "vitest";
import { htmlToNoteText } from "./richClipboard";

// #314: the list paragraphs of a real Word (Microsoft 365) document with an outline list `1.` / `1.1.` / `-`,
// exported by Word itself on 2026-12-21 (same mso-list markup as its clipboard HTML), with one link.
const WORD_HTML = String.raw`<p class=MsoListParagraphCxSpFirst style='margin-left:18.0pt;mso-add-space: auto;text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-bidi-font-family:Aptos;mso-bidi-theme-font:minor-latin'><span style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>First item</p>
<p class=MsoListParagraphCxSpMiddle style='margin-left:39.6pt;mso-add-space: auto;text-indent:-21.6pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-bidi-font-family:Aptos;mso-bidi-theme-font:minor-latin'><span style='mso-list:Ignore'>1.1.<span style='font:7.0pt "Times New Roman"'>&nbsp; </span></span></span><![endif]><a href="https://example.com/sub-one">Sub item one</a></p>
<p class=MsoListParagraphCxSpMiddle style='margin-left:61.2pt;mso-add-space: auto;text-indent:-25.2pt;mso-list:l0 level3 lfo1'><![if !supportLists]><span style='mso-bidi-font-family:Aptos;mso-bidi-theme-font:minor-latin'><span style='mso-list:Ignore'>-<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Bullet under sub</p>
<p class=MsoListParagraphCxSpMiddle style='margin-left:39.6pt;mso-add-space: auto;text-indent:-21.6pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-bidi-font-family:Aptos;mso-bidi-theme-font:minor-latin'><span style='mso-list:Ignore'>1.2.<span style='font:7.0pt "Times New Roman"'>&nbsp; </span></span></span><![endif]>Sub item two</p>
<p class=MsoListParagraphCxSpMiddle style='margin-left:18.0pt;mso-add-space: auto;text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-bidi-font-family:Aptos;mso-bidi-theme-font:minor-latin'><span style='mso-list:Ignore'>2.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Second item</p>
<p class=MsoListParagraphCxSpLast style='margin-left:39.6pt;mso-add-space:auto; text-indent:-21.6pt;mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-bidi-font-family:Aptos;mso-bidi-theme-font:minor-latin'><span style='mso-list:Ignore'>2.1.<span style='font:7.0pt "Times New Roman"'>&nbsp; </span></span></span><![endif]>Sub of second</p>`;

it("a Word outline list keeps 1.1. numbers, the indented bullet and the link (#314, #320)", () => {
  expect(htmlToNoteText(WORD_HTML)).toBe(
    [
      "1. First item",
      "   1.1. Sub item one (https://example.com/sub-one)",
      "        - Bullet under sub",
      "   1.2. Sub item two",
      "2. Second item",
      "   2.1. Sub of second",
    ].join("\n"),
  );
});

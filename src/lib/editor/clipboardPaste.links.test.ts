// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { addLinkUrlsToPlainText } from "../richClipboard";
import { resolveClipboardPaste } from "./clipboardPaste";

// #320: links in pasted HTML without a list keep their address after their text, as ` (url)`.
describe("links in HTML without a list (#320)", () => {
  it("puts the address after the link text in the plain text", () => {
    const html = `<p>Read <a href="https://example.com/doc">the design doc</a> before Friday.</p>`;
    expect(resolveClipboardPaste(html, "Read the design doc before Friday.").insertText).toBe(
      "Read the design doc (https://example.com/doc) before Friday.",
    );
  });

  it("handles several links in order, also when the same text comes twice", () => {
    const html = `<p><a href="https://a.example/">here</a> and <a href="https://b.example/x">here</a></p>`;
    expect(addLinkUrlsToPlainText(html, "here and here")).toBe(
      "here (https://a.example/) and here (https://b.example/x)",
    );
  });

  it("adds nothing when the link text is its own address", () => {
    const html = `<p><a href="https://example.com/">https://example.com</a> and <a href="http://www.example.org">example.org</a></p>`;
    const plain = "https://example.com and example.org";
    expect(addLinkUrlsToPlainText(html, plain)).toBeNull();
    expect(resolveClipboardPaste(html, plain).insertText).toBeNull();
  });

  it("leaves Outlook's own `text <url>` plain text alone", () => {
    const html = `<p><a href="https://example.com/a">Agenda</a></p>`;
    expect(addLinkUrlsToPlainText(html, "Agenda <https://example.com/a>")).toBeNull();
  });

  it("unwraps Outlook Safe Links and keeps mailto addresses without the scheme", () => {
    const html =
      `<p><a href="https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fp&amp;data=1">Plan</a>` +
      ` - mail <a href="mailto:jan@example.com">Jan</a></p>`;
    expect(addLinkUrlsToPlainText(html, "Plan - mail Jan")).toBe(
      "Plan (https://example.com/p) - mail Jan (jan@example.com)",
    );
  });

  it("ignores relative links, anchors and other schemes, and text it cannot find", () => {
    const html = `<p><a href="/x">rel</a> <a href="#top">top</a> <a href="javascript:void(0)">js</a> <a href="https://e.example">gone</a></p>`;
    expect(addLinkUrlsToPlainText(html, "rel top js")).toBeNull();
  });

  it("never touches ChronoNote's own clipboard HTML", () => {
    const html = `<div data-chrononote=""><a href="https://example.com/a">x</a></div>`;
    expect(addLinkUrlsToPlainText(html, "x")).toBeNull();
    expect(resolveClipboardPaste(html, "x").insertText).toBeNull();
  });

  it("normalizes line breaks and tabs like other converted pastes", () => {
    const html = `<p><a href="https://example.com/a">One</a></p><p>Two</p>`;
    expect(resolveClipboardPaste(html, "One\r\n\tTwo").insertText).toBe("One (https://example.com/a)\n  Two");
  });

  it("a list paste still goes through the list conversion", () => {
    const html = `<ul><li><a href="https://example.com/a">One</a></li></ul>`;
    expect(resolveClipboardPaste(html, "One").insertText).toBe("- One (https://example.com/a)");
  });
});

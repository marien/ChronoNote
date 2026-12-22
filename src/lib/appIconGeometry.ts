/**
 * The app icon (L1, December 2026): today's calendar page with a check, as a solid blue shape on every background.
 * One source for every copy of the icon: `scripts/build-icons.mjs` (src-tauri/icons, web app, website favicons) and
 * `AppIcon.svelte` (title bar, About).
 *
 * Up to 64 px the page, its header rule and the pins are placed on whole pixels, which keeps the 16-48 px frames that
 * Windows shows on the taskbar and desktop sharp. Pure TypeScript without imports, so Node can run it directly
 * (type stripping).
 */

export const APP_ICON_BLUE = "#0a74c2";
export const APP_ICON_MARK = "#ffffff";

const n = (v: number) => +v.toFixed(3);

/** The icon's SVG elements for an N x N canvas (no <svg> wrapper), at offset (o, o). */
function glyph(N: number, page = APP_ICON_BLUE, mark = APP_ICON_MARK, o = 0): string {
  const f = N / 64;
  const fitted = N <= 64;
  const at = (v: number) => (fitted ? Math.round(v * f) : v * f);
  const width = (v: number) => (fitted ? Math.max(1, at(v)) : v * f);
  const rect = (x: number, y: number, w: number, h: number, r: number, fill: string) =>
    `<rect x="${n(x + o)}" y="${n(y + o)}" width="${n(w)}" height="${n(h)}" rx="${n(r)}" fill="${fill}"/>`;
  const left = at(4), top = at(10), bottom = N - at(4);
  const pin = width(6), pinX = at(16), pinTop = at(2);
  // Below 24 px a rounded pin is only a blurred one.
  const pinR = N < 24 ? 0 : pin / 2;
  const rule = width(4.5), ruleX = at(14), ruleY = at(22);
  const checkWidth = fitted ? Math.max(1.5, 6 * f) : 6 * f;
  const point = (x: number, y: number) => `${n(x * f + o)} ${n(y * f + o)}`;
  return (
    rect(pinX, pinTop, pin, top, pinR, page) +
    rect(N - pinX - pin, pinTop, pin, top, pinR, page) +
    rect(left, top, N - 2 * left, bottom - top, 11 * f, page) +
    rect(ruleX, ruleY, N - 2 * ruleX, rule, fitted ? 0 : rule / 2, mark) +
    `<path d="M${point(20, 42)}L${point(28.5, 50.5)}L${point(45, 34)}" fill="none" stroke="${mark}" stroke-width="${n(checkWidth)}" stroke-linecap="round" stroke-linejoin="round"/>`
  );
}

/** The icon's inner SVG markup for an N x N viewBox. */
export function appIconInner(N: number): string {
  return glyph(N);
}

/** A complete standalone SVG of the icon at N x N (transparent background). */
export function appIconSvg(N: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" viewBox="0 0 ${N} ${N}">${glyph(N)}</svg>`;
}

/**
 * The icon reversed (white page, blue rule and check) on a full-bleed blue square, the glyph at `scale` of the canvas:
 * for places that need an opaque square (iOS home screen, Android maskable icons).
 */
export function appIconPlateSvg(N: number, scale: number): string {
  const M = N * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${N}" height="${N}" viewBox="0 0 ${N} ${N}"><rect width="${N}" height="${N}" fill="${APP_ICON_BLUE}"/>${glyph(M, APP_ICON_MARK, APP_ICON_BLUE, (N - M) / 2)}</svg>`;
}

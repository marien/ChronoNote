// Drawings approved in the December 2026 UX review (L1 = option B, C7). Reference for the implementing session:
// ICONS go into src/lib/icons/paths.ts, logoB is the geometry to build into src/lib/appIconGeometry.ts.
// Icons: 24 x 24 grid, stroke 1.5. Straight lines sit on 0.75 + n * 1.5, so they fill whole pixels at 16 px.
export const ICONS = {
  search: `<circle cx="10.5" cy="10.5" r="6.75"/><path d="M15.5 15.5L21 21"/>`,
  "date-note": `<rect x="3.75" y="5.25" width="16.5" height="15" rx="2.25"/><path d="M3.75 9.75h16.5M8.25 2.25v4.5M15.75 2.25v4.5"/>`,
  "week-review": `<rect x="3.75" y="3.75" width="16.5" height="16.5" rx="2.25"/><path d="M3.75 8.25h16.5"/><path d="M7.5 14.25h9" stroke-width="3"/>`,
  "section-history": `<path d="M3.75 12a8.25 8.25 0 1 0 2.6-6"/><path d="M3.75 3.75v4.5h4.5"/><path d="M12.75 8.25v4.5h3"/>`,
  print: `<path d="M6.75 8.25v-4.5h10.5v4.5"/><path d="M6.75 17.25h-1.5a1.5 1.5 0 0 1-1.5-1.5v-6a1.5 1.5 0 0 1 1.5-1.5h13.5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-1.5"/><path d="M6.75 14.25h10.5v6h-10.5z"/>`,
  zen: `<path d="M3.75 8.25v-4.5h4.5M15.75 3.75h4.5v4.5M20.25 15.75v4.5h-4.5M8.25 20.25h-4.5v-4.5"/>`,
  export: `<path d="M12.75 15.75v-12M8.25 8.25l4.5-4.5 4.5 4.5"/><path d="M3.75 14.25v4.5a1.5 1.5 0 0 0 1.5 1.5h13.5a1.5 1.5 0 0 0 1.5-1.5v-4.5"/>`,
};
export const LOGO_BLUE = "#0a74c2";

/** The app icon at N x N: solid page, white header rule and check. Whole-pixel lines up to 64 px. */
export function logoB(N, page = LOGO_BLUE, mark = "#ffffff") {
  const f = N / 64, fit = N <= 64;
  const q = (v) => (fit ? Math.round(v * f) : +(v * f).toFixed(3));
  const w = (v) => Math.max(1, q(v));
  const x = q(4), top = q(10), size = N - 2 * x, bottom = N - q(4);
  const pin = w(6), px = q(16), pinTop = q(2);
  const rule = w(4.5), ry = q(22), rx = q(14);
  const ck = fit ? Math.max(1.5, 6 * f) : 6 * f, p = (a, b) => `${+(a * f).toFixed(3)} ${+(b * f).toFixed(3)}`;
  const rect = (a, b, c, d, r, col) => `<rect x="${a}" y="${b}" width="${c}" height="${d}" rx="${+r.toFixed(3)}" fill="${col}"/>`;
  return rect(px, pinTop, pin, top, pin / 2, page) + rect(N - px - pin, pinTop, pin, top, pin / 2, page) +
    rect(x, top, size, bottom - top, 11 * f, page) + rect(rx, ry, N - 2 * rx, rule, fit ? 0 : rule / 2, mark) +
    `<path d="M${p(20, 42)}L${p(28.5, 50.5)}L${p(45, 34)}" fill="none" stroke="${mark}" stroke-width="${+ck.toFixed(3)}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

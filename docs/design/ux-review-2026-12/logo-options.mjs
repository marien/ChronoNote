// Logo sketches for the December 2026 UX review. Each option is a function (ink, paper, blue) -> SVG inner markup
// on a 64 x 64 grid. Sketches only: the chosen one is redrawn pixel-fitted in src/lib/appIconGeometry.ts.
const r = (x, y, w, h, rx, a) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" ${a}/>`;
const p = (d, c, w) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
export const OPTIONS = {
  // A: today's mark, unchanged idea, one drawing per theme (no keyline).
  A: (ink, paper) => r(6, 11, 52, 49, 9, `fill="${paper}" stroke="${ink}" stroke-width="5"`) + p("M6 25H58", ink, 5) + p("M19 4V17M45 4V17", ink, 5) + p("M19 43L28 52L46 34", ink, 5.5),
  // B: today's page in solid form: a filled blue page with a white check. Same metaphor, strong silhouette.
  B: (ink, paper, blue) => p("M19 5V14M45 5V14", blue, 6) + r(4, 10, 56, 50, 11, `fill="${blue}"`) + p("M14 24H50", "#fff", 4.5) + p("M20 41L29 50L46 33", "#fff", 6),
  // C: the note itself: a section title with its double rule, and an open action box. ChronoNote's own drawing.
  C: (ink, paper, blue) => r(3, 3, 58, 58, 13, `fill="${blue}"`) + p("M15 17H40", "#fff", 5.5) + p("M15 26H49M15 31.5H49", "#fff", 2.6) + r(15.5, 40, 12, 12, 2.5, `fill="none" stroke="#fff" stroke-width="3.6"`) + p("M35 46H49", "#fff", 4.6),
  // D: C's idea reduced to two shapes: the double rule under a checked box.
  D: (ink, paper, blue) => r(3, 3, 58, 58, 13, `fill="${blue}"`) + p("M20 23L28.5 31.5L45 14", "#fff", 6.5) + p("M15 42.5H49M15 50.5H49", "#fff", 4.2),
};
export const svg = (k, size, ink, paper, blue) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">${OPTIONS[k](ink, paper, blue)}</svg>`;

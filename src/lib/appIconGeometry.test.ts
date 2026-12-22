import { describe, expect, it } from "vitest";
import { APP_ICON_BLUE, APP_ICON_MARK, appIconInner, appIconSvg, appIconPlateSvg } from "./appIconGeometry";

const FITTED = [16, 20, 24, 30, 32, 36, 40, 48, 64];

/** The rects of the drawing: both pins, the page, the rule. */
function rects(N: number) {
  return [...appIconInner(N).matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="[\d.]+" fill="([^"]+)"/g)].map(
    (m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4], fill: m[5] }),
  );
}

describe("app icon geometry (§416, L1)", () => {
  it.each(FITTED)("draws %i px with every straight edge on a pixel boundary", (N) => {
    expect(rects(N)).toHaveLength(4);
    for (const { x, y, w, h } of rects(N)) {
      for (const edge of [x, y, x + w, y + h]) expect(Number.isInteger(edge)).toBe(true);
    }
  });

  it.each(FITTED)("keeps the %i px drawing inside its frame, symmetric, with the check inside the page", (N) => {
    const [pinL, pinR, page, rule] = rects(N);
    expect(page.x).toBeGreaterThanOrEqual(0);
    expect(page.y + page.h).toBeLessThanOrEqual(N);
    expect(page.x + page.w / 2).toBeCloseTo(N / 2);
    expect(rule.x + rule.w / 2).toBeCloseTo(N / 2);
    expect(pinL.x).toBeCloseTo(N - pinR.x - pinR.w);
    const [, d, width] = /<path d="M([\d. L]+)"[^>]*stroke-width="([\d.]+)"/.exec(appIconInner(N))!;
    const lowest = Math.max(...d.split("L").map((p) => +p.trim().split(" ")[1])) + +width / 2;
    const highest = Math.min(...d.split("L").map((p) => +p.trim().split(" ")[1])) - +width / 2;
    expect(lowest).toBeLessThan(page.y + page.h - 1);
    expect(highest).toBeGreaterThan(rule.y + rule.h);
  });

  it("uses the two colours only, without a keyline, at every size", () => {
    for (const N of [...FITTED, 128, 256, 1024]) {
      const colors = new Set(appIconInner(N).match(/#[0-9a-f]{6}/g));
      expect([...colors].sort()).toEqual([APP_ICON_BLUE, APP_ICON_MARK].sort());
    }
  });

  it("wraps standalone and plated SVGs at the requested size, the plated one reversed", () => {
    expect(appIconSvg(256)).toMatch(/^<svg [^>]*width="256" height="256" viewBox="0 0 256 256"/);
    const plate = appIconPlateSvg(512, 0.6);
    expect(plate).toContain(`<rect width="512" height="512" fill="${APP_ICON_BLUE}"/>`);
    expect(plate).toMatch(new RegExp(`rx="[\\d.]+" fill="${APP_ICON_MARK}"`));
    expect(plate).toContain(`stroke="${APP_ICON_BLUE}"`);
  });
});

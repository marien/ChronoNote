/** §552: how saving went, for the Health page: per day the number of saves, the failed ones and the slowest. Kept in
 * this browser profile only, 30 days, and holds no note names or text. */
import { formatISO, addDaysISO } from "./date";

const KEY = "chrononote.saveFigures";
const KEEP_DAYS = 30;

/** Day -> [saves, failed, slowest in ms]. */
type Days = Record<string, [number, number, number]>;

export interface SaveFigures {
  saves: number;
  failed: number;
  slowestMs: number;
}

function read(): Days {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (typeof raw !== "object" || raw === null) return {};
    return Object.fromEntries(
      Object.entries(raw).filter(
        ([, v]) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n)),
      ),
    );
  } catch {
    return {};
  }
}

export function recordSave(outcome: { ms: number } | "failed", now = new Date()): void {
  const today = formatISO(now);
  const oldest = addDaysISO(today, -(KEEP_DAYS - 1));
  // A day from the future is a clock that was wrong; it would never expire.
  const days = Object.fromEntries(Object.entries(read()).filter(([day]) => day >= oldest && day <= today));
  const [saves, failed, slowest] = days[today] ?? [0, 0, 0];
  days[today] =
    outcome === "failed" ? [saves, failed + 1, slowest] : [saves + 1, failed, Math.max(slowest, Math.round(outcome.ms))];
  try {
    localStorage.setItem(KEY, JSON.stringify(days));
  } catch {
    // Figures only: never worth disturbing a save for.
  }
}

/** The last 30 days together. */
export function saveFigures(now = new Date()): SaveFigures {
  const oldest = addDaysISO(formatISO(now), -(KEEP_DAYS - 1));
  const sum: SaveFigures = { saves: 0, failed: 0, slowestMs: 0 };
  for (const [day, [saves, failed, slowest]] of Object.entries(read())) {
    if (day < oldest) continue;
    sum.saves += saves;
    sum.failed += failed;
    sum.slowestMs = Math.max(sum.slowestMs, slowest);
  }
  return sum;
}

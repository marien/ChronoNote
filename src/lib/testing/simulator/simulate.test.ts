// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { bundleApp } from "../../../../scripts/simulate.mjs";
import { appLoader, simulate } from "./simulate";

/** §553: the days themselves run in `npm run simulate` (part of verify, CI and a stable release). Here: does it still
 * notice when something is wrong? Each fault below was in ChronoNote once, and is put back in the bundled app. */
let code = "";
beforeAll(async () => {
  code = await bundleApp();
}, 60_000);

function plant(good: string, bad: string, times = 1): string {
  expect(code.split(good).length - 1, `how often in the app: ${good}`).toBe(times);
  return code.replaceAll(good, bad);
}

async function firstProblem(app: string, days: number): Promise<string> {
  const load = appLoader(app);
  for (let day = 1; day <= days; day++) {
    const { problems } = await simulate(day, load);
    if (problems.length > 0) return `day ${day}: ` + problems.join("; ");
  }
  return "";
}

describe("the failure simulator (§553)", () => {
  it("the same number gives the same day", async () => {
    const load = appLoader(code);
    const first = await simulate(5, load);
    expect(first.problems).toEqual([]);
    expect((await simulate(5, load)).log).toEqual(first.log);
  });

  // The rarer faults (a line typed during a reload, a deletion OneDrive never heard of) take hundreds of days; these
  // three show up within the first dozens.
  it("notices an upload that ignores that OneDrive has another version", async () => {
    const app = plant('if (etag) headers["If-Match"] = etag;', "", 2);
    expect(await firstProblem(app, 200)).not.toBe("");
  }, 60_000);

  it("notices a failed save that is not tried again (§548)", async () => {
    expect(await firstProblem(plant("scheduleRetry(failedTab.id);", ""), 200)).toMatch(/LOST|unsaved|the open/);
  }, 60_000);

  it("notices text that is gone when the page closes right after typing (§554)", async () => {
    const app = plant("keepPendingForRecovery();", "");
    expect(await firstProblem(app, 200)).toContain("LOST");
  }, 60_000);
});

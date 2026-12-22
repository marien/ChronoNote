#!/usr/bin/env node
// The failure simulator (§553): random days on several devices and OneDrive, with lost answers, a locked disk, killed
// apps and wrong clocks, run against the real app code. Afterwards no line may be lost or doubled and every device must
// hold the same notes. Every day follows from its number, so a failure can be run again exactly.
//
// Usage: npm run simulate                      300 days
//        npm run simulate -- --days 5000       more of them
//        npm run simulate -- --from 900        starting at another number
//        npm run simulate -- --minutes 30      as many as fit in the time
//        npm run simulate -- --day 1234        one day, with everything that happened
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = "src/lib/testing/simulator";

/** @param {string} entry @param {"iife" | "es"} format @returns {Promise<string>} */
async function bundle(entry, format) {
  const { build } = await import("vite");
  const { svelte } = await import("@sveltejs/vite-plugin-svelte");
  const out = await build({
    root: ROOT,
    configFile: false,
    logLevel: "error",
    plugins: [svelte()],
    define: { __TAURI_DEBUG__: "false" },
    build: {
      write: false,
      minify: false,
      target: "es2022",
      lib: { entry: path.join(ROOT, DIR, entry), formats: [format], name: "ChronoNoteSim" },
      rolldownOptions: { external: format === "es" ? [/^node:/] : [] },
    },
  });
  const first = Array.isArray(out) ? out[0] : out;
  if (!("output" in first)) throw new Error("no bundle");
  return first.output[0].code;
}

/** The code of the app, for `appLoader` in simulate.ts. */
export const bundleApp = () => bundle("app.ts", "iife");

async function main() {
  const args = process.argv.slice(2);
  /** @param {string} name @param {number} fallback */
  const number = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    if (i === -1) return fallback;
    const n = Number(args[i + 1]);
    if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} needs a number`);
    return n;
  };
  const one = args.includes("--day") ? number("day", 0) : null;
  const from = one ?? number("from", 1);
  const minutes = number("minutes", 0);
  const days = one !== null ? 1 : minutes > 0 ? Number.MAX_SAFE_INTEGER : number("days", 300);
  const workers = one !== null ? 1 : Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2)));

  const [app, runner] = await Promise.all([bundleApp(), bundle("simulate.ts", "es")]);
  const started = Date.now();
  const deadline = minutes > 0 ? started + minutes * 60_000 : Infinity;
  let next = from;
  let done = 0;
  /** @type {{ day: number, problems: string[] }[]} */
  const failed = [];
  await Promise.all(
    Array.from({ length: workers }, () => {
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { app, runner, verbose: one !== null } });
      return new Promise((resolve, reject) => {
        const give = () => {
          if (next < from + days && Date.now() < deadline) worker.postMessage(next++);
          else resolve(worker.terminate());
        };
        worker.on("message", (/** @type {{ day: number, problems: string[], log: string[] }} */ r) => {
          done++;
          if (one !== null) console.log(r.log.join("\n"));
          if (r.problems.length > 0) {
            failed.push(r);
            console.log(`day ${r.day}: ${r.problems.join("; ")}`);
          }
          if (done % 500 === 0) console.log(`${done} days, ${failed.length} with a problem`);
          give();
        });
        worker.on("error", reject);
        give();
      });
    }),
  );
  console.log(`${done} days in ${Math.round((Date.now() - started) / 1000)} s, ${failed.length} with a problem`);
  if (failed.length > 0) {
    console.log(`Run one again with everything that happened: npm run simulate -- --day ${failed[0].day}`);
    process.exit(1);
  }
}

async function work() {
  const { app, runner, verbose } = workerData;
  const { simulate, appLoader } = await import(`data:text/javascript;base64,${Buffer.from(runner).toString("base64")}`);
  const load = appLoader(app);
  parentPort?.on("message", async (day) => {
    const r = await simulate(day, load);
    parentPort?.postMessage({ day, problems: r.problems, log: verbose ? r.log : [] });
  });
}

if (!isMainThread && workerData?.runner) await work();
else if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

// §547: the web app must open without a network, also on the first launch after an update. Serves a built bundle, installs
// it in a browser, "releases" the same build under a new version and script name, and launches it offline.
// Usage: node scripts/check-offline.mjs [folder of the built web app]
import { createServer } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium } from "@playwright/test";

const root = process.argv[2] ?? "website/webapp";
const { version } = JSON.parse(readFileSync("package.json", "utf-8"));
const mainJs = readdirSync(join(root, "assets")).find((f) => /^index-.*\.js$/.test(f));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };

let updated = false;
const server = createServer((req, res) => {
  let path = new URL(req.url, "http://localhost").pathname;
  if (path === "/") path = "/index.html";
  const file = join(root, path.replace("index-NEWBUILD.js", mainJs));
  if (!existsSync(file)) return void res.writeHead(404).end();
  let body = readFileSync(file);
  if (updated && (path === "/index.html" || path === "/sw.js")) {
    body = body.toString().replaceAll(version, `${version}9`).replaceAll(mainJs, "index-NEWBUILD.js");
  }
  // The live server lets browsers keep files for a week.
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "max-age=604800" }).end(body);
}).listen(0);
const url = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext();
let failed = 0;

async function launch(label, { offline = false, cacheVersion } = {}) {
  await context.setOffline(offline);
  const page = await context.newPage();
  const problems = [];
  page.on("requestfailed", (r) => problems.push(`${new URL(r.url()).pathname}: ${r.failure()?.errorText}`));
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.text().includes("Content Security Policy") && problems.push(m.text()));
  let drawn = false;
  try {
    await page.goto(url);
    drawn = await page.waitForSelector("#app .cm-content", { timeout: 10_000 }).then(() => true, () => false);
    if (cacheVersion) {
      // Installed, with its files, and the previous version's cache gone.
      await page.waitForFunction(
        async (v) => {
          const keys = await caches.keys();
          return keys.length === 1 && keys[0].endsWith(`-${v}`) && navigator.serviceWorker.controller?.state === "activated";
        },
        cacheVersion,
        { timeout: 15_000 },
      );
    }
  } catch (e) {
    problems.push(e.message.split("\n")[0]);
  }
  const ok = drawn && problems.length === 0;
  if (!ok) failed++;
  console.log(`${ok ? "ok    " : "FAILED"} ${label}${drawn ? "" : " | the app is not drawn"}${problems.length ? ` | ${problems.join("; ")}` : ""}`);
  await page.close();
}

await launch("first visit", { cacheVersion: version });
await launch("offline", { offline: true });
updated = true;
await launch("a new version is out", { cacheVersion: `${version}9` });
await launch("first launch of the new version, offline", { offline: true });

await browser.close();
server.close();
process.exit(failed > 0 ? 1 : 0);

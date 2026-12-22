#!/usr/bin/env node
// K1: every `var(--x)` in src/ must be defined somewhere. An undefined name shows nothing: the browser silently uses the
// fallback or drops the declaration, and eighteen such names had crept in by December 2026. A fallback does not excuse a
// name, except the ones in SOMETIMES, which are only set in some situations.
//
// Usage: node scripts/css-vars.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Set only sometimes, always used with a fallback: why each one is. */
export const SOMETIMES = new Map([
  ["--modal-width", "a size class of the dialog"],
  ["--tone", "a status chip without a tone"],
]);

/**
 * @param {{ name: string, text: string }[]} files
 * @returns {{ file: string, line: number, name: string }[]}
 */
export function undefinedVars(files) {
  const defined = new Set();
  /** @type {{ file: string, line: number, name: string, fallback: boolean }[]} */
  const used = [];
  for (const { name: file, text } of files) {
    // Comments become blanks; the line breaks in them stay, for the line numbers.
    const code = keepLines(text);
    for (const m of code.matchAll(/(?<![\w-])(--[a-zA-Z][\w-]*)\s*:/g)) defined.add(m[1]);
    for (const m of code.matchAll(/style:(--[a-zA-Z][\w-]*)/g)) defined.add(m[1]);
    for (const m of code.matchAll(/setProperty\(\s*["'`](--[a-zA-Z][\w-]*)["'`]/g)) defined.add(m[1]);
    for (const m of code.matchAll(/var\(\s*(--[a-zA-Z][\w-]*)\s*(,)?/g)) {
      used.push({ file, line: code.slice(0, m.index).split("\n").length, name: m[1], fallback: m[2] !== undefined });
    }
  }
  return used
    .filter((u) => !defined.has(u.name) && !(u.fallback && SOMETIMES.has(u.name)))
    .map(({ file, line, name }) => ({ file, line, name }));
}

/** @param {string} text */
function keepLines(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?<=^|\s)\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, " "));
}

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "generated" ? [] : sources(p);
    return /\.(css|svelte|ts)$/.test(e.name) && !/\.test\.ts$/.test(e.name) ? [p] : [];
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = sources(path.join(root, "src")).map((p) => ({ name: path.relative(root, p), text: fs.readFileSync(p, "utf8") }));
  const bad = undefinedVars(files);
  for (const b of bad) console.error(`${b.file}:${b.line}: ${b.name} is not defined anywhere`);
  if (bad.length > 0) process.exit(1);
  console.log(`css vars: every name used in ${files.length} files is defined`);
}

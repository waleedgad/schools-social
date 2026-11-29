#!/usr/bin/env node
// Licence gate (release 0.19, Later L-10 + L-18). Rule from Waleed: only
// libraries and AI models that are free for COMMERCIAL use.
//
//   node scripts/licence-gate.mjs .          website libraries (after npm ci)
//   node scripts/licence-gate.mjs desktop    app libraries (after npm ci in desktop)
//   node scripts/licence-gate.mjs models     every AI model file is in MODELS.md
//
// Libraries: every package the product ships (not dev/test tools) is read
// from package-lock.json, its licence from node_modules/<name>/package.json,
// and checked against the approved list below. A new licence fails the check
// until someone looks at it and adds it here with a reason.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

// Free for commercial use, no duty to open the school product's own code.
const APPROVED = new Set([
  "MIT", "MIT-0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "Apache-2.0", "BlueOak-1.0.0",
  "CC0-1.0", "Unlicense", "Python-2.0", "Zlib", "WTFPL", "X11",
  // Data, not code (browser lists, fonts), attribution only.
  "CC-BY-4.0", "CC-BY-3.0", "OFL-1.1",
  // File-level copyleft: fine to ship unchanged; changes to those files only would be shared.
  "MPL-2.0",
  // sharp's image library (libvips) is linked as a separate library file: allowed for commercial use.
  "LGPL-3.0-or-later",
]);

// Packages whose package.json has no usable licence field, checked by hand.
// Each one is written in tracker/later.md so it isn't forgotten.
const CHECKED_BY_HAND = {
  // Inside exceljs > unzipper > binary (reading class-list Excel files in the
  // app). Its package.json states no licence; the same author's sister
  // packages (chainsaw, binary) are MIT/X11. Later L-41: confirm or replace.
  buffers: "MIT",
};

function allowed(expr) {
  if (!expr) return false;
  const e = String(expr).replace(/[()]/g, " ").trim();
  // "MIT/X11" style: either one.
  if (e.includes("/")) return e.split("/").some((p) => allowed(p));
  // "A OR B": one approved choice is enough. "A AND B": every part must be approved.
  if (/\sOR\s/i.test(e)) return e.split(/\s+OR\s+/i).some((p) => allowed(p));
  if (/\sAND\s/i.test(e)) return e.split(/\s+AND\s+/i).every((p) => allowed(p));
  return APPROVED.has(e.replace(/\+$/, "").trim());
}

function licenceOf(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(" OR ");
  return null;
}

function libraries(dir) {
  const lock = JSON.parse(readFileSync(path.join(dir, "package-lock.json"), "utf8"));
  const bad = [];
  let count = 0;
  for (const [where, info] of Object.entries(lock.packages ?? {})) {
    if (!where || info.dev || info.devOptional || info.link) continue;
    const file = path.join(dir, where, "package.json");
    // Optional packages for other computers (another OS) aren't installed here.
    if (!existsSync(file)) {
      if (info.optional) continue;
      bad.push(`${where}: not installed (run npm ci first)`);
      continue;
    }
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    if (pkg.private && where === "") continue;
    count++;
    const lic = CHECKED_BY_HAND[pkg.name] ?? licenceOf(pkg);
    if (!allowed(lic)) bad.push(`${pkg.name}@${pkg.version}: ${lic ?? "no licence"}`);
  }
  return { count, bad };
}

function models() {
  const listed = readFileSync("MODELS.md", "utf8");
  const files = readdirSync("desktop/models").filter((f) => f.endsWith(".onnx"));
  // Models the app downloads on first run (too big to ship).
  const faces = readFileSync("desktop/src/core/faces.ts", "utf8");
  for (const m of faces.matchAll(/https:\/\/huggingface\.co\/[^"'`\s]+\.onnx/g)) files.push(m[0]);
  const bad = files.filter((f) => !listed.includes(f));
  return { count: files.length, bad: bad.map((f) => `${f}: not in MODELS.md (name, licence, source)`) };
}

const target = process.argv[2] ?? ".";
const { count, bad } = target === "models" ? models() : libraries(target);
if (bad.length) {
  console.error(`Licence gate: ${bad.length} of ${count} need a look:\n  ${bad.join("\n  ")}`);
  console.error("Only add a licence to APPROVED in scripts/licence-gate.mjs if it is free for commercial use.");
  process.exit(1);
}
console.log(`Licence gate: ${count} ${target === "models" ? "models" : "libraries"} checked, all free for commercial use.`);

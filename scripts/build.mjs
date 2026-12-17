// Builds the installable package:
//   dist/railway-switcher/            unpacked extension folder
//   dist/railway-switcher-<version>.zip  ready-to-install archive
// The manifest.json sits at the root of both outputs.
// The zip is reproducible: fixed timestamps, sorted entries and no extra
// file attributes, so rebuilding the same sources gives the same bytes.

import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, statSync, utimesSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const OUT_DIR = join(DIST, "railway-switcher");
const FIXED_TIME = new Date("2025-01-01T00:00:00.000Z");

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const zipName = `railway-switcher-${manifest.version}.zip`;
const zipPath = join(DIST, zipName);

const FILES = ["manifest.json", "popup.html", "popup.css", "popup.js", "README.md"];
const DIRS = ["lib", "icons"];

function setFixedTimes(target) {
  const stats = statSync(target);
  if (stats.isDirectory()) {
    for (const name of readdirSync(target).sort()) {
      setFixedTimes(join(target, name));
    }
  }
  utimesSync(target, FIXED_TIME, FIXED_TIME);
}

function listFiles(dir, base = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

rmSync(DIST, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

for (const file of FILES) {
  const source = join(ROOT, file);
  if (!existsSync(source)) throw new Error(`Missing file: ${file}`);
  cpSync(source, join(OUT_DIR, file));
}
for (const dir of DIRS) {
  cpSync(join(ROOT, dir), join(OUT_DIR, dir), { recursive: true });
}

setFixedTimes(OUT_DIR);

if (existsSync(zipPath)) rmSync(zipPath);
const entries = listFiles(OUT_DIR);
execFileSync("zip", ["-X", "-q", zipPath, ...entries], { cwd: OUT_DIR });

console.log(`Unpacked extension: ${OUT_DIR}`);
console.log(`Zip package:        ${zipPath}`);
console.log(`Files in zip:       ${entries.length}`);

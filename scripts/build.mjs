// Builds the installable package:
//   dist/railway-switcher/            unpacked extension folder
//   dist/railway-switcher-<version>.zip  ready-to-install archive
// The manifest.json sits at the root of both outputs.

import { cpSync, mkdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const OUT_DIR = join(DIST, "railway-switcher");

const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const zipName = `railway-switcher-${manifest.version}.zip`;
const zipPath = join(DIST, zipName);

const FILES = ["manifest.json", "popup.html", "popup.css", "popup.js", "README.md"];
const DIRS = ["lib", "icons"];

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

if (existsSync(zipPath)) rmSync(zipPath);
execFileSync("zip", ["-r", "-q", zipPath, "."], { cwd: OUT_DIR });

console.log(`Unpacked extension: ${OUT_DIR}`);
console.log(`Zip package:        ${zipPath}`);

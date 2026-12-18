import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));

function pngInfo(file) {
  const buffer = readFileSync(file);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(buffer.subarray(0, 8).equals(signature), `${file} must be a PNG`);
  assert.equal(buffer.subarray(12, 16).toString("ascii"), "IHDR", `${file} must start with IHDR`);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25],
  };
}

function extensionSourceFiles() {
  const files = ["manifest.json", "popup.html", "popup.css", "popup.js"];
  for (const dir of ["lib", "icons"]) {
    for (const name of readdirSync(join(ROOT, dir))) {
      files.push(`${dir}/${name}`);
    }
  }
  return files;
}

test("manifest is a valid Manifest V3 extension for Railway Switcher", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Railway Switcher");
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.author, "Rafael Da Luz");
  assert.ok(manifest.description.length > 20 && manifest.description.length <= 132);
  assert.ok(!("background" in manifest), "no background service worker is needed");
  assert.ok(!("content_scripts" in manifest));
});

test("manifest requests only the needed permissions", () => {
  // scripting reads/writes localStorage, sessionStorage and IndexedDB in Railway
  // dashboard tabs; tab URLs and reloads rely on the host permissions only.
  assert.deepEqual([...manifest.permissions].sort(), ["cookies", "scripting", "storage"]);
  assert.deepEqual([...manifest.host_permissions].sort(), [
    "https://*.railway.app/*",
    "https://*.railway.com/*",
    "https://railway.app/*",
    "https://railway.com/*",
  ]);
  assert.ok(!manifest.permissions.includes("tabs"));
  assert.ok(!manifest.permissions.includes("<all_urls>"));
  assert.ok(!manifest.permissions.includes("webRequest"));
  assert.ok(!manifest.permissions.includes("activeTab"));
  assert.ok(!("optional_permissions" in manifest));
});

test("popup and icons are declared and exist", () => {
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.action.default_title, "Railway Switcher");
  assert.ok(existsSync(join(ROOT, "popup.html")));
  for (const size of [16, 48, 128]) {
    const actionIcon = manifest.action.default_icon[String(size)];
    const icon = manifest.icons[String(size)];
    assert.equal(actionIcon, `icons/icon${size}.png`);
    assert.equal(icon, `icons/icon${size}.png`);
    const info = pngInfo(join(ROOT, icon));
    assert.equal(info.width, size);
    assert.equal(info.height, size);
    assert.equal(info.bitDepth, 8);
    assert.equal(info.colorType, 6);
  }
});

test("popup.html loads local files only and has no inline script", () => {
  const html = readFileSync(join(ROOT, "popup.html"), "utf8");
  assert.match(html, /<html lang="fr">/);
  assert.match(html, /<meta charset="utf-8"/i);
  assert.match(html, /<script type="module" src="popup\.js"><\/script>/);
  assert.equal((html.match(/<script\b/g) ?? []).length, 1, "exactly one external module script");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline script");
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, "no inline event handlers");
  assert.doesNotMatch(html, /(src|href)\s*=\s*["']https?:\/\//i, "no remote asset");
  assert.doesNotMatch(html, /<link[^>]+rel=["']stylesheet["'][^>]+href=["']https?:/i);
  assert.match(html, /<link rel="stylesheet" href="popup\.css" \/>/);
  assert.match(html, /<img class="logo" src="icons\/icon48\.png"/);
});

test("every element id used by popup.js exists in popup.html", () => {
  const js = readFileSync(join(ROOT, "popup.js"), "utf8");
  const html = readFileSync(join(ROOT, "popup.html"), "utf8");
  const ids = new Set([...js.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]));
  assert.ok(ids.size > 5);
  for (const id of ids) {
    if (id.includes("${")) continue;
    assert.ok(html.includes(`id="${id}"`), `popup.html is missing id="${id}"`);
  }
});

test("extension code makes no network request and uses local storage only", () => {
  const forbidden = [
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bsendBeacon\b/,
    /\bEventSource\b/,
    /\bimportScripts\s*\(/,
    /chrome\.storage\.sync/,
    /chrome\.storage\.session/,
    /chrome\.storage\.managed/,
    /externally_connectable/,
    /https?:\/\/(?!(?:\*\.)?(?:[a-z0-9-]+\.)*railway\.(?:com|app)(?![a-z0-9.-]))/i,
  ];
  for (const file of extensionSourceFiles()) {
    if (file.endsWith(".png")) continue;
    const content = readFileSync(join(ROOT, file), "utf8");
    for (const pattern of forbidden) {
      assert.doesNotMatch(content, pattern, `${file} matched forbidden pattern ${pattern}`);
    }
  }
});

test("popup code uses chrome.cookies, chrome.tabs, chrome.scripting and chrome.storage.local without the tabs permission", () => {
  assert.ok(!manifest.permissions.includes("tabs"), "tabs permission is not needed");
  const js = readFileSync(join(ROOT, "popup.js"), "utf8");
  assert.match(js, /chrome\.storage\.local\.get/);
  assert.match(js, /chrome\.storage\.local\.set/);
  assert.match(js, /chrome\.cookies/);
  assert.match(js, /chrome\.tabs/);
  assert.match(js, /chrome\.scripting/);
  const service = readFileSync(join(ROOT, "lib/service.js"), "utf8");
  assert.match(service, /cookies\.getAll/);
  assert.match(service, /cookies\.remove/);
  assert.match(service, /cookies\.set/);
  assert.match(service, /tabs\.reload/);
  assert.match(service, /partitionKey/);
  assert.match(service, /isRailwayDashboardUrl/);
  const pageStorage = readFileSync(join(ROOT, "lib/page-storage.js"), "utf8");
  assert.match(pageStorage, /scripting\.executeScript/);
  assert.match(pageStorage, /localStorage/);
  assert.match(pageStorage, /sessionStorage/);
  assert.match(pageStorage, /indexedDB/);
});

test("the interface text is in French and warns about sensitive cookies", () => {
  const html = readFileSync(join(ROOT, "popup.html"), "utf8");
  assert.match(html, /Ajouter le compte actuel/);
  assert.match(html, /Comptes enregistrés/);
  assert.match(html, /Compte actif/);
  assert.match(html, /Cookies sensibles/);
  assert.match(html, /identifiants de session/);
  assert.match(html, /jamais envoyés sur Internet/);
  assert.match(html, /ne sont jamais envoyés sur Internet|jamais envoyés sur Internet/);
  const js = readFileSync(join(ROOT, "popup.js"), "utf8");
  assert.match(js, /Basculer/);
  assert.match(js, /Renommer/);
  assert.match(js, /Supprimer/);
  assert.match(js, /Mettre à jour/);
});

test("README is in French and explains the unpacked installation", () => {
  const readme = readFileSync(join(ROOT, "README.md"), "utf8");
  assert.match(readme, /chrome:\/\/extensions/);
  assert.match(readme, /Mode développeur|mode développeur/i);
  assert.match(readme, /Charger l'extension non empaquetée/);
  assert.match(readme, /Rafael Da Luz/);
  assert.match(readme, /chrome\.storage\.local/);
  assert.match(readme, /ne crée|aucun compte|Aucune création/i);
});

test("the popup bundle contains no unencrypted-looking secret or hard-coded cookie", () => {
  for (const file of extensionSourceFiles()) {
    if (file.endsWith(".png")) continue;
    const content = readFileSync(join(ROOT, file), "utf8");
    assert.doesNotMatch(content, /__Host-railway_session=[A-Za-z0-9._-]{20,}/);
  }
});

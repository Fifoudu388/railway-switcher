import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "manifest.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

function readZip(file) {
  const buf = readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "zip end of central directory not found");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n += 1) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, "bad central directory entry");
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `bad local header for ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    const data = buf.subarray(start, start + compSize);
    let content;
    if (method === 0) content = Buffer.from(data);
    else if (method === 8) content = inflateRawSync(data);
    else throw new Error(`unsupported zip compression method ${method} for ${name}`);
    entries.set(name, content);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function sourceFiles() {
  const files = ["manifest.json", "popup.html", "popup.css", "popup.js", "README.md"];
  for (const dir of ["lib", "icons"]) {
    for (const name of readdirSync(join(ROOT, dir)).sort()) files.push(`${dir}/${name}`);
  }
  return files.sort();
}

test("manifest, package and dist zip versions agree", () => {
  assert.equal(pkg.version, manifest.version);
  const zip = join(ROOT, "dist", `railway-switcher-${manifest.version}.zip`);
  assert.ok(existsSync(zip), `missing ${zip}`);
  const other = readdirSync(join(ROOT, "dist")).filter((name) => name.endsWith(".zip"));
  assert.deepEqual(other, [`railway-switcher-${manifest.version}.zip`]);
});

test("published zip contains exactly the extension sources, byte for byte", () => {
  const zipPath = join(ROOT, "dist", `railway-switcher-${manifest.version}.zip`);
  const entries = readZip(zipPath);
  const expected = sourceFiles();
  assert.deepEqual([...entries.keys()].sort(), expected);
  for (const file of expected) {
    assert.ok(
      entries.get(file).equals(readFileSync(join(ROOT, file))),
      `${file} in the zip differs from the source`,
    );
  }
});

test("unpacked dist folder matches the sources too", () => {
  const outDir = join(ROOT, "dist", "railway-switcher");
  assert.ok(existsSync(outDir));
  for (const file of sourceFiles()) {
    assert.ok(
      readFileSync(join(outDir, file)).equals(readFileSync(join(ROOT, file))),
      `dist/railway-switcher/${file} differs from the source`,
    );
  }
});

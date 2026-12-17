import test from "node:test";
import assert from "node:assert/strict";

import {
  decodeIdbValue,
  encodeIdbValue,
  isSafeOrigin,
  sanitizeIndexedDB,
  sanitizeStorageSnapshot,
  sanitizeWebStorage,
} from "../lib/storage-snapshot.js";

test("isSafeOrigin accepts only Railway dashboard origins", () => {
  assert.equal(isSafeOrigin("https://railway.com"), true);
  assert.equal(isSafeOrigin("https://railway.app"), true);
  assert.equal(isSafeOrigin("https://backboard.railway.com"), true);
  assert.equal(isSafeOrigin("https://tk-cdn-production.up.railway.app"), false);
  assert.equal(isSafeOrigin("https://railway.com/path"), false);
  assert.equal(isSafeOrigin("http://railway.com"), false);
  assert.equal(isSafeOrigin("https://railway.com.evil.test"), false);
  assert.equal(isSafeOrigin(""), false);
});

test("sanitizeWebStorage keeps auth keys first and enforces limits", () => {
  const raw = {
    "ui.theme": "dark",
    "rw.authenticated": "1",
    "@railway/agentDashboard/layout/v1": '"classic"',
    huge: "x".repeat(70 * 1024),
    number: 12,
  };
  const clean = sanitizeWebStorage(raw);
  assert.deepEqual(Object.keys(clean).slice(0, 2), ["rw.authenticated", "@railway/agentDashboard/layout/v1"]);
  assert.equal(clean["ui.theme"], "dark");
  assert.equal("huge" in clean, false);
  assert.equal("number" in clean, false);

  const many = {};
  for (let i = 0; i < 400; i += 1) many[`key${i}`] = "v".repeat(50);
  many["rw.authenticated"] = "1";
  const capped = sanitizeWebStorage(many);
  assert.equal(capped["rw.authenticated"], "1");
  assert.ok(Object.keys(capped).length <= 200);
});

test("sanitizeIndexedDB validates structure and caps records", () => {
  const clean = sanitizeIndexedDB([
    {
      name: "railway-db",
      version: 3,
      stores: [
        {
          name: "kv",
          keyPath: null,
          autoIncrement: false,
          indexes: [{ name: "by_user", keyPath: "userId", unique: true, multiEntry: false }],
          records: [
            { key: "session", value: { __rw: "object", v: [["token", "abc"]] } },
            { key: "bad", value: { __rw: "object", v: "not-an-array" } },
            { bad: "record" },
          ],
        },
        { name: "", records: [] },
      ],
    },
    { name: "", stores: [] },
    null,
  ]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].version, 3);
  assert.equal(clean[0].stores.length, 1);
  assert.equal(clean[0].stores[0].records.length, 2);
  assert.equal(clean[0].stores[0].indexes[0].keyPath, "userId");
  assert.equal(clean[0].stores[0].keyPath, null);
});

test("sanitizeStorageSnapshot only keeps Railway dashboard origins", () => {
  const snapshot = {
    origins: {
      "https://railway.com": {
        local: { "rw.authenticated": "1" },
        session: { "railway:scroll": "0" },
        indexedDB: [{ name: "railway-db", version: 1, stores: [] }],
      },
      "https://tk-cdn-production.up.railway.app": { local: { token: "x" } },
      "https://evil.example": { local: { token: "x" } },
    },
  };
  const clean = sanitizeStorageSnapshot(snapshot);
  assert.deepEqual(Object.keys(clean.origins), ["https://railway.com"]);
  assert.deepEqual(clean.origins["https://railway.com"].local, { "rw.authenticated": "1" });
  assert.equal(sanitizeStorageSnapshot({ origins: {} }), null);
  assert.equal(sanitizeStorageSnapshot(null), null);
  assert.equal(sanitizeStorageSnapshot({ origins: [] }), null);
});

test("IndexedDB value codec round-trips common structured-clone values", () => {
  const values = [
    null,
    true,
    42,
    "text",
    { a: 1, b: ["x", null, undefined], nested: { flag: false } },
    new Date("2026-12-17T12:00:00.000Z"),
    /railway/gi,
    new Map([["k", { v: 1 }]]),
    new Set([1, "two", { three: 3 }]),
    new Uint8Array([1, 2, 255]),
    new Float64Array([1.5, -2.25]),
    new DataView(new Uint8Array([9, 8, 7]).buffer),
    new Uint8Array([0, 1, 2]).buffer,
    NaN,
    Infinity,
    -Infinity,
    -0,
    12345678901234567890n,
    { __rw: "user-data", value: 1 },
  ];
  for (const value of values) {
    const encoded = encodeIdbValue(value);
    const json = JSON.parse(JSON.stringify(encoded));
    const decoded = decodeIdbValue(json);
    if (typeof value === "number" && Number.isNaN(value)) {
      assert.ok(Number.isNaN(decoded));
    } else if (typeof value === "number" && !Number.isFinite(value)) {
      assert.equal(decoded, value);
    } else if (value instanceof Uint8Array) {
      assert.deepEqual([...decoded], [...value]);
    } else if (value instanceof Float64Array) {
      assert.deepEqual([...decoded], [...value]);
    } else if (value instanceof DataView) {
      assert.deepEqual([...new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength)], [9, 8, 7]);
    } else if (value instanceof ArrayBuffer) {
      assert.deepEqual([...new Uint8Array(decoded)], [0, 1, 2]);
    } else if (value instanceof Date) {
      assert.equal(decoded.toISOString(), value.toISOString());
    } else if (value instanceof RegExp) {
      assert.equal(decoded.source, value.source);
      assert.equal(decoded.flags, value.flags);
    } else if (value instanceof Map) {
      assert.equal(decoded.get("k").v, 1);
    } else if (value instanceof Set) {
      assert.equal(decoded.size, 3);
    } else {
      assert.deepEqual(decoded, value === 0 && Object.is(value, -0) ? 0 : value);
    }
  }
});

test("IndexedDB value codec rejects unsupported or cyclic values", () => {
  assert.throws(() => encodeIdbValue(() => {}));
  assert.throws(() => encodeIdbValue(Symbol("x")));
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => encodeIdbValue(cyclic), /cyclic/);
  assert.throws(() => decodeIdbValue({ __rw: "unknown" }));
  assert.throws(() => decodeIdbValue({ __rw: "object", v: "nope" }));
});

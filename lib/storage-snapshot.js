// Pure helpers for per-profile browser storage snapshots (localStorage,
// sessionStorage and IndexedDB) of Railway dashboard origins. Everything is
// stored locally; no network access. IndexedDB values use a small tagged JSON
// codec so they survive chrome.storage.local.

import { isRailwayDashboardHost } from "./cookies.js";

export const LIMITS = Object.freeze({
  maxOrigins: 4,
  maxStorageKeys: 200,
  maxKeyLength: 256,
  maxValueLength: 64 * 1024,
  storageBudgetBytes: 32 * 1024,
  maxIdbDatabases: 6,
  maxIdbStores: 20,
  maxIdbRecords: 300,
  maxIdbValueBytes: 48 * 1024,
  idbBudgetBytes: 128 * 1024,
});

const VIEW_NAMES = new Set([
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "DataView",
]);

export function isSafeOrigin(origin) {
  if (typeof origin !== "string" || origin.length === 0 || origin.length > 200) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return url.protocol === "https:" && url.origin === origin && isRailwayDashboardHost(url.hostname);
}

function keyPriority(key) {
  if (key === "rw.authenticated") return 3;
  if (/^(rw\.|@railway)/i.test(key) || /(railway|auth|token|session)/i.test(key)) return 2;
  return 1;
}

export function sanitizeWebStorage(raw, limits = LIMITS) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== "string" || key.length === 0 || key.length > limits.maxKeyLength) continue;
    if (typeof value !== "string" || value.length > limits.maxValueLength) continue;
    entries.push([key, value]);
  }
  entries.sort(
    (a, b) =>
      keyPriority(b[0]) - keyPriority(a[0]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
  );
  let total = 0;
  for (const [key, value] of entries) {
    if (Object.keys(out).length >= limits.maxStorageKeys) break;
    const size = key.length + value.length;
    if (total + size > limits.storageBudgetBytes) continue;
    out[key] = value;
    total += size;
  }
  return out;
}

function sanitizeKeyPath(value) {
  if (typeof value === "string") {
    return value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;
  }
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 8 &&
    value.every((part) => typeof part === "string" && part.length <= 256)
  ) {
    return value.slice();
  }
  return null;
}

export function sanitizeIndexedDB(raw, limits = LIMITS) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  let totalRecords = 0;
  let totalBytes = 0;
  for (const dbRaw of raw.slice(0, limits.maxIdbDatabases)) {
    if (!dbRaw || typeof dbRaw !== "object") continue;
    if (typeof dbRaw.name !== "string" || dbRaw.name.length === 0 || dbRaw.name.length > 128) {
      continue;
    }
    const version = Number.isInteger(dbRaw.version) && dbRaw.version > 0 ? dbRaw.version : 1;
    const stores = [];
    const rawStores = Array.isArray(dbRaw.stores) ? dbRaw.stores.slice(0, limits.maxIdbStores) : [];
    for (const storeRaw of rawStores) {
      if (!storeRaw || typeof storeRaw !== "object") continue;
      if (
        typeof storeRaw.name !== "string" ||
        storeRaw.name.length === 0 ||
        storeRaw.name.length > 128
      ) {
        continue;
      }
      const store = {
        name: storeRaw.name,
        keyPath: sanitizeKeyPath(storeRaw.keyPath),
        autoIncrement: storeRaw.autoIncrement === true,
        indexes: [],
        records: [],
      };
      const rawIndexes = Array.isArray(storeRaw.indexes) ? storeRaw.indexes.slice(0, 16) : [];
      for (const idxRaw of rawIndexes) {
        if (!idxRaw || typeof idxRaw !== "object") continue;
        if (typeof idxRaw.name !== "string" || idxRaw.name.length === 0 || idxRaw.name.length > 128) {
          continue;
        }
        store.indexes.push({
          name: idxRaw.name,
          keyPath: sanitizeKeyPath(idxRaw.keyPath),
          unique: idxRaw.unique === true,
          multiEntry: idxRaw.multiEntry === true,
        });
      }
      const rawRecords = Array.isArray(storeRaw.records) ? storeRaw.records : [];
      for (const recRaw of rawRecords) {
        if (totalRecords >= limits.maxIdbRecords) break;
        if (!recRaw || typeof recRaw !== "object" || !("key" in recRaw) || !("value" in recRaw)) {
          continue;
        }
        let size;
        try {
          size = JSON.stringify(recRaw).length;
        } catch {
          continue;
        }
        if (size > limits.maxIdbValueBytes) continue;
        if (totalBytes + size > limits.idbBudgetBytes) break;
        store.records.push({ key: recRaw.key, value: recRaw.value });
        totalRecords += 1;
        totalBytes += size;
      }
      stores.push(store);
    }
    out.push({ name: dbRaw.name, version, stores });
  }
  return out;
}

// Returns null when there is no usable storage snapshot (legacy profiles,
// corrupted data, or origins outside the Railway dashboard).
export function sanitizeStorageSnapshot(raw, limits = LIMITS) {
  if (
    !raw ||
    typeof raw !== "object" ||
    !raw.origins ||
    typeof raw.origins !== "object" ||
    Array.isArray(raw.origins)
  ) {
    return null;
  }
  const entries = Object.entries(raw.origins).sort((a, b) => {
    const pa = a[0] === "https://railway.com" ? 0 : 1;
    const pb = b[0] === "https://railway.com" ? 0 : 1;
    return pa - pb || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  });
  const origins = {};
  let count = 0;
  for (const [origin, data] of entries) {
    if (count >= limits.maxOrigins) break;
    if (!isSafeOrigin(origin) || !data || typeof data !== "object") continue;
    origins[origin] = {
      local: sanitizeWebStorage(data.local, limits),
      session: sanitizeWebStorage(data.session, limits),
      indexedDB: sanitizeIndexedDB(data.indexedDB, limits),
    };
    count += 1;
  }
  return count > 0 ? { origins } : null;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Tagged encoding of a structured-clone value into JSON-safe data.
export function encodeIdbValue(value, seen = new Set(), depth = 0) {
  if (value === null) return null;
  const type = typeof value;
  if (type === "string" || type === "boolean") return value;
  if (type === "number") {
    return Number.isFinite(value) ? value : { __rw: "number", v: String(value) };
  }
  if (type === "undefined") return { __rw: "undefined" };
  if (type === "bigint") return { __rw: "bigint", v: value.toString() };
  if (type !== "object") throw new Error("unsupported value");
  if (depth > 24) throw new Error("value too deep");
  if (seen.has(value)) throw new Error("cyclic value");
  seen.add(value);
  try {
    if (value instanceof Date) return { __rw: "date", v: value.toISOString() };
    if (value instanceof RegExp) return { __rw: "regexp", v: [value.source, value.flags] };
    if (value instanceof ArrayBuffer) {
      return { __rw: "arraybuffer", v: bytesToBase64(new Uint8Array(value)) };
    }
    if (ArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const name = value.constructor?.name;
      if (!VIEW_NAMES.has(name)) throw new Error("unsupported view");
      return { __rw: "view", v: [name, bytesToBase64(bytes)] };
    }
    if (value instanceof Map) {
      return {
        __rw: "map",
        v: Array.from(value, ([k, v]) => [encodeIdbValue(k, seen, depth + 1), encodeIdbValue(v, seen, depth + 1)]),
      };
    }
    if (value instanceof Set) {
      return { __rw: "set", v: Array.from(value, (v) => encodeIdbValue(v, seen, depth + 1)) };
    }
    if (Array.isArray(value)) {
      return { __rw: "array", v: value.map((v) => encodeIdbValue(v, seen, depth + 1)) };
    }
    if (Object.prototype.toString.call(value) === "[object Object]") {
      return {
        __rw: "object",
        v: Object.keys(value).map((key) => [key, encodeIdbValue(value[key], seen, depth + 1)]),
      };
    }
    throw new Error("unsupported value");
  } finally {
    seen.delete(value);
  }
}

export function decodeIdbValue(node, depth = 0) {
  if (node === null) return null;
  const type = typeof node;
  if (type === "string" || type === "boolean" || type === "number") return node;
  if (type !== "object") throw new Error("invalid encoded value");
  if (depth > 48) throw new Error("encoded value too deep");
  const tag = node.__rw;
  if (tag === "undefined") return undefined;
  if (tag === "number") return Number(node.v);
  if (tag === "bigint") return BigInt(node.v);
  if (tag === "date") return new Date(node.v);
  if (tag === "regexp") return new RegExp(node.v[0], node.v[1]);
  if (tag === "arraybuffer") return base64ToBytes(node.v).buffer;
  if (tag === "view") {
    const [name, data] = node.v;
    if (!VIEW_NAMES.has(name)) throw new Error("invalid typed array");
    const bytes = base64ToBytes(data);
    if (name === "DataView") return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const Ctor = globalThis[name];
    if (typeof Ctor !== "function") throw new Error("invalid typed array");
    return new Ctor(bytes.buffer, bytes.byteOffset, bytes.byteLength / Ctor.BYTES_PER_ELEMENT);
  }
  if (tag === "array") {
    if (!Array.isArray(node.v)) throw new Error("invalid array");
    return node.v.map((item) => decodeIdbValue(item, depth + 1));
  }
  if (tag === "map") {
    if (!Array.isArray(node.v)) throw new Error("invalid map");
    return new Map(
      node.v.map(([k, v]) => [decodeIdbValue(k, depth + 1), decodeIdbValue(v, depth + 1)]),
    );
  }
  if (tag === "set") {
    if (!Array.isArray(node.v)) throw new Error("invalid set");
    return new Set(node.v.map((item) => decodeIdbValue(item, depth + 1)));
  }
  if (tag === "object") {
    if (!Array.isArray(node.v)) throw new Error("invalid object");
    const out = {};
    for (const entry of node.v) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") throw new Error("invalid entry");
      Object.defineProperty(out, entry[0], {
        value: decodeIdbValue(entry[1], depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  throw new Error("unknown encoded value");
}

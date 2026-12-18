// Chrome adapter that reads and writes localStorage, sessionStorage and
// IndexedDB in Railway dashboard tabs through chrome.scripting. The functions
// passed to executeScript are self-contained because Chrome serialises them.

import { RAILWAY_TAB_PATTERNS, isRailwayDashboardUrl } from "./cookies.js";
import { LIMITS, isSafeOrigin } from "./storage-snapshot.js";

async function readPageStorage(limits) {
  function bytesToBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function encode(value, depth, seen) {
    if (value === null) return null;
    const type = typeof value;
    if (type === "string" || type === "boolean") return value;
    if (type === "number") return Number.isFinite(value) ? value : { __rw: "number", v: String(value) };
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
        return { __rw: "view", v: [value.constructor.name, bytesToBase64(bytes)] };
      }
      if (value instanceof Map) {
        return {
          __rw: "map",
          v: Array.from(value, ([k, v]) => [encode(k, depth + 1, seen), encode(v, depth + 1, seen)]),
        };
      }
      if (value instanceof Set) {
        return { __rw: "set", v: Array.from(value, (v) => encode(v, depth + 1, seen)) };
      }
      if (Array.isArray(value)) {
        return { __rw: "array", v: value.map((v) => encode(v, depth + 1, seen)) };
      }
      if (Object.prototype.toString.call(value) === "[object Object]") {
        return {
          __rw: "object",
          v: Object.keys(value).map((key) => [key, encode(value[key], depth + 1, seen)]),
        };
      }
      throw new Error("unsupported value");
    } finally {
      seen.delete(value);
    }
  }

  function priority(key) {
    if (key === "rw.authenticated") return 3;
    if (/^(rw\.|@railway)/i.test(key) || /(railway|auth|token|session)/i.test(key)) return 2;
    return 1;
  }

  function readWeb(storage) {
    const out = {};
    const keys = [];
    try {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (typeof key === "string") keys.push(key);
      }
    } catch {
      return out;
    }
    keys.sort((a, b) => priority(b) - priority(a) || (a < b ? -1 : a > b ? 1 : 0));
    let total = 0;
    for (const key of keys) {
      if (Object.keys(out).length >= limits.maxStorageKeys) break;
      if (key.length === 0 || key.length > limits.maxKeyLength) continue;
      let value = null;
      try {
        value = storage.getItem(key);
      } catch {
        continue;
      }
      if (typeof value !== "string" || value.length > limits.maxValueLength) continue;
      const size = key.length + value.length;
      if (total + size > limits.storageBudgetBytes) continue;
      out[key] = value;
      total += size;
    }
    return out;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("request failed"));
    });
  }

  function cleanKeyPath(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value;
    return null;
  }

  const data = {
    local: readWeb(localStorage),
    session: readWeb(sessionStorage),
    indexedDB: [],
  };

  try {
    if (!indexedDB || typeof indexedDB.databases !== "function") return data;
  } catch {
    return data;
  }
  let infos = [];
  try {
    infos = await indexedDB.databases();
  } catch {
    infos = [];
  }
  infos = (Array.isArray(infos) ? infos : [])
    .filter((info) => info && typeof info.name === "string" && info.name.length <= 128)
    .slice(0, limits.maxIdbDatabases);

  let totalRecords = 0;
  let totalBytes = 0;
  for (const info of infos) {
    let db = null;
    try {
      db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(info.name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("open failed"));
        request.onblocked = () => reject(new Error("open blocked"));
      });
      const storeNames = Array.from(db.objectStoreNames).slice(0, limits.maxIdbStores);
      const stores = [];
      for (const storeName of storeNames) {
        let records = [];
        let indexes = [];
        let keyPath = null;
        let autoIncrement = false;
        try {
          const tx = db.transaction(storeName, "readonly");
          const store = tx.objectStore(storeName);
          keyPath = cleanKeyPath(store.keyPath);
          autoIncrement = store.autoIncrement === true;
          indexes = Array.from(store.indexNames).map((name) => {
            const index = store.index(name);
            return {
              name: index.name,
              keyPath: cleanKeyPath(index.keyPath),
              unique: index.unique === true,
              multiEntry: index.multiEntry === true,
            };
          });
          const keys = await requestResult(store.getAllKeys());
          const values = await requestResult(store.getAll());
          for (let i = 0; i < keys.length && i < values.length; i += 1) {
            if (totalRecords >= limits.maxIdbRecords) break;
            try {
              const record = {
                key: encode(keys[i], 0, new Set()),
                value: encode(values[i], 0, new Set()),
              };
              const size = JSON.stringify(record).length;
              if (size > limits.maxIdbValueBytes) continue;
              if (totalBytes + size > limits.idbBudgetBytes) break;
              records.push(record);
              totalRecords += 1;
              totalBytes += size;
            } catch {
              // Skip values that cannot be serialised safely.
            }
          }
        } catch {
          // Skip object stores that cannot be read.
        }
        stores.push({ name: storeName, keyPath, autoIncrement, indexes, records });
      }
      data.indexedDB.push({ name: info.name, version: db.version, stores });
    } catch {
      // Skip databases that cannot be opened.
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
  return data;
}

async function writePageStorage(snapshot) {
  function base64ToBytes(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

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

  function decode(node, depth) {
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
    if (tag === "array") return node.v.map((item) => decode(item, depth + 1));
    if (tag === "map") {
      return new Map(node.v.map(([k, v]) => [decode(k, depth + 1), decode(v, depth + 1)]));
    }
    if (tag === "set") return new Set(node.v.map((item) => decode(item, depth + 1)));
    if (tag === "object") {
      const out = {};
      for (const [key, value] of node.v) {
        if (typeof key !== "string") throw new Error("invalid object key");
        Object.defineProperty(out, key, {
          value: decode(value, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    throw new Error("unknown encoded value");
  }

  function listDatabases() {
    return new Promise((resolve) => {
      try {
        if (!indexedDB || typeof indexedDB.databases !== "function") {
          resolve([]);
          return;
        }
        const request = indexedDB.databases();
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
        request.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  function openDatabase(name, version, onUpgrade) {
    return new Promise((resolve, reject) => {
      const request = version ? indexedDB.open(name, version) : indexedDB.open(name);
      if (onUpgrade) {
        request.onupgradeneeded = () => {
          try {
            onUpgrade(request.result);
          } catch (error) {
            reject(error);
          }
        };
      }
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("open failed"));
      request.onblocked = () => reject(new Error("open blocked"));
    });
  }

  const warnings = [];
  if (!snapshot || typeof snapshot !== "object") {
    return { ok: false, warnings: ["instantané de stockage invalide"] };
  }

  function verifyWebStorage(storage, expected, label) {
    try {
      const keys = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (typeof key === "string") keys.push(key);
      }
      const expectedKeys = Object.keys(expected);
      if (keys.length !== expectedKeys.length) {
        warnings.push(`${label} : ${keys.length} clé(s) après écriture au lieu de ${expectedKeys.length}`);
        return;
      }
      for (const key of expectedKeys) {
        if (storage.getItem(key) !== expected[key]) {
          warnings.push(`${label} : la clé ${key} n'a pas la valeur attendue après écriture`);
          return;
        }
      }
    } catch (error) {
      warnings.push(`${label} : vérification impossible (${error?.message ?? error})`);
    }
  }

  if (snapshot.local && typeof snapshot.local === "object") {
    try {
      localStorage.clear();
      for (const [key, value] of Object.entries(snapshot.local)) {
        if (typeof value === "string") localStorage.setItem(key, value);
      }
      verifyWebStorage(localStorage, snapshot.local, "localStorage");
    } catch (error) {
      warnings.push(`localStorage : ${error?.message ?? error}`);
    }
  }
  if (snapshot.session && typeof snapshot.session === "object") {
    try {
      sessionStorage.clear();
      for (const [key, value] of Object.entries(snapshot.session)) {
        if (typeof value === "string") sessionStorage.setItem(key, value);
      }
      verifyWebStorage(sessionStorage, snapshot.session, "sessionStorage");
    } catch (error) {
      warnings.push(`sessionStorage : ${error?.message ?? error}`);
    }
  }

  function deleteDatabase(name) {
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      let request;
      try {
        request = indexedDB.deleteDatabase(name);
      } catch (error) {
        finish({ ok: false, error });
        return;
      }
      request.onsuccess = () => finish({ ok: true });
      request.onerror = () => finish({ ok: false, error: request.error || new Error("delete failed") });
      request.onblocked = () => finish({ ok: false, error: new Error("delete blocked") });
      timer = setTimeout(() => finish({ ok: false, error: new Error("delete timeout") }), 1000);
    });
  }

  const databases = Array.isArray(snapshot.indexedDB) ? snapshot.indexedDB : [];
  const snapshotNames = new Set(
    databases
      .filter((dbSnap) => dbSnap && typeof dbSnap.name === "string" && dbSnap.name.length > 0)
      .map((dbSnap) => dbSnap.name),
  );
  try {
    const existing = await listDatabases();
    for (const info of existing) {
      if (!info || typeof info.name !== "string" || snapshotNames.has(info.name)) continue;
      const deleted = await deleteDatabase(info.name);
      if (!deleted.ok) {
        warnings.push(`IndexedDB ${info.name} : suppression impossible (${deleted.error?.message ?? deleted.error})`);
      }
    }
  } catch (error) {
    warnings.push(`IndexedDB : liste des bases impossible (${error?.message ?? error})`);
  }

  for (const dbSnap of databases) {
    if (!dbSnap || typeof dbSnap.name !== "string" || dbSnap.name.length === 0) continue;
    let db = null;
    try {
      const existing = await listDatabases();
      const current = existing.find((info) => info.name === dbSnap.name);
      const wanted = Number.isInteger(dbSnap.version) && dbSnap.version > 0 ? dbSnap.version : 1;
      const version = Math.max(wanted, Number.isInteger(current?.version) ? current.version : 0, 1);
      const storesSnap = Array.isArray(dbSnap.stores) ? dbSnap.stores : [];
      db = await openDatabase(dbSnap.name, version, (upgradeDb) => {
        for (const storeSnap of storesSnap) {
          if (!storeSnap || typeof storeSnap.name !== "string" || storeSnap.name.length === 0) continue;
          let store;
          if (!upgradeDb.objectStoreNames.contains(storeSnap.name)) {
            const options = {};
            if (storeSnap.keyPath !== null && storeSnap.keyPath !== undefined) {
              options.keyPath = storeSnap.keyPath;
            }
            if (storeSnap.autoIncrement === true) options.autoIncrement = true;
            store = upgradeDb.createObjectStore(storeSnap.name, options);
          } else {
            store = upgradeDb.transaction.objectStore(storeSnap.name);
          }
          for (const indexSnap of Array.isArray(storeSnap.indexes) ? storeSnap.indexes : []) {
            if (!indexSnap || typeof indexSnap.name !== "string" || !indexSnap.name) continue;
            if (store.indexNames.contains(indexSnap.name)) continue;
            try {
              store.createIndex(indexSnap.name, indexSnap.keyPath, {
                unique: indexSnap.unique === true,
                multiEntry: indexSnap.multiEntry === true,
              });
            } catch {
              // Ignore indexes that cannot be recreated.
            }
          }
        }
      });

      // Clear object stores that are not part of the target snapshot so no
      // data from the previous account stays behind in the same database.
      for (const storeName of Array.from(db.objectStoreNames)) {
        if (storesSnap.some((storeSnap) => storeSnap && storeSnap.name === storeName)) continue;
        try {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).clear();
          await new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error("transaction error"));
            tx.onabort = () => reject(tx.error || new Error("transaction aborted"));
          });
        } catch (error) {
          warnings.push(`IndexedDB ${dbSnap.name}/${storeName} : ${error?.message ?? error}`);
        }
      }

      for (const storeSnap of storesSnap) {
        if (!storeSnap || typeof storeSnap.name !== "string" || !storeSnap.name) continue;
        if (!db.objectStoreNames.contains(storeSnap.name)) {
          warnings.push(`IndexedDB ${dbSnap.name}/${storeSnap.name} : magasin introuvable`);
          continue;
        }
        const tx = db.transaction(storeSnap.name, "readwrite");
        const store = tx.objectStore(storeSnap.name);
        try {
          store.clear();
          for (const record of Array.isArray(storeSnap.records) ? storeSnap.records : []) {
            try {
              const value = decode(record.value, 0);
              if (store.keyPath !== null && store.keyPath !== undefined) {
                store.put(value);
              } else {
                store.put(value, decode(record.key, 0));
              }
            } catch (error) {
              warnings.push(`IndexedDB ${dbSnap.name}/${storeSnap.name} : ${error?.message ?? error}`);
            }
          }
        } catch (error) {
          warnings.push(`IndexedDB ${dbSnap.name}/${storeSnap.name} : ${error?.message ?? error}`);
        }
        try {
          await new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error("transaction error"));
            tx.onabort = () => reject(tx.error || new Error("transaction aborted"));
          });
        } catch (error) {
          warnings.push(`IndexedDB ${dbSnap.name}/${storeSnap.name} : ${error?.message ?? error}`);
        }
      }
    } catch (error) {
      warnings.push(`IndexedDB ${dbSnap.name} : ${error?.message ?? error}`);
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  return { ok: warnings.length === 0, warnings };
}

// Self-contained check injected after a reload. It only reads the URL, title
// and visible login markers; it never reads cookie values or page data.
function checkDashboardSession() {
  const path = String(location.pathname || "").toLowerCase();
  const title = String(document.title || "").toLowerCase();
  const loginPath = /(?:^|\/)(?:login|signin|sign-in|auth)(?:\/|$)/.test(path);
  const passwordField = Boolean(document.querySelector('input[type="password"]'));
  const loginTitle = /(?:^|\b)(?:login|log in|sign in|se connecter)(?:\b|$)/.test(title);
  const loginLabels = new Set(["sign in", "log in", "se connecter", "create an account", "créer un compte"]);
  const labels = Array.from(document.querySelectorAll("h1, h2, h3, button, a"))
    .map((el) => String(el.textContent || "").replace(/\s+/g, " ").trim().toLowerCase())
    .filter(Boolean);
  const loginLabel = labels.some((label) => loginLabels.has(label));
  const loggedOut = loginPath || passwordField || loginTitle || loginLabel;
  return {
    url: String(location.href || ""),
    path,
    loggedOut,
    reason: loginPath
      ? "login-url"
      : passwordField
        ? "password-field"
        : loginTitle
          ? "login-title"
          : loginLabel
            ? "login-label"
            : "ok",
  };
}

export function createChromePageStorage({ tabs, scripting } = {}) {
  if (!tabs || typeof tabs.query !== "function") throw new Error("tabs API is required");
  if (!scripting || typeof scripting.executeScript !== "function") {
    throw new Error("scripting API is required");
  }

  async function dashboardTabs() {
    let found = [];
    try {
      found = await tabs.query({ url: RAILWAY_TAB_PATTERNS });
    } catch {
      return [];
    }
    return (Array.isArray(found) ? found : []).filter(
      (tab) => tab && typeof tab.id === "number" && isRailwayDashboardUrl(tab.url),
    );
  }

  async function capture() {
    const list = await dashboardTabs();
    if (list.length === 0) {
      return {
        snapshot: null,
        warnings: ["Aucun onglet railway.com ouvert : stockage du site non capturé."],
      };
    }
    const origins = {};
    const warnings = [];
    const seen = new Set();
    for (const tab of list) {
      let origin;
      try {
        origin = new URL(tab.url).origin;
      } catch {
        continue;
      }
      if (seen.has(origin) || !isSafeOrigin(origin)) continue;
      seen.add(origin);
      try {
        const results = await scripting.executeScript({
          target: { tabId: tab.id },
          func: readPageStorage,
          args: [LIMITS],
        });
        const data = results?.[0]?.result;
        if (data && typeof data === "object") origins[origin] = data;
      } catch (error) {
        warnings.push(`Lecture du stockage impossible sur ${origin} : ${error?.message ?? error}`);
      }
    }
    return {
      snapshot: Object.keys(origins).length > 0 ? { origins } : null,
      warnings,
    };
  }

  async function restore(snapshot, options = {}) {
    const clearOthers = options?.clearOthers === true;
    const origins = snapshot?.origins;
    if (!origins || typeof origins !== "object") {
      if (!clearOthers) return { restoredTabs: 0, warnings: [] };
    }
    const wanted = new Set(Object.keys(origins ?? {}).filter(isSafeOrigin));
    if (wanted.size === 0 && !clearOthers) return { restoredTabs: 0, warnings: [] };
    const list = await dashboardTabs();
    let restoredTabs = 0;
    const warnings = [];
    const touched = new Set();
    for (const tab of list) {
      let origin;
      try {
        origin = new URL(tab.url).origin;
      } catch {
        continue;
      }
      const data = wanted.has(origin)
        ? origins[origin]
        : clearOthers
          ? { local: {}, session: {}, indexedDB: [] }
          : null;
      if (!data) continue;
      try {
        const results = await scripting.executeScript({
          target: { tabId: tab.id },
          func: writePageStorage,
          args: [data],
        });
        const result = results?.[0]?.result;
        if (result && result.ok === false) {
          for (const warning of result.warnings ?? []) warnings.push(warning);
          touched.add(origin);
        } else {
          restoredTabs += 1;
          touched.add(origin);
        }
      } catch (error) {
        warnings.push(`Écriture du stockage impossible sur ${origin} : ${error?.message ?? error}`);
        touched.add(origin);
      }
    }
    for (const origin of wanted) {
      if (!touched.has(origin)) {
        warnings.push(`Aucun onglet ${origin} ouvert : stockage local non restauré.`);
      }
    }
    return { restoredTabs, warnings };
  }

  async function checkSession(tabIds) {
    const ids = Array.isArray(tabIds) ? tabIds.filter((id) => typeof id === "number") : [];
    const results = [];
    for (const tabId of ids) {
      try {
        const injection = await scripting.executeScript({
          target: { tabId },
          func: checkDashboardSession,
        });
        const result = injection?.[0]?.result;
        if (result && typeof result === "object") {
          results.push({ tabId, ...result });
        }
      } catch {
        // The tab may have been closed or navigated; ignore it.
      }
    }
    return results;
  }

  return { capture, restore, checkSession };
}

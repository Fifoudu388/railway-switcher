// In-memory fakes for chrome.cookies, chrome.tabs and chrome.storage.local.
// They mimic the behaviour the extension relies on so the switch flow can be
// tested end to end without a browser.

import { cookieKey, normalizeCookie, normalizeDomain } from "../../lib/cookies.js";

export const NOW = 1_800_000_000_000;
export const NOW_SEC = Math.floor(NOW / 1000);

export function makeCookies(account, { expired = false } = {}) {
  const sessionExpiry = expired ? NOW_SEC - 60 : NOW_SEC + 3600;
  return [
    {
      name: "__Host-railway_session",
      value: `session-${account}`,
      domain: "railway.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      expirationDate: sessionExpiry,
      storeId: "0",
    },
    {
      name: "railway_prefs",
      value: `theme-${account}`,
      domain: ".railway.com",
      hostOnly: false,
      path: "/",
      secure: true,
      httpOnly: false,
      sameSite: "lax",
      expirationDate: NOW_SEC + 86400 * 30,
      storeId: "0",
    },
    {
      name: "__Host-railway_session",
      value: `legacy-${account}`,
      domain: "railway.app",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "strict",
      storeId: "0",
    },
    {
      name: "app_cookie",
      value: "not-ours",
      domain: ".up.railway.app",
      hostOnly: false,
      path: "/",
      secure: true,
      httpOnly: false,
      sameSite: "lax",
    },
  ];
}

// Cookies shaped like a logged-out Railway tab: 12 non-session cookies (JS
// marker, preferences, analytics) but no real session cookie.
export function makeDisconnectedCookies() {
  const base = {
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
    expirationDate: NOW_SEC + 86400 * 30,
    storeId: "0",
  };
  const cookies = [
    { ...base, name: "rw.authenticated", value: "1", domain: ".railway.com" },
    { ...base, name: "railway_locale", value: "fr", domain: ".railway.com" },
    { ...base, name: "railway_prefs", value: "theme-dark", domain: ".railway.com" },
    { ...base, name: "railway_theme", value: "dark", domain: ".railway.com" },
    {
      ...base,
      name: "__cf_bm",
      value: "cloudflare-bot-check",
      domain: ".railway.com",
      httpOnly: true,
      sameSite: "no_restriction",
    },
  ];
  for (let i = 1; i <= 7; i += 1) {
    cookies.push({
      ...base,
      name: `railway_flag_${i}`,
      value: `flag-${i}`,
      domain: ".railway.com",
    });
  }
  return cookies;
}

export function createFakeCookies(initial = []) {
  const jar = new Map();
  const calls = { set: [], remove: [], getAll: [] };
  const failures = {
    set: new Set(),
    setNull: new Set(),
    remove: new Set(),
    drop: new Set(),
    alter: new Map(),
  };

  function put(raw) {
    const cookie = normalizeCookie({
      ...raw,
      hostOnly: raw.hostOnly ?? !String(raw.domain).startsWith("."),
    });
    jar.set(cookieKey(cookie), cookie);
    return cookie;
  }

  for (const cookie of initial) put(cookie);

  return {
    calls,
    failures,
    jar,
    add(cookie) {
      return put(cookie);
    },
    clear() {
      jar.clear();
    },
    entries() {
      return [...jar.values()];
    },
    find(name, host = null) {
      return [...jar.values()].filter(
        (cookie) => cookie.name === name && (host === null || normalizeDomain(cookie.domain) === host),
      );
    },
    async getAll(details = {}) {
      calls.getAll.push(structuredClone(details));
      const domain = normalizeDomain(details.domain ?? "");
      const partition = details.partitionKey?.topLevelSite ?? null;
      return [...jar.values()]
        .filter((cookie) => {
          // Like Chrome: without partitionKey only unpartitioned cookies are returned.
          if (partition === null) {
            if (cookie.partitionKey) return false;
          } else if (cookie.partitionKey?.topLevelSite !== partition) {
            return false;
          }
          if (!domain) return true;
          const host = normalizeDomain(cookie.domain);
          return host === domain || host.endsWith("." + domain);
        })
        .map((cookie) => structuredClone(cookie));
    },
    async set(details) {
      calls.set.push(structuredClone(details));
      const originalValue = String(details.value ?? "");
      const matches = (set) =>
        set.has(details.name) || set.has(`${details.name}=${originalValue}`);
      if (matches(failures.set)) {
        throw new Error(`set refused for ${details.name}`);
      }
      if (matches(failures.setNull)) {
        return null;
      }
      const url = new URL(details.url);
      let domain;
      if (typeof details.domain === "string" && details.domain.length > 0) {
        domain = details.domain.toLowerCase();
        if (!domain.startsWith(".")) domain = "." + domain;
      } else {
        domain = normalizeDomain(url.hostname);
      }
      const cookie = {
        name: details.name ?? "",
        value: details.value ?? "",
        domain,
        hostOnly: !domain.startsWith("."),
        path: details.path ?? "/",
        secure: details.secure === true,
        httpOnly: details.httpOnly === true,
        sameSite: details.sameSite ?? "unspecified",
      };
      if (typeof details.storeId === "string") cookie.storeId = details.storeId;
      if (details.partitionKey) cookie.partitionKey = details.partitionKey;
      if (details.expirationDate !== undefined) cookie.expirationDate = details.expirationDate;
      // Chrome rejects invalid __Host- cookies.
      if (
        cookie.name.startsWith("__Host-") &&
        (!cookie.secure || !cookie.hostOnly || cookie.path !== "/")
      ) {
        throw new Error("__Host- prefix requires a secure, host-only cookie on path /");
      }
      const altered = failures.alter.has(cookie.name)
        ? failures.alter.get(cookie.name)
        : failures.alter.get(`${cookie.name}=${originalValue}`);
      if (altered !== undefined) {
        cookie.value = String(altered);
      }
      // Simulate a cookie that Chrome reports as set but silently drops.
      if (matches(failures.drop)) {
        return cookie;
      }
      return put(cookie);
    },
    async remove(details) {
      calls.remove.push(structuredClone(details));
      if (failures.remove.has(details.name)) {
        throw new Error(`remove refused for ${details.name}`);
      }
      const host = normalizeDomain(new URL(details.url).hostname);
      const partition = details.partitionKey?.topLevelSite ?? null;
      let removed = null;
      for (const [key, cookie] of [...jar.entries()]) {
        if (partition === null) {
          if (cookie.partitionKey) continue;
        } else if (cookie.partitionKey?.topLevelSite !== partition) {
          continue;
        }
        const cookieHost = normalizeDomain(cookie.domain);
        const domainMatch = cookie.domain.startsWith(".")
          ? host === cookieHost || host.endsWith("." + cookieHost)
          : host === cookieHost;
        if (cookie.name === details.name && domainMatch) {
          jar.delete(key);
          removed = { url: details.url, name: details.name };
        }
      }
      return removed;
    },
  };
}

export function createFakeTabs(tabs = [101, 202, 303]) {
  const calls = { query: [], reload: [] };
  const entries = tabs
    .map((tab) => {
      if (typeof tab === "number") return { id: tab, url: "https://railway.com/dashboard" };
      if (tab && typeof tab === "object" && typeof tab.id === "number") {
        return { id: tab.id, url: tab.url };
      }
      return null;
    })
    .filter(Boolean);
  return {
    calls,
    async query(filter) {
      calls.query.push(structuredClone(filter));
      return entries.map((tab) => ({ ...tab }));
    },
    async reload(id) {
      calls.reload.push(id);
    },
  };
}

export function createFakePageStorage(initial = null) {
  let snapshot = initial ? structuredClone(initial) : null;
  const calls = { capture: 0, restore: [] };
  return {
    calls,
    captureWarnings: [],
    restoreWarnings: [],
    setSnapshot(next) {
      snapshot = next ? structuredClone(next) : null;
    },
    peek() {
      return snapshot ? structuredClone(snapshot) : null;
    },
    async capture() {
      calls.capture += 1;
      return {
        snapshot: snapshot ? structuredClone(snapshot) : null,
        warnings: this.captureWarnings.slice(),
      };
    },
    async restore(value) {
      calls.restore.push(structuredClone(value));
      snapshot = structuredClone(value);
      return { restoredTabs: 1, warnings: this.restoreWarnings.slice() };
    },
  };
}

export function makeJwt(payload) {
  const part = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.signature`;
}

// Cookies shaped like the current Railway dashboard: an HttpOnly session on
// the API host, a signed companion cookie, the JS-readable markers and an
// unrelated application cookie on *.up.railway.app.
export function makeRailwayCookies(account) {
  return [
    {
      name: "rw.session",
      value: `rw-session-${account}`,
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      storeId: "0",
    },
    {
      name: "rw.session.sig",
      value: `rw-sig-${account}`,
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      storeId: "0",
    },
    {
      name: "rw.authenticated",
      value: "1",
      domain: ".railway.com",
      hostOnly: false,
      path: "/",
      secure: true,
      httpOnly: false,
      sameSite: "lax",
      expirationDate: NOW_SEC + 86400 * 30,
      storeId: "0",
    },
    {
      name: "railway_locale",
      value: "fr",
      domain: ".railway.com",
      hostOnly: false,
      path: "/",
      secure: true,
      httpOnly: false,
      sameSite: "lax",
      expirationDate: NOW_SEC + 86400 * 30,
      storeId: "0",
    },
    {
      name: "app_cookie",
      value: "not-ours",
      domain: ".up.railway.app",
      hostOnly: false,
      path: "/",
      secure: true,
      httpOnly: false,
      sameSite: "lax",
    },
  ];
}

export function createFakeStorage(initial = null) {
  let data = initial;
  return {
    calls: { read: 0, write: 0 },
    async read() {
      this.calls.read += 1;
      return data === null ? null : structuredClone(data);
    },
    async write(state) {
      this.calls.write += 1;
      data = structuredClone(state);
    },
    peek() {
      return data === null ? null : structuredClone(data);
    },
  };
}

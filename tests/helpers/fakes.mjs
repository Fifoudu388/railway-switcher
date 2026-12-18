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
      name: "rw.session",
      value: `session-${account}`,
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      expirationDate: sessionExpiry,
      storeId: "0",
    },
    {
      name: "rw.session.sig",
      value: `sig-${account}`,
      domain: "backboard.railway.com",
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

// Cookies observed on the real railway.com dashboard while LOGGED OUT, after
// rw.session and rw.session.sig were removed: exactly the 12 cookies that stay
// in Chrome (JS marker, one-year email cookie, attribution, analytics...).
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
  return [
    { ...base, name: "rw.authenticated", value: "1", domain: ".railway.com", sameSite: "no_restriction" },
    { ...base, name: "rw.authenticated.sig", value: "marker-signature", domain: ".railway.com", sameSite: "no_restriction" },
    {
      ...base,
      name: "rw.email-login-known",
      value: "rafael@exemple.com",
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/login/email",
      httpOnly: true,
      sameSite: "strict",
      expirationDate: NOW_SEC + 86400 * 365,
    },
    {
      ...base,
      name: "rw.email-login-known.sig",
      value: "email-known-signature",
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/login/email",
      httpOnly: true,
      sameSite: "strict",
      expirationDate: NOW_SEC + 86400 * 365,
    },
    { ...base, name: "railway_attribution", value: "attribution", domain: ".railway.com", expirationDate: NOW_SEC + 86400 * 90 },
    { ...base, name: "_gcl_au", value: "gcl-au", domain: ".railway.com" },
    { ...base, name: "__stripe_mid", value: "stripe-mid", domain: ".railway.com" },
    { ...base, name: "__stripe_sid", value: "stripe-sid", domain: ".railway.com" },
    { ...base, name: "osano_consentmanager_uuid", value: "osano-uuid", domain: ".railway.com" },
    { ...base, name: "osano_consentmanager", value: "osano-consent", domain: ".railway.com" },
    { ...base, name: "ph_phc_test_posthog", value: "posthog", domain: ".railway.com" },
    { ...base, name: "_dd_s", value: "datadog", domain: "railway.com", hostOnly: true },
  ];
}

// Full real connected jar: the two session cookies plus the 12 cookies that
// remain after logout (14 cookies total).
export function makeRealConnectedCookies(account = "A") {
  return [
    {
      name: "rw.session",
      value: `${account}-${'s'.repeat(304)}`,
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      expirationDate: NOW_SEC + 720 * 3600,
      storeId: "0",
    },
    {
      name: "rw.session.sig",
      value: `${account}-${'g'.repeat(24)}`,
      domain: "backboard.railway.com",
      hostOnly: true,
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      expirationDate: NOW_SEC + 720 * 3600,
      storeId: "0",
    },
    ...makeDisconnectedCookies(),
  ];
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
      let url = null;
      if (typeof details.url === "string") {
        try {
          url = new URL(details.url);
        } catch {
          url = null;
        }
      }
      return [...jar.values()]
        .filter((cookie) => {
          // Like Chrome: without partitionKey only unpartitioned cookies are returned.
          if (partition === null) {
            if (cookie.partitionKey) return false;
          } else if (cookie.partitionKey?.topLevelSite !== partition) {
            return false;
          }
          if (url) {
            if (cookie.secure && url.protocol !== "https:") return false;
            const host = normalizeDomain(url.hostname);
            const cookieHost = normalizeDomain(cookie.domain);
            const hostOnly = cookie.hostOnly === true || !String(cookie.domain).startsWith(".");
            const hostMatch = hostOnly
              ? host === cookieHost
              : host === cookieHost || host.endsWith("." + cookieHost);
            if (!hostMatch) return false;
            const cookiePath = cookie.path || "/";
            const requestPath = url.pathname || "/";
            if (cookiePath === "/") return true;
            const prefix = cookiePath.endsWith("/") ? cookiePath : `${cookiePath}/`;
            return requestPath === cookiePath || requestPath.startsWith(prefix);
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
  let checkResults = null;
  const calls = { capture: 0, restore: [], check: [] };
  return {
    calls,
    captureWarnings: [],
    restoreWarnings: [],
    setSnapshot(next) {
      snapshot = next ? structuredClone(next) : null;
    },
    setCheckResults(results) {
      checkResults = Array.isArray(results) ? structuredClone(results) : null;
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
      snapshot = value ? structuredClone(value) : null;
      return { restoredTabs: 1, warnings: this.restoreWarnings.slice() };
    },
    async checkSession(tabIds) {
      calls.check.push(structuredClone(tabIds));
      if (checkResults) return structuredClone(checkResults);
      return (Array.isArray(tabIds) ? tabIds : []).map((tabId) => ({
        tabId,
        url: "https://railway.com/dashboard",
        path: "/dashboard",
        loggedOut: false,
        reason: "ok",
      }));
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

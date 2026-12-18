// Pure helpers for Railway cookies: filtering, normalisation, fingerprints and
// conversion to chrome.cookies.set / chrome.cookies.remove details.
// No Chrome API is used here, so every function is testable with Node.

export const RAILWAY_DOMAINS = ["railway.com", "railway.app"];

// Broad patterns for chrome.tabs.query. Chrome match patterns cannot exclude a
// subdomain, so the service filters the returned tabs with
// isRailwayDashboardUrl() before reloading anything.
export const RAILWAY_TAB_PATTERNS = [
  "https://railway.com/*",
  "https://*.railway.com/*",
  "https://railway.app/*",
  "https://*.railway.app/*",
];

// Top-level sites that can own a Railway partitioned cookie (CHIPS). Chrome
// only returns partitioned cookies when a partitionKey is given explicitly.
export const RAILWAY_PARTITION_SITES = ["https://railway.com", "https://railway.app"];

// Railway hosts user applications on *.up.railway.app. Those cookies belong to
// the deployed apps, not to the Railway dashboard session, so they are skipped.
const APP_HOSTING_SUFFIX = ".up.railway.app";

// A real Railway credential is either an HttpOnly cookie set by the Railway
// servers or a session/token-named cookie. Non-secret flags and preferences
// (rw.authenticated, railway_locale, analytics...) never prove a login.
const SESSION_NAME_RE = /(session|sess|sid|token|jwt|auth)/i;
// Transient OAuth handshake cookies: they are set and cleared during login and
// must not make account detection fail.
const TRANSIENT_AUTH_COOKIE_RE = /^rw\.code_verifier(?:\.sig)?$/i;
// Cookies that are known not to carry a Railway session.
const NON_SESSION_COOKIE_RE = /^(?:rw\.authenticated|railway_(?:locale|prefs|theme)|railway-(?:locale|prefs|theme)|.*(?:consent|analytics|theme|locale)$)/i;
// Third-party / analytics cookies that can be HttpOnly but are not Railway auth.
const THIRD_PARTY_COOKIE_RE = /^(?:__cf_bm|__cfruid|cf_clearance|_cfuvid|__ddg\w*|_ga(?:_\w+)?|_gid|_gat\w*|OptanonConsent|OptanonAlertBoxClosed|osano\w*|_dd_s|datadome)$/i;

const SAME_SITE_VALUES = new Set(["no_restriction", "lax", "strict", "unspecified"]);

export function normalizeDomain(domain) {
  return String(domain ?? "").trim().toLowerCase().replace(/^\.+/, "");
}

export function normalizeSameSite(value) {
  return SAME_SITE_VALUES.has(value) ? value : "unspecified";
}

// True for railway.com, railway.app and their subdomains, except applications
// hosted on *.up.railway.app.
export function isRailwayDashboardHost(host) {
  const normalized = normalizeDomain(host);
  if (!normalized) return false;
  if (normalized === "up.railway.app" || normalized.endsWith(APP_HOSTING_SUFFIX)) return false;
  return RAILWAY_DOMAINS.some(
    (domain) => normalized === domain || normalized.endsWith("." + domain),
  );
}

// True only for https URLs on a Railway dashboard host. Used to decide which
// tabs may be reloaded or receive a storage snapshot.
export function isRailwayDashboardUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) return false;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  return isRailwayDashboardHost(url.hostname);
}

export function isRailwayCookie(cookie) {
  if (!cookie || typeof cookie !== "object") return false;
  if (typeof cookie.name !== "string" || cookie.name.length === 0) return false;
  if (typeof cookie.domain !== "string") return false;
  return isRailwayDashboardHost(cookie.domain);
}

export function normalizeCookie(raw) {
  const cookie = {
    name: raw.name,
    value: typeof raw.value === "string" ? raw.value : "",
    domain: String(raw.domain).trim().toLowerCase(),
    path: typeof raw.path === "string" && raw.path.startsWith("/") ? raw.path : "/",
    secure: raw.secure === true,
    httpOnly: raw.httpOnly === true,
    sameSite: normalizeSameSite(raw.sameSite),
  };
  if (raw.hostOnly === true || raw.hostOnly === false) {
    cookie.hostOnly = raw.hostOnly;
  }
  if (typeof raw.expirationDate === "number" && Number.isFinite(raw.expirationDate)) {
    cookie.expirationDate = raw.expirationDate;
  }
  if (typeof raw.storeId === "string" && raw.storeId.length > 0) {
    cookie.storeId = raw.storeId;
  }
  const partitionKey = normalizePartitionKey(raw.partitionKey);
  if (partitionKey) cookie.partitionKey = partitionKey;
  return cookie;
}

function normalizePartitionKey(value) {
  if (!value || typeof value !== "object") return null;
  if (typeof value.topLevelSite !== "string" || value.topLevelSite.length === 0) return null;
  const key = { topLevelSite: value.topLevelSite };
  if (typeof value.hasCrossSiteAncestor === "boolean") {
    key.hasCrossSiteAncestor = value.hasCrossSiteAncestor;
  }
  return key;
}

export function cookieKey(cookie) {
  const partition = cookie.partitionKey?.topLevelSite ?? "";
  return [
    cookie.name,
    String(cookie.domain ?? "").toLowerCase(),
    cookie.path || "/",
    partition,
    cookie.storeId ?? "",
  ].join("\u0000");
}

export function sortCookies(cookies) {
  return cookies.slice().sort((a, b) => {
    const ka = cookieKey(a);
    const kb = cookieKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

export function isExpired(cookie, nowMs) {
  return typeof cookie.expirationDate === "number" && cookie.expirationDate * 1000 <= nowMs;
}

export function isTransientAuthCookie(cookie) {
  return TRANSIENT_AUTH_COOKIE_RE.test(String(cookie?.name ?? ""));
}

export function isNonSessionCookie(cookie) {
  if (!cookie || typeof cookie !== "object") return true;
  const name = String(cookie.name ?? "");
  return (
    isTransientAuthCookie(cookie) ||
    NON_SESSION_COOKIE_RE.test(name) ||
    THIRD_PARTY_COOKIE_RE.test(name)
  );
}

// Name/attribute check, without a domain. Exported for tests and diagnostics.
export function isKeyCookie(cookie) {
  if (!cookie || typeof cookie !== "object") return false;
  if (typeof cookie.name !== "string" || cookie.name.length === 0) return false;
  if (typeof cookie.value === "string" && cookie.value.length === 0) return false;
  if (isNonSessionCookie(cookie)) return false;
  return cookie.httpOnly === true || SESSION_NAME_RE.test(cookie.name);
}

// A Railway session cookie is a non-empty Railway cookie that is HttpOnly or
// has a session/token-like name. The JS marker rw.authenticated, preferences
// and analytics cookies are excluded: they can stay in the jar while the user
// is logged out.
export function isRailwaySessionCookie(cookie) {
  if (!isRailwayCookie(cookie)) return false;
  return isKeyCookie(cookie);
}

export function sessionCookies(cookies) {
  const list = Array.isArray(cookies) ? cookies : [];
  return list.filter((cookie) => isRailwaySessionCookie(cookie));
}

export function hasSessionCookie(cookies) {
  return sessionCookies(cookies).length > 0;
}

// True only when a real, non-expired Railway session cookie is present.
export function isConnected(cookies, nowMs = Date.now()) {
  return sessionCookies(cookies).some((cookie) => !isExpired(cookie, nowMs));
}

export function signature(cookies) {
  const entries = sessionCookies(cookies).map((cookie) => `${cookie.name}=${cookie.value}`);
  return [...new Set(entries)].sort();
}

export function matchesProfile(profile, liveCookies) {
  const profileSignature = signature(profile?.cookies ?? []);
  if (profileSignature.length === 0) return false;
  const live = new Set(signature(liveCookies));
  return profileSignature.every((entry) => live.has(entry));
}

// Safe summary for the popup: names and counts only, never cookie values or
// the JWT identity.
export function summarizeLiveCookies(cookies, nowMs = Date.now()) {
  const list = (Array.isArray(cookies) ? cookies : []).filter(
    (cookie) => cookie && typeof cookie === "object",
  );
  const sessions = sessionCookies(list);
  const counts = new Map();
  for (const cookie of list) {
    const domain = normalizeDomain(cookie.domain) || "domaine inconnu";
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  return {
    connected: isConnected(list, nowMs),
    liveCount: list.length,
    sessionCount: sessions.length,
    sessionNames: [...new Set(sessions.map((cookie) => String(cookie.name)))].sort(),
    domains: [...counts.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([domain, count]) => ({ domain, count })),
    hasAuthenticatedMarker: list.some((cookie) => cookie.name === "rw.authenticated"),
  };
}

const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
const IDENTITY_CLAIMS = ["sub", "userId", "user_id", "accountId", "account_id", "email"];

export function decodeJwtPayload(token) {
  if (typeof token !== "string" || !JWT_RE.test(token)) return null;
  try {
    const part = token.split(".")[1];
    const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded));
    return payload && typeof payload === "object" && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

// Stable account identifier found in JWT session/token cookies, if Railway
// exposes one. Used as a fallback when the session token was renewed.
export function extractAccountIdentity(cookies) {
  const list = sessionCookies(cookies);
  const payloads = [];
  for (const cookie of list) {
    if (!cookie || typeof cookie.value !== "string") continue;
    const payload = decodeJwtPayload(cookie.value.trim());
    if (payload) payloads.push(payload);
  }
  for (const claim of IDENTITY_CLAIMS) {
    for (const payload of payloads) {
      const value = payload[claim];
      if (
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= 120 &&
        !/[\u0000-\u001f\u007f]/.test(value)
      ) {
        return `${claim}:${value}`;
      }
    }
  }
  return null;
}

// Railway is HTTPS only and the manifest host permissions are HTTPS only, so
// the URL always uses https. Chrome still accepts a non-secure cookie on an
// https URL, and the Cookies API checks host permissions against this URL.
export function buildCookieUrl(cookie) {
  const scheme = "https";
  const host = normalizeDomain(cookie.domain);
  const path = cookie.path && cookie.path.startsWith("/") ? cookie.path : "/";
  return `${scheme}://${host}${path}`;
}

// chrome.cookies.set creates a host-only cookie when `domain` is omitted and a
// domain cookie when `domain` starts with a dot. Host-only cookies therefore
// omit `domain` entirely, which also keeps __Host- prefixed cookies valid.
export function buildSetDetails(cookie) {
  const domainCookies = cookie.hostOnly === false || String(cookie.domain).startsWith(".");
  const details = {
    url: buildCookieUrl(cookie),
    name: cookie.name,
    value: cookie.value ?? "",
    path: cookie.path || "/",
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    sameSite: normalizeSameSite(cookie.sameSite),
  };
  if (domainCookies) {
    details.domain = "." + normalizeDomain(cookie.domain);
  }
  if (typeof cookie.expirationDate === "number" && Number.isFinite(cookie.expirationDate)) {
    details.expirationDate = cookie.expirationDate;
  }
  if (typeof cookie.storeId === "string" && cookie.storeId.length > 0) {
    details.storeId = cookie.storeId;
  }
  const partitionKey = normalizePartitionKey(cookie.partitionKey);
  if (partitionKey) details.partitionKey = partitionKey;
  return details;
}

export function buildRemoveDetails(cookie) {
  const details = {
    url: buildCookieUrl(cookie),
    name: cookie.name,
  };
  if (typeof cookie.storeId === "string" && cookie.storeId.length > 0) {
    details.storeId = cookie.storeId;
  }
  const partitionKey = normalizePartitionKey(cookie.partitionKey);
  if (partitionKey) details.partitionKey = partitionKey;
  return details;
}

// Pure helpers for Railway cookies: filtering, normalisation, fingerprints and
// conversion to chrome.cookies.set / chrome.cookies.remove details.
// No Chrome API is used here, so every function is testable with Node.

export const RAILWAY_DOMAINS = ["railway.com", "railway.app"];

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

// A cookie is treated as part of the session identity when it is HttpOnly or
// when its name looks like a session / token cookie.
const SESSION_NAME_RE = /(session|token|auth|jwt|sid)/i;

const SAME_SITE_VALUES = new Set(["no_restriction", "lax", "strict", "unspecified"]);

export function normalizeDomain(domain) {
  return String(domain ?? "").trim().toLowerCase().replace(/^\.+/, "");
}

export function normalizeSameSite(value) {
  return SAME_SITE_VALUES.has(value) ? value : "unspecified";
}

export function isRailwayCookie(cookie) {
  if (!cookie || typeof cookie !== "object") return false;
  if (typeof cookie.name !== "string" || cookie.name.length === 0) return false;
  if (typeof cookie.domain !== "string") return false;
  const host = normalizeDomain(cookie.domain);
  if (!host) return false;
  if (host === "up.railway.app" || host.endsWith(APP_HOSTING_SUFFIX)) return false;
  return RAILWAY_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain));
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

export function isKeyCookie(cookie) {
  return cookie.httpOnly === true || SESSION_NAME_RE.test(String(cookie.name ?? ""));
}

// Cookies used to recognise which profile is active in the live jar.
// Falls back to all cookies when Railway uses none of the usual names.
export function sessionCookies(cookies) {
  const list = Array.isArray(cookies) ? cookies : [];
  const key = list.filter(isKeyCookie);
  return key.length > 0 ? key : list.slice();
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

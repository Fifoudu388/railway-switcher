// Pure state logic for account profiles. Stored in chrome.storage.local under
// STORAGE_KEY; nothing in this file touches the network or Chrome APIs.

import {
  cookieKey,
  extractAccountIdentity,
  hasSessionCookie,
  isExpired,
  isRailwayCookie,
  matchesProfile,
  normalizeCookie,
  SESSION_COOKIE_NAME,
  SESSION_SIG_COOKIE_NAME,
  sessionCookies,
  signature,
  sortCookies,
} from "./cookies.js";
import { sanitizeStorageSnapshot } from "./storage-snapshot.js";

export const STORAGE_KEY = "railwaySwitcher.v1";
export const SCHEMA_VERSION = 1;
export const MAX_NAME_LENGTH = 60;
export const MAX_EMAIL_LENGTH = 120;
export const MAX_IDENTITY_LENGTH = 200;

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

export function createEmptyState() {
  return { schemaVersion: SCHEMA_VERSION, activeProfileId: null, profiles: [] };
}

export function validateName(name) {
  const value = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!value) throw new ValidationError("Donnez un nom au compte.");
  if (value.length > MAX_NAME_LENGTH) {
    throw new ValidationError(`Le nom ne doit pas dépasser ${MAX_NAME_LENGTH} caractères.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new ValidationError("Le nom contient des caractères interdits.");
  }
  return value;
}

export function validateEmail(email) {
  const value = String(email ?? "").trim();
  if (!value) return "";
  if (value.length > MAX_EMAIL_LENGTH) {
    throw new ValidationError(`L'adresse email ne doit pas dépasser ${MAX_EMAIL_LENGTH} caractères.`);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    throw new ValidationError("L'adresse email n'est pas valide (ou laissez le champ vide).");
  }
  return value;
}

export function sanitizeIdentity(identity) {
  if (typeof identity !== "string") return null;
  const value = identity.trim();
  if (value.length === 0 || value.length > MAX_IDENTITY_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

function sanitizeProfileStorage(storage) {
  return sanitizeStorageSnapshot(storage);
}

export function sanitizeCookies(cookies) {
  if (!Array.isArray(cookies)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of cookies) {
    if (!isRailwayCookie(raw) || typeof raw.value !== "string") continue;
    const cookie = normalizeCookie(raw);
    const key = cookieKey(cookie);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cookie);
  }
  return sortCookies(out);
}

function generateProfileId(state) {
  const random =
    globalThis.crypto?.randomUUID?.().replace(/-/g, "").slice(0, 12) ??
    Math.random().toString(36).slice(2, 14);
  let id = `acc_${Date.now().toString(36)}_${random}`;
  let suffix = 1;
  while (state.profiles.some((profile) => profile.id === id)) {
    id = `acc_${Date.now().toString(36)}_${random}_${suffix++}`;
  }
  return id;
}

// Accepts anything read from storage and returns a clean, valid state.
export function normalizeState(raw) {
  const state = createEmptyState();
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.profiles)) return state;
  const seenIds = new Set();
  const seenNames = new Set();
  for (const item of raw.profiles) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.id !== "string" || item.id.length === 0 || seenIds.has(item.id)) continue;
    let name;
    try {
      name = validateName(item.name);
    } catch {
      continue;
    }
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) continue;
    const cookies = sanitizeCookies(item.cookies);
    if (cookies.length === 0) continue;
    let email = "";
    try {
      email = validateEmail(item.email);
    } catch {
      email = "";
    }
    const createdAt = Number.isFinite(item.createdAt) ? item.createdAt : 0;
    const updatedAt = Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt;
    const profile = { id: item.id, name, email, cookies, createdAt, updatedAt };
    const storage = sanitizeProfileStorage(item.storage);
    if (storage) profile.storage = storage;
    const identity = sanitizeIdentity(item.identity);
    if (identity) profile.identity = identity;
    seenIds.add(item.id);
    seenNames.add(nameKey);
    state.profiles.push(profile);
  }
  if (typeof raw.activeProfileId === "string" && seenIds.has(raw.activeProfileId)) {
    state.activeProfileId = raw.activeProfileId;
  }
  return state;
}

export function findProfile(state, id) {
  return state?.profiles?.find((profile) => profile.id === id) ?? null;
}

export function addProfile(
  state,
  { name, email = "", cookies, storage = undefined, identity = undefined, now = Date.now(), id } = {},
) {
  const base = normalizeState(state);
  const cleanName = validateName(name);
  const cleanEmail = validateEmail(email);
  const cleanCookies = sanitizeCookies(cookies);
  if (cleanCookies.length === 0) {
    throw new ValidationError("Aucun cookie Railway valide à enregistrer. Connectez-vous d'abord à railway.com.");
  }
  if (!hasSessionCookie(cleanCookies)) {
    throw new ValidationError(
      "Aucune session Railway active (cookie rw.session) dans ces cookies. Connectez-vous d'abord à railway.com, puis réessayez.",
    );
  }
  if (base.profiles.some((profile) => profile.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new ValidationError(`Un compte s'appelle déjà « ${cleanName} ». Choisissez un autre nom.`);
  }
  const newSignature = signature(cleanCookies).join("\n");
  const duplicate = base.profiles.find((profile) => signature(profile.cookies).join("\n") === newSignature);
  if (duplicate) {
    throw new ValidationError(`Ces cookies correspondent déjà au compte « ${duplicate.name} ».`);
  }
  const profileId =
    typeof id === "string" && id.length > 0 && !base.profiles.some((profile) => profile.id === id)
      ? id
      : generateProfileId(base);
  const timestamp = Number.isFinite(now) ? now : Date.now();
  const profile = {
    id: profileId,
    name: cleanName,
    email: cleanEmail,
    cookies: cleanCookies,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const cleanStorage = sanitizeProfileStorage(storage);
  if (cleanStorage) profile.storage = cleanStorage;
  const cleanIdentity = sanitizeIdentity(identity);
  if (cleanIdentity) profile.identity = cleanIdentity;
  return {
    state: { ...base, profiles: [...base.profiles, profile] },
    profile,
  };
}

export function renameProfile(state, id, name) {
  const base = normalizeState(state);
  const cleanName = validateName(name);
  const index = base.profiles.findIndex((profile) => profile.id === id);
  if (index === -1) throw new ValidationError("Compte introuvable.");
  if (
    base.profiles.some(
      (profile, i) => i !== index && profile.name.toLowerCase() === cleanName.toLowerCase(),
    )
  ) {
    throw new ValidationError(`Un compte s'appelle déjà « ${cleanName} ». Choisissez un autre nom.`);
  }
  const profiles = base.profiles.slice();
  profiles[index] = { ...profiles[index], name: cleanName };
  return { ...base, profiles };
}

export function updateProfileCookies(state, id, cookies, now = Date.now(), extra = {}) {
  const base = normalizeState(state);
  const index = base.profiles.findIndex((profile) => profile.id === id);
  if (index === -1) throw new ValidationError("Compte introuvable.");
  const cleanCookies = sanitizeCookies(cookies);
  if (cleanCookies.length === 0) {
    throw new ValidationError("Aucun cookie Railway valide à enregistrer. Connectez-vous d'abord à railway.com.");
  }
  if (!hasSessionCookie(cleanCookies)) {
    throw new ValidationError(
      "Aucune session Railway active (cookie rw.session) dans ces cookies. Le profil n'a pas été modifié : connectez-vous d'abord à railway.com.",
    );
  }
  const profiles = base.profiles.slice();
  const updated = {
    ...profiles[index],
    cookies: cleanCookies,
    updatedAt: Number.isFinite(now) ? now : Date.now(),
  };
  const storage = sanitizeProfileStorage(extra?.storage);
  if (storage) updated.storage = storage;
  const identity = sanitizeIdentity(extra?.identity);
  if (identity) updated.identity = identity;
  profiles[index] = updated;
  return { ...base, profiles };
}

export function removeProfile(state, id) {
  const base = normalizeState(state);
  if (!base.profiles.some((profile) => profile.id === id)) {
    throw new ValidationError("Compte introuvable.");
  }
  return {
    ...base,
    profiles: base.profiles.filter((profile) => profile.id !== id),
    activeProfileId: base.activeProfileId === id ? null : base.activeProfileId,
  };
}

export function setActiveProfile(state, id) {
  const base = normalizeState(state);
  if (id === null || id === undefined) return { ...base, activeProfileId: null };
  if (!base.profiles.some((profile) => profile.id === id)) {
    throw new ValidationError("Compte introuvable.");
  }
  return { ...base, activeProfileId: id };
}

// Returns the id of the profile whose session is live, or null.
// 1. A profile with a matching session cookie wins (remembered active first).
// 2. Otherwise, a stable identity found in a JWT cookie can recognise a
//    profile whose session token was renewed by Railway.
export function detectActive(state, liveCookies, preferredId = state?.activeProfileId ?? null) {
  const base = normalizeState(state);
  const pick = (matches) => {
    const preferred = matches.find((profile) => profile.id === preferredId);
    return (preferred ?? matches[0]).id;
  };
  const matches = base.profiles.filter((profile) => matchesProfile(profile, liveCookies));
  if (matches.length > 0) return pick(matches);
  const liveIdentity = extractAccountIdentity(liveCookies);
  if (liveIdentity) {
    const byIdentity = base.profiles.filter(
      (profile) => profile.identity === liveIdentity && hasSessionCookie(profile.cookies),
    );
    if (byIdentity.length > 0) return pick(byIdentity);
  }
  return null;
}

// "ok": the signed pair rw.session + rw.session.sig is stored and not expired.
// "expired": the pair exists but rw.session or rw.session.sig is expired.
// "missing": no rw.session (or no companion signature), only markers or
// preferences: the user must log in again and update the profile.
export function profileSessionState(profile, nowMs = Date.now()) {
  const cookies = profile?.cookies ?? [];
  const sessions = sessionCookies(cookies);
  const session = sessions.filter((cookie) => cookie.name === SESSION_COOKIE_NAME);
  const sig = sessions.filter((cookie) => cookie.name === SESSION_SIG_COOKIE_NAME);
  if (session.length === 0 || sig.length === 0) return "missing";
  const sessionValid = session.some((cookie) => !isExpired(cookie, nowMs));
  const sigValid = sig.some((cookie) => !isExpired(cookie, nowMs));
  return sessionValid && sigValid ? "ok" : "expired";
}

export function isProfileExpired(profile, nowMs = Date.now()) {
  return profileSessionState(profile, nowMs) !== "ok";
}

export function profileHasValidSession(profile, nowMs = Date.now()) {
  return profileSessionState(profile, nowMs) === "ok";
}

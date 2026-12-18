// Builds the non-secret diagnostics shown in the popup "Détails" panel.
// Only names, origins and counts are exposed: never cookie values, tokens or
// the JWT identity.

import { normalizeDomain, sessionCookies } from "./cookies.js";
import { profileSessionState } from "./store.js";

function domainCounts(cookies) {
  const counts = new Map();
  for (const cookie of cookies ?? []) {
    const domain = normalizeDomain(cookie?.domain) || "domaine inconnu";
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([domain, count]) => ({ domain, count }));
}

function storageSummary(profile) {
  const raw = profile?.storage?.origins;
  if (!raw || typeof raw !== "object") {
    return { present: false, origins: [], localKeys: 0, sessionKeys: 0, indexedDBRecords: 0 };
  }
  const origins = Object.entries(raw).map(([origin, data]) => {
    const databases = Array.isArray(data?.indexedDB) ? data.indexedDB : [];
    const records = databases.reduce(
      (total, db) =>
        total +
        (Array.isArray(db?.stores)
          ? db.stores.reduce(
              (sum, store) => sum + (Array.isArray(store?.records) ? store.records.length : 0),
              0,
            )
          : 0),
      0,
    );
    return {
      origin,
      localKeys: Object.keys(data?.local ?? {}).length,
      sessionKeys: Object.keys(data?.session ?? {}).length,
      indexedDBDatabases: databases.length,
      indexedDBRecords: records,
    };
  });
  origins.sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));
  return {
    present: origins.length > 0,
    origins,
    localKeys: origins.reduce((sum, entry) => sum + entry.localKeys, 0),
    sessionKeys: origins.reduce((sum, entry) => sum + entry.sessionKeys, 0),
    indexedDBRecords: origins.reduce((sum, entry) => sum + entry.indexedDBRecords, 0),
  };
}

function defaultPair(name) {
  return { name, present: false, expired: false, domain: "backboard.railway.com", path: "/" };
}

export function buildDiagnostics({ state, liveSummary, activeId = null, now = Date.now() } = {}) {
  const live = liveSummary ?? {
    connected: false,
    liveCount: 0,
    sessionCount: 0,
    sessionNames: [],
    domains: [],
  };
  const rwSession = live.rwSession ?? defaultPair("rw.session");
  const rwSessionSig = live.rwSessionSig ?? defaultPair("rw.session.sig");
  const warnings = [];
  if (!live.connected) {
    if (!rwSession.present) {
      warnings.push("Navigateur déconnecté : cookie de session rw.session absent.");
    } else if (!rwSessionSig.present) {
      warnings.push("Navigateur déconnecté : cookie de session rw.session.sig absent.");
    } else if (rwSession.expired || rwSessionSig.expired) {
      warnings.push("Navigateur déconnecté : cookie de session rw.session expiré.");
    } else {
      warnings.push("Navigateur déconnecté : aucun cookie de session Railway actif.");
    }
  }
  const profiles = (state?.profiles ?? []).map((profile) => {
    const sessionState = profileSessionState(profile, now);
    const sessionNames = [...new Set(sessionCookies(profile.cookies).map((c) => c.name))].sort();
    const storage = storageSummary(profile);
    const profileWarnings = [];
    if (sessionState === "missing") {
      profileWarnings.push("Reconnexion requise : cookie de session rw.session absent du profil.");
    } else if (sessionState === "expired") {
      profileWarnings.push("Reconnexion requise : cookie de session expiré.");
    }
    if (!storage.present) profileWarnings.push("Aucun stockage de site enregistré.");
    return {
      id: profile.id,
      name: profile.name,
      isActive: profile.id === activeId,
      updatedAt: profile.updatedAt,
      cookieCount: profile.cookies.length,
      cookieDomains: domainCounts(profile.cookies),
      sessionState,
      validSession: sessionState === "ok",
      sessionNames,
      storage,
      warnings: profileWarnings,
    };
  });
  return {
    generatedAt: now,
    connected: Boolean(live.connected),
    liveCookieCount: live.liveCount ?? 0,
    liveDomains: live.domains ?? [],
    liveSessionCookiePresent: (live.sessionCount ?? 0) > 0,
    liveSessionNames: live.sessionNames ?? [],
    liveRwSession: rwSession,
    liveRwSessionSig: rwSessionSig,
    activeProfileId: activeId,
    warnings,
    profiles,
  };
}

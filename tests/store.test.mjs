import test from "node:test";
import assert from "node:assert/strict";

import {
  addProfile,
  createEmptyState,
  detectActive,
  findProfile,
  isProfileExpired,
  normalizeState,
  profileHasValidSession,
  profileSessionState,
  removeProfile,
  renameProfile,
  SCHEMA_VERSION,
  setActiveProfile,
  STORAGE_KEY,
  updateProfileCookies,
  validateEmail,
  validateName,
  ValidationError,
} from "../lib/store.js";
import {
  NOW,
  makeCookies,
  makeDisconnectedCookies,
  makeJwt,
  makeRailwayCookies,
} from "./helpers/fakes.mjs";

function baseStateWithProfiles() {
  const a = addProfile(createEmptyState(), {
    name: "Compte 1",
    email: "un@exemple.com",
    cookies: makeCookies("A"),
    now: NOW - 2000,
    id: "acc_a",
  });
  const b = addProfile(a.state, {
    name: "Compte 2",
    cookies: makeCookies("B"),
    now: NOW - 1000,
    id: "acc_b",
  });
  return b.state;
}

test("storage key and empty state are stable", () => {
  assert.equal(STORAGE_KEY, "railwaySwitcher.v1");
  assert.deepEqual(createEmptyState(), {
    schemaVersion: SCHEMA_VERSION,
    activeProfileId: null,
    profiles: [],
  });
});

test("validateName trims, collapses spaces and rejects invalid names", () => {
  assert.equal(validateName("  Compte   1  "), "Compte 1");
  assert.throws(() => validateName("   "), /Donnez un nom/);
  assert.throws(() => validateName(null), /Donnez un nom/);
  assert.throws(() => validateName("x".repeat(61)), /60 caractères/);
  assert.equal(validateName("x".repeat(60)).length, 60);
  assert.throws(() => validateName("a\u0007b"), /caractères interdits/);
});

test("validateEmail accepts empty and simple addresses, rejects garbage", () => {
  assert.equal(validateEmail(""), "");
  assert.equal(validateEmail(undefined), "");
  assert.equal(validateEmail("  rafael@exemple.com "), "rafael@exemple.com");
  assert.throws(() => validateEmail("pas-un-email"), ValidationError);
  assert.throws(() => validateEmail("a@b"), ValidationError);
  assert.throws(() => validateEmail(`${"a".repeat(120)}@b.co`), /120 caractères/);
});

test("addProfile stores a valid profile and only Railway cookies", () => {
  const cookies = [
    ...makeCookies("A"),
    { name: "foreign", value: "x", domain: ".example.com", path: "/", secure: true },
    { name: "dup", value: "1", domain: "railway.com", path: "/" },
    { name: "dup", value: "2", domain: "railway.com", path: "/" },
  ];
  const { state, profile } = addProfile(createEmptyState(), {
    name: " Compte 1 ",
    email: "rafael@exemple.com",
    cookies,
    now: NOW,
    id: "acc_a",
  });
  assert.equal(state.profiles.length, 1);
  assert.equal(profile.id, "acc_a");
  assert.equal(profile.name, "Compte 1");
  assert.equal(profile.email, "rafael@exemple.com");
  assert.equal(profile.createdAt, NOW);
  assert.equal(profile.updatedAt, NOW);
  const names = profile.cookies.map((c) => c.name);
  assert.ok(names.includes("__Host-railway_session"));
  assert.ok(names.includes("railway_prefs"));
  assert.ok(!names.includes("foreign"));
  assert.ok(!names.includes("app_cookie"), "app hosting cookies must be excluded");
  assert.equal(profile.cookies.filter((c) => c.name === "dup").length, 1);
  assert.equal(state.activeProfileId, null);
});

test("addProfile rejects empty cookies, invalid names, duplicate names and duplicate sessions", () => {
  const state = baseStateWithProfiles();
  assert.throws(
    () => addProfile(state, { name: "Vide", cookies: [] }),
    /Aucun cookie Railway valide/,
  );
  assert.throws(
    () =>
      addProfile(state, {
        name: "Bizarre",
        cookies: [{ name: "a", value: "b", domain: "example.com" }],
      }),
    /Aucun cookie Railway valide/,
  );
  assert.throws(() => addProfile(state, { name: "", cookies: makeCookies("C") }), /Donnez un nom/);
  assert.throws(
    () => addProfile(state, { name: "compte 1", cookies: makeCookies("C") }),
    /Un compte s'appelle déjà/,
  );
  assert.throws(
    () => addProfile(state, { name: "Doublon", cookies: makeCookies("A") }),
    /correspondent déjà au compte « Compte 1 »/,
  );
  // A different session for the same name is not allowed either.
  assert.throws(
    () => addProfile(state, { name: "Compte 1", cookies: makeCookies("C") }),
    /Un compte s'appelle déjà/,
  );
});

test("addProfile generates unique ids when none is given", () => {
  let { state } = addProfile(createEmptyState(), { name: "A", cookies: makeCookies("A") });
  ({ state } = addProfile(state, { name: "B", cookies: makeCookies("B") }));
  assert.equal(state.profiles.length, 2);
  assert.notEqual(state.profiles[0].id, state.profiles[1].id);
});

test("renameProfile renames, validates duplicates and keeps cookies", () => {
  const state = baseStateWithProfiles();
  const renamed = renameProfile(state, "acc_a", "  Production  ");
  assert.equal(findProfile(renamed, "acc_a").name, "Production");
  assert.deepEqual(findProfile(renamed, "acc_a").cookies, findProfile(state, "acc_a").cookies);
  assert.equal(findProfile(renamed, "acc_a").updatedAt, NOW - 2000);
  assert.throws(() => renameProfile(state, "acc_a", "compte 2"), /Un compte s'appelle déjà/);
  assert.throws(() => renameProfile(state, "acc_a", "   "), /Donnez un nom/);
  assert.throws(() => renameProfile(state, "inconnu", "X"), /introuvable/);
  assert.equal(renameProfile(state, "acc_a", "Compte 1").profiles.length, 2);
});

test("updateProfileCookies replaces cookies, refreshes updatedAt and validates", () => {
  const state = baseStateWithProfiles();
  const fresh = makeCookies("A");
  fresh[0].value = "session-A-refreshed";
  const updated = updateProfileCookies(state, "acc_a", fresh, NOW);
  const profile = findProfile(updated, "acc_a");
  assert.equal(profile.updatedAt, NOW);
  assert.equal(profile.createdAt, NOW - 2000);
  assert.equal(profile.cookies.find((c) => c.name === "__Host-railway_session" && c.domain === "railway.com").value, "session-A-refreshed");
  assert.throws(() => updateProfileCookies(state, "acc_a", [], NOW), /Aucun cookie Railway valide/);
  assert.throws(() => updateProfileCookies(state, "inconnu", fresh, NOW), /introuvable/);
});

test("removeProfile deletes the profile and clears activeProfileId if needed", () => {
  let state = setActiveProfile(baseStateWithProfiles(), "acc_a");
  const removed = removeProfile(state, "acc_a");
  assert.equal(removed.profiles.length, 1);
  assert.equal(findProfile(removed, "acc_a"), null);
  assert.equal(removed.activeProfileId, null);
  state = setActiveProfile(state, "acc_b");
  const removedB = removeProfile(state, "acc_a");
  assert.equal(removedB.activeProfileId, "acc_b");
  assert.equal(findProfile(removedB, "acc_a"), null);
  assert.throws(() => removeProfile(baseStateWithProfiles(), "inconnu"), /introuvable/);
});

test("setActiveProfile validates the id and supports null", () => {
  const state = baseStateWithProfiles();
  assert.equal(setActiveProfile(state, "acc_b").activeProfileId, "acc_b");
  assert.equal(setActiveProfile(state, null).activeProfileId, null);
  assert.throws(() => setActiveProfile(state, "inconnu"), /introuvable/);
});

test("detectActive finds the profile whose session cookies are live", () => {
  const state = setActiveProfile(baseStateWithProfiles(), "acc_b");
  assert.equal(detectActive(state, makeCookies("A")), "acc_a");
  assert.equal(detectActive(state, makeCookies("B")), "acc_b");
  assert.equal(detectActive(state, makeCookies("C")), null);
  assert.equal(detectActive(state, []), null);
  // Non-session cookie changes do not break detection.
  const live = makeCookies("A").map((c) => (c.name === "railway_prefs" ? { ...c, value: "other" } : c));
  assert.equal(detectActive(state, live), "acc_a");
});

test("detectActive prefers the remembered profile when several match", () => {
  const state = setActiveProfile(baseStateWithProfiles(), "acc_a");
  const mixed = [...makeCookies("A").slice(0, 3), ...makeCookies("B").slice(0, 3)];
  assert.equal(detectActive(state, mixed), "acc_a");
  assert.equal(detectActive(state, mixed, "acc_b"), "acc_b");
});

test("profiles without a real session cookie are flagged and cannot be saved or updated with logged-out cookies", () => {
  const disconnected = makeDisconnectedCookies();
  const legacy = normalizeState({
    schemaVersion: 1,
    activeProfileId: "legacy",
    profiles: [
      { id: "legacy", name: "Ancien profil", cookies: disconnected, createdAt: NOW - 10, updatedAt: NOW - 5 },
    ],
  });
  const profile = findProfile(legacy, "legacy");
  assert.ok(profile, "legacy profiles with non-session cookies are kept for repair");
  assert.equal(profileSessionState(profile, NOW), "missing");
  assert.equal(profileHasValidSession(profile, NOW), false);
  assert.equal(isProfileExpired(profile, NOW), true);

  assert.throws(
    () => addProfile(createEmptyState(), { name: "Déconnecté", cookies: disconnected }),
    /Aucune session Railway active/,
  );
  const state = setActiveProfile(baseStateWithProfiles(), "acc_a");
  assert.throws(
    () => updateProfileCookies(state, "acc_a", disconnected, NOW + 1000),
    /Aucune session Railway active/,
  );
  assert.equal(findProfile(state, "acc_a").updatedAt, NOW - 2000, "the profile must stay intact");

  const valid = findProfile(state, "acc_a");
  assert.equal(profileSessionState(valid, NOW), "ok");
  assert.equal(profileHasValidSession(valid, NOW), true);
});

test("isProfileExpired looks at session cookies", () => {
  const state = baseStateWithProfiles();
  assert.equal(isProfileExpired(findProfile(state, "acc_a"), NOW), false);
  const expiringCookies = makeCookies("E", { expired: true }).filter((c) => c.domain === "railway.com" || c.domain === ".railway.com");
  const expired = addProfile(createEmptyState(), {
    name: "Expiré",
    cookies: expiringCookies,
    now: NOW,
  }).profile;
  assert.equal(isProfileExpired(expired, NOW), true);
  // The legacy railway.app session cookie has no expiry, so the profile is not fully expired.
  const onlySession = {
    id: "x",
    cookies: [makeCookies("A")[0]],
  };
  assert.equal(isProfileExpired(onlySession, NOW), false);
  onlySession.cookies[0].expirationDate = Math.floor(NOW / 1000) - 5;
  assert.equal(isProfileExpired(onlySession, NOW), true);
});

test("addProfile, normalizeState and updateProfileCookies keep site storage and identity", () => {
  const storageSnapshot = {
    origins: {
      "https://railway.com": {
        local: { "rw.authenticated": "1", "@railway/agentDashboard/layout/v1": '"classic"' },
        session: { "railway:scroll": "12" },
        indexedDB: [{ name: "railway-db", version: 1, stores: [] }],
      },
      "https://tk-cdn-production.up.railway.app": { local: { token: "hors-sujet" } },
    },
  };
  const added = addProfile(createEmptyState(), {
    name: "Compte 1",
    cookies: makeRailwayCookies("A"),
    storage: storageSnapshot,
    identity: "sub:user_a",
    now: NOW,
    id: "acc_a",
  });
  assert.deepEqual(Object.keys(added.profile.storage.origins), ["https://railway.com"]);
  assert.equal(added.profile.identity, "sub:user_a");

  // Reading storage back (and normalizing) preserves both fields.
  const reloaded = normalizeState(JSON.parse(JSON.stringify(added.state)));
  assert.deepEqual(reloaded.profiles[0].storage, added.profile.storage);
  assert.equal(reloaded.profiles[0].identity, "sub:user_a");

  // Legacy profiles without storage or identity are still accepted.
  const legacy = normalizeState({ profiles: [{ ...added.profile, storage: undefined, identity: undefined }] });
  assert.equal("storage" in legacy.profiles[0], false);
  assert.equal("identity" in legacy.profiles[0], false);

  // A cookie update without a snapshot keeps the previous storage.
  const fresh = makeRailwayCookies("A").map((c) => ({ ...c, value: `${c.value}-new` }));
  const kept = updateProfileCookies(reloaded, "acc_a", fresh, NOW + 1000);
  assert.deepEqual(kept.profiles[0].storage, added.profile.storage);
  assert.equal(kept.profiles[0].identity, "sub:user_a");

  // A newer snapshot and identity replace them.
  const newer = { origins: { "https://railway.com": { local: { "rw.authenticated": "1" }, session: {}, indexedDB: [] } } };
  const updated = updateProfileCookies(kept, "acc_a", fresh, NOW + 2000, {
    storage: newer,
    identity: "sub:user_a2",
  });
  assert.deepEqual(updated.profiles[0].storage, newer);
  assert.equal(updated.profiles[0].identity, "sub:user_a2");

  // Unsafe origins and invalid identities are dropped.
  const bad = addProfile(createEmptyState(), {
    name: "Compte 2",
    cookies: makeRailwayCookies("B"),
    storage: { origins: { "https://evil.example": { local: { token: "x" } } } },
    identity: "x\u0000y",
  });
  assert.equal("storage" in bad.profile, false);
  assert.equal("identity" in bad.profile, false);
});

test("detectActive recognises a freshly renewed session from its JWT identity", () => {
  const oldToken = makeJwt({ sub: "user_a" });
  const newToken = makeJwt({ sub: "user_a", iat: 999 });
  const otherToken = makeJwt({ sub: "user_b" });
  const cookiesA = [
    ...makeRailwayCookies("A"),
    { name: "token", value: oldToken, domain: ".railway.com", hostOnly: false, path: "/", secure: true, httpOnly: false, sameSite: "lax" },
  ];
  const state = addProfile(createEmptyState(), {
    name: "Compte 1",
    cookies: cookiesA,
    identity: "sub:user_a",
    now: NOW,
    id: "acc_a",
  }).state;
  const renewedCookiesA = [
    ...makeRailwayCookies("A-new"),
    { name: "token", value: newToken, domain: ".railway.com", hostOnly: false, path: "/", secure: true, httpOnly: false, sameSite: "lax" },
  ];
  assert.equal(detectActive(state, renewedCookiesA), "acc_a");
  const cookiesB = [
    ...makeRailwayCookies("B"),
    { name: "token", value: otherToken, domain: ".railway.com", hostOnly: false, path: "/", secure: true, httpOnly: false, sameSite: "lax" },
  ];
  assert.equal(detectActive(state, cookiesB), null);
});

test("normalizeState drops corrupted entries and keeps valid profiles", () => {
  const state = baseStateWithProfiles();
  const corrupted = {
    schemaVersion: 99,
    activeProfileId: "acc_b",
    profiles: [
      ...state.profiles,
      null,
      { id: "", name: "Sans id", cookies: makeCookies("C") },
      { id: "acc_c", name: "   ", cookies: makeCookies("C") },
      { id: "acc_d", name: "Sans cookies", cookies: [] },
      { id: "acc_a", name: "Doublon id", cookies: makeCookies("D") },
      { id: "acc_e", name: "compte 1", cookies: makeCookies("E") },
      { id: "acc_f", name: "Email invalide", email: "nope", cookies: makeCookies("F") },
    ],
  };
  const clean = normalizeState(corrupted);
  assert.deepEqual(
    clean.profiles.map((p) => p.id),
    ["acc_a", "acc_b", "acc_f"],
  );
  assert.equal(findProfile(clean, "acc_f").email, "");
  assert.equal(clean.activeProfileId, "acc_b");
  assert.equal(normalizeState(null).profiles.length, 0);
  assert.equal(normalizeState({ profiles: "nope" }).profiles.length, 0);
  assert.equal(normalizeState({ ...state, activeProfileId: "absent" }).activeProfileId, null);
});

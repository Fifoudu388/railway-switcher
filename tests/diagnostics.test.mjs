import test from "node:test";
import assert from "node:assert/strict";

import { summarizeLiveCookies } from "../lib/cookies.js";
import { buildDiagnostics } from "../lib/diagnostics.js";
import { normalizeState } from "../lib/store.js";
import {
  NOW,
  makeDisconnectedCookies,
  makeRailwayCookies,
} from "./helpers/fakes.mjs";

function validProfile() {
  return {
    id: "acc_a",
    name: "Compte 1",
    email: "a@exemple.com",
    cookies: [
      ...makeRailwayCookies("A"),
      {
        name: "token",
        value: "secret-token-value",
        domain: ".railway.com",
        hostOnly: false,
        path: "/",
        secure: true,
        httpOnly: false,
        sameSite: "lax",
      },
    ],
    identity: "sub:user_a",
    storage: {
      origins: {
        "https://railway.com": {
          local: { "rw.authenticated": "1", "secret-local-key": "secret-local-value" },
          session: { tab: "a" },
          indexedDB: [
            {
              name: "railway-db",
              version: 1,
              stores: [{ name: "kv", records: [{ key: "k", value: "secret-idb-value" }] }],
            },
            { name: "railway-other", version: 1, stores: [] },
          ],
        },
      },
    },
    createdAt: NOW - 20_000,
    updatedAt: NOW - 10_000,
  };
}

function corruptProfile() {
  return {
    id: "acc_old",
    name: "Compte 1 ancien",
    email: "botohe6061@celebgp.com",
    cookies: makeDisconnectedCookies(),
    createdAt: NOW - 30_000,
    updatedAt: NOW - 5_000,
  };
}

test("diagnostics report connection state, cookie names, domains, counts and storage without secret values", () => {
  const state = normalizeState({
    schemaVersion: 1,
    activeProfileId: "acc_a",
    profiles: [validProfile(), corruptProfile()],
  });
  const live = makeDisconnectedCookies();
  const liveSummary = summarizeLiveCookies(live, NOW);
  const diag = buildDiagnostics({ state, liveSummary, activeId: null, now: NOW });

  assert.equal(diag.connected, false);
  assert.equal(diag.liveCookieCount, 12);
  assert.equal(diag.liveSessionCookiePresent, false);
  assert.deepEqual(diag.liveSessionNames, []);
  assert.deepEqual(diag.liveDomains, [
    { domain: "backboard.railway.com", count: 2 },
    { domain: "railway.com", count: 10 },
  ]);
  assert.equal(diag.liveRwSession.name, "rw.session");
  assert.equal(diag.liveRwSession.present, false);
  assert.equal(diag.liveRwSession.domain, "backboard.railway.com");
  assert.equal(diag.liveRwSession.path, "/");
  assert.equal(diag.liveRwSessionSig.name, "rw.session.sig");
  assert.equal(diag.liveRwSessionSig.present, false);
  assert.ok(diag.warnings.some((warning) => /déconnecté/.test(warning)));
  assert.ok(diag.warnings.some((warning) => /rw\.session/.test(warning)));
  assert.equal(diag.activeProfileId, null);
  assert.equal(diag.profiles.length, 2);

  const valid = diag.profiles.find((profile) => profile.id === "acc_a");
  assert.equal(valid.isActive, false, "no profile is active while the browser is logged out");
  assert.equal(valid.validSession, true);
  assert.equal(valid.sessionState, "ok");
  assert.deepEqual(valid.sessionNames, ["rw.session", "rw.session.sig"]);
  assert.equal(valid.cookieCount, 5);
  assert.ok(valid.cookieDomains.some((entry) => entry.domain === "railway.com" && entry.count === 3));
  assert.ok(
    valid.cookieDomains.some((entry) => entry.domain === "backboard.railway.com" && entry.count === 2),
  );
  assert.equal(valid.updatedAt, NOW - 10_000);
  assert.equal(valid.storage.present, true);
  assert.deepEqual(valid.storage.origins, [
    {
      origin: "https://railway.com",
      localKeys: 2,
      sessionKeys: 1,
      indexedDBDatabases: 2,
      indexedDBRecords: 1,
    },
  ]);
  assert.equal(valid.storage.localKeys, 2);
  assert.equal(valid.storage.sessionKeys, 1);
  assert.equal(valid.storage.indexedDBRecords, 1);
  assert.deepEqual(valid.warnings, []);

  const corrupt = diag.profiles.find((profile) => profile.id === "acc_old");
  assert.equal(corrupt.validSession, false);
  assert.equal(corrupt.sessionState, "missing");
  assert.deepEqual(corrupt.sessionNames, []);
  assert.ok(corrupt.warnings.some((warning) => /Reconnexion requise/.test(warning)));
  assert.ok(corrupt.warnings.some((warning) => /Aucun stockage de site/.test(warning)));
  assert.equal(corrupt.storage.present, false);

  // Never expose cookie values, JWT identity, storage values or IDB values.
  const serialized = JSON.stringify(diag);
  for (const secret of [
    "rw-session-A",
    "rw-sig-A",
    "secret-token-value",
    "sub:user_a",
    "secret-local-value",
    "secret-idb-value",
    "datadog",
    "rafael@exemple.com",
    "gcl-au",
  ]) {
    assert.equal(serialized.includes(secret), false, `diagnostics leaked ${secret}`);
  }
});

test("diagnostics show a connected browser with a live session cookie name", () => {
  const state = normalizeState({
    schemaVersion: 1,
    activeProfileId: "acc_a",
    profiles: [validProfile()],
  });
  const liveSummary = summarizeLiveCookies(makeRailwayCookies("A"), NOW);
  const diag = buildDiagnostics({ state, liveSummary, activeId: "acc_a", now: NOW });
  assert.equal(diag.connected, true);
  assert.equal(diag.liveSessionCookiePresent, true);
  assert.deepEqual(diag.liveSessionNames, ["rw.session", "rw.session.sig"]);
  assert.equal(diag.liveRwSession.present, true);
  assert.equal(diag.liveRwSession.domain, "backboard.railway.com");
  assert.equal(diag.liveRwSession.path, "/");
  assert.equal(diag.liveRwSessionSig.present, true);
  assert.deepEqual(diag.warnings, []);
  assert.equal(diag.activeProfileId, "acc_a");
  assert.equal(diag.profiles[0].isActive, true);
});

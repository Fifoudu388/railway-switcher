// Regression tests based on the real cookies observed on railway.com on
// 18/12/2026 with a logged-in Chrome session. The real dashboard session is
// the host-only pair rw.session + rw.session.sig on backboard.railway.com
// (path "/"). The 12 other Railway cookies stay in the jar after logout, and
// rw.email-login-known / rw.email-login-known.sig are HttpOnly but not a
// session.

import test from "node:test";
import assert from "node:assert/strict";

import {
  isConnected,
  isNonSessionCookie,
  isRailwaySessionCookie,
  isSessionCookie,
  normalizeCookie,
  sessionCookies,
  summarizeLiveCookies,
} from "../lib/cookies.js";
import {
  addProfile,
  createEmptyState,
  findProfile,
  profileSessionState,
  updateProfileCookies,
} from "../lib/store.js";
import { buildDiagnostics } from "../lib/diagnostics.js";
import { createRailwayService, UserError } from "../lib/service.js";
import {
  NOW,
  createFakeCookies,
  createFakePageStorage,
  createFakeStorage,
  createFakeTabs,
  makeDisconnectedCookies,
  makeRealConnectedCookies,
} from "./helpers/fakes.mjs";

function setup({
  storage = createFakeStorage(),
  tabs = createFakeTabs([101, 202]),
  cookies = createFakeCookies(),
  pageStorage = null,
} = {}) {
  let clock = NOW;
  const service = createRailwayService({
    cookies,
    tabs,
    storage,
    pageStorage,
    now: () => clock,
  });
  return { service, cookies, tabs, storage, pageStorage };
}

function sessionValue(account) {
  return makeRealConnectedCookies(account).find((cookie) => cookie.name === "rw.session").value;
}

function sigValue(account) {
  return makeRealConnectedCookies(account).find((cookie) => cookie.name === "rw.session.sig").value;
}

async function setupTwoRealAccounts() {
  const pageStorage = createFakePageStorage({
    origins: {
      "https://railway.com": {
        local: { "rw.authenticated": "1" },
        session: {},
        indexedDB: [],
      },
    },
  });
  const env = setup({ pageStorage });
  for (const cookie of makeRealConnectedCookies("A")) env.cookies.add(cookie);
  const a = await env.service.addCurrentAccount({ name: "Compte 1", email: "a@exemple.com" });
  env.cookies.clear();
  for (const cookie of makeRealConnectedCookies("B")) env.cookies.add(cookie);
  const b = await env.service.addCurrentAccount({ name: "Compte 2", email: "b@exemple.com" });
  env.cookies.calls.set.length = 0;
  env.cookies.calls.remove.length = 0;
  env.tabs.calls.reload.length = 0;
  env.pageStorage.calls.restore.length = 0;
  return { ...env, a: a.profile, b: b.profile };
}

test("real connected jar: only rw.session + rw.session.sig count; rw.email-login-known is ignored", () => {
  const raw = makeRealConnectedCookies("A");
  assert.equal(raw.length, 14);
  const connected = raw.map(normalizeCookie);
  assert.equal(isConnected(connected, NOW), true);
  assert.deepEqual(
    sessionCookies(connected).map((cookie) => cookie.name),
    ["rw.session", "rw.session.sig"],
  );

  for (const name of [
    "rw.email-login-known",
    "rw.email-login-known.sig",
    "rw.authenticated",
    "rw.authenticated.sig",
  ]) {
    const cookie = connected.find((entry) => entry.name === name);
    assert.ok(cookie, `${name} must be part of the real jar`);
    assert.equal(isSessionCookie(cookie), false, `${name} must not be a session cookie`);
    assert.equal(isRailwaySessionCookie(cookie), false, `${name} must not be a session cookie`);
    assert.equal(isNonSessionCookie(cookie), true, `${name} must be classified as non-session`);
  }
  const emailKnown = connected.find((entry) => entry.name === "rw.email-login-known");
  assert.equal(emailKnown.httpOnly, true, "rw.email-login-known is HttpOnly in real Chrome");
  assert.equal(emailKnown.path, "/login/email");
  assert.equal(emailKnown.domain, "backboard.railway.com");
  assert.equal(emailKnown.hostOnly, true);

  const summary = summarizeLiveCookies(connected, NOW);
  assert.equal(summary.connected, true);
  assert.equal(summary.liveCount, 14);
  assert.equal(summary.sessionCount, 2);
  assert.deepEqual(summary.sessionNames, ["rw.session", "rw.session.sig"]);
  assert.equal(summary.rwSession.present, true);
  assert.equal(summary.rwSession.domain, "backboard.railway.com");
  assert.equal(summary.rwSession.path, "/");
  assert.equal(summary.rwSession.expired, false);
  assert.equal(summary.rwSessionSig.present, true);
  assert.equal(summary.rwSessionSig.domain, "backboard.railway.com");
  assert.equal(summary.rwSessionSig.path, "/");
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(sessionValue("A")), false, "no cookie value in summary");
  assert.equal(serialized.includes(sigValue("A")), false, "no cookie value in summary");
  assert.equal(serialized.includes("rafael@exemple.com"), false, "no cookie value in summary");
});

test("real logged-out jar (12 remaining cookies): disconnected, no session cookie, cannot be saved", () => {
  const raw = makeDisconnectedCookies();
  assert.equal(raw.length, 12, "exactly the 12 cookies seen after logout");
  const disconnected = raw.map(normalizeCookie);
  assert.equal(isConnected(disconnected, NOW), false);
  assert.deepEqual(sessionCookies(disconnected), []);

  const summary = summarizeLiveCookies(disconnected, NOW);
  assert.equal(summary.connected, false);
  assert.equal(summary.liveCount, 12);
  assert.equal(summary.sessionCount, 0);
  assert.deepEqual(summary.sessionNames, []);
  assert.equal(summary.rwSession.present, false);
  assert.equal(summary.rwSession.domain, "backboard.railway.com");
  assert.equal(summary.rwSession.path, "/");
  assert.equal(summary.rwSessionSig.present, false);
  assert.equal(summary.hasAuthenticatedMarker, true);

  assert.throws(
    () => addProfile(createEmptyState(), { name: "Déconnecté", cookies: disconnected }),
    /Aucune session Railway active/,
  );
  const added = addProfile(createEmptyState(), {
    name: "Compte 1",
    cookies: makeRealConnectedCookies("A"),
    now: NOW,
    id: "acc_a",
  });
  assert.throws(
    () => updateProfileCookies(added.state, "acc_a", disconnected, NOW + 1000),
    /Aucune session Railway active/,
  );
  const kept = findProfile(added.state, "acc_a");
  assert.equal(kept.updatedAt, added.profile.updatedAt);
  assert.equal(profileSessionState(kept, NOW), "ok");

  const diag = buildDiagnostics({
    state: added.state,
    liveSummary: summary,
    activeId: null,
    now: NOW,
  });
  assert.equal(diag.connected, false);
  assert.equal(diag.liveRwSession.present, false);
  assert.equal(diag.liveRwSessionSig.present, false);
  assert.ok(diag.warnings.some((warning) => /rw\.session/.test(warning)));
});

test("update is refused on the real logged-out jar and the stored profile stays intact", async () => {
  const { service, cookies, storage } = setup();
  for (const cookie of makeRealConnectedCookies("A")) cookies.add(cookie);
  const added = await service.addCurrentAccount({ name: "Compte 1", email: "a@exemple.com" });
  const before = structuredClone(storage.peek());
  const beforeProfile = structuredClone(findProfile(before, added.profile.id));
  const writesBefore = storage.calls.write;

  cookies.clear();
  for (const cookie of makeDisconnectedCookies()) cookies.add(cookie);

  await assert.rejects(
    () => service.updateActiveAccount(),
    (error) =>
      error instanceof UserError &&
      /déconnecté/.test(error.message) &&
      /rw\.session/.test(error.message) &&
      /Aucun profil n'a été modifié/.test(error.message),
  );
  await assert.rejects(
    () => service.updateAccountCookies(added.profile.id),
    (error) =>
      error instanceof UserError &&
      /déconnecté/.test(error.message) &&
      /rw\.session/.test(error.message) &&
      /n'a pas été modifié/.test(error.message),
  );
  await assert.rejects(
    () => service.addCurrentAccount({ name: "Compte 2" }),
    (error) => error instanceof UserError && /déconnecté/.test(error.message),
  );

  assert.equal(storage.calls.write, writesBefore, "storage must not be written");
  assert.deepEqual(storage.peek(), before);
  assert.deepEqual(findProfile(storage.peek(), added.profile.id), beforeProfile);
  assert.equal(profileSessionState(findProfile(storage.peek(), added.profile.id), NOW), "ok");

  const sync = await service.syncActive();
  assert.equal(sync.activeId, null);
  assert.equal(sync.liveCount, 12);
  assert.equal(sync.liveSummary.connected, false);
  assert.equal(sync.liveSummary.sessionCount, 0);
  assert.deepEqual(sync.liveSummary.sessionNames, []);
});

test("switch with real jars succeeds only when rw.session and rw.session.sig are read back with the exact values", async () => {
  const { service, cookies, tabs, storage, pageStorage, a, b } = await setupTwoRealAccounts();
  assert.equal(profileSessionState(a, NOW), "ok");
  assert.equal(profileSessionState(b, NOW), "ok");

  const result = await service.switchTo(a.id);
  assert.equal(result.liveSummary.connected, true);
  assert.equal(result.liveSummary.rwSession.present, true);
  assert.equal(result.liveSummary.rwSessionSig.present, true);
  assert.equal(cookies.find("rw.session", "backboard.railway.com")[0].value, sessionValue("A"));
  assert.equal(cookies.find("rw.session.sig", "backboard.railway.com")[0].value, sigValue("A"));
  const emailKnown = cookies.find("rw.email-login-known", "backboard.railway.com")[0];
  assert.equal(emailKnown.path, "/login/email");
  assert.equal(emailKnown.value, "rafael@exemple.com");
  assert.equal(storage.peek().activeProfileId, a.id);
  assert.equal(pageStorage.calls.restore.length, 1);
  assert.equal(tabs.calls.reload.length, 2);
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://backboard.railway.com/login/email"));
});

test("switch fails without reload and restores the previous real session when rw.session or its signature is missing or altered", async () => {
  {
    const { service, cookies, tabs, storage, pageStorage, a, b } = await setupTwoRealAccounts();
    cookies.failures.drop.add(`rw.session=${sessionValue("A")}`);
    await assert.rejects(
      () => service.switchTo(a.id),
      (error) =>
        error instanceof UserError &&
        /n'a pas pu être vérifiée/.test(error.message) &&
        /rw\.session/.test(error.message) &&
        /n'a pas été rechargé/.test(error.message),
    );
    assert.equal(tabs.calls.reload.length, 0);
    assert.equal(pageStorage.calls.restore.length, 0);
    assert.equal(storage.peek().activeProfileId, b.id);
    assert.equal(cookies.find("rw.session", "backboard.railway.com")[0].value, sessionValue("B"));
    assert.equal(cookies.find("rw.session.sig", "backboard.railway.com")[0].value, sigValue("B"));
    assert.equal(
      findProfile(storage.peek(), a.id).cookies.find((c) => c.name === "rw.session").value,
      sessionValue("A"),
    );
  }
  {
    const { service, cookies, tabs, storage, a, b } = await setupTwoRealAccounts();
    cookies.failures.setNull.add(`rw.session.sig=${sigValue("A")}`);
    await assert.rejects(
      () => service.switchTo(a.id),
      (error) =>
        error instanceof UserError &&
        /n'a pas pu être vérifiée/.test(error.message) &&
        /rw\.session\.sig/.test(error.message),
    );
    assert.equal(tabs.calls.reload.length, 0);
    assert.equal(storage.peek().activeProfileId, b.id);
    assert.equal(cookies.find("rw.session", "backboard.railway.com")[0].value, sessionValue("B"));
    assert.equal(cookies.find("rw.session.sig", "backboard.railway.com")[0].value, sigValue("B"));
  }
  {
    const { service, cookies, tabs, storage, a, b } = await setupTwoRealAccounts();
    cookies.failures.alter.set(`rw.session=${sessionValue("A")}`, "valeur-differentes");
    await assert.rejects(
      () => service.switchTo(a.id),
      (error) =>
        error instanceof UserError &&
        /n'a pas pu être vérifiée/.test(error.message) &&
        /rw\.session/.test(error.message),
    );
    assert.equal(tabs.calls.reload.length, 0);
    assert.equal(storage.peek().activeProfileId, b.id);
    assert.equal(cookies.find("rw.session", "backboard.railway.com")[0].value, sessionValue("B"));
  }
});

test("a failed rollback keeps every stored profile intact and explains that the previous session must be restored by logging in", async () => {
  const { service, cookies, tabs, storage, pageStorage, a, b } = await setupTwoRealAccounts();
  const before = structuredClone(storage.peek());
  const originalSet = cookies.set.bind(cookies);
  cookies.set = async (details) => {
    if (details.value === sessionValue("A") || details.value === sigValue("A")) return null;
    if (details.value === sessionValue("B")) throw new Error("restauration refusée");
    return originalSet(details);
  };

  await assert.rejects(
    () => service.switchTo(a.id),
    (error) =>
      error instanceof UserError &&
      /n'a pas pu être vérifiée/.test(error.message) &&
      /n'a pas pu être entièrement restaurée/.test(error.message) &&
      /reconnectez-vous/.test(error.message),
  );
  assert.equal(tabs.calls.reload.length, 0, "no tab may be reloaded");
  assert.equal(pageStorage.calls.restore.length, 0, "target site storage must not be restored");
  assert.deepEqual(storage.peek(), before, "no profile may be modified or erased");
  assert.equal(storage.peek().activeProfileId, b.id);
  assert.equal(
    findProfile(storage.peek(), b.id).cookies.find((c) => c.name === "rw.session").value,
    sessionValue("B"),
  );
});

test("getLiveCookies reads explicit URLs so host-only backboard cookies are captured", async () => {
  const cookies = createFakeCookies(makeRealConnectedCookies("A"));
  const originalGetAll = cookies.getAll.bind(cookies);
  cookies.getAll = async (details) => {
    cookies.calls.getAll.push(structuredClone(details));
    if (details.url === "https://backboard.railway.com/") return originalGetAll(details);
    if (details.url === "https://backboard.railway.com/login/email") {
      return (await originalGetAll(details)).filter((cookie) => cookie.path === "/login/email");
    }
    if (details.domain) return [];
    return [];
  };
  const { service } = setup({ cookies });
  const live = await service.getLiveCookies();
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://railway.com/"));
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://backboard.railway.com/"));
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://backboard.railway.com/login/email"));
  const session = live.find((cookie) => cookie.name === "rw.session");
  assert.ok(session, "rw.session must be captured through the backboard URL lookup");
  assert.equal(session.hostOnly, true);
  assert.equal(session.domain, "backboard.railway.com");
  assert.equal(session.path, "/");
  assert.ok(live.find((cookie) => cookie.name === "rw.session.sig"));
  assert.ok(live.find((cookie) => cookie.name === "rw.email-login-known"));
  assert.equal(isConnected(live, NOW), true);
});

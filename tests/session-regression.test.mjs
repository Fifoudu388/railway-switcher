import test from "node:test";
import assert from "node:assert/strict";

import { detectActive, findProfile, isProfileExpired, profileSessionState } from "../lib/store.js";
import { buildDiagnostics } from "../lib/diagnostics.js";
import { createRailwayService, UserError } from "../lib/service.js";
import {
  NOW,
  createFakeCookies,
  createFakePageStorage,
  createFakeStorage,
  createFakeTabs,
  makeDisconnectedCookies,
  makeRailwayCookies,
} from "./helpers/fakes.mjs";

function makeStorageSnapshot(mark) {
  return {
    origins: {
      "https://railway.com": {
        local: { "rw.authenticated": "1", last: mark },
        session: { tab: mark },
        indexedDB: [
          {
            name: "railway-db",
            version: 1,
            stores: [
              {
                name: "kv",
                keyPath: null,
                autoIncrement: false,
                indexes: [],
                records: [{ key: mark, value: { __rw: "object", v: [["mark", mark]] } }],
              },
            ],
          },
        ],
      },
    },
  };
}

function setup({
  storage = createFakeStorage(),
  tabs = createFakeTabs(),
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
  return {
    service,
    cookies,
    tabs,
    storage,
    pageStorage,
    advance(ms) {
      clock += ms;
    },
  };
}

async function setupTwoAccounts({ pageStorage = null } = {}) {
  const cookies = createFakeCookies();
  const tabs = createFakeTabs([11, 22]);
  const storage = createFakeStorage();
  const env = setup({ cookies, tabs, storage, pageStorage });
  for (const cookie of makeRailwayCookies("A")) cookies.add(cookie);
  const a = await env.service.addCurrentAccount({ name: "Compte 1", email: "a@exemple.com" });
  cookies.clear();
  for (const cookie of makeRailwayCookies("B")) cookies.add(cookie);
  const b = await env.service.addCurrentAccount({ name: "Compte 2", email: "b@exemple.com" });
  return { ...env, a: a.profile, b: b.profile };
}

test("a logged-out real jar with 12 non-session cookies is detected as disconnected", async () => {
  const { service, cookies, storage, a } = await setupTwoAccounts();
  cookies.clear();
  const realLoggedOut = makeDisconnectedCookies();
  for (const cookie of realLoggedOut) cookies.add(cookie);

  const stateBefore = await service.getState();
  assert.equal(profileSessionState(findProfile(stateBefore, a.id), NOW), "ok");
  assert.equal(detectActive(stateBefore, realLoggedOut), null);

  const sync = await service.syncActive();
  assert.equal(sync.activeId, null);
  assert.equal(sync.liveCount, 12);
  assert.equal(sync.liveSummary.connected, false);
  assert.equal(sync.liveSummary.sessionCount, 0);
  assert.deepEqual(sync.liveSummary.sessionNames, []);
  assert.equal(sync.liveSummary.rwSession.present, false);
  assert.equal(sync.liveSummary.rwSessionSig.present, false);
  assert.equal(sync.state.activeProfileId, null);
  assert.equal(storage.peek().activeProfileId, null);
  assert.equal(storage.peek().profiles.length, 2);
});

test("updating a profile is refused when Railway is logged out and leaves the profile intact", async () => {
  const { service, cookies, storage, a, b } = await setupTwoAccounts();
  const before = structuredClone(storage.peek());
  const beforeProfile = findProfile(before, a.id);
  cookies.clear();
  for (const cookie of makeDisconnectedCookies()) cookies.add(cookie);
  const writesBefore = storage.calls.write;

  await assert.rejects(
    () => service.updateActiveAccount(),
    (error) =>
      error instanceof UserError &&
      /déconnecté/.test(error.message) &&
      /Aucun profil n'a été modifié/.test(error.message),
  );
  await assert.rejects(
    () => service.updateAccountCookies(a.id),
    (error) =>
      error instanceof UserError &&
      /déconnecté/.test(error.message) &&
      /n'a pas été modifié/.test(error.message),
  );
  await assert.rejects(
    () => service.updateAccountCookies("inconnu"),
    (error) => error instanceof UserError && /introuvable/.test(error.message),
  );
  await assert.rejects(
    () => service.addCurrentAccount({ name: "Compte 3" }),
    (error) => error instanceof UserError && /déconnecté/.test(error.message),
  );

  assert.equal(storage.calls.write, writesBefore, "storage must not be written");
  assert.deepEqual(storage.peek(), before);
  assert.deepEqual(findProfile(storage.peek(), a.id), beforeProfile);
  assert.equal(findProfile(storage.peek(), a.id).updatedAt, beforeProfile.updatedAt);
  assert.equal(findProfile(storage.peek(), b.id).updatedAt, findProfile(before, b.id).updatedAt);
  assert.equal(storage.peek().profiles.length, 2);
});

test("a legacy profile with no real session cookie is flagged, cannot be switched, and can be repaired after a real login", async () => {
  const legacy = {
    schemaVersion: 1,
    activeProfileId: "acc_old",
    profiles: [
      {
        id: "acc_old",
        name: "Compte 1",
        email: "botohe6061@celebgp.com",
        cookies: makeDisconnectedCookies(),
        createdAt: NOW - 10_000,
        updatedAt: NOW - 5_000,
      },
    ],
  };
  const storage = createFakeStorage(legacy);
  const cookies = createFakeCookies(makeDisconnectedCookies());
  const tabs = createFakeTabs([11, 22]);
  const pageStorage = createFakePageStorage(makeStorageSnapshot("new"));
  const { service } = setup({ storage, cookies, tabs, pageStorage });

  const sync = await service.syncActive();
  assert.equal(sync.activeId, null);
  assert.equal(sync.liveSummary.connected, false);
  assert.equal(sync.state.activeProfileId, null);
  const storedProfile = findProfile(sync.state, "acc_old");
  assert.equal(storedProfile.cookies.length, 12);
  assert.equal(profileSessionState(storedProfile, NOW), "missing");
  assert.equal(isProfileExpired(storedProfile, NOW), true);

  const diag = buildDiagnostics({
    state: sync.state,
    liveSummary: sync.liveSummary,
    activeId: sync.activeId,
    now: NOW,
  });
  assert.equal(diag.profiles[0].validSession, false);
  assert.equal(diag.profiles[0].sessionState, "missing");
  assert.ok(diag.profiles[0].warnings.some((warning) => /Reconnexion requise/.test(warning)));

  // Switching to the corrupted profile must not remove or install anything.
  cookies.calls.remove.length = 0;
  cookies.calls.set.length = 0;
  tabs.calls.reload.length = 0;
  await assert.rejects(
    () => service.switchTo("acc_old"),
    (error) => error instanceof UserError && /aucun cookie de session/.test(error.message),
  );
  assert.equal(cookies.calls.remove.length, 0);
  assert.equal(cookies.calls.set.length, 0);
  assert.equal(tabs.calls.reload.length, 0);

  // Rafael logs in again normally, then updates the profile: it is repaired.
  cookies.clear();
  for (const cookie of makeRailwayCookies("fresh")) cookies.add(cookie);
  const repaired = await service.updateAccountCookies("acc_old");
  assert.equal(repaired.profile.id, "acc_old");
  assert.equal(profileSessionState(repaired.profile, NOW), "ok");
  assert.equal(repaired.state.activeProfileId, "acc_old");
  assert.equal(repaired.liveSummary.connected, true);
  assert.equal(repaired.state.profiles.length, 1, "the legacy profile is updated, not duplicated");
  assert.equal(
    repaired.profile.cookies.find((c) => c.name === "rw.session").value,
    "rw-session-fresh",
  );
  assert.deepEqual(repaired.profile.storage, makeStorageSnapshot("new"));
});

test("switchTo fails without reloading and restores the previous session when the session cookie is silently dropped", async () => {
  const pageStorage = createFakePageStorage(makeStorageSnapshot("A"));
  const { service, cookies, tabs, storage, a, b } = await setupTwoAccounts({ pageStorage });
  cookies.calls.set.length = 0;
  cookies.calls.remove.length = 0;
  tabs.calls.reload.length = 0;
  pageStorage.calls.restore.length = 0;
  cookies.failures.drop.add("rw.session=rw-session-A");

  await assert.rejects(
    () => service.switchTo(a.id),
    (error) =>
      error instanceof UserError &&
      /n'a pas pu être vérifiée/.test(error.message) &&
      /rw\.session/.test(error.message) &&
      /n'a pas été rechargé/.test(error.message),
  );

  assert.equal(tabs.calls.reload.length, 0, "no tab may be reloaded on failure");
  assert.equal(pageStorage.calls.restore.length, 0, "target storage must not be restored on failure");
  assert.equal(storage.peek().activeProfileId, b.id);
  assert.equal(
    findProfile(storage.peek(), a.id).cookies.find((c) => c.name === "rw.session").value,
    "rw-session-A",
    "the target profile must stay untouched",
  );
  const live = await service.getLiveCookies();
  assert.equal(live.find((c) => c.name === "rw.session").value, "rw-session-B");
  assert.equal(live.find((c) => c.name === "rw.session.sig").value, "rw-sig-B");
  assert.equal(live.some((c) => c.value === "rw-session-A"), false);
});

test("switchTo fails when the session cookie comes back with a different value or is refused", async () => {
  {
    const { service, cookies, tabs, storage, a, b } = await setupTwoAccounts();
    tabs.calls.reload.length = 0;
    cookies.failures.alter.set("rw.session=rw-session-A", "altered-value");
    await assert.rejects(
      () => service.switchTo(a.id),
      (error) => error instanceof UserError && /cookie de session/.test(error.message),
    );
    assert.equal(tabs.calls.reload.length, 0);
    assert.equal(storage.peek().activeProfileId, b.id);
    const live = await service.getLiveCookies();
    assert.equal(live.find((c) => c.name === "rw.session").value, "rw-session-B");
  }
  {
    const { service, cookies, tabs, storage, a, b } = await setupTwoAccounts();
    tabs.calls.reload.length = 0;
    cookies.failures.setNull.add("rw.session=rw-session-A");
    await assert.rejects(
      () => service.switchTo(a.id),
      (error) => error instanceof UserError && /n'a pas pu être vérifiée/.test(error.message),
    );
    assert.equal(tabs.calls.reload.length, 0);
    assert.equal(storage.peek().activeProfileId, b.id);
    const live = await service.getLiveCookies();
    assert.equal(live.find((c) => c.name === "rw.session").value, "rw-session-B");
  }
});

test("switchTo refuses to switch to the account that is already active", async () => {
  const { service, cookies, tabs, b } = await setupTwoAccounts();
  cookies.calls.set.length = 0;
  cookies.calls.remove.length = 0;
  tabs.calls.reload.length = 0;

  await assert.rejects(
    () => service.switchTo(b.id),
    (error) => error instanceof UserError && /déjà actif/.test(error.message),
  );
  assert.equal(cookies.calls.remove.length, 0);
  assert.equal(cookies.calls.set.length, 0);
  assert.equal(tabs.calls.reload.length, 0);
  assert.equal((await service.syncActive()).activeId, b.id);
});

test("switchTo reads cookies back and restores site storage before reloading the tab", async () => {
  const pageStorage = createFakePageStorage(makeStorageSnapshot("B"));
  const { service, cookies, tabs, a } = await setupTwoAccounts({ pageStorage });
  const events = [];

  const originalSet = cookies.set.bind(cookies);
  cookies.set = async (details) => {
    events.push(`set:${details.name}`);
    return originalSet(details);
  };
  const originalRemove = cookies.remove.bind(cookies);
  cookies.remove = async (details) => {
    events.push(`remove:${details.name}`);
    return originalRemove(details);
  };
  const originalGetAll = cookies.getAll.bind(cookies);
  cookies.getAll = async (details) => {
    events.push("getAll");
    return originalGetAll(details);
  };
  const originalRestore = pageStorage.restore.bind(pageStorage);
  pageStorage.restore = async (snapshot) => {
    events.push("restore");
    return originalRestore(snapshot);
  };
  const originalReload = tabs.reload.bind(tabs);
  tabs.reload = async (id) => {
    events.push("reload");
    return originalReload(id);
  };

  const result = await service.switchTo(a.id);
  assert.equal(result.liveSummary.connected, true);
  const restoreIndex = events.indexOf("restore");
  const reloadIndex = events.indexOf("reload");
  assert.ok(restoreIndex >= 0, "site storage must be restored");
  assert.ok(reloadIndex > restoreIndex, "reload must happen after site storage restore");

  const readbackIndex = events.lastIndexOf("getAll", restoreIndex);
  assert.ok(readbackIndex >= 0, "cookies must be read back after installation");
  const setIndexes = events
    .map((event, index) => (event.startsWith("set:") ? index : -1))
    .filter((index) => index >= 0);
  assert.ok(setIndexes.length > 0);
  assert.ok(Math.max(...setIndexes) < readbackIndex, "all sets must finish before the readback");
  assert.ok(
    events.slice(readbackIndex, restoreIndex).every((event) => event === "getAll"),
    "readback must happen before restoring storage",
  );
  assert.equal(pageStorage.calls.restore.length, 1);
  assert.deepEqual(pageStorage.calls.restore[0], makeStorageSnapshot("B"));
});

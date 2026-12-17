import test from "node:test";
import assert from "node:assert/strict";

import { createRailwayService, UserError } from "../lib/service.js";
import { findProfile } from "../lib/store.js";
import {
  NOW,
  createFakeCookies,
  createFakePageStorage,
  createFakeStorage,
  createFakeTabs,
  makeCookies,
  makeJwt,
  makeRailwayCookies,
} from "./helpers/fakes.mjs";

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

function storageSnapshot(mark) {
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

test("addCurrentAccount captures site storage and a stable JWT identity", async () => {
  const cookies = createFakeCookies([
    ...makeRailwayCookies("A"),
    {
      name: "token",
      value: makeJwt({ sub: "user_a" }),
      domain: ".railway.com",
      hostOnly: false,
      path: "/",
      secure: true,
      httpOnly: false,
      sameSite: "lax",
    },
  ]);
  const pageStorage = createFakePageStorage(storageSnapshot("A"));
  pageStorage.captureWarnings.push("Stockage du site non capturé.");
  const { service } = setup({ cookies, pageStorage });

  const result = await service.addCurrentAccount({ name: "Compte 1" });
  assert.equal(pageStorage.calls.capture, 1);
  assert.deepEqual(result.profile.storage, storageSnapshot("A"));
  assert.equal(result.profile.identity, "sub:user_a");
  assert.deepEqual(result.storageWarnings, ["Stockage du site non capturé."]);
  assert.equal(result.state.profiles[0].storage.origins["https://railway.com"].local["rw.authenticated"], "1");
});

test("switchTo captures the leaving account's site storage and restores the target's before reload", async () => {
  const cookies = createFakeCookies();
  const tabs = createFakeTabs([11, 22]);
  const pageStorage = createFakePageStorage(storageSnapshot("A"));
  const { service, storage } = setup({ cookies, tabs, pageStorage });

  for (const cookie of makeRailwayCookies("A")) cookies.add(cookie);
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  assert.deepEqual(a.profile.storage, storageSnapshot("A"));

  cookies.clear();
  for (const cookie of makeRailwayCookies("B")) cookies.add(cookie);
  pageStorage.setSnapshot(storageSnapshot("B"));
  const b = await service.addCurrentAccount({ name: "Compte 2" });

  // The leaving account B changed its storage while browsing.
  pageStorage.setSnapshot(storageSnapshot("B-new"));
  pageStorage.calls.restore.length = 0;
  tabs.calls.reload.length = 0;
  const result = await service.switchTo(a.profile.id);

  assert.equal(result.storageWarnings.length, 0);
  assert.deepEqual(result.failures, []);
  // B's freshest storage was saved into profile B.
  assert.deepEqual(findProfile(storage.peek(), b.profile.id).storage, storageSnapshot("B-new"));
  // A's storage snapshot was restored into the Railway tab.
  assert.equal(pageStorage.calls.restore.length, 1);
  assert.deepEqual(pageStorage.calls.restore[0], storageSnapshot("A"));
  assert.equal(result.reloadedTabs, 2);
  assert.deepEqual(tabs.calls.reload, [11, 22]);
  // A's cookies are installed and A is detected again.
  assert.equal(
    cookies.find("rw.session", "backboard.railway.com")[0].value,
    "rw-session-A",
  );
  assert.equal((await service.syncActive()).activeId, a.profile.id);
});

test("switchTo reloads only Railway dashboard tabs, never apps hosted on up.railway.app or look-alike domains", async () => {
  const cookies = createFakeCookies();
  const tabs = createFakeTabs([
    { id: 11, url: "https://railway.com/dashboard" },
    { id: 22, url: "https://railway.app/project/abc" },
    { id: 33, url: "https://tk-cdn-production.up.railway.app/assets/app.js" },
    { id: 44, url: "https://backboard.railway.com/graphql/v2" },
    { id: 55, url: "https://railway.com.evil.test/dashboard" },
    { id: 56, url: "https://evilrailway.com/railway.com" },
    { id: 57, url: "https://up.railway.app/" },
    { id: 66, url: "http://railway.com/" },
    { id: 77 },
  ]);
  const { service } = setup({ cookies, tabs });

  for (const cookie of makeRailwayCookies("A")) cookies.add(cookie);
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeRailwayCookies("B")) cookies.add(cookie);
  await service.addCurrentAccount({ name: "Compte 2" });

  tabs.calls.reload.length = 0;
  const result = await service.switchTo(a.profile.id);
  assert.equal(result.reloadedTabs, 3);
  assert.deepEqual(tabs.calls.reload, [11, 22, 44]);
  const reloaded = new Set(tabs.calls.reload);
  for (const id of [33, 55, 56, 57, 66, 77]) {
    assert.equal(reloaded.has(id), false, `tab ${id} must not be reloaded`);
  }
});

test("switchTo treats a null cookie result as a refusal and rolls back when all cookies fail", async () => {
  const cookies = createFakeCookies();
  const tabs = createFakeTabs([11, 22]);
  const { service, storage } = setup({ cookies, tabs });

  for (const cookie of makeCookies("A")) cookies.add(cookie);
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  const b = await service.addCurrentAccount({ name: "Compte 2" });

  const originalSet = cookies.set.bind(cookies);
  cookies.set = async (details) => {
    if (String(details.value).endsWith("-A")) return null;
    return originalSet(details);
  };
  tabs.calls.reload.length = 0;
  await assert.rejects(
    () => service.switchTo(a.profile.id),
    (error) => error instanceof UserError && /Aucun cookie du compte « Compte 1 »/.test(error.message),
  );
  // B's session was restored and nothing was reloaded.
  const live = await service.getLiveCookies();
  assert.ok(live.some((c) => c.value === "session-B"));
  assert.ok(live.some((c) => c.value === "legacy-B"));
  assert.equal(storage.peek().activeProfileId, b.profile.id);
  assert.equal(tabs.calls.reload.length, 0);
});

test("switchTo reports a cookie that chrome.cookies.set refused with null", async () => {
  const cookies = createFakeCookies();
  const { service } = setup({ cookies });
  for (const cookie of makeRailwayCookies("A")) cookies.add(cookie);
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeRailwayCookies("B")) cookies.add(cookie);
  await service.addCurrentAccount({ name: "Compte 2" });

  cookies.failures.setNull.add("railway_locale");
  const result = await service.switchTo(a.profile.id);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /railway_locale/);
  assert.match(result.failures[0], /refusé par Chrome/);
  assert.equal(cookies.find("rw.session", "backboard.railway.com")[0].value, "rw-session-A");
});

test("updateAccountCookies refreshes site storage and identity after a manual re-login", async () => {
  const cookies = createFakeCookies();
  for (const cookie of makeRailwayCookies("A")) cookies.add(cookie);
  const pageStorage = createFakePageStorage(storageSnapshot("A"));
  const { service, storage } = setup({ cookies, pageStorage });
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  assert.equal(a.profile.identity, undefined);

  // Railway renewed the session: the old profile is no longer detected.
  cookies.clear();
  for (const cookie of makeRailwayCookies("A-new")) cookies.add(cookie);
  cookies.add({
    name: "token",
    value: makeJwt({ sub: "user_a", iat: 42 }),
    domain: ".railway.com",
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
  });
  pageStorage.setSnapshot(storageSnapshot("A-new"));
  assert.equal((await service.syncActive()).activeId, null);

  const updated = await service.updateAccountCookies(a.profile.id);
  assert.equal(updated.profile.id, a.profile.id);
  assert.equal(updated.profile.identity, "sub:user_a");
  assert.deepEqual(updated.profile.storage, storageSnapshot("A-new"));
  assert.equal(storage.peek().activeProfileId, a.profile.id);
  assert.equal((await service.syncActive()).activeId, a.profile.id);
});

test("updateAccountCookies still refuses to overwrite a profile when another saved account's renewed session is live", async () => {
  const cookies = createFakeCookies();
  for (const cookie of makeRailwayCookies("A")) cookies.add(cookie);
  cookies.add({
    name: "token",
    value: makeJwt({ sub: "user_a" }),
    domain: ".railway.com",
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
  });
  const { service, storage } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeRailwayCookies("B")) cookies.add(cookie);
  cookies.add({
    name: "token",
    value: makeJwt({ sub: "user_b" }),
    domain: ".railway.com",
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
  });
  await service.addCurrentAccount({ name: "Compte 2" });

  // Account B logs in again: cookie values change, only its JWT identity is stable.
  cookies.clear();
  for (const cookie of makeRailwayCookies("B-renewed")) cookies.add(cookie);
  cookies.add({
    name: "token",
    value: makeJwt({ sub: "user_b", iat: 99 }),
    domain: ".railway.com",
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
  });

  await assert.rejects(
    () => service.updateAccountCookies(a.profile.id),
    (error) => error instanceof UserError && /correspond au compte « Compte 2 »/.test(error.message),
  );
  assert.equal(storage.peek().profiles[0].cookies.find((c) => c.name === "rw.session").value, "rw-session-A");
});

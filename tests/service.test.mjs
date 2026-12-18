import test from "node:test";
import assert from "node:assert/strict";

import { RAILWAY_TAB_PATTERNS } from "../lib/cookies.js";
import { createRailwayService, UserError } from "../lib/service.js";
import { findProfile } from "../lib/store.js";
import {
  NOW,
  NOW_SEC,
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

test("getLiveCookies reads both domains, keeps HttpOnly cookies and drops app hosting cookies", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service } = setup({ cookies });
  const live = await service.getLiveCookies();
  assert.ok(cookies.calls.getAll.some((d) => d.domain === "railway.com"));
  assert.ok(cookies.calls.getAll.some((d) => d.domain === "railway.app"));
  assert.deepEqual(
    live.map((c) => `${c.domain}|${c.name}|${c.value}`).sort(),
    [
      ".railway.com|railway_prefs|theme-A",
      "backboard.railway.com|rw.session.sig|sig-A",
      "backboard.railway.com|rw.session|session-A",
    ].sort(),
  );
  assert.equal(live.find((c) => c.name === "rw.session" && c.domain === "backboard.railway.com").httpOnly, true);
  assert.equal(
    live.find((c) => c.name === "rw.session" && c.domain === "backboard.railway.com").hostOnly,
    true,
  );
  // Explicit URL lookups cover the API host and the /login/email cookie path.
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://railway.com/"));
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://backboard.railway.com/"));
  assert.ok(cookies.calls.getAll.some((d) => d.url === "https://backboard.railway.com/login/email"));
});

test("addCurrentAccount captures the current session and marks it active", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service, storage } = setup({ cookies });

  const result = await service.addCurrentAccount({ name: "Compte 1", email: "a@exemple.com" });
  assert.equal(result.profile.name, "Compte 1");
  assert.equal(result.profile.email, "a@exemple.com");
  assert.equal(result.profile.cookies.length, 3);
  const saved = storage.peek();
  assert.equal(saved.profiles.length, 1);
  assert.equal(saved.activeProfileId, result.profile.id);
  // Only local storage is used.
  assert.equal(storage.calls.write, 1);
});

test("addCurrentAccount refuses when no Railway cookie exists", async () => {
  const { service, storage } = setup();
  await assert.rejects(
    () => service.addCurrentAccount({ name: "Compte 1" }),
    (error) => error instanceof UserError && /Aucun cookie Railway trouvé/.test(error.message),
  );
  assert.equal(storage.peek(), null);
});

test("addCurrentAccount converts validation errors into user errors", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service } = setup({ cookies });
  await assert.rejects(
    () => service.addCurrentAccount({ name: "  " }),
    (error) => error instanceof UserError && /Donnez un nom/.test(error.message),
  );
  await service.addCurrentAccount({ name: "Compte 1" });
  await assert.rejects(
    () => service.addCurrentAccount({ name: "Compte 1" }),
    (error) => error instanceof UserError && /existe déjà|s'appelle déjà/.test(error.message),
  );
  await assert.rejects(
    () => service.addCurrentAccount({ name: "Autre nom" }),
    (error) => error instanceof UserError && /correspondent déjà/.test(error.message),
  );
});

test("syncActive recognises the live account and remembers it", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service, storage } = setup({ cookies });
  const added = await service.addCurrentAccount({ name: "Compte 1" });

  let sync = await service.syncActive();
  assert.equal(sync.activeId, added.profile.id);

  // Swap the live session to an unknown account: nothing is detected.
  cookies.clear();
  for (const cookie of makeCookies("Z")) cookies.add(cookie);
  sync = await service.syncActive();
  assert.equal(sync.activeId, null);
  assert.equal(storage.peek().activeProfileId, null);
  assert.equal(storage.peek().profiles.length, 1);
});

test("switchTo saves the leaving account, removes its cookies, installs the target and reloads tabs", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const tabs = createFakeTabs([11, 22, 33]);
  const { service, storage } = setup({ cookies, tabs });

  const a = await service.addCurrentAccount({ name: "Compte 1", email: "a@exemple.com" });

  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  const b = await service.addCurrentAccount({ name: "Compte 2", email: "b@exemple.com" });

  // Railway refreshed one cookie of the active account B before the switch.
  cookies.add({ ...makeCookies("B")[2], value: "theme-B-new" });

  cookies.calls.set.length = 0;
  cookies.calls.remove.length = 0;
  tabs.calls.query.length = 0;
  tabs.calls.reload.length = 0;

  const result = await service.switchTo(a.profile.id);
  assert.equal(result.reloadedTabs, 3);
  assert.deepEqual(result.failures, []);
  assert.equal(result.state.activeProfileId, a.profile.id);
  assert.equal(storage.peek().activeProfileId, a.profile.id);

  // The leaving account B was saved with the refreshed cookie, then A is still intact.
  const savedB = findProfile(storage.peek(), b.profile.id);
  assert.equal(savedB.cookies.find((c) => c.name === "railway_prefs").value, "theme-B-new");
  assert.equal(findProfile(storage.peek(), a.profile.id).cookies.find((c) => c.name === "rw.session" && c.domain === "backboard.railway.com").value, "session-A");

  // Every Railway dashboard cookie was removed (both domains) and only A's cookies remain.
  // Cookies hosted on *.up.railway.app belong to deployed apps and are left untouched.
  assert.equal(cookies.calls.remove.length, 3);
  const remaining = cookies.entries().map((c) => `${c.domain}|${c.name}|${c.value}`).sort();
  assert.deepEqual(remaining, [
    ".railway.com|railway_prefs|theme-A",
    ".up.railway.app|app_cookie|not-ours",
    "backboard.railway.com|rw.session.sig|sig-A",
    "backboard.railway.com|rw.session|session-A",
  ].sort());

  // Installed cookies keep their attributes.
  assert.equal(cookies.calls.set.length, 3);
  const hostOnlySet = cookies.calls.set.find(
    (d) => d.name === "rw.session" && d.url === "https://backboard.railway.com/",
  );
  assert.equal(hostOnlySet.domain, undefined);
  assert.equal(hostOnlySet.secure, true);
  assert.equal(hostOnlySet.httpOnly, true);
  assert.equal(hostOnlySet.sameSite, "lax");
  assert.equal(hostOnlySet.expirationDate, NOW_SEC + 3600);
  assert.equal(hostOnlySet.path, "/");
  const sigSet = cookies.calls.set.find((d) => d.name === "rw.session.sig");
  assert.equal(sigSet.url, "https://backboard.railway.com/");
  assert.equal("domain" in sigSet, false);
  assert.equal(sigSet.httpOnly, true);
  const domainSet = cookies.calls.set.find((d) => d.name === "railway_prefs");
  assert.equal(domainSet.domain, ".railway.com");
  assert.equal(domainSet.secure, true);
  assert.equal(domainSet.httpOnly, false);
  assert.equal(domainSet.expirationDate, NOW_SEC + 86400 * 30);

  // Open Railway tabs were queried and reloaded.
  assert.deepEqual(tabs.calls.query, [{ url: RAILWAY_TAB_PATTERNS }]);
  assert.deepEqual(tabs.calls.reload, [11, 22, 33]);

  // The live session is now detected as A.
  const sync = await service.syncActive();
  assert.equal(sync.activeId, a.profile.id);
  assert.equal(sync.liveCount, 3);
});

test("switchTo works when the browser has no Railway cookie yet", async () => {
  const cookies = createFakeCookies();
  const { service } = setup({ cookies });
  cookies.add(makeCookies("A")[0]);
  cookies.add(makeCookies("A")[1]);
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();

  const result = await service.switchTo(a.profile.id);
  assert.equal(result.failures.length, 0);
  assert.equal(cookies.entries().length, 2);
  assert.equal(cookies.find("rw.session", "backboard.railway.com")[0].value, "session-A");
  assert.equal(result.reloadedTabs, 3);
});

test("switchTo refuses an unknown or expired account and leaves the live session intact", async () => {
  const cookies = createFakeCookies();
  const { service, advance } = setup({ cookies });

  // Account E's session cookies expire after one hour.
  const expiring = makeCookies("E").filter((c) => c.domain !== ".up.railway.app");
  for (const cookie of expiring) cookies.add(cookie);
  const e = await service.addCurrentAccount({ name: "Compte expiré" });
  assert.equal(e.profile.cookies.length, 3);

  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  const b = await service.addCurrentAccount({ name: "Compte 2" });

  await assert.rejects(
    () => service.switchTo("inconnu"),
    (error) => error instanceof UserError && /introuvable/.test(error.message),
  );

  // Two hours later, the session cookie of E is expired but B's cookies are still valid.
  advance(2 * 3600 * 1000);
  cookies.calls.remove.length = 0;
  cookies.calls.set.length = 0;
  await assert.rejects(
    () => service.switchTo(e.profile.id),
    (error) => error instanceof UserError && /expiré/.test(error.message),
  );
  assert.equal(cookies.calls.remove.length, 0);
  assert.equal(cookies.calls.set.length, 0);
  assert.equal(cookies.entries().length, 4, "live cookies must stay untouched");
  assert.equal((await service.getState()).activeProfileId, b.profile.id);

  // B's session cookies also expire after one hour: the switch is still refused.
  advance(31 * 24 * 3600 * 1000);
  const result = await service.switchTo(e.profile.id).catch((error) => error);
  assert.match(result.message, /expiré/);
});

test("switchTo reports cookies that Chrome refused to reinstall", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });

  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  await service.addCurrentAccount({ name: "Compte 2" });

  cookies.failures.set.add("railway_prefs");
  cookies.calls.remove.length = 0;
  const result = await service.switchTo(a.profile.id);
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /railway_prefs/);
  // The session cookie pair itself was installed, so the switch is effective.
  assert.equal(
    cookies.find("rw.session", "backboard.railway.com")[0].value,
    "session-A",
  );
  assert.equal(
    cookies.find("rw.session.sig", "backboard.railway.com")[0].value,
    "sig-A",
  );
});

test("updateActiveAccount stores the live cookies into the detected active profile", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service, advance } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });

  // The session cookie stays the same, but Railway adds / changes other cookies.
  cookies.add({ ...makeCookies("A")[2], value: "theme-A-new" });
  cookies.add({
    name: "railway_locale",
    value: "fr",
    domain: ".railway.com",
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: false,
    sameSite: "lax",
    expirationDate: NOW_SEC + 86400,
  });
  advance(5000);
  const result = await service.updateActiveAccount();
  assert.equal(result.profile.id, a.profile.id);
  const saved = findProfile(result.state, a.profile.id);
  assert.equal(saved.cookies.find((c) => c.name === "railway_prefs").value, "theme-A-new");
  assert.equal(saved.cookies.length, 4);
  assert.equal(saved.updatedAt, NOW + 5000);
  assert.equal(result.state.activeProfileId, a.profile.id);

  // When the live session is unknown, there is no active account to update.
  cookies.clear();
  for (const cookie of makeCookies("Z")) cookies.add(cookie);
  await assert.rejects(
    () => service.updateActiveAccount(),
    (error) => error instanceof UserError && /n'est actif/.test(error.message),
  );
});

test("updateAccountCookies replaces a chosen profile even when the session is not detected", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service, storage } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });

  // The session cookie rotates: the profile is no longer auto-detected.
  cookies.add({ ...makeCookies("A")[0], value: "session-A-rotated" });
  assert.equal((await service.syncActive()).activeId, null);

  const result = await service.updateAccountCookies(a.profile.id);
  assert.equal(result.profile.id, a.profile.id);
  assert.equal(storage.peek().activeProfileId, a.profile.id);
  assert.equal(
    findProfile(storage.peek(), a.profile.id).cookies.find(
      (c) => c.name === "rw.session" && c.domain === "backboard.railway.com",
    ).value,
    "session-A-rotated",
  );
  assert.equal((await service.syncActive()).activeId, a.profile.id);

  await assert.rejects(
    () => service.updateAccountCookies("inconnu"),
    (error) => error instanceof UserError && /introuvable/.test(error.message),
  );
});

test("renameAccount and removeAccount update local storage", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service, storage } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  const b = await service.addCurrentAccount({ name: "Compte 2" });

  const renamed = await service.renameAccount(a.profile.id, "Production");
  assert.equal(renamed.profile.name, "Production");
  assert.equal(renamed.state.activeProfileId, b.profile.id);

  await assert.rejects(
    () => service.renameAccount(a.profile.id, "compte 2"),
    (error) => error instanceof UserError && /existe déjà|s'appelle déjà/.test(error.message),
  );

  const removedActive = await service.removeAccount(b.profile.id);
  assert.equal(removedActive.wasActive, true);
  assert.equal(storage.peek().profiles.length, 1);
  assert.equal(storage.peek().activeProfileId, null);
  assert.equal((await service.syncActive()).activeId, null);

  const removedOther = await service.removeAccount(a.profile.id);
  assert.equal(removedOther.wasActive, false);
  assert.equal(storage.peek().profiles.length, 0);

  await assert.rejects(
    () => service.removeAccount("inconnu"),
    (error) => error instanceof UserError && /introuvable/.test(error.message),
  );
});

test("partitioned cookies are captured, removed and restored with their partition key", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const partitioned = {
    name: "railway_partitioned",
    value: "part-A",
    domain: ".railway.com",
    hostOnly: false,
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "no_restriction",
    storeId: "0",
    partitionKey: { topLevelSite: "https://railway.com", hasCrossSiteAncestor: false },
  };
  cookies.add(partitioned);
  const { service } = setup({ cookies });

  const live = await service.getLiveCookies();
  assert.equal(live.filter((c) => c.name === "railway_partitioned").length, 1);
  assert.ok(
    cookies.calls.getAll.some((d) => d.partitionKey?.topLevelSite === "https://railway.com"),
    "getAll must query partitioned jars explicitly",
  );

  const a = await service.addCurrentAccount({ name: "Compte 1" });
  assert.equal(
    a.profile.cookies.find((c) => c.name === "railway_partitioned").partitionKey.topLevelSite,
    "https://railway.com",
  );

  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  await service.addCurrentAccount({ name: "Compte 2" });
  // Account B also has a partitioned cookie in the live jar.
  cookies.add({ ...partitioned, value: "part-B" });

  cookies.calls.remove.length = 0;
  cookies.calls.set.length = 0;
  const result = await service.switchTo(a.profile.id);
  assert.equal(result.failures.length, 0);
  const removeCall = cookies.calls.remove.find((d) => d.name === "railway_partitioned");
  assert.ok(removeCall, "the partitioned live cookie must be removed");
  assert.deepEqual(removeCall.partitionKey, {
    topLevelSite: "https://railway.com",
    hasCrossSiteAncestor: false,
  });
  const setCall = cookies.calls.set.find((d) => d.name === "railway_partitioned");
  assert.deepEqual(setCall.partitionKey, {
    topLevelSite: "https://railway.com",
    hasCrossSiteAncestor: false,
  });
  const installed = cookies.find("railway_partitioned").filter((c) => c.domain === ".railway.com");
  assert.equal(installed.length, 1);
  assert.equal(installed[0].partitionKey.topLevelSite, "https://railway.com");
});

test("switchTo restores the previous session when no target cookie can be installed", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const tabs = createFakeTabs([11, 22]);
  const { service, storage } = setup({ cookies, tabs });
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  const b = await service.addCurrentAccount({ name: "Compte 2" });

  // Every cookie of account A is refused by Chrome; B's cookies still work.
  const originalSet = cookies.set.bind(cookies);
  cookies.set = async (details) => {
    if (String(details.value).endsWith("-A")) throw new Error("refus simulé");
    return originalSet(details);
  };
  tabs.calls.reload.length = 0;

  await assert.rejects(
    () => service.switchTo(a.profile.id),
    (error) => error instanceof UserError && /Aucun cookie du compte « Compte 1 »/.test(error.message),
  );
  // B's session was put back and nothing else changed.
  const live = await service.getLiveCookies();
  assert.ok(live.some((c) => c.value === "session-B"));
  assert.ok(live.some((c) => c.value === "sig-B"));
  assert.equal(storage.peek().activeProfileId, b.profile.id);
  assert.equal(tabs.calls.reload.length, 0);
});

test("switchTo reports cookies that could not be removed", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  await service.addCurrentAccount({ name: "Compte 2" });
  cookies.failures.remove.add("railway_prefs");

  const result = await service.switchTo(a.profile.id);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /railway_prefs/);
  assert.equal(result.failures.length, 0);
});

test("updateAccountCookies refuses to overwrite a profile with another saved account's session", async () => {
  const cookies = createFakeCookies(makeCookies("A"));
  const { service, storage } = setup({ cookies });
  const a = await service.addCurrentAccount({ name: "Compte 1" });
  cookies.clear();
  for (const cookie of makeCookies("B")) cookies.add(cookie);
  await service.addCurrentAccount({ name: "Compte 2" });

  await assert.rejects(
    () => service.updateAccountCookies(a.profile.id),
    (error) =>
      error instanceof UserError && /correspond au compte « Compte 2 »/.test(error.message),
  );
  const stillA = findProfile(storage.peek(), a.profile.id);
  assert.equal(
    stillA.cookies.find((c) => c.name === "rw.session" && c.domain === "backboard.railway.com").value,
    "session-A",
  );
  assert.equal(storage.peek().activeProfileId, (await service.getState()).activeProfileId);
  assert.notEqual(storage.peek().activeProfileId, a.profile.id);
});

test("a failing cookie read becomes a user error", async () => {
  const cookies = createFakeCookies();
  cookies.getAll = async () => {
    throw new Error("permission refusée");
  };
  const { service } = setup({ cookies });
  await assert.rejects(
    () => service.syncActive(),
    (error) => error instanceof UserError && /Impossible de lire les cookies/.test(error.message),
  );
});


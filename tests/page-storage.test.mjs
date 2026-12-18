import test from "node:test";
import assert from "node:assert/strict";

import { createChromePageStorage } from "../lib/page-storage.js";
import { createFakeTabs } from "./helpers/fakes.mjs";

const snapshot = {
  origins: {
    "https://railway.com": {
      local: { "rw.authenticated": "1" },
      session: { tab: "a" },
      indexedDB: [],
    },
  },
};

test("page storage capture targets only Railway dashboard tabs", async () => {
  const tabs = createFakeTabs([
    { id: 11, url: "https://railway.com/dashboard" },
    { id: 22, url: "https://railway.app/project/abc" },
    { id: 33, url: "https://tk-cdn-production.up.railway.app/app.js" },
    { id: 44, url: "https://railway.com.evil.test/" },
    { id: 55, url: "http://railway.com/" },
  ]);
  const calls = [];
  const scripting = {
    async executeScript(details) {
      calls.push(details);
      return [
        {
          result: {
            local: { "rw.authenticated": "1" },
            session: { tab: "a" },
            indexedDB: [],
          },
        },
      ];
    },
  };
  const pageStorage = createChromePageStorage({ tabs, scripting });
  const result = await pageStorage.capture();
  assert.deepEqual(
    calls.map((call) => call.target.tabId),
    [11, 22],
  );
  assert.deepEqual(Object.keys(result.snapshot.origins), [
    "https://railway.com",
    "https://railway.app",
  ]);
  assert.equal(calls[0].func.name, "readPageStorage");
  assert.ok(Array.isArray(calls[0].args));
});

test("page storage capture reports when no Railway dashboard tab is open", async () => {
  const tabs = createFakeTabs([
    { id: 33, url: "https://tk-cdn-production.up.railway.app/app.js" },
    { id: 44, url: "https://example.com/" },
  ]);
  const calls = [];
  const scripting = {
    async executeScript(details) {
      calls.push(details);
      return [];
    },
  };
  const pageStorage = createChromePageStorage({ tabs, scripting });
  const result = await pageStorage.capture();
  assert.equal(result.snapshot, null);
  assert.equal(calls.length, 0);
  assert.match(result.warnings[0], /Aucun onglet/);
});

test("page storage restore writes matching origins only and warns for missing tabs", async () => {
  const tabs = createFakeTabs([
    { id: 11, url: "https://railway.com/dashboard" },
    { id: 22, url: "https://railway.app/project/abc" },
    { id: 33, url: "https://tk-cdn-production.up.railway.app/app.js" },
  ]);
  const calls = [];
  const scripting = {
    async executeScript(details) {
      calls.push(details);
      return [{ result: { ok: true, warnings: [] } }];
    },
  };
  const pageStorage = createChromePageStorage({ tabs, scripting });

  const both = await pageStorage.restore(snapshot);
  assert.equal(both.restoredTabs, 1);
  assert.deepEqual(both.warnings, []);
  assert.deepEqual(
    calls.map((call) => call.target.tabId),
    [11],
  );
  assert.equal(calls[0].func.name, "writePageStorage");
  assert.deepEqual(calls[0].args[0], snapshot.origins["https://railway.com"]);

  calls.length = 0;
  const withAppOrigin = await pageStorage.restore({
    origins: {
      ...snapshot.origins,
      "https://railway.app": snapshot.origins["https://railway.com"],
    },
  });
  assert.equal(withAppOrigin.restoredTabs, 2);
  assert.deepEqual(
    calls.map((call) => call.target.tabId),
    [11, 22],
  );

  calls.length = 0;
  const missing = await pageStorage.restore({
    origins: { "https://backboard.railway.com": snapshot.origins["https://railway.com"] },
  });
  assert.equal(missing.restoredTabs, 0);
  assert.equal(calls.length, 0);
  assert.match(missing.warnings[0], /Aucun onglet https:\/\/backboard\.railway\.com/);
});

test("page storage restore with clearOthers clears old account storage on other Railway origins", async () => {
  const tabs = createFakeTabs([
    { id: 11, url: "https://railway.com/dashboard" },
    { id: 22, url: "https://railway.app/project/abc" },
  ]);
  const calls = [];
  const scripting = {
    async executeScript(details) {
      calls.push(details);
      return [{ result: { ok: true, warnings: [] } }];
    },
  };
  const pageStorage = createChromePageStorage({ tabs, scripting });
  const result = await pageStorage.restore(snapshot, { clearOthers: true });
  assert.equal(result.restoredTabs, 2);
  assert.deepEqual(
    calls.map((call) => call.target.tabId),
    [11, 22],
  );
  assert.deepEqual(calls[0].args[0], snapshot.origins["https://railway.com"]);
  assert.deepEqual(calls[1].args[0], { local: {}, session: {}, indexedDB: [] });
});

test("page storage checkSession injects the dashboard check and returns its result", async () => {
  const tabs = createFakeTabs([{ id: 11, url: "https://railway.com/dashboard" }]);
  const calls = [];
  const scripting = {
    async executeScript(details) {
      calls.push(details);
      return [
        {
          result: {
            url: "https://railway.com/login",
            path: "/login",
            loggedOut: true,
            reason: "login-url",
          },
        },
      ];
    },
  };
  const pageStorage = createChromePageStorage({ tabs, scripting });
  const results = await pageStorage.checkSession([11]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].func.name, "checkDashboardSession");
  assert.equal(results.length, 1);
  assert.equal(results[0].tabId, 11);
  assert.equal(results[0].loggedOut, true);
  assert.equal(results[0].reason, "login-url");
});

import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCookieUrl,
  buildRemoveDetails,
  buildSetDetails,
  cookieKey,
  decodeJwtPayload,
  extractAccountIdentity,
  isExpired,
  isKeyCookie,
  isRailwayCookie,
  isRailwayDashboardUrl,
  isTransientAuthCookie,
  matchesProfile,
  normalizeCookie,
  normalizeSameSite,
  sessionCookies,
  signature,
} from "../lib/cookies.js";
import { NOW, NOW_SEC, makeCookies, makeJwt } from "./helpers/fakes.mjs";

test("isRailwayCookie accepts railway.com, railway.app and their subdomains", () => {
  assert.equal(isRailwayCookie({ name: "a", domain: "railway.com" }), true);
  assert.equal(isRailwayCookie({ name: "a", domain: ".railway.com" }), true);
  assert.equal(isRailwayCookie({ name: "a", domain: "backboard.railway.com" }), true);
  assert.equal(isRailwayCookie({ name: "a", domain: ".railway.app" }), true);
  assert.equal(isRailwayCookie({ name: "a", domain: "backboard.railway.app" }), true);
});

test("isRailwayCookie rejects foreign domains and app hosting subdomains", () => {
  assert.equal(isRailwayCookie({ name: "a", domain: "evilrailway.com" }), false);
  assert.equal(isRailwayCookie({ name: "a", domain: "railway.com.evil.com" }), false);
  assert.equal(isRailwayCookie({ name: "a", domain: "example.com" }), false);
  assert.equal(isRailwayCookie({ name: "a", domain: ".up.railway.app" }), false);
  assert.equal(isRailwayCookie({ name: "a", domain: "mon-app.up.railway.app" }), false);
  assert.equal(isRailwayCookie({ name: "", domain: "railway.com" }), false);
  assert.equal(isRailwayCookie(null), false);
});

test("normalizeCookie keeps the session attributes", () => {
  const raw = makeCookies("A")[0];
  const cookie = normalizeCookie(raw);
  assert.deepEqual(cookie, {
    name: "__Host-railway_session",
    value: "session-A",
    domain: "railway.com",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    hostOnly: true,
    expirationDate: raw.expirationDate,
    storeId: "0",
  });
});

test("normalizeCookie defaults missing or invalid fields", () => {
  const cookie = normalizeCookie({
    name: "x",
    domain: ".Railway.COM",
    secure: "yes",
    httpOnly: 1,
    sameSite: "weird",
    path: "relative",
  });
  assert.equal(cookie.domain, ".railway.com");
  assert.equal(cookie.path, "/");
  assert.equal(cookie.secure, false);
  assert.equal(cookie.httpOnly, false);
  assert.equal(cookie.sameSite, "unspecified");
  assert.equal(cookie.value, "");
  assert.equal("expirationDate" in cookie, false);
  assert.equal(normalizeSameSite("no_restriction"), "no_restriction");
});

test("host-only __Host- cookies omit domain so Chrome keeps them valid host-only cookies", () => {
  const cookie = normalizeCookie(makeCookies("A")[0]);
  const details = buildSetDetails(cookie);
  assert.equal("domain" in details, false);
  assert.equal(details.url, "https://railway.com/");
  assert.equal(details.name, "__Host-railway_session");
  assert.equal(details.value, "session-A");
  assert.equal(details.path, "/");
  assert.equal(details.secure, true);
  assert.equal(details.httpOnly, true);
  assert.equal(details.sameSite, "lax");
  assert.equal(details.expirationDate, cookie.expirationDate);
  assert.equal(details.storeId, "0");
});

test("domain cookies keep a leading dot and session cookies omit expirationDate", () => {
  const prefs = normalizeCookie(makeCookies("A")[1]);
  const details = buildSetDetails(prefs);
  assert.equal(details.domain, ".railway.com");
  assert.equal(details.url, "https://railway.com/");
  assert.equal(details.httpOnly, false);
  assert.equal(details.sameSite, "lax");
  assert.equal(details.expirationDate, prefs.expirationDate);

  const legacy = normalizeCookie(makeCookies("A")[2]);
  const legacyDetails = buildSetDetails(legacy);
  assert.equal("expirationDate" in legacyDetails, false);
  assert.equal("domain" in legacyDetails, false);
  assert.equal(legacyDetails.url, "https://railway.app/");
  assert.equal(legacyDetails.httpOnly, true);
  assert.equal(legacyDetails.sameSite, "strict");
});

test("buildSetDetails preserves subdomain host-only cookies, paths and partitionKey", () => {
  const cookie = normalizeCookie({
    name: "backboard_token",
    value: "abc",
    domain: "backboard.railway.com",
    hostOnly: true,
    path: "/api",
    secure: true,
    httpOnly: true,
    sameSite: "no_restriction",
    partitionKey: { topLevelSite: "https://railway.com", hasCrossSiteAncestor: false },
  });
  const details = buildSetDetails(cookie);
  assert.equal(details.url, "https://backboard.railway.com/api");
  assert.equal(details.path, "/api");
  assert.equal("domain" in details, false);
  assert.deepEqual(details.partitionKey, {
    topLevelSite: "https://railway.com",
    hasCrossSiteAncestor: false,
  });
});

test("domain detection falls back to the leading dot when hostOnly is missing", () => {
  const details = buildSetDetails({
    name: "x",
    value: "1",
    domain: ".railway.com",
    path: "/",
    secure: true,
  });
  assert.equal(details.domain, ".railway.com");
});

test("buildCookieUrl and buildRemoveDetails carry url, name, storeId and partitionKey", () => {
  const cookie = normalizeCookie({
    name: "s",
    value: "v",
    domain: ".railway.com",
    hostOnly: false,
    path: "/dashboard",
    secure: true,
    httpOnly: true,
    storeId: "1",
    partitionKey: { topLevelSite: "https://railway.com" },
  });
  assert.equal(buildCookieUrl(cookie), "https://railway.com/dashboard");
  const remove = buildRemoveDetails(cookie);
  assert.equal(remove.url, "https://railway.com/dashboard");
  assert.equal(remove.name, "s");
  assert.equal(remove.storeId, "1");
  assert.deepEqual(remove.partitionKey, { topLevelSite: "https://railway.com" });
});

test("cookie urls always use https, including for non-secure cookies", () => {
  const url = buildCookieUrl({ name: "a", domain: "railway.com", path: "/", secure: false });
  assert.equal(url, "https://railway.com/");
  const details = buildSetDetails({ name: "a", value: "1", domain: "railway.com", path: "/", secure: false });
  assert.equal(details.url, "https://railway.com/");
  assert.equal(details.secure, false);
});

test("sessionCookies prefers HttpOnly and session-like names, with a fallback", () => {
  const cookies = makeCookies("A").slice(0, 3).map(normalizeCookie);
  const key = sessionCookies(cookies);
  assert.deepEqual(
    key.map((c) => c.name),
    ["__Host-railway_session", "__Host-railway_session"],
  );
  const plain = [normalizeCookie({ name: "lang", value: "fr", domain: "railway.com" })];
  assert.equal(sessionCookies(plain).length, 1);
  assert.equal(sessionCookies([]).length, 0);
});

test("signature and matchesProfile ignore non-session cookie changes", () => {
  const cookiesA = makeCookies("A").slice(0, 3).map(normalizeCookie);
  const cookiesAWithNewPrefs = cookiesA.map((c) =>
    c.name === "railway_prefs" ? { ...c, value: "theme-changed" } : c,
  );
  const cookiesB = makeCookies("B").slice(0, 3).map(normalizeCookie);
  const profileA = { id: "a", cookies: cookiesA };

  assert.deepEqual(signature(cookiesA), ["__Host-railway_session=legacy-A", "__Host-railway_session=session-A"]);
  assert.equal(matchesProfile(profileA, cookiesAWithNewPrefs), true);
  assert.equal(matchesProfile(profileA, cookiesB), false);
  assert.equal(matchesProfile({ id: "empty", cookies: [] }, cookiesA), false);
});

test("isExpired compares expirationDate in seconds with the clock in ms", () => {
  assert.equal(isExpired({ expirationDate: NOW_SEC + 10 }, NOW), false);
  assert.equal(isExpired({ expirationDate: NOW_SEC - 10 }, NOW), true);
  assert.equal(isExpired({}, NOW), false);
});

test("cookieKey distinguishes host-only and domain cookies with the same name", () => {
  const hostOnly = normalizeCookie({ name: "s", value: "1", domain: "railway.com", hostOnly: true });
  const domainCookie = normalizeCookie({ name: "s", value: "1", domain: ".railway.com", hostOnly: false });
  assert.notEqual(cookieKey(hostOnly), cookieKey(domainCookie));
});

test("isRailwayDashboardUrl targets only the Railway dashboard, never hosted apps or look-alike domains", () => {
  assert.equal(isRailwayDashboardUrl("https://railway.com/dashboard"), true);
  assert.equal(isRailwayDashboardUrl("https://railway.app/project/123"), true);
  assert.equal(isRailwayDashboardUrl("https://backboard.railway.com/graphql/v2"), true);
  assert.equal(isRailwayDashboardUrl("https://tk-cdn-production.up.railway.app/assets/app.js"), false);
  assert.equal(isRailwayDashboardUrl("https://up.railway.app/"), false);
  assert.equal(isRailwayDashboardUrl("https://evilrailway.com/railway.com"), false);
  assert.equal(isRailwayDashboardUrl("https://railway.com.evil.test/"), false);
  assert.equal(isRailwayDashboardUrl("https://railway.app.evil.test/dashboard"), false);
  assert.equal(isRailwayDashboardUrl("http://railway.com/"), false);
  assert.equal(isRailwayDashboardUrl("chrome://extensions"), false);
  assert.equal(isRailwayDashboardUrl("pas une url"), false);
  assert.equal(isRailwayDashboardUrl(undefined), false);
});

test("transient OAuth cookies are ignored by session detection", () => {
  assert.equal(isTransientAuthCookie({ name: "rw.code_verifier" }), true);
  assert.equal(isTransientAuthCookie({ name: "rw.code_verifier.sig" }), true);
  assert.equal(isTransientAuthCookie({ name: "rw.authenticated" }), false);
  assert.equal(isKeyCookie({ name: "rw.code_verifier", httpOnly: true }), false);
  assert.equal(isKeyCookie({ name: "rw.session", httpOnly: true }), true);
  const cookies = [
    normalizeCookie({ ...makeCookies("A")[0] }),
    normalizeCookie({
      name: "rw.code_verifier",
      value: "transient",
      domain: "backboard.railway.com",
      httpOnly: true,
      secure: true,
    }),
  ];
  assert.deepEqual(
    sessionCookies(cookies).map((cookie) => cookie.name),
    ["__Host-railway_session"],
  );
});

test("sessionCookies prefers session names, then token names, over secondary markers", () => {
  const marker = normalizeCookie({
    name: "rw.authenticated",
    value: "1",
    domain: ".railway.com",
    httpOnly: false,
  });
  const session = normalizeCookie({
    name: "rw.session",
    value: "s1",
    domain: "backboard.railway.com",
    httpOnly: true,
  });
  const legacyToken = normalizeCookie({
    name: "token",
    value: "t1",
    domain: ".railway.com",
    httpOnly: false,
  });
  assert.deepEqual(
    sessionCookies([marker, legacyToken, session]).map((cookie) => cookie.name),
    ["rw.session"],
  );
  assert.deepEqual(
    sessionCookies([marker, legacyToken]).map((cookie) => cookie.name),
    ["token"],
  );
  assert.deepEqual(
    sessionCookies([
      marker,
      normalizeCookie({ name: "some_other", value: "x", domain: ".railway.com", httpOnly: true }),
    ]).map((cookie) => cookie.name),
    ["some_other"],
  );
});

test("matchesProfile requires all session cookies of the profile", () => {
  const profile = {
    id: "a",
    cookies: [
      normalizeCookie({ name: "rw.session", value: "s1", domain: "backboard.railway.com", httpOnly: true }),
      normalizeCookie({ name: "rw.session.sig", value: "sig1", domain: "backboard.railway.com", httpOnly: true }),
    ],
  };
  const same = [
    normalizeCookie({ name: "rw.session", value: "s1", domain: "backboard.railway.com", httpOnly: true }),
    normalizeCookie({ name: "rw.session.sig", value: "sig1", domain: "backboard.railway.com", httpOnly: true }),
  ];
  assert.equal(matchesProfile(profile, same), true);
  // A rotated companion cookie must not be mistaken for the saved session.
  const changed = [
    normalizeCookie({ name: "rw.session", value: "s1", domain: "backboard.railway.com", httpOnly: true }),
    normalizeCookie({ name: "rw.session.sig", value: "sig2", domain: "backboard.railway.com", httpOnly: true }),
  ];
  assert.equal(matchesProfile(profile, changed), false);
  assert.equal(matchesProfile(profile, [same[0]]), false);
});

test("extractAccountIdentity reads stable claims from JWT cookies only", () => {
  const token = makeJwt({ sub: "user_123", email: "a@exemple.com", exp: 123 });
  assert.equal(decodeJwtPayload(token).email, "a@exemple.com");
  assert.equal(decodeJwtPayload("opaque"), null);
  const cookies = [
    normalizeCookie({ name: "token", value: token, domain: ".railway.com", httpOnly: false }),
    normalizeCookie({ name: "railway_locale", value: "fr", domain: ".railway.com" }),
  ];
  assert.equal(extractAccountIdentity(cookies), "sub:user_123");
  assert.equal(
    extractAccountIdentity([
      normalizeCookie({ name: "railway_locale", value: token, domain: ".railway.com" }),
    ]),
    null,
  );
  assert.equal(
    extractAccountIdentity([
      normalizeCookie({ name: "token", value: "opaque-token", domain: ".railway.com" }),
    ]),
    null,
  );
  assert.equal(
    extractAccountIdentity([
      normalizeCookie({
        name: "token",
        value: makeJwt({ email: "b@exemple.com" }),
        domain: ".railway.com",
      }),
    ]),
    "email:b@exemple.com",
  );
});

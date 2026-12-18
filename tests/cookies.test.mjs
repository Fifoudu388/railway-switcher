import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCookieUrl,
  buildRemoveDetails,
  buildSetDetails,
  cookieKey,
  decodeJwtPayload,
  extractAccountIdentity,
  isConnected,
  isExpired,
  isKeyCookie,
  isRailwayCookie,
  isRailwayDashboardUrl,
  isRailwaySessionCookie,
  isSessionCookie,
  isTransientAuthCookie,
  matchesProfile,
  normalizeCookie,
  normalizeSameSite,
  sessionCookies,
  signature,
  summarizeLiveCookies,
} from "../lib/cookies.js";
import {
  NOW,
  NOW_SEC,
  makeCookies,
  makeDisconnectedCookies,
  makeJwt,
} from "./helpers/fakes.mjs";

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
    name: "rw.session",
    value: "session-A",
    domain: "backboard.railway.com",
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

test("host-only session cookies omit domain so Chrome keeps them host-only on backboard", () => {
  const cookie = normalizeCookie(makeCookies("A")[0]);
  const details = buildSetDetails(cookie);
  assert.equal("domain" in details, false);
  assert.equal(details.url, "https://backboard.railway.com/");
  assert.equal(details.name, "rw.session");
  assert.equal(details.value, "session-A");
  assert.equal(details.path, "/");
  assert.equal(details.secure, true);
  assert.equal(details.httpOnly, true);
  assert.equal(details.sameSite, "lax");
  assert.equal(details.expirationDate, cookie.expirationDate);
  assert.equal(details.storeId, "0");
});

test("domain cookies keep a leading dot and session cookies keep their attributes", () => {
  const prefs = normalizeCookie(makeCookies("A")[2]);
  const details = buildSetDetails(prefs);
  assert.equal(details.domain, ".railway.com");
  assert.equal(details.url, "https://railway.com/");
  assert.equal(details.httpOnly, false);
  assert.equal(details.sameSite, "lax");
  assert.equal(details.expirationDate, prefs.expirationDate);

  const session = normalizeCookie(makeCookies("A")[0]);
  const sessionDetails = buildSetDetails(session);
  assert.equal(sessionDetails.url, "https://backboard.railway.com/");
  assert.equal("domain" in sessionDetails, false);
  assert.equal(sessionDetails.name, "rw.session");
  assert.equal(sessionDetails.httpOnly, true);
  assert.equal(sessionDetails.sameSite, "lax");
  assert.equal(sessionDetails.expirationDate, session.expirationDate);

  const sig = normalizeCookie(makeCookies("A")[1]);
  const sigDetails = buildSetDetails(sig);
  assert.equal(sigDetails.name, "rw.session.sig");
  assert.equal(sigDetails.url, "https://backboard.railway.com/");
  assert.equal("domain" in sigDetails, false);
  assert.equal(sigDetails.httpOnly, true);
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

test("sessionCookies keeps only real session cookies and never falls back to all cookies", () => {
  const cookies = makeCookies("A").slice(0, 3).map(normalizeCookie);
  const key = sessionCookies(cookies);
  assert.deepEqual(
    key.map((c) => c.name),
    ["rw.session", "rw.session.sig"],
  );
  const plain = [normalizeCookie({ name: "lang", value: "fr", domain: "railway.com" })];
  assert.equal(sessionCookies(plain).length, 0);
  assert.equal(sessionCookies([]).length, 0);
  // Logged-out Railway cookies (marker, preferences, analytics) are not a session.
  const disconnected = makeDisconnectedCookies().map(normalizeCookie);
  assert.equal(disconnected.length, 12);
  assert.deepEqual(sessionCookies(disconnected), []);
});

test("isConnected and summarizeLiveCookies separate connected and logged-out jars", () => {
  const disconnected = makeDisconnectedCookies().map(normalizeCookie);
  assert.equal(isConnected(disconnected, NOW), false);
  const summary = summarizeLiveCookies(disconnected, NOW);
  assert.equal(summary.connected, false);
  assert.equal(summary.liveCount, 12);
  assert.equal(summary.sessionCount, 0);
  assert.deepEqual(summary.sessionNames, []);
  assert.equal(summary.hasAuthenticatedMarker, true);
  assert.ok(summary.domains.some((d) => d.domain === "railway.com" && d.count === 10));
  assert.ok(summary.domains.some((d) => d.domain === "backboard.railway.com" && d.count === 2));
  assert.equal(JSON.stringify(summary).includes("datadog"), false, "no cookie value in summary");
  assert.equal(JSON.stringify(summary).includes("rafael@exemple.com"), false, "no cookie value in summary");
  assert.equal(summary.rwSession.present, false);
  assert.equal(summary.rwSession.domain, "backboard.railway.com");
  assert.equal(summary.rwSession.path, "/");
  assert.equal(summary.rwSessionSig.present, false);

  const connected = makeCookies("A").map(normalizeCookie);
  assert.equal(isConnected(connected, NOW), true);
  assert.equal(isConnected(connected, NOW + 30 * 60 * 1000), true);
  assert.equal(isConnected(connected, NOW + 2 * 3600 * 1000), false, "expired session cookies are not connected");
  const onlyExpiring = makeCookies("A", { expired: true }).slice(0, 2).map(normalizeCookie);
  assert.equal(isConnected([onlyExpiring[0]], NOW), false, "a session without its signature is not connected");
  assert.equal(isConnected(onlyExpiring, NOW), false, "expired session cookies are not connected");
  const live = summarizeLiveCookies(connected, NOW);
  assert.equal(live.connected, true);
  assert.deepEqual(live.sessionNames, ["rw.session", "rw.session.sig"]);
  assert.equal(live.rwSession.present, true);
  assert.equal(live.rwSession.domain, "backboard.railway.com");
  assert.equal(live.rwSession.path, "/");
  assert.equal(live.rwSessionSig.present, true);
  assert.equal(JSON.stringify(live).includes("session-A"), false, "no cookie value in summary");
  assert.equal(JSON.stringify(live).includes("sig-A"), false, "no cookie value in summary");

  // Generic HttpOnly cookies (even rw.email-login-known), JS tokens, the
  // rw.authenticated marker and preferences never count as a session.
  const rejected = [
    { name: "token", value: "abc", domain: ".railway.com", httpOnly: false },
    { name: "some_other", value: "x", domain: ".railway.com", httpOnly: true },
    { name: "rw.authenticated", value: "1", domain: ".railway.com", httpOnly: false },
    { name: "rw.authenticated.sig", value: "sig", domain: ".railway.com", httpOnly: false },
    {
      name: "rw.email-login-known",
      value: "a@exemple.com",
      domain: "backboard.railway.com",
      path: "/login/email",
      httpOnly: true,
    },
    {
      name: "rw.email-login-known.sig",
      value: "sig",
      domain: "backboard.railway.com",
      path: "/login/email",
      httpOnly: true,
    },
    { name: "rw.session", value: "", domain: "backboard.railway.com", path: "/" },
    { name: "rw.session", value: "abc", domain: ".railway.com", path: "/" },
    { name: "rw.session", value: "abc", domain: "railway.com", path: "/" },
    { name: "rw.session", value: "abc", domain: "backboard.railway.com", path: "/dashboard" },
    { name: "rw.session", value: "abc", domain: ".backboard.railway.com", path: "/" },
    { name: "rw.session", value: "abc", domain: "backboard.railway.com", path: "/", hostOnly: false },
  ];
  for (const raw of rejected) {
    assert.equal(isRailwaySessionCookie(normalizeCookie(raw)), false, `rejected: ${raw.name}`);
  }
  assert.equal(
    isSessionCookie(
      normalizeCookie({
        name: "rw.session",
        value: "abc",
        domain: "backboard.railway.com",
        path: "/",
        hostOnly: true,
        httpOnly: true,
      }),
    ),
    true,
  );
  assert.equal(
    isSessionCookie(
      normalizeCookie({
        name: "rw.session.sig",
        value: "sig",
        domain: "backboard.railway.app",
        path: "/",
        hostOnly: true,
        httpOnly: true,
      }),
    ),
    true,
  );
});

test("signature and matchesProfile ignore non-session cookie changes", () => {
  const cookiesA = makeCookies("A").slice(0, 3).map(normalizeCookie);
  const cookiesAWithNewPrefs = cookiesA.map((c) =>
    c.name === "railway_prefs" ? { ...c, value: "theme-changed" } : c,
  );
  const cookiesB = makeCookies("B").slice(0, 3).map(normalizeCookie);
  const profileA = { id: "a", cookies: cookiesA };

  assert.deepEqual(signature(cookiesA), ["rw.session.sig=sig-A", "rw.session=session-A"]);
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
  assert.equal(isKeyCookie({ name: "rw.code_verifier", value: "x" }), false);
  assert.equal(isKeyCookie({ name: "rw.session", value: "s" }), true);
  assert.equal(
    isSessionCookie({
      name: "rw.code_verifier",
      value: "transient",
      domain: "backboard.railway.com",
      path: "/",
      hostOnly: true,
      httpOnly: true,
    }),
    false,
  );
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
    ["rw.session"],
  );
});

test("sessionCookies ignores markers, email cookies, JS tokens and generic HttpOnly cookies", () => {
  const marker = normalizeCookie({
    name: "rw.authenticated",
    value: "1",
    domain: ".railway.com",
    httpOnly: false,
  });
  const emailKnown = normalizeCookie({
    name: "rw.email-login-known",
    value: "a@exemple.com",
    domain: "backboard.railway.com",
    path: "/login/email",
    hostOnly: true,
    httpOnly: true,
  });
  const session = normalizeCookie({
    name: "rw.session",
    value: "s1",
    domain: "backboard.railway.com",
    path: "/",
    hostOnly: true,
    httpOnly: true,
  });
  const sig = normalizeCookie({
    name: "rw.session.sig",
    value: "sig1",
    domain: "backboard.railway.com",
    path: "/",
    hostOnly: true,
    httpOnly: true,
  });
  const legacyToken = normalizeCookie({
    name: "token",
    value: "t1",
    domain: ".railway.com",
    httpOnly: false,
  });
  assert.deepEqual(
    sessionCookies([marker, emailKnown, legacyToken, session, sig]).map((cookie) => cookie.name),
    ["rw.session", "rw.session.sig"],
  );
  assert.deepEqual(sessionCookies([marker, emailKnown, legacyToken]), []);
  assert.deepEqual(
    sessionCookies([
      marker,
      normalizeCookie({ name: "some_other", value: "x", domain: ".railway.com", httpOnly: true }),
    ]),
    [],
  );
  assert.deepEqual(
    sessionCookies([
      marker,
      normalizeCookie({ name: "railway_locale", value: "fr", domain: ".railway.com", httpOnly: false }),
      normalizeCookie({ name: "plain_flag", value: "1", domain: ".railway.com", httpOnly: false }),
    ]),
    [],
  );
});

test("matchesProfile requires all session cookies of the profile and rejects disconnected jars", () => {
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
  // A profile that only contains disconnected cookies never matches anything.
  const corrupt = { id: "old", cookies: makeDisconnectedCookies().map(normalizeCookie) };
  assert.equal(matchesProfile(corrupt, makeDisconnectedCookies()), false);
  assert.equal(matchesProfile(profile, makeDisconnectedCookies().map(normalizeCookie)), false);
});

test("extractAccountIdentity only reads JWTs from real session cookies", () => {
  const jwt = makeJwt({ sub: "user_123" });
  const notSession = normalizeCookie({
    name: "railway_locale",
    value: jwt,
    domain: ".railway.com",
    httpOnly: false,
  });
  assert.equal(extractAccountIdentity([notSession]), null);
  const token = normalizeCookie({ name: "token", value: jwt, domain: ".railway.com", httpOnly: false });
  assert.equal(extractAccountIdentity([token]), null);
  const session = normalizeCookie({
    name: "rw.session",
    value: jwt,
    domain: "backboard.railway.com",
    path: "/",
    hostOnly: true,
    httpOnly: true,
  });
  assert.equal(extractAccountIdentity([session]), "sub:user_123");
});

test("extractAccountIdentity reads stable claims from real session cookies only", () => {
  const token = makeJwt({ sub: "user_123", email: "a@exemple.com", exp: 123 });
  assert.equal(decodeJwtPayload(token).email, "a@exemple.com");
  assert.equal(decodeJwtPayload("opaque"), null);
  const sessionWith = (value) => ({
    name: "rw.session",
    value,
    domain: "backboard.railway.com",
    path: "/",
    hostOnly: true,
    httpOnly: true,
  });
  const cookies = [
    normalizeCookie(sessionWith(token)),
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
      normalizeCookie({ name: "token", value: token, domain: ".railway.com" }),
    ]),
    null,
  );
  assert.equal(extractAccountIdentity([normalizeCookie(sessionWith("opaque-token"))]), null);
  assert.equal(
    extractAccountIdentity([normalizeCookie(sessionWith(makeJwt({ email: "b@exemple.com" })))]),
    "email:b@exemple.com",
  );
});

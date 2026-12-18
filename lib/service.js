// Orchestrates cookie and site-storage capture, account switching and tab
// reloads. Chrome APIs are injected so the whole flow can be tested with fakes.

import {
  buildRemoveDetails,
  buildSetDetails,
  cookieKey,
  extractAccountIdentity,
  isConnected,
  isExpired,
  isRailwayCookie,
  isRailwayDashboardUrl,
  normalizeCookie,
  RAILWAY_DOMAINS,
  RAILWAY_PARTITION_SITES,
  RAILWAY_TAB_PATTERNS,
  SESSION_COOKIE_NAME,
  SESSION_SIG_COOKIE_NAME,
  sessionCookies,
  sortCookies,
  summarizeLiveCookies,
} from "./cookies.js";
import { createChromePageStorage } from "./page-storage.js";
import { sanitizeStorageSnapshot } from "./storage-snapshot.js";
import {
  addProfile,
  detectActive,
  findProfile,
  normalizeState,
  profileSessionState,
  removeProfile,
  renameProfile,
  setActiveProfile,
  updateProfileCookies,
  ValidationError,
} from "./store.js";

export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = "UserError";
  }
}

function asUserError(error) {
  if (error instanceof ValidationError) return new UserError(error.message);
  return error;
}

function reloadableTabs(tabs) {
  return Array.isArray(tabs) ? tabs : [];
}

function cleanWarnings(warnings) {
  return Array.isArray(warnings)
    ? warnings.filter((warning) => typeof warning === "string" && warning.length > 0)
    : [];
}

function sameCookieValue(expected, liveCookies) {
  const key = cookieKey(expected);
  return liveCookies.some((cookie) => cookieKey(cookie) === key && cookie.value === expected.value);
}

function isLoginUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  try {
    const path = new URL(rawUrl).pathname.toLowerCase();
    return /(?:^|\/)(?:login|signin|sign-in|auth)(?:\/|$)/.test(path);
  } catch {
    return false;
  }
}

const DISCONNECTED_MESSAGE =
  "Vous êtes déconnecté de Railway : le cookie de session rw.session est absent ou expiré dans ce navigateur. Connectez-vous d'abord à railway.com, puis réessayez.";

// Explicit URL lookups so host-only cookies on backboard.railway.com (including
// the /login/email path cookies) are captured and restored exactly.
const COOKIE_LOOKUP_URLS = [
  "https://railway.com/",
  "https://backboard.railway.com/",
  "https://backboard.railway.com/login/email",
  "https://railway.app/",
  "https://backboard.railway.app/",
];

export function createRailwayService({
  cookies,
  tabs = null,
  storage,
  scripting = null,
  pageStorage = null,
  now = () => Date.now(),
  domains = RAILWAY_DOMAINS,
}) {
  if (!cookies) throw new Error("cookie API is required");
  if (!storage) throw new Error("storage is required");

  const siteStorage =
    pageStorage ?? (tabs && scripting ? createChromePageStorage({ tabs, scripting }) : null);

  async function getState() {
    const raw = await storage.read();
    return normalizeState(raw);
  }

  async function saveState(state) {
    await storage.write(state);
  }

  // chrome.cookies.getAll only returns unpartitioned cookies unless a
  // partitionKey is given. Read both jars for each Railway top-level site.
  async function readCookies(details) {
    try {
      return (await cookies.getAll(details)) ?? [];
    } catch (error) {
      throw new UserError(`Impossible de lire les cookies Railway : ${error?.message ?? error}`);
    }
  }

  async function getLiveCookies() {
    const byKey = new Map();
    const filters = [];
    for (const domain of domains) {
      filters.push({ domain });
      for (const topLevelSite of RAILWAY_PARTITION_SITES) {
        filters.push({ domain, partitionKey: { topLevelSite } });
      }
    }
    for (const url of COOKIE_LOOKUP_URLS) filters.push({ url });
    for (const filter of filters) {
      for (const raw of await readCookies(filter)) {
        if (!isRailwayCookie(raw)) continue;
        const cookie = normalizeCookie(raw);
        byKey.set(cookieKey(cookie), cookie);
      }
    }
    return sortCookies([...byKey.values()]);
  }

  async function captureSiteStorage() {
    if (!siteStorage || typeof siteStorage.capture !== "function") {
      return { snapshot: null, warnings: [] };
    }
    try {
      const result = await siteStorage.capture();
      return {
        snapshot: sanitizeStorageSnapshot(result?.snapshot),
        warnings: cleanWarnings(result?.warnings),
      };
    } catch (error) {
      return {
        snapshot: null,
        warnings: [`Stockage du site non capturé : ${error?.message ?? error}`],
      };
    }
  }

  async function restoreSiteStorage(snapshot, options = undefined) {
    if (!siteStorage || typeof siteStorage.restore !== "function") {
      return { restoredTabs: 0, warnings: [] };
    }
    if (!snapshot && !options?.clearOthers) {
      return { restoredTabs: 0, warnings: [] };
    }
    try {
      const result = await siteStorage.restore(snapshot, options);
      return {
        restoredTabs: Number.isInteger(result?.restoredTabs) ? result.restoredTabs : 0,
        warnings: cleanWarnings(result?.warnings),
      };
    } catch (error) {
      return {
        restoredTabs: 0,
        warnings: [`Stockage du site non restauré : ${error?.message ?? error}`],
      };
    }
  }

  // Waits for a reloaded tab to reach status "complete" after seeing "loading".
  // The listener is registered before chrome.tabs.reload so the loading event
  // cannot be missed. Without tabs.onUpdated (tests), it resolves at once.
  function createTabReloadWaiter(tabId, timeoutMs = 5000) {
    if (!tabs || !tabs.onUpdated || typeof tabs.onUpdated.addListener !== "function") {
      return { promise: Promise.resolve(false), cancel() {} };
    }
    let settled = false;
    let sawLoading = false;
    let resolvePromise;
    const promise = new Promise((resolve) => {
      resolvePromise = resolve;
    });
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        tabs.onUpdated.removeListener(listener);
      } catch {
        // Ignore listener removal errors.
      }
      resolvePromise(value);
    };
    const listener = (id, changeInfo) => {
      if (id !== tabId) return;
      if (changeInfo?.status === "loading") sawLoading = true;
      if (changeInfo?.status === "complete" && sawLoading) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    tabs.onUpdated.addListener(listener);
    return {
      promise,
      cancel() {
        finish(false);
      },
    };
  }

  // Only Railway dashboard tabs may be reloaded. Tabs on *.up.railway.app
  // (applications hosted on Railway) and unrelated domains are left untouched.
  async function reloadRailwayTabs() {
    if (!tabs || typeof tabs.query !== "function" || typeof tabs.reload !== "function") {
      return { reloaded: 0, tabs: [] };
    }
    let found = [];
    try {
      found = await tabs.query({ url: RAILWAY_TAB_PATTERNS });
    } catch {
      return { reloaded: 0, tabs: [] };
    }
    let reloaded = 0;
    const reloadedTabs = [];
    const waits = [];
    for (const tab of reloadableTabs(found)) {
      if (!tab || typeof tab.id !== "number") continue;
      if (!isRailwayDashboardUrl(tab.url)) continue;
      const waiter = createTabReloadWaiter(tab.id);
      try {
        await tabs.reload(tab.id);
        reloaded += 1;
        reloadedTabs.push({ id: tab.id, url: tab.url });
        waits.push(waiter.promise);
      } catch {
        waiter.cancel();
        // The tab may have been closed in the meantime; ignore it.
      }
    }
    if (waits.length > 0) await Promise.all(waits);
    return { reloaded, tabs: reloadedTabs };
  }

  // After reload, asks the page whether it looks logged out. Only tabs that
  // were not already on a login URL before the switch are checked.
  async function checkDashboardTabs(tabList) {
    if (!siteStorage || typeof siteStorage.checkSession !== "function") return [];
    const candidates = (Array.isArray(tabList) ? tabList : []).filter(
      (tab) => tab && typeof tab.id === "number" && !isLoginUrl(tab.url),
    );
    if (candidates.length === 0) return [];
    try {
      const results = await siteStorage.checkSession(candidates.map((tab) => tab.id));
      return Array.isArray(results) ? results : [];
    } catch {
      return [];
    }
  }

  // Reads the live cookies and aligns the remembered active profile with them.
  // Detection only accepts a real, non-expired Railway session cookie.
  async function syncActive() {
    const state = await getState();
    const live = await getLiveCookies();
    const activeId = detectActive(state, live);
    const nextState = setActiveProfile(state, activeId);
    if (nextState.activeProfileId !== state.activeProfileId) {
      await saveState(nextState);
    }
    return {
      state: nextState,
      activeId,
      liveCount: live.length,
      liveSummary: summarizeLiveCookies(live, now()),
    };
  }

  async function addCurrentAccount({ name, email } = {}) {
    const state = await getState();
    const live = await getLiveCookies();
    if (live.length === 0) {
      throw new UserError(
        "Aucun cookie Railway trouvé. Connectez-vous d'abord à railway.com dans un onglet, puis réessayez.",
      );
    }
    if (!isConnected(live, now())) {
      throw new UserError(`${DISCONNECTED_MESSAGE} Aucun compte n'a été enregistré.`);
    }
    const captured = await captureSiteStorage();
    let result;
    try {
      result = addProfile(state, {
        name,
        email,
        cookies: live,
        storage: captured.snapshot ?? undefined,
        identity: extractAccountIdentity(live) ?? undefined,
        now: now(),
      });
    } catch (error) {
      throw asUserError(error);
    }
    result.state = setActiveProfile(result.state, result.profile.id);
    await saveState(result.state);
    return {
      state: result.state,
      profile: result.profile,
      storageWarnings: captured.warnings,
      liveSummary: summarizeLiveCookies(live, now()),
    };
  }

  // Puts the previous Railway cookies back after a failed installation and
  // checks that the previous rw.session pair really came back. Returns true
  // when the previous session was verified (or when there was none).
  async function restorePreviousCookies(previous) {
    try {
      for (const cookie of await getLiveCookies()) {
        try {
          await cookies.remove(buildRemoveDetails(cookie));
        } catch {
          // Best effort only.
        }
      }
    } catch {
      // Best effort only.
    }
    for (const cookie of previous) {
      try {
        await cookies.set(buildSetDetails(cookie));
      } catch {
        // Best effort only; the caller explains what happened.
      }
    }
    const expected = sessionCookies(previous).filter((cookie) => !isExpired(cookie, now()));
    if (expected.length === 0) return true;
    try {
      const restored = await getLiveCookies();
      return expected.every((cookie) => sameCookieValue(cookie, restored));
    } catch {
      return false;
    }
  }

  function rollbackNotice(restored) {
    if (restored) return "La session précédente a été restaurée dans la mesure du possible.";
    return "La session précédente n'a pas pu être entièrement restaurée : reconnectez-vous à railway.com.";
  }

  async function switchTo(id) {
    const state = await getState();
    const target = findProfile(state, id);
    if (!target) throw new UserError("Compte introuvable.");
    const targetSessionState = profileSessionState(target, now());
    if (targetSessionState === "missing") {
      throw new UserError(
        `Le profil « ${target.name} » ne contient aucun cookie de session Railway valide. Connectez-vous à railway.com avec ce compte, puis cliquez sur « Mettre à jour » sur ce profil avant de basculer.`,
      );
    }
    if (targetSessionState === "expired") {
      throw new UserError(
        "Les cookies de session de ce compte ont expiré. Reconnectez-vous à railway.com avec ce compte, puis mettez à jour le profil.",
      );
    }

    const live = await getLiveCookies();
    const activeId = detectActive(state, live);
    if (activeId && activeId === id) {
      throw new UserError(
        "Ce compte est déjà actif dans ce navigateur : aucune bascule n'est nécessaire.",
      );
    }
    let nextState = state;
    const storageWarnings = [];
    let leavingSnapshot = null;

    // Keep the cookies and site storage of the account that is leaving, in
    // case Railway refreshed them or the dashboard stored new state.
    if (activeId && activeId !== id) {
      const leaving = await captureSiteStorage();
      storageWarnings.push(...leaving.warnings);
      leavingSnapshot = leaving.snapshot ?? null;
      nextState = updateProfileCookies(nextState, activeId, live, now(), {
        storage: leavingSnapshot ?? undefined,
        identity: extractAccountIdentity(live) ?? undefined,
      });
    }

    const warnings = [];
    const failures = [];
    const failedKeys = new Set();

    // 1. Remove every current Railway cookie on every domain and path. A
    // second pass catches cookies that appeared during the first pass.
    const attempted = new Set();
    for (const cookie of live) {
      attempted.add(cookieKey(cookie));
      try {
        await cookies.remove(buildRemoveDetails(cookie));
      } catch (error) {
        warnings.push(`${cookie.name} : ${error?.message ?? error}`);
      }
    }
    try {
      for (const cookie of await getLiveCookies()) {
        const key = cookieKey(cookie);
        if (attempted.has(key)) continue;
        attempted.add(key);
        try {
          await cookies.remove(buildRemoveDetails(cookie));
        } catch (error) {
          warnings.push(`${cookie.name} : ${error?.message ?? error}`);
        }
      }
    } catch {
      // Best effort only.
    }

    // 2. Install the cookies of the chosen account. chrome.cookies.set
    // resolves to null when Chrome refuses the cookie.
    const installable = target.cookies.filter((cookie) => !isExpired(cookie, now()));
    for (const cookie of installable) {
      try {
        const installed = await cookies.set(buildSetDetails(cookie));
        if (installed === null) {
          failures.push(`${cookie.name} : cookie refusé par Chrome`);
          failedKeys.add(cookieKey(cookie));
        }
      } catch (error) {
        failures.push(`${cookie.name} : ${error?.message ?? error}`);
        failedKeys.add(cookieKey(cookie));
      }
    }

    // Nothing could be installed: restore the previous session when possible
    // and keep the stored state unchanged.
    if (installable.length > 0 && failedKeys.size === installable.length) {
      const restored = await restorePreviousCookies(live);
      throw new UserError(
        `Aucun cookie du compte « ${target.name} » n'a pu être réinstallé. ${rollbackNotice(restored)}`,
      );
    }

    // 3. Remove any live Railway cookie that is not part of the target profile
    // (for example email-login-known left by the previous account), then read
    // the cookies back and check that the session cookie really landed with
    // the right value. A null result from chrome.cookies.set is not the only
    // failure mode: Chrome can also silently drop a cookie.
    const targetKeys = new Set(installable.map((cookie) => cookieKey(cookie)));
    let afterInstall = await getLiveCookies();
    for (const cookie of afterInstall) {
      if (targetKeys.has(cookieKey(cookie))) continue;
      try {
        await cookies.remove(buildRemoveDetails(cookie));
      } catch (error) {
        warnings.push(`${cookie.name} : ${error?.message ?? error}`);
      }
    }
    afterInstall = await getLiveCookies();
    for (const cookie of installable) {
      if (failedKeys.has(cookieKey(cookie))) continue;
      if (!sameCookieValue(cookie, afterInstall)) {
        failures.push(`${cookie.name} : cookie absent ou valeur différente après écriture`);
      }
    }
    const expectedSessions = sessionCookies(installable).filter(
      (cookie) => !isExpired(cookie, now()),
    );
    const missingSessions = expectedSessions.filter(
      (cookie) => !sameCookieValue(cookie, afterInstall),
    );
    const presentNames = new Set(
      expectedSessions
        .filter((cookie) => sameCookieValue(cookie, afterInstall))
        .map((cookie) => cookie.name),
    );
    const missingPair = [SESSION_COOKIE_NAME, SESSION_SIG_COOKIE_NAME].filter(
      (name) => !presentNames.has(name),
    );
    if (expectedSessions.length === 0 || missingSessions.length > 0 || missingPair.length > 0) {
      const restored = await restorePreviousCookies(live);
      const missing = [
        ...new Set([...missingSessions.map((cookie) => cookie.name), ...missingPair]),
      ].join(", ");
      throw new UserError(
        `La session du compte « ${target.name} » n'a pas pu être vérifiée après installation : cookie de session ${missing ? `introuvable ou modifié (${missing})` : "absent du profil"}. L'onglet n'a pas été rechargé. ${rollbackNotice(restored)}`,
      );
    }

    // 4. Restore the dashboard's local/session/IndexedDB state for this profile
    // and clear old account storage on every Railway origin before the reload.
    const restoredStorage = await restoreSiteStorage(target.storage, { clearOthers: true });
    storageWarnings.push(...restoredStorage.warnings);

    // 5. Remember the chosen account, then reload open Railway dashboard tabs
    // immediately. The save is not awaited before the reload so the old page
    // has as little time as possible to write state or call the API.
    nextState = setActiveProfile(nextState, id);
    const savePromise = saveState(nextState);
    const liveSummary = summarizeLiveCookies(afterInstall, now());
    const reloadResult = await reloadRailwayTabs();
    await savePromise;

    // 6. Check the reloaded dashboard. If Railway rejected the restored
    // session (revoked or expired server-side), the page looks logged out even
    // though the cookies are present. Roll back to the previous account.
    const checkResults = await checkDashboardTabs(reloadResult.tabs);
    const rejected = checkResults.find((result) => result && result.loggedOut === true);
    if (rejected) {
      const restoredCookies = await restorePreviousCookies(live);
      let restoredStorageOk = true;
      if (leavingSnapshot) {
        const restored = await restoreSiteStorage(leavingSnapshot, { clearOthers: true });
        storageWarnings.push(...restored.warnings);
        restoredStorageOk = restored.restoredTabs > 0 || restored.warnings.length === 0;
      }
      await reloadRailwayTabs();
      const rollbackState = setActiveProfile(nextState, activeId ?? null);
      await saveState(rollbackState);
      const hadPreviousSession = sessionCookies(live).length > 0;
      const rollbackMessage = !hadPreviousSession
        ? "Aucune session précédente n'était active dans ce navigateur."
        : restoredCookies && restoredStorageOk
          ? "La session précédente a été restaurée."
          : "La session précédente n'a pas pu être entièrement restaurée : reconnectez-vous à railway.com.";
      throw new UserError(
        `Railway n'a pas accepté la session du compte « ${target.name} » après rechargement : elle a probablement été révoquée ou expirée côté serveur. ${rollbackMessage} Reconnectez-vous à railway.com avec « ${target.name} », puis cliquez sur « Mettre à jour » sur ce profil.`,
      );
    }

    return {
      state: nextState,
      targetId: id,
      warnings,
      failures,
      storageWarnings,
      reloadedTabs: reloadResult.reloaded,
      liveSummary,
    };
  }

  // Replaces the cookies of the active account with the live session.
  // Refuses a disconnected browser so a valid profile is never overwritten by
  // logged-out cookies.
  async function updateActiveAccount() {
    const state = await getState();
    const live = await getLiveCookies();
    if (live.length === 0) {
      throw new UserError(
        "Aucun cookie Railway trouvé. Connectez-vous d'abord à railway.com dans un onglet, puis réessayez. Aucun profil n'a été modifié.",
      );
    }
    if (!isConnected(live, now())) {
      throw new UserError(`${DISCONNECTED_MESSAGE} Aucun profil n'a été modifié.`);
    }
    const activeId = detectActive(state, live);
    if (!activeId) {
      throw new UserError(
        "Aucun compte enregistré n'est actif dans ce navigateur. Connectez-vous avec le compte à mettre à jour, puis réessayez.",
      );
    }
    return updateAccountCookies(activeId, { state, live });
  }

  // Explicit replacement: stores the live session into the chosen profile.
  // Used when Railway renewed the session cookie, so automatic detection fails.
  // The live session must be a real connected session, and it may never come
  // from another saved account.
  async function updateAccountCookies(id, context = null) {
    const state = context?.state ?? (await getState());
    const target = findProfile(state, id);
    if (!target) throw new UserError("Compte introuvable.");
    const live = context?.live ?? (await getLiveCookies());
    if (live.length === 0) {
      throw new UserError(
        `Aucun cookie Railway trouvé. Connectez-vous d'abord à railway.com dans un onglet, puis réessayez. Le profil « ${target.name} » n'a pas été modifié.`,
      );
    }
    if (!isConnected(live, now())) {
      throw new UserError(
        `${DISCONNECTED_MESSAGE} Le profil « ${target.name} » n'a pas été modifié.`,
      );
    }
    // Never overwrite a profile with the session of another saved account.
    const detected = detectActive(state, live);
    if (detected && detected !== id) {
      const other = findProfile(state, detected);
      throw new UserError(
        `La session actuelle du navigateur correspond au compte « ${other?.name ?? "inconnu"} ». Reconnectez-vous à railway.com avec le compte à mettre à jour, puis réessayez.`,
      );
    }
    const captured = await captureSiteStorage();
    let nextState;
    try {
      nextState = updateProfileCookies(state, id, live, now(), {
        storage: captured.snapshot ?? undefined,
        identity: extractAccountIdentity(live) ?? undefined,
      });
      nextState = setActiveProfile(nextState, id);
    } catch (error) {
      throw asUserError(error);
    }
    await saveState(nextState);
    return {
      state: nextState,
      profile: findProfile(nextState, id),
      storageWarnings: captured.warnings,
      liveSummary: summarizeLiveCookies(live, now()),
    };
  }

  async function renameAccount(id, name) {
    const state = await getState();
    let nextState;
    try {
      nextState = renameProfile(state, id, name);
    } catch (error) {
      throw asUserError(error);
    }
    await saveState(nextState);
    return { state: nextState, profile: findProfile(nextState, id) };
  }

  async function removeAccount(id) {
    const state = await getState();
    let nextState;
    try {
      nextState = removeProfile(state, id);
    } catch (error) {
      throw asUserError(error);
    }
    await saveState(nextState);
    return { state: nextState, wasActive: state.activeProfileId === id };
  }

  return {
    getState,
    getLiveCookies,
    syncActive,
    addCurrentAccount,
    switchTo,
    updateActiveAccount,
    updateAccountCookies,
    renameAccount,
    removeAccount,
  };
}

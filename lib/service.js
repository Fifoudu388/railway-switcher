// Orchestrates cookie and site-storage capture, account switching and tab
// reloads. Chrome APIs are injected so the whole flow can be tested with fakes.

import {
  buildRemoveDetails,
  buildSetDetails,
  cookieKey,
  extractAccountIdentity,
  isExpired,
  isRailwayCookie,
  isRailwayDashboardUrl,
  normalizeCookie,
  RAILWAY_DOMAINS,
  RAILWAY_PARTITION_SITES,
  RAILWAY_TAB_PATTERNS,
  sortCookies,
} from "./cookies.js";
import { createChromePageStorage } from "./page-storage.js";
import { sanitizeStorageSnapshot } from "./storage-snapshot.js";
import {
  addProfile,
  detectActive,
  findProfile,
  isProfileExpired,
  normalizeState,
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
    for (const domain of domains) {
      const filters = [{ domain }];
      for (const topLevelSite of RAILWAY_PARTITION_SITES) {
        filters.push({ domain, partitionKey: { topLevelSite } });
      }
      for (const filter of filters) {
        for (const raw of await readCookies(filter)) {
          if (!isRailwayCookie(raw)) continue;
          const cookie = normalizeCookie(raw);
          byKey.set(cookieKey(cookie), cookie);
        }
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

  async function restoreSiteStorage(snapshot) {
    if (!siteStorage || typeof siteStorage.restore !== "function" || !snapshot) {
      return { restoredTabs: 0, warnings: [] };
    }
    try {
      const result = await siteStorage.restore(snapshot);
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

  // Only Railway dashboard tabs may be reloaded. Tabs on *.up.railway.app
  // (applications hosted on Railway) and unrelated domains are left untouched.
  async function reloadRailwayTabs() {
    if (!tabs || typeof tabs.query !== "function" || typeof tabs.reload !== "function") return 0;
    let found = [];
    try {
      found = await tabs.query({ url: RAILWAY_TAB_PATTERNS });
    } catch {
      return 0;
    }
    let reloaded = 0;
    for (const tab of reloadableTabs(found)) {
      if (!tab || typeof tab.id !== "number") continue;
      if (!isRailwayDashboardUrl(tab.url)) continue;
      try {
        await tabs.reload(tab.id);
        reloaded += 1;
      } catch {
        // The tab may have been closed in the meantime; ignore it.
      }
    }
    return reloaded;
  }

  // Reads the live cookies and aligns the remembered active profile with them.
  async function syncActive() {
    const state = await getState();
    const live = await getLiveCookies();
    const activeId = detectActive(state, live);
    const nextState = setActiveProfile(state, activeId);
    if (nextState.activeProfileId !== state.activeProfileId) {
      await saveState(nextState);
    }
    return { state: nextState, activeId, liveCount: live.length };
  }

  async function addCurrentAccount({ name, email } = {}) {
    const state = await getState();
    const live = await getLiveCookies();
    if (live.length === 0) {
      throw new UserError(
        "Aucun cookie Railway trouvé. Connectez-vous d'abord à railway.com dans un onglet, puis réessayez.",
      );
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
    };
  }

  async function switchTo(id) {
    const state = await getState();
    const target = findProfile(state, id);
    if (!target) throw new UserError("Compte introuvable.");
    if (isProfileExpired(target, now())) {
      throw new UserError(
        "Les cookies de ce compte ont expiré. Reconnectez-vous à railway.com avec ce compte, puis mettez à jour le profil.",
      );
    }

    const live = await getLiveCookies();
    const activeId = detectActive(state, live);
    let nextState = state;

    const storageWarnings = [];

    // Keep the cookies and site storage of the account that is leaving, in
    // case Railway refreshed them or the dashboard stored new state.
    if (activeId && activeId !== id) {
      const leaving = await captureSiteStorage();
      storageWarnings.push(...leaving.warnings);
      nextState = updateProfileCookies(nextState, activeId, live, now(), {
        storage: leaving.snapshot ?? undefined,
        identity: extractAccountIdentity(live) ?? undefined,
      });
    }

    const warnings = [];
    const failures = [];

    // 1. Remove the current Railway cookies.
    for (const cookie of live) {
      try {
        await cookies.remove(buildRemoveDetails(cookie));
      } catch (error) {
        warnings.push(`${cookie.name} : ${error?.message ?? error}`);
      }
    }

    // 2. Install the cookies of the chosen account. chrome.cookies.set
    // resolves to null when Chrome refuses the cookie.
    const installable = target.cookies.filter((cookie) => !isExpired(cookie, now()));
    for (const cookie of installable) {
      try {
        const installed = await cookies.set(buildSetDetails(cookie));
        if (installed === null) {
          failures.push(`${cookie.name} : cookie refusé par Chrome`);
        }
      } catch (error) {
        failures.push(`${cookie.name} : ${error?.message ?? error}`);
      }
    }

    // Nothing could be installed: restore the previous session when possible
    // and keep the stored state unchanged.
    if (installable.length > 0 && failures.length === installable.length) {
      for (const cookie of live) {
        try {
          await cookies.set(buildSetDetails(cookie));
        } catch {
          // Best effort only; the error below tells the user what happened.
        }
      }
      throw new UserError(
        `Aucun cookie du compte « ${target.name} » n'a pu être réinstallé. La session précédente a été restaurée dans la mesure du possible.`,
      );
    }

    // 3. Restore the dashboard's local/session/IndexedDB state for this profile
    // before the reload, so the page starts with the right session markers.
    if (target.storage) {
      const restored = await restoreSiteStorage(target.storage);
      storageWarnings.push(...restored.warnings);
    }

    // 4. Remember the chosen account, then reload open Railway dashboard tabs.
    nextState = setActiveProfile(nextState, id);
    await saveState(nextState);
    const reloadedTabs = await reloadRailwayTabs();

    return {
      state: nextState,
      targetId: id,
      warnings,
      failures,
      storageWarnings,
      reloadedTabs,
    };
  }

  // Replaces the cookies of the active account with the live session.
  async function updateActiveAccount() {
    const state = await getState();
    const live = await getLiveCookies();
    if (live.length === 0) {
      throw new UserError(
        "Aucun cookie Railway trouvé. Connectez-vous d'abord à railway.com dans un onglet, puis réessayez.",
      );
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
  // Used when Railway changed the session cookie, so automatic detection fails.
  async function updateAccountCookies(id, context = null) {
    const state = context?.state ?? (await getState());
    const target = findProfile(state, id);
    if (!target) throw new UserError("Compte introuvable.");
    const live = context?.live ?? (await getLiveCookies());
    if (live.length === 0) {
      throw new UserError(
        "Aucun cookie Railway trouvé. Connectez-vous d'abord à railway.com dans un onglet, puis réessayez.",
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

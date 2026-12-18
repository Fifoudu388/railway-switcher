import {
  createEmptyState,
  findProfile,
  profileSessionState,
  STORAGE_KEY,
  MAX_EMAIL_LENGTH,
  MAX_NAME_LENGTH,
} from "./lib/store.js";
import { buildDiagnostics } from "./lib/diagnostics.js";
import { createRailwayService, UserError } from "./lib/service.js";

const storage = {
  async read() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    return data?.[STORAGE_KEY] ?? null;
  },
  async write(state) {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  },
};

const service = createRailwayService({
  cookies: chrome.cookies,
  tabs: chrome.tabs,
  scripting: chrome.scripting,
  storage,
});

const els = {
  activeSummary: document.getElementById("active-summary"),
  activeName: document.getElementById("active-name"),
  activeEmail: document.getElementById("active-email"),
  accountList: document.getElementById("account-list"),
  accountCount: document.getElementById("account-count"),
  emptyState: document.getElementById("empty-state"),
  addToggle: document.getElementById("add-toggle"),
  addForm: document.getElementById("add-form"),
  addName: document.getElementById("add-name"),
  addEmail: document.getElementById("add-email"),
  addCancel: document.getElementById("add-cancel"),
  status: document.getElementById("status"),
  diagnosticsBody: document.getElementById("diagnostics-body"),
};

const dateFormatter = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

let state = createEmptyState();
let activeId = null;
let liveSummary = {
  connected: false,
  liveCount: 0,
  sessionCount: 0,
  sessionNames: [],
  domains: [],
};
let busy = false;
let addOpen = false;
let editingId = null;
let confirmDeleteId = null;
let confirmUpdateId = null;
let statusTimer = null;

function formatDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "date inconnue";
  try {
    return dateFormatter.format(new Date(ms));
  } catch {
    return "date inconnue";
  }
}

function plural(count, singular, pluralForm) {
  return `${count} ${count > 1 ? pluralForm : singular}`;
}

function showStatus(message, kind = "info") {
  window.clearTimeout(statusTimer);
  els.status.textContent = message;
  els.status.className = `status status-${kind}`;
  els.status.hidden = false;
  if (kind === "success" || kind === "info") {
    statusTimer = window.setTimeout(() => {
      els.status.hidden = true;
    }, 8000);
  }
}

function hideStatus() {
  window.clearTimeout(statusTimer);
  els.status.hidden = true;
}

function makeElement(tag, options = {}, children = []) {
  const el = document.createElement(tag);
  if (options.className) el.className = options.className;
  if (options.text !== undefined) el.textContent = options.text;
  if (options.title) el.title = options.title;
  if (options.attrs) {
    for (const [key, value] of Object.entries(options.attrs)) {
      if (value === false || value === null || value === undefined) continue;
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child) el.appendChild(child);
  }
  return el;
}

function actionButton(action, id, label, className = "", disabled = false) {
  const button = makeElement("button", {
    className: `link-btn ${className}`.trim(),
    text: label,
    attrs: { type: "button", "data-action": action, "data-id": id },
  });
  button.disabled = disabled;
  return button;
}

function buildRenameForm(profile) {
  const form = makeElement("form", {
    className: "inline-form",
    attrs: { "data-rename-form": profile.id, novalidate: true },
  });
  const label = makeElement("label", {
    text: "Nouveau nom",
    attrs: { for: `rename-input-${profile.id}` },
  });
  const input = makeElement("input", {
    attrs: {
      id: `rename-input-${profile.id}`,
      type: "text",
      maxlength: MAX_NAME_LENGTH,
      value: profile.name,
      autocomplete: "off",
      "data-rename-input": true,
    },
  });
  const actions = makeElement("div", { className: "form-actions" }, [
    makeElement("button", {
      className: "btn btn-primary btn-small",
      text: "Valider",
      attrs: { type: "submit" },
    }),
    actionButton("rename-cancel", profile.id, "Annuler", "btn btn-ghost btn-small"),
  ]);
  form.append(label, input, actions);
  return form;
}

function buildUpdateConfirm(profile) {
  return makeElement("div", { className: "confirm confirm-update" }, [
    makeElement("p", {
      text: `Remplacer les cookies enregistrés de « ${profile.name} » par la session actuelle du navigateur ?`,
      attrs: { style: "margin:0" },
    }),
    makeElement("div", { className: "form-actions" }, [
      actionButton("update-confirm", profile.id, "Remplacer", "primary", busy),
      actionButton("update-cancel", profile.id, "Annuler", "", busy),
    ]),
  ]);
}

function buildDeleteConfirm(profile) {
  return makeElement("div", { className: "confirm" }, [
    makeElement("p", {
      text: `Supprimer le profil « ${profile.name} » et ses cookies enregistrés ? Cette action est irréversible.`,
      attrs: { style: "margin:0" },
    }),
    makeElement("div", { className: "form-actions" }, [
      actionButton("delete-confirm", profile.id, "Supprimer", "danger", busy),
      actionButton("delete-cancel", profile.id, "Annuler", "", busy),
    ]),
  ]);
}

function buildAccountItem(profile) {
  const isActive = profile.id === activeId;
  const sessionState = profileSessionState(profile, Date.now());
  const missingSession = sessionState === "missing";
  const expiredSession = sessionState === "expired";
  const needsReconnect = missingSession || expiredSession;
  const li = makeElement("li", {
    className: `account${isActive ? " is-active" : ""}`,
    attrs: { "data-id": profile.id },
  });

  const email = makeElement("span", {
    className: "account-email",
    text: profile.email || "Email non renseigné",
  });
  const meta = makeElement("span", { className: "account-meta" }, [
    document.createTextNode(
      `Mis à jour le ${formatDate(profile.updatedAt)} · ${plural(profile.cookies.length, "cookie", "cookies")}`,
    ),
  ]);
  if (needsReconnect) {
    meta.append(document.createTextNode(" · "));
    meta.append(
      makeElement("span", {
        className: "expired",
        text: missingSession ? "Reconnexion requise (session absente)" : "Reconnexion requise (session expirée)",
        title: "Cliquez sur « Mettre à jour » après vous être reconnecté à railway.com avec ce compte.",
      }),
    );
  }

  let badge;
  if (isActive) {
    badge = makeElement("span", { className: "badge badge-active", text: "Actif" });
  } else if (needsReconnect) {
    badge = makeElement("span", { className: "badge badge-warning", text: "Reconnexion requise" });
  } else {
    badge = makeElement("span", { className: "badge badge-switch", text: "Basculer →" });
  }

  const main = makeElement(
    "button",
    {
      className: "account-main",
      attrs: {
        type: "button",
        "data-action": "switch",
        "data-id": profile.id,
        "aria-label": isActive
          ? `${profile.name} (compte actif)`
          : needsReconnect
            ? `${profile.name} (reconnexion requise)`
            : `Basculer vers ${profile.name}`,
        "aria-current": isActive ? "true" : null,
      },
    },
    [
      makeElement("span", { className: "account-radio", attrs: { "aria-hidden": "true" } }),
      makeElement("span", { className: "account-info" }, [
        makeElement("span", { className: "account-name", text: profile.name }),
        email,
        meta,
      ]),
      badge,
    ],
  );
  main.disabled = busy;
  li.append(main);

  if (editingId === profile.id) {
    li.append(buildRenameForm(profile));
  } else if (confirmDeleteId === profile.id) {
    li.append(buildDeleteConfirm(profile));
  } else if (confirmUpdateId === profile.id) {
    li.append(buildUpdateConfirm(profile));
  } else {
    const actions = [
      actionButton("rename", profile.id, "Renommer", "", busy),
      actionButton("update", profile.id, "Mettre à jour", "", busy),
      actionButton("delete", profile.id, "Supprimer", "danger", busy),
    ];
    li.append(makeElement("div", { className: "account-actions" }, actions));
  }
  return li;
}

function renderActiveSummary() {
  const active = findProfile(state, activeId);
  els.activeSummary.classList.toggle("is-active", Boolean(active));
  if (active) {
    els.activeName.textContent = active.name;
    els.activeEmail.textContent = active.email || "";
    els.activeEmail.hidden = !active.email;
    return;
  }
  els.activeEmail.hidden = true;
  if (state.profiles.length === 0) {
    els.activeName.textContent = liveSummary.connected
      ? "Aucun compte enregistré"
      : "Déconnecté de Railway";
    els.activeEmail.textContent = liveSummary.connected
      ? "Ajoutez le compte Railway actuel pour commencer."
      : "Connectez-vous à railway.com, puis ajoutez le compte actuel.";
    els.activeEmail.hidden = false;
  } else if (!liveSummary.connected) {
    els.activeName.textContent = "Déconnecté de Railway";
    els.activeEmail.textContent =
      "Aucune session Railway active dans ce navigateur. Connectez-vous à railway.com, puis cliquez sur « Mettre à jour » sur le profil correspondant.";
    els.activeEmail.hidden = false;
  } else {
    els.activeName.textContent = "Aucun compte enregistré détecté";
    els.activeEmail.textContent =
      "Si vous venez de vous connecter, cliquez sur « Mettre à jour » sur le compte correspondant. Sinon, connectez-vous à railway.com.";
    els.activeEmail.hidden = false;
  }
}

function diagnosticLine(parts, warning = false) {
  const line = makeElement("p", {
    className: `diagnostics-line${warning ? " diagnostics-warning" : ""}`,
    attrs: { style: "margin:0" },
  });
  for (const part of parts) {
    if (typeof part === "string") {
      line.append(document.createTextNode(part));
    } else if (part && part.text !== undefined) {
      line.append(makeElement(part.strong ? "strong" : "span", { text: part.text }));
    }
  }
  return line;
}

function describeDomains(domains) {
  if (!Array.isArray(domains) || domains.length === 0) return "aucun";
  return domains.map((entry) => `${entry.domain} (${entry.count})`).join(", ");
}

function describeStorage(storage) {
  if (!storage?.present) return "aucun stockage de site enregistré";
  const parts = storage.origins.map(
    (origin) =>
      `${origin.origin} : ${origin.localKeys} clé(s) localStorage, ${origin.sessionKeys} clé(s) sessionStorage, ${origin.indexedDBDatabases} base(s) IndexedDB / ${origin.indexedDBRecords} enregistrement(s)`,
  );
  return parts.join(" · ");
}

function renderDiagnostics() {
  if (!els.diagnosticsBody) return;
  const diagnostics = buildDiagnostics({ state, liveSummary, activeId, now: Date.now() });
  const lines = [];
  lines.push(
    diagnosticLine([
      { strong: true, text: "Navigateur : " },
      diagnostics.connected ? "connecté à Railway" : "déconnecté (aucune session Railway active)",
    ], !diagnostics.connected),
  );
  lines.push(
    diagnosticLine([
      { strong: true, text: "Cookie de session présent : " },
      diagnostics.liveSessionCookiePresent ? "oui" : "non",
      diagnostics.liveSessionNames.length > 0
        ? ` (${diagnostics.liveSessionNames.join(", ")})`
        : "",
    ]),
  );
  for (const [label, info] of [
    ["Cookie de session rw.session : ", diagnostics.liveRwSession],
    ["Cookie rw.session.sig : ", diagnostics.liveRwSessionSig],
  ]) {
    if (!info) continue;
    const location = `${info.domain}, chemin ${info.path}`;
    const status = !info.present
      ? `absent (attendu : ${location})`
      : info.expired
        ? `expiré (${location})`
        : `présent (${location})`;
    lines.push(
      diagnosticLine([{ strong: true, text: label }, status], !info.present || info.expired),
    );
  }
  lines.push(
    diagnosticLine([
      { strong: true, text: "Cookies Railway dans le navigateur : " },
      `${diagnostics.liveCookieCount} — ${describeDomains(diagnostics.liveDomains)}`,
    ]),
  );
  const active = findProfile(state, activeId);
  lines.push(
    diagnosticLine([
      { strong: true, text: "Compte actif détecté : " },
      active ? active.name : "aucun",
    ]),
  );
  for (const warning of diagnostics.warnings) {
    lines.push(diagnosticLine([`⚠ ${warning}`], true));
  }
  for (const profile of diagnostics.profiles) {
    lines.push(
      diagnosticLine([
        { strong: true, text: `${profile.name}${profile.isActive ? " (actif)" : ""} : ` },
        profile.validSession
          ? `session valide (${profile.sessionNames.join(", ") || "cookie de session"})`
          : profile.sessionState === "expired"
            ? "session expirée"
            : "aucun cookie de session enregistré",
      ], !profile.validSession),
    );
    lines.push(
      diagnosticLine([
        `Mis à jour le ${formatDate(profile.updatedAt)} · ${plural(profile.cookieCount, "cookie", "cookies")} — ${describeDomains(profile.cookieDomains)}`,
      ]),
    );
    lines.push(diagnosticLine([`Stockage : ${describeStorage(profile.storage)}`]));
    for (const warning of profile.warnings) {
      lines.push(diagnosticLine([`⚠ ${warning}`], true));
    }
  }
  els.diagnosticsBody.replaceChildren(...lines);
}

function renderAddForm() {
  els.addForm.hidden = !addOpen;
  els.addToggle.textContent = addOpen ? "Fermer le formulaire" : "+ Ajouter le compte actuel";
  els.addToggle.setAttribute("aria-expanded", addOpen ? "true" : "false");
  els.addToggle.disabled = busy;
  els.addName.maxLength = MAX_NAME_LENGTH;
  els.addEmail.maxLength = MAX_EMAIL_LENGTH;
}

function render() {
  renderActiveSummary();
  renderAddForm();
  renderDiagnostics();
  els.accountCount.textContent =
    state.profiles.length === 0 ? "" : plural(state.profiles.length, "compte", "comptes");
  els.emptyState.hidden = state.profiles.length > 0;

  const focusedId = document.activeElement?.id;
  els.accountList.replaceChildren(...state.profiles.map(buildAccountItem));
  if (focusedId) {
    const target = document.getElementById(focusedId);
    if (target) target.focus();
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  render();
  try {
    await action();
  } catch (error) {
    const message =
      error instanceof UserError
        ? error.message
        : `Une erreur est survenue : ${error?.message ?? String(error)}`;
    showStatus(message, "error");
  } finally {
    busy = false;
    render();
  }
}

async function handleSwitch(id) {
  if (id === activeId) {
    showStatus("Ce compte est déjà actif dans ce navigateur.", "info");
    return;
  }
  const target = findProfile(state, id);
  if (target && profileSessionState(target, Date.now()) !== "ok") {
    const reason =
      profileSessionState(target, Date.now()) === "expired"
        ? "La session enregistrée de ce compte a expiré."
        : "Ce profil ne contient pas de cookie de session Railway valide.";
    showStatus(
      `${reason} Connectez-vous à railway.com avec ce compte, puis cliquez sur « Mettre à jour » sur ce profil avant de basculer.`,
      "warning",
    );
    return;
  }
  await run(async () => {
    const result = await service.switchTo(id);
    state = result.state;
    activeId = id;
    liveSummary = result.liveSummary ?? liveSummary;
    const name = findProfile(state, id)?.name ?? "ce compte";
    let message = `Session basculée vers « ${name} ».`;
    if (result.reloadedTabs > 0) {
      message += ` ${plural(result.reloadedTabs, "onglet Railway rechargé", "onglets Railway rechargés")}.`;
    }
    const problems = [];
    if (result.failures.length > 0) {
      problems.push(
        `${plural(result.failures.length, "cookie n'a", "cookies n'ont")} pas pu être réinstallé${result.failures.length > 1 ? "s" : ""}`,
      );
    }
    if (result.warnings.length > 0) {
      problems.push(
        `${plural(result.warnings.length, "ancien cookie n'a", "anciens cookies n'ont")} pas pu être supprimé${result.warnings.length > 1 ? "s" : ""}`,
      );
    }
    const details = [];
    if (problems.length > 0) {
      details.push(`${problems.join(" et ")}.`);
    }
    if (result.storageWarnings?.length > 0) {
      details.push(result.storageWarnings.join(" "));
    }
    if (details.length > 0) {
      message += ` Attention : ${details.join(" ")}`;
      showStatus(message, "warning");
    } else {
      showStatus(message, "success");
    }
  });
}

async function handleUpdateActive() {
  await run(async () => {
    const result = await service.updateActiveAccount();
    state = result.state;
    activeId = result.profile.id;
    liveSummary = result.liveSummary ?? liveSummary;
    let message = `Cookies du compte « ${result.profile.name} » mis à jour. Session Railway vérifiée. Ils restent sur cette machine.`;
    if (result.storageWarnings?.length > 0) {
      message += ` Attention : ${result.storageWarnings.join(" ")}`;
      showStatus(message, "warning");
    } else {
      showStatus(message, "success");
    }
  });
}

async function handleUpdateProfile(id) {
  await run(async () => {
    const result = await service.updateAccountCookies(id);
    state = result.state;
    activeId = result.profile.id;
    liveSummary = result.liveSummary ?? liveSummary;
    confirmUpdateId = null;
    let message = `Cookies du compte « ${result.profile.name} » remplacés par la session actuelle du navigateur. Session Railway vérifiée.`;
    if (result.storageWarnings?.length > 0) {
      message += ` Attention : ${result.storageWarnings.join(" ")}`;
      showStatus(message, "warning");
    } else {
      showStatus(message, "success");
    }
  });
}

async function handleAddSubmit(event) {
  event.preventDefault();
  if (busy) return;
  await run(async () => {
    const result = await service.addCurrentAccount({
      name: els.addName.value,
      email: els.addEmail.value,
    });
    state = result.state;
    activeId = result.profile.id;
    liveSummary = result.liveSummary ?? liveSummary;
    els.addForm.reset();
    addOpen = false;
    let message = `Compte « ${result.profile.name} » enregistré avec ${plural(result.profile.cookies.length, "cookie", "cookies")}. Session Railway vérifiée. Ils restent sur cette machine.`;
    if (result.storageWarnings?.length > 0) {
      message += ` Attention : ${result.storageWarnings.join(" ")}`;
      showStatus(message, "warning");
    } else {
      showStatus(message, "success");
    }
  });
}

async function handleRenameSubmit(id, form) {
  const input = form.querySelector("input[data-rename-input]");
  const value = input ? input.value : "";
  await run(async () => {
    const result = await service.renameAccount(id, value);
    state = result.state;
    editingId = null;
    showStatus(`Compte renommé en « ${result.profile.name} ».`, "success");
  });
}

async function handleDelete(id) {
  await run(async () => {
    const result = await service.removeAccount(id);
    state = result.state;
    confirmDeleteId = null;
    if (result.wasActive) activeId = null;
    showStatus("Profil supprimé. Les cookies enregistrés pour ce compte ont été effacés.", "success");
  });
}

els.accountList.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button || busy) return;
  const { action, id } = button.dataset;
  if (action === "switch") {
    handleSwitch(id);
  } else if (action === "rename") {
    editingId = id;
    confirmDeleteId = null;
    confirmUpdateId = null;
    render();
    document.getElementById(`rename-input-${id}`)?.focus();
  } else if (action === "update") {
    if (id === activeId) {
      handleUpdateActive();
    } else {
      confirmUpdateId = id;
      confirmDeleteId = null;
      editingId = null;
      render();
    }
  } else if (action === "update-confirm") {
    handleUpdateProfile(id);
  } else if (action === "update-cancel") {
    confirmUpdateId = null;
    render();
  } else if (action === "delete") {
    confirmDeleteId = id;
    editingId = null;
    confirmUpdateId = null;
    render();
  } else if (action === "rename-cancel") {
    editingId = null;
    render();
  } else if (action === "delete-confirm") {
    handleDelete(id);
  } else if (action === "delete-cancel") {
    confirmDeleteId = null;
    render();
  }
});

els.accountList.addEventListener("submit", (event) => {
  const form = event.target.closest("form[data-rename-form]");
  if (!form) return;
  event.preventDefault();
  if (busy) return;
  handleRenameSubmit(form.dataset.renameForm, form);
});

els.addToggle.addEventListener("click", () => {
  addOpen = !addOpen;
  if (addOpen) hideStatus();
  render();
  if (addOpen) els.addName.focus();
});

els.addCancel.addEventListener("click", () => {
  addOpen = false;
  els.addForm.reset();
  render();
});

els.addForm.addEventListener("submit", handleAddSubmit);

async function init() {
  await run(async () => {
    const result = await service.syncActive();
    state = result.state;
    activeId = result.activeId;
    liveSummary = result.liveSummary ?? liveSummary;
  });
}

init();

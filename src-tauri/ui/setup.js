const invoke = (command, args) => window.__TAURI__.core.invoke(command, args);
const byId = (id) => document.getElementById(id);
const status = byId("status");
const slots = [
  "OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
];
let fields = [];
let garminStatus = "not configured";
let garminOpen = false;
let garminRequiredAtLaunch = false;
let onboarding = null;
let firstRun = false;
let step = 0;
let busy = false;
let unknownOutcome = false;
const v1Refusal =
  "This version of Outbeat can't open your old settings. Your files are unchanged. Open Outbeat 0.2.0 or earlier once to update the settings.";
let catalog = { version: 1, entries: [], defaultEntryId: null };
let savedChatgptEntries = [];
let loadedRevision = null;
let settingsEpoch = 0;
let restartFocus = null;
let noticeCloseEpoch = null;
let savePending = false;
let garminCheckPending = false;
const restartDialog = byId("restart-required");
function closeRestart() {
  noticeCloseEpoch = null;
  if (restartDialog.open) restartDialog.close();
}
async function closeSettings() {
  try {
    await invoke("settings_close");
  } catch {
    status.textContent +=
      " Settings could not close. Use the window close button.";
  }
}
function dismissNotice() {
  const close = noticeCloseEpoch !== null && noticeCloseEpoch === settingsEpoch;
  closeRestart();
  if (close) closeSettings();
}
function showNotice(restart, warning, focus) {
  byId("restart-heading").textContent = restart
    ? "Restart required"
    : "Saved with a warning";
  byId("restart-description").hidden = !restart;
  byId("save-warning").textContent = warning ?? "";
  byId("save-warning").hidden = !warning;
  restartDialog.setAttribute(
    "aria-describedby",
    [restart && "restart-description", warning && "save-warning"]
      .filter(Boolean)
      .join(" "),
  );
  restartFocus = focus;
  noticeCloseEpoch = garminRequiredAtLaunch ? null : settingsEpoch;
  restartDialog.showModal();
  byId("restart-dismiss").focus();
}
restartDialog.addEventListener("close", () => {
  const target = restartFocus;
  restartFocus = null;
  if (target?.isConnected && !target.disabled && !target.closest("[hidden]"))
    target.focus();
});
byId("restart-dismiss").addEventListener("click", dismissNotice);
restartDialog.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    dismissNotice();
  } else if (event.key === "Tab") {
    event.preventDefault();
    byId("restart-dismiss").focus();
  }
});

const keyStates = new Map();
const keyPresence = "••••••••";
const GARMIN_SLOT = "GARMIN_API_KEY";
const MAPBOX_SLOT = "MAPBOX_ACCESS_TOKEN";
const mapboxRefusal =
  "Enter a Mapbox public token starting with pk.; secret tokens are not accepted.";
function renderKey(slot) {
  const state = keyStates.get(slot);
  const input = byId(slot);
  input.placeholder =
    state?.present && state.intent === "unchanged"
      ? keyPresence
      : slot === MAPBOX_SLOT
        ? "pk.…"
        : "Enter API key";
  input.disabled =
    (slot === GARMIN_SLOT || slot === MAPBOX_SLOT ? busy : catalogLocked()) ||
    !state?.available;
  byId(`${slot}-status`).textContent = !state?.available
    ? "Unavailable — reload before editing"
    : state.intent === "replace"
      ? "Replacement pending Save"
      : state.intent === "clear"
        ? "Removal pending Save"
        : state.present
          ? "Configured — saved key hidden"
          : "Not configured";
}
function resetGarminKey(status) {
  keyStates.set(GARMIN_SLOT, {
    available: ["configured", "not configured", "reconnect-required"].includes(
      status,
    ),
    present: status === "configured",
    intent: "unchanged",
    replacement: "",
  });
  byId(GARMIN_SLOT).value = "";
  renderKey(GARMIN_SLOT);
}
function takeGarminKeyUpdate() {
  const state = keyStates.get(GARMIN_SLOT);
  const update =
    state?.intent === "replace"
      ? { intent: "replace", value: state.replacement }
      : { intent: state?.intent === "clear" ? "clear" : "unchanged" };
  clearGarminDraft();
  return update;
}
function clearGarminDraft() {
  const state = keyStates.get(GARMIN_SLOT);
  if (state) {
    state.intent = "unchanged";
    state.replacement = "";
  }
  byId(GARMIN_SLOT).value = "";
  renderKey(GARMIN_SLOT);
}
function resetKeys(metadata) {
  for (const slot of [...slots, MAPBOX_SLOT]) {
    const presence = metadata?.[slot];
    keyStates.set(slot, {
      available: ["configured", "not configured"].includes(presence),
      present: presence === "configured",
      intent: "unchanged",
      replacement: "",
    });
    byId(slot).value = "";
    renderKey(slot);
  }
}
function clearKeyDrafts() {
  for (const slot of [...slots, MAPBOX_SLOT]) {
    const state = keyStates.get(slot);
    if (state) {
      state.intent = "unchanged";
      state.replacement = "";
    }
    byId(slot).value = "";
    renderKey(slot);
  }
}
function takeKeyUpdates() {
  const update = (slot) => {
    const state = keyStates.get(slot);
    return state?.intent === "replace"
      ? { intent: "replace", value: state.replacement }
      : { intent: state?.intent === "clear" ? "clear" : "unchanged" };
  };
  const keys = Object.fromEntries(slots.map((slot) => [slot, update(slot)]));
  const mapbox = update(MAPBOX_SLOT);
  if (mapbox.intent !== "unchanged") keys[MAPBOX_SLOT] = mapbox;
  clearKeyDrafts();
  return keys;
}
function mapboxDraftRefused() {
  const state = keyStates.get(MAPBOX_SLOT);
  return (
    state?.intent === "replace" && !/^pk\.[\x21-\x7e]+$/.test(state.replacement)
  );
}
function editKey(slot) {
  const state = keyStates.get(slot);
  if (
    (slot === GARMIN_SLOT || slot === MAPBOX_SLOT ? busy : catalogLocked()) ||
    !state?.available
  )
    return;
  state.replacement = byId(slot).value;
  state.intent = state.replacement
    ? "replace"
    : state.present
      ? "clear"
      : "unchanged";
  renderKey(slot);
  if (slot === GARMIN_SLOT) renderConnection();
  else if (slot === MAPBOX_SLOT) renderMapboxError();
  else renderSummaryModels();
}
function renderMapboxError() {
  byId("mapbox-error").textContent = mapboxDraftRefused() ? mapboxRefusal : "";
}
function deleteKeyPresence(slot, event) {
  const state = keyStates.get(slot);
  if (
    (slot === GARMIN_SLOT || slot === MAPBOX_SLOT ? busy : catalogLocked()) ||
    !state?.available ||
    !state.present ||
    state.intent !== "unchanged"
  )
    return;
  event.preventDefault();
  state.intent = "clear";
  renderKey(slot);
  if (slot === GARMIN_SLOT) renderConnection();
  else if (slot === MAPBOX_SLOT) renderMapboxError();
  else renderSummaryModels();
}

const providers = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  ollama: "Ollama",
  openrouter: "OpenRouter",
  anthropic: "Anthropic",
  chatgpt: "ChatGPT plan",
};
let chatgptConnections = [];
let chatgptPending = false;
let chatgptAuthorizing = false;
let chatgptContext = null;
let chatgptRead = 0;
let chatgptWelcomeRegistration = null;
let chatgptSelectionMade = false;
const chatgptWelcome = byId("chatgpt-welcome");
function selectedChatgpt() {
  return chatgptConnections.find(
    (connection) => connection.id === byId("chatgpt-account").value,
  );
}
function chatgptAvailable(entry) {
  return chatgptConnections.some(
    (connection) =>
      connection.id === entry.registrationId &&
      connection.planEnabled &&
      connection.state === "connected" &&
      connection.models.some((model) => model.slug === entry.modelId),
  );
}
function chatgptEntryLabel(entry) {
  if (entry.provider !== "chatgpt")
    return `${providers[entry.provider]} / ${entry.modelId}`;
  const index = chatgptConnections.findIndex(
    (connection) => connection.id === entry.registrationId,
  );
  const connection = chatgptConnections[index];
  const model = connection?.models.find(
    (model) => model.slug === entry.modelId,
  );
  const name =
    model &&
    connection.models.filter(
      (candidate) => candidate.displayName === model.displayName,
    ).length === 1
      ? model.displayName
      : entry.modelId;
  const account =
    index < 0
      ? " · unavailable account"
      : chatgptConnections.length > 1
        ? ` ${index + 1}`
        : "";
  return `ChatGPT plan${account} / ${name}`;
}
function selectedChatgptModels() {
  return [...byId("chatgpt-model").querySelectorAll("input:checked")]
    .filter((input) => !input.disabled)
    .map((input) => input.value);
}
function updateChatgptModelControls() {
  const connection = selectedChatgpt();
  const inputs = [...byId("chatgpt-model").querySelectorAll("input")];
  for (const input of inputs) {
    const matches = (entry) =>
      entry.provider === "chatgpt" &&
      entry.registrationId === connection?.id &&
      entry.modelId === input.value;
    const added = catalog.entries.find(matches);
    const saved = savedChatgptEntries.find(matches);
    input.disabled =
      catalogLocked() || chatgptPending || !connection?.planEnabled || added;
    if (added) input.checked = false;
    const label = input.closest("label");
    label.hidden = Boolean(added);
    label.querySelector(".chatgpt-model-note").textContent = added
      ? saved?.id === added.id
        ? "Saved in catalog"
        : "Added — Save pending"
      : saved
        ? "Removed — Save pending"
        : "";
  }
  const hasNewModels =
    connection?.planEnabled &&
    inputs.some((input) => !input.closest("label").hidden);
  byId("chatgpt-model-picker").hidden = !hasNewModels;
  byId("catalog-chatgpt-add").hidden = !hasNewModels;
  const available = inputs.filter((input) => !input.disabled);
  const selected = selectedChatgptModels();
  const remaining = 32 - catalog.entries.length;
  byId("chatgpt-select-all").disabled = available.length === 0;
  byId("chatgpt-select-all").textContent =
    available.length && selected.length === available.length
      ? "Clear selection"
      : "Select all";
  byId("chatgpt-model-selection").textContent =
    selected.length > remaining
      ? `${selected.length} selected to add; only ${remaining} catalog slots available. Deselect models before adding; nothing will be added partially.`
      : `${selected.length} selected to add${inputs.length ? "" : " — refresh models to load available choices"}.`;
  byId("catalog-chatgpt-add").textContent = selected.length
    ? `Add selected (${selected.length})`
    : "Add selected";
  byId("catalog-chatgpt-add").disabled =
    catalogLocked() ||
    chatgptPending ||
    !connection?.planEnabled ||
    !selected.length ||
    selected.length > remaining;
}
let chatgptSwitchChoices = null;
const NEW_CHATGPT_ACCOUNT = "new-account";
function modelRefreshBlock(connection) {
  if (chatgptAuthorizing) return "Sign-in is in progress.";
  if (chatgptPending) return "A ChatGPT operation is in progress.";
  if (busy) return "Wait for the current Settings operation.";
  if (chatgptContext === null || connection?.state === "unavailable")
    return "Connection status unavailable. Reopen Settings.";
  if (chatgptSwitchChoices !== null || chatgptConnections.length > 1)
    return "Finish choosing the active connection.";
  if (!connection) return "Connect a ChatGPT account first.";
  if (
    connection.state === "reconnect-required" ||
    connection.state === "disconnected"
  )
    return "Reconnect the saved registration.";
  if (!connection.planEnabled) return "Enable plan permission first.";
  return null;
}
function modelDiscoveryMessage(result, connection, connectMessage) {
  const discovery = result?.discovery;
  if (!discovery || connection?.models.length !== discovery.count)
    return "Model list could not be verified. Reopen Settings before trying again.";
  const { count, changed } = discovery;
  const newCount = connection.models.filter(
    (model) =>
      !catalog.entries.some(
        (entry) =>
          entry.provider === "chatgpt" &&
          entry.registrationId === connection.id &&
          entry.modelId === model.slug,
      ),
  ).length;
  const listed = `${count} ${count === 1 ? "model" : "models"}`;
  const outcome =
    count === 0
      ? "ChatGPT returned no listable models."
      : newCount === 0
        ? `ChatGPT listed ${listed}; all are already in your catalog.`
        : `ChatGPT listed ${listed}; ${newCount} new to add.`;
  return [
    outcome,
    changed ? "Model list updated." : "Model list unchanged.",
    result.activationNotice && !connectMessage.includes(result.activationNotice)
      ? result.activationNotice
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}
function renderChatgpt(message) {
  const switching = chatgptSwitchChoices !== null;
  const connections = chatgptSwitchChoices ?? chatgptConnections;
  const input = byId("chatgpt-account");
  const selected = input.value;
  input.replaceChildren(
    ...[
      {
        id: "",
        label:
          chatgptConnections.length > 1
            ? "Choose a connection…"
            : "Connect a ChatGPT account",
      },
      ...connections,
      ...(switching
        ? [
            {
              id: NEW_CHATGPT_ACCOUNT,
              label: "New account/workspace",
            },
          ]
        : []),
    ].map((connection) => {
      const option = document.createElement("option");
      option.value = connection.id;
      option.textContent = connection.label;
      return option;
    }),
  );
  input.value = switching
    ? [...connections, { id: NEW_CHATGPT_ACCOUNT }].some(
        (item) => item.id === selected,
      )
      ? selected
      : (chatgptConnections[0]?.id ?? "")
    : (chatgptSelectionMade || chatgptConnections.length === 1) &&
        chatgptConnections.some((connection) => connection.id === selected)
      ? selected
      : !chatgptSelectionMade && chatgptConnections.length === 1
        ? chatgptConnections[0].id
        : "";
  const connection = selectedChatgpt();
  const reconcile = chatgptConnections.length > 1 || switching;
  input.closest("label").hidden = !reconcile;
  byId("chatgpt-account-label").textContent = switching
    ? "Account to use"
    : "Connection to keep";
  byId("chatgpt-switch").hidden = !connection || reconcile;
  byId("chatgpt-switch-continue").hidden = !switching;
  byId("chatgpt-switch-continue").disabled =
    busy || chatgptPending || !input.value;
  byId("chatgpt-switch-back").hidden = !switching;
  byId("chatgpt-switch-back").disabled = busy || chatgptPending;
  byId("chatgpt-activate").hidden = !reconcile || switching;
  byId("chatgpt-activate").disabled = busy || chatgptPending || !connection;
  const models = byId("chatgpt-model");
  const previous = new Set(
    models.dataset.registration === connection?.id
      ? [...models.querySelectorAll("input:checked")].map(
          (input) => input.value,
        )
      : [],
  );
  models.dataset.registration = connection?.id ?? "";
  models.replaceChildren(
    ...(!reconcile ? (connection?.models ?? []) : []).map((model) => {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = model.slug;
      checkbox.checked = previous.has(model.slug);
      checkbox.addEventListener("change", updateChatgptModelControls);
      const text = document.createElement("span");
      text.textContent = model.displayName;
      const note = document.createElement("span");
      note.className = "chatgpt-model-note";
      text.append(note);
      label.append(checkbox, text);
      return label;
    }),
  );
  input.disabled = busy || chatgptPending;
  byId("chatgpt-model-picker").hidden = !connection?.planEnabled;
  byId("catalog-chatgpt-add").hidden = !connection?.planEnabled;
  byId("chatgpt-models").hidden = switching || !connection?.planEnabled;
  byId("chatgpt-usage").hidden = switching;
  byId("chatgpt-disconnect").hidden = !connection || switching;
  for (const id of [
    "chatgpt-connect",
    "chatgpt-switch",
    "chatgpt-consent",
    "chatgpt-disconnect",
    "chatgpt-usage",
  ])
    byId(id).disabled =
      busy ||
      chatgptPending ||
      chatgptContext === null ||
      (id !== "chatgpt-connect" &&
        id !== "chatgpt-usage" &&
        (!connection || switching));
  byId("chatgpt-consent").hidden =
    reconcile || !connection || connection.planEnabled;
  const refreshBlock = modelRefreshBlock(connection);
  byId("chatgpt-models").disabled = refreshBlock !== null;
  byId("chatgpt-cancel").hidden = !chatgptPending || !chatgptAuthorizing;
  byId("chatgpt-cancel").disabled = !chatgptPending || !chatgptAuthorizing;
  byId("chatgpt-status").textContent =
    message ??
    (!byId("chatgpt-models").hidden && refreshBlock && !reconcile
      ? `Refresh models unavailable. ${refreshBlock}`
      : switching
        ? input.value === NEW_CHATGPT_ACCOUNT
          ? "This creates a connected app. To reconnect, choose a saved connection instead. Existing access stays active until sign-in succeeds."
          : "Continue privately in your browser to reuse this saved connection. Local labels do not identify remote app entries."
        : reconcile
          ? "Choose one connection to keep active. Other records remain private for recovery; existing model choices will not switch accounts."
          : connection
            ? `${connection.label} — ${connection.state === "connected" ? (connection.planEnabled ? "plan permission enabled" : "signed in; plan permission required") : connection.state === "identity-only" ? "signed in; plan permission required" : connection.state === "reconnect-required" ? "reconnect required" : connection.state === "unavailable" ? "connection state unavailable; reload before retry" : "disconnected"}.`
            : "Choose a saved registration or continue in your system browser.");
  byId("chatgpt-connect").hidden =
    reconcile || Boolean(connection && connection.state === "connected");
  updateChatgptModelControls();
  renderSummaryModels();
}
function showChatgptWelcome(
  connection = chatgptConnections.find(
    (connection) => connection.planEnabled && !connection.disclosed,
  ),
) {
  if (
    !connection?.planEnabled ||
    connection.disclosed ||
    chatgptWelcomeRegistration
  )
    return;
  chatgptWelcomeRegistration = connection.id;
  chatgptWelcome.showModal();
  byId("chatgpt-welcome-dismiss").focus();
}
async function refreshChatgpt() {
  const read = ++chatgptRead,
    epoch = settingsEpoch;
  let context;
  try {
    const value = await invoke("chatgpt_context");
    if (!Number.isSafeInteger(value) || value < 0)
      throw Error("Connection context unavailable");
    context = value;
    const connections = await invoke("chatgpt_connections");
    if (read !== chatgptRead || epoch !== settingsEpoch) return false;
    if (!Array.isArray(connections))
      throw Error("Connection metadata unavailable");
    chatgptContext = context;
    chatgptConnections = connections;
    if (chatgptSwitchChoices !== null) chatgptSelectionMade = false;
    chatgptSwitchChoices = null;
    renderChatgpt();
    return true;
  } catch {
    if (read !== chatgptRead || epoch !== settingsEpoch) return false;
    chatgptContext = null;
    chatgptConnections = [];
    chatgptSwitchChoices = null;
    renderChatgpt(
      "Connection status unavailable. Reload before choosing a registration; no paid fallback.",
    );
    return false;
  }
}
async function beginChatgptSwitch() {
  if (chatgptPending || busy || chatgptContext === null) return;
  const epoch = settingsEpoch;
  let message;
  chatgptPending = true;
  setBusy(true);
  renderChatgpt("Loading saved ChatGPT accounts…");
  try {
    const choices = await invoke("chatgpt_connections", { switching: true });
    if (epoch !== settingsEpoch) return;
    if (!Array.isArray(choices) || !choices.length) throw Error("Unavailable");
    chatgptSwitchChoices = choices;
    renderChatgpt();
  } catch {
    message =
      "Saved connection choices unavailable. Reload before switching; no new registration was started.";
  } finally {
    if (epoch === settingsEpoch) {
      chatgptPending = false;
      setBusy(false);
      renderChatgpt(message);
      byId(
        chatgptSwitchChoices === null ? "chatgpt-switch" : "chatgpt-account",
      ).focus();
    }
  }
}
async function chatgptOperation(operation, connectMessage = "") {
  const loadingModels = operation === "models";
  const refreshBlock = loadingModels && modelRefreshBlock(selectedChatgpt());
  if (refreshBlock) {
    renderChatgpt(`Refresh models unavailable. ${refreshBlock}`);
    return;
  }
  if (chatgptPending || busy || chatgptContext === null) return;
  const selected = byId("chatgpt-account").value;
  if (operation === "switch" && (chatgptSwitchChoices === null || !selected))
    return;
  const selection = selected === NEW_CHATGPT_ACCOUNT ? null : selected || null;
  const authorizing = ["connect", "consent", "switch"].includes(operation);
  const previous = new Map(
    chatgptConnections.map((connection) => [connection.id, connection.epoch]),
  );
  const epoch = settingsEpoch;
  chatgptPending = true;
  chatgptAuthorizing = authorizing;
  const context = chatgptContext;
  setBusy(true);
  renderChatgpt(
    authorizing
      ? "Complete sign-in privately in your system browser. This attempt expires in three minutes."
      : loadingModels
        ? [connectMessage, "Loading ChatGPT models…"].filter(Boolean).join(" ")
        : "Updating the selected ChatGPT registration…",
  );
  let message;
  let connectedRegistration = null;
  let modelResult;
  try {
    const result = authorizing
      ? await invoke("chatgpt_connect", {
          registrationId: selection,
          newAccount: selection === null,
          consent: operation === "consent",
          context,
        })
      : await invoke("chatgpt_action", {
          action: operation,
          registrationId: selection,
          context,
        });
    if (authorizing) {
      connectedRegistration = result?.registrationId;
      message =
        result?.message ??
        "Outbeat couldn't confirm the connection. Reopen Settings to check.";
    } else if (loadingModels) modelResult = result;
    else message = result;
  } catch (error) {
    message =
      typeof error === "string"
        ? error
        : loadingModels
          ? "ChatGPT models could not load. Reopen Settings before trying again."
          : "Outbeat couldn't confirm the connection. Reopen Settings to check before trying again.";
  } finally {
    if (epoch === settingsEpoch) {
      const refreshed = await refreshChatgpt();
      if (epoch === settingsEpoch) {
        chatgptPending = false;
        chatgptAuthorizing = false;
        const changed = chatgptConnections.filter(
          (connection) => previous.get(connection.id) !== connection.epoch,
        );
        if (
          chatgptConnections.some(
            (connection) => connection.id === connectedRegistration,
          )
        ) {
          byId("chatgpt-account").value = connectedRegistration;
          chatgptSelectionMade = true;
        } else if (authorizing && changed.length === 1) {
          byId("chatgpt-account").value = changed[0].id;
          chatgptSelectionMade = true;
        }
        setBusy(false);
        const connection = selectedChatgpt();
        if (loadingModels && message === undefined)
          message = modelDiscoveryMessage(
            modelResult,
            refreshed && connection?.id === selection ? connection : null,
            connectMessage,
          );
        const shouldLoad =
          authorizing &&
          connectedRegistration &&
          refreshed &&
          connection?.id === connectedRegistration &&
          connection.planEnabled;
        if (authorizing && connectedRegistration && !shouldLoad) {
          const reason =
            modelRefreshBlock(connection) ??
            "Reopen Settings to read the saved connection.";
          message += ` Models not loaded. ${reason}`;
        }
        renderChatgpt(
          [connectMessage, message].filter(Boolean).join(" ") || undefined,
        );
        if (!chatgptWelcome.open && !connectMessage)
          byId("chatgpt-status").focus();
        if (!loadingModels) showChatgptWelcome(connection);
        else if (
          connectMessage &&
          document.activeElement === byId("chatgpt-status")
        ) {
          const refresh = byId("chatgpt-models");
          if (!refresh.disabled && !refresh.hidden) refresh.focus();
        }
        if (shouldLoad) await chatgptOperation("models", message);
      }
    }
  }
}
async function dismissChatgptWelcome() {
  const id = chatgptWelcomeRegistration;
  if (!id || !chatgptWelcome.open) return;
  const epoch = settingsEpoch;
  chatgptWelcome.close();
  const next = byId(
    byId("chatgpt-connect").hidden ? "chatgpt-models" : "chatgpt-connect",
  );
  (next.disabled ? byId("chatgpt-status") : next).focus();
  try {
    await invoke("chatgpt_action", {
      action: "disclose",
      registrationId: id,
      context: chatgptContext,
    });
    if (epoch !== settingsEpoch) return;
    chatgptWelcomeRegistration = null;
    const connection = chatgptConnections.find((item) => item.id === id);
    if (connection) connection.disclosed = true;
  } catch {
    if (epoch !== settingsEpoch) return;
    chatgptWelcomeRegistration = null;
    byId("chatgpt-status").textContent =
      "Disclosure acknowledgment was not saved. Retry or reopen Settings.";
    if (selectedChatgpt()?.id === id) showChatgptWelcome(selectedChatgpt());
  }
}
byId("chatgpt-welcome-dismiss").addEventListener(
  "click",
  dismissChatgptWelcome,
);
chatgptWelcome.addEventListener("cancel", (event) => {
  event.preventDefault();
  dismissChatgptWelcome();
});
chatgptWelcome.addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    event.preventDefault();
    byId("chatgpt-welcome-dismiss").focus();
  }
});
byId("chatgpt-account").addEventListener("change", () => {
  chatgptSelectionMade = true;
  renderChatgpt();
});
byId("chatgpt-select-all").addEventListener("click", () => {
  const inputs = [...byId("chatgpt-model").querySelectorAll("input")].filter(
    (input) => !input.disabled,
  );
  const select = inputs.some((input) => !input.checked);
  for (const input of inputs) input.checked = select;
  updateChatgptModelControls();
});
byId("chatgpt-connect").addEventListener("click", () =>
  chatgptOperation("connect"),
);
byId("chatgpt-switch").addEventListener("click", beginChatgptSwitch);
byId("chatgpt-switch-continue").addEventListener("click", () =>
  chatgptOperation("switch"),
);
byId("chatgpt-switch-back").addEventListener("click", async () => {
  await refreshChatgpt();
  byId("chatgpt-switch").focus();
});
byId("chatgpt-activate").addEventListener("click", () =>
  chatgptOperation("activate"),
);
byId("chatgpt-consent").addEventListener("click", () =>
  chatgptOperation("consent"),
);
for (const action of ["models", "disconnect", "usage"])
  byId(`chatgpt-${action}`).addEventListener("click", () =>
    chatgptOperation(action),
  );
byId("chatgpt-cancel").addEventListener("click", () => {
  const epoch = settingsEpoch;
  invoke("chatgpt_action", {
    action: "cancel",
    registrationId: null,
    context: chatgptContext,
  }).catch(() => {
    if (epoch === settingsEpoch)
      byId("chatgpt-status").textContent =
        "Outbeat couldn't tell whether ChatGPT sign-in was cancelled. Wait for sign-in to finish before trying again.";
  });
});
function catalogLocked() {
  return busy || Boolean(firstRun && onboarding?.settingsCommitted);
}
function updateCatalogControls() {
  for (const entry of catalog.entries) {
    const model = byId(`${entry.id}-modelId`);
    const duplicate = catalog.entries.some(
      (other) =>
        other.id !== entry.id &&
        other.provider === entry.provider &&
        other.registrationId === entry.registrationId &&
        other.modelId === entry.modelId,
    );
    model.setCustomValidity(
      duplicate
        ? "This provider and exact model ID already exist. Edit or remove this row."
        : "",
    );
    model.setAttribute("aria-invalid", String(duplicate));
    byId(`${entry.id}-error`).textContent = duplicate
      ? "Duplicate model ID in this provider."
      : "";
  }
  for (const add of document.querySelectorAll(".catalog-add"))
    add.disabled = catalogLocked() || catalog.entries.length >= 32;
  updateChatgptModelControls();
  byId("catalog-limit").textContent =
    `${catalog.entries.length}/32 models${catalog.entries.length >= 32 ? " — remove a model before adding another." : ""}`;
}
function renderSummaryModels(
  value = byId("SUMMARY_MODEL")?.value || "unselected",
) {
  const input = byId("SUMMARY_MODEL");
  if (!input) return;
  const matches =
    value === "gpt-6-luna"
      ? catalog.entries.filter(
          (entry) =>
            entry.provider === "openai" && entry.modelId === "gpt-6-luna",
        )
      : [];
  const exactMatch = matches.length === 1 ? matches[0] : null;
  const bind = byId("memory-bind-catalog");
  if (bind) {
    bind.hidden = !exactMatch;
    bind.disabled = catalogLocked();
    bind.onclick = exactMatch
      ? () => {
          renderSummaryModels(
            JSON.stringify({
              version: 1,
              entryId: exactMatch.id,
              provider: exactMatch.provider,
              modelId: exactMatch.modelId,
            }),
          );
          renderMemory();
          input.focus();
        }
      : null;
  }
  const choices = [{ value: "unselected", label: "Unselected" }];
  for (const entry of catalog.entries) {
    if (!entry.modelId.trim()) continue;
    const state = keyStates.get(`${entry.provider.toUpperCase()}_API_KEY`);
    const available =
      (entry.provider === "chatgpt" && chatgptAvailable(entry)) ||
      entry.provider === "ollama" ||
      (state?.available &&
        (state.intent === "replace" ||
          (state.present && state.intent !== "clear" && !state.legacy)));
    choices.push({
      value:
        entry === exactMatch
          ? value
          : JSON.stringify({
              version: entry.provider === "chatgpt" ? 2 : 1,
              ...(entry.provider === "chatgpt"
                ? { registrationId: entry.registrationId }
                : {}),
              entryId: entry.id,
              provider: entry.provider,
              modelId: entry.modelId,
            }),
      label: `${chatgptEntryLabel(entry)}${available ? "" : entry.provider === "chatgpt" ? " — connection unavailable" : " — key unavailable"}`,
    });
  }
  if (!choices.some((choice) => choice.value === value)) {
    const unavailableLabel = "Unavailable saved choice — reselect explicitly";
    let label = unavailableLabel;
    if (value === "gpt-6-luna") label = "OpenAI / gpt-6-luna — fixed model";
    else {
      try {
        const saved = JSON.parse(value);
        if (
          [1, 2].includes(saved.version) &&
          providers[saved.provider] &&
          typeof saved.modelId === "string" &&
          saved.modelId.length <= 256
        )
          label = `${providers[saved.provider]} / ${saved.modelId} — unavailable; reselect explicitly`;
      } catch {
        label = unavailableLabel;
      }
    }
    choices.push({ value, label });
  }
  input.replaceChildren(
    ...choices.map((choice) => {
      const option = document.createElement("option");
      option.value = choice.value;
      option.textContent = choice.label;
      return option;
    }),
  );
  input.value = value;
}
function renderCatalog() {
  for (const provider of Object.keys(providers)) {
    const rows = byId(`catalog-${provider}-rows`);
    rows.replaceChildren();
    catalog.entries
      .filter((entry) => entry.provider === provider)
      .forEach((entry, index) => {
        const context = `${providers[provider]} model ${index + 1}`;
        const row = document.createElement("div");
        row.className = "catalog-row";
        row.dataset.entryId = entry.id;
        row.setAttribute("role", "group");
        row.setAttribute("aria-label", context);
        {
          const wrapper = document.createElement("label");
          wrapper.textContent = "Model ID";
          const input = document.createElement("input");
          input.id = `${entry.id}-modelId`;
          input.setAttribute("aria-label", `Model ID — ${context}`);
          input.type = "text";
          input.autocomplete = "off";
          input.autocapitalize = "off";
          input.setAttribute("autocorrect", "off");
          input.spellcheck = false;
          input.maxLength = 256;
          input.required = true;
          input.disabled = catalogLocked();
          input.value = entry.modelId;
          input.readOnly = provider === "chatgpt";
          if (provider === "chatgpt") {
            const account = document.createElement("span");
            account.textContent =
              chatgptConnections.find(
                (connection) => connection.id === entry.registrationId,
              )?.label ?? "Unavailable saved registration";
            wrapper.append(account);
          }
          input.setAttribute("aria-describedby", `${entry.id}-error`);
          const edit = () => {
            if (catalogLocked() || provider === "chatgpt") return;
            const draft = catalog.entries.find(
              (value) => value.id === entry.id,
            );
            draft.modelId = input.value;
            updateCatalogControls();
            renderSummaryModels();
          };
          input.addEventListener("input", edit);
          input.addEventListener("change", edit);
          wrapper.append(input);
          row.append(wrapper);
        }
        const actions = document.createElement("div");
        actions.className = "catalog-row-actions";
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove — ${context}`);
        remove.disabled = catalogLocked();
        remove.addEventListener("click", () => {
          if (catalogLocked()) return;
          const peers = catalog.entries.filter(
            (value) => value.provider === provider && value.id !== entry.id,
          );
          const neighbor = peers[Math.min(index, peers.length - 1)];
          catalog.entries = catalog.entries.filter(
            (value) => value.id !== entry.id,
          );
          renderCatalog();
          (neighbor
            ? byId(`${neighbor.id}-modelId`)
            : byId(`catalog-${provider}-add`)
          ).focus();
          status.textContent = `${context} removed from draft; saved settings unchanged.`;
        });
        actions.append(remove);
        row.append(actions);
        const error = document.createElement("span");
        error.id = `${entry.id}-error`;
        error.className = "catalog-error";
        error.setAttribute("aria-live", "polite");
        row.append(error);
        rows.append(row);
      });
  }
  updateCatalogControls();
  renderSummaryModels();
}
for (const provider of Object.keys(providers)) {
  byId(`catalog-${provider}-add`).addEventListener("click", () => {
    if (catalogLocked() || catalog.entries.length >= 32) return;
    const connection = selectedChatgpt();
    if (provider === "chatgpt") {
      const selected = new Set(selectedChatgptModels());
      const models =
        connection?.planEnabled && !chatgptPending
          ? connection.models.filter(
              (model) =>
                selected.has(model.slug) &&
                !catalog.entries.some(
                  (entry) =>
                    entry.provider === "chatgpt" &&
                    entry.registrationId === connection.id &&
                    entry.modelId === model.slug,
                ),
            )
          : [];
      if (!models.length || catalog.entries.length + models.length > 32) return;
      const entries = models.map((model) => ({
        id: `entry_${crypto.randomUUID()}`,
        provider,
        registrationId: connection.id,
        modelId: model.slug,
      }));
      catalog.entries.push(...entries);
      renderCatalog();
      byId(`${entries[0].id}-modelId`).focus();
      status.textContent = `${entries.length} ChatGPT models added to draft; Save settings to apply.`;
      return;
    }
    const entry = { id: `entry_${crypto.randomUUID()}`, provider, modelId: "" };
    catalog.entries.push(entry);
    renderCatalog();
    byId(`${entry.id}-modelId`).focus();
  });
}

let savedMemory = {};
function renderHistory() {
  const choice = byId("history-limited");
  const date = byId("GARMIN_HISTORY_START_DATE");
  if (!choice || !date) return;
  const unavailable =
    busy || Boolean(firstRun && onboarding?.settingsCommitted);
  choice.disabled = unavailable;
  date.closest("label").hidden = !choice.checked;
  date.disabled = unavailable || !choice.checked;
  date.required = choice.checked;
  const value = date.value;
  const parsed = new Date(`${value}T00:00:00Z`);
  const valid =
    !value ||
    (Number.isFinite(parsed.getTime()) &&
      parsed.toISOString().slice(0, 10) === value &&
      parsed <= new Date());
  date.setCustomValidity(
    choice.checked && !valid
      ? "Enter a calendar date no later than today (YYYY-MM-DD)."
      : "",
  );
}
function renderMemory() {
  const on = byId("SUMMARY_ENABLED").value === "true";
  const changed = Object.entries(savedMemory).some(
    ([key, value]) => byId(key).value !== value,
  );
  byId("memory-draft").textContent = firstRun
    ? `Draft: ${on ? "On" : "Off"}. Finish applies these settings.`
    : `Draft: ${on ? "On" : "Off"}. Saved startup setting: ${savedMemory.SUMMARY_ENABLED === "true" ? "On" : "Off"}. ${changed ? "Unsaved changes. " : ""}Save, then quit and reopen to apply memory changes.`;
}

function fieldValues() {
  return Object.fromEntries(
    fields.map((field) => [
      field.key,
      field.key === "GARMIN_HISTORY_START_DATE" &&
      !byId("history-limited").checked
        ? ""
        : byId(field.key).value,
    ]),
  );
}
function retainDraft(values) {
  renderSummaryModels(values.SUMMARY_MODEL);
  for (const field of fields) byId(field.key).value = values[field.key];
  byId("history-limited").checked = Boolean(values.GARMIN_HISTORY_START_DATE);
  renderHistory();
  renderConnection();
  renderMemory();
}
function revealInvalid(event) {
  for (
    let parent = event.target.parentElement;
    parent;
    parent = parent.parentElement
  )
    if (parent.tagName === "DETAILS") parent.open = true;
}

function needsNewGarminKey() {
  return (
    firstRun &&
    !onboarding?.settingsCommitted &&
    onboarding?.requiresGarmin !== false
  );
}
function garminNeeded() {
  return (
    needsNewGarminKey() ||
    (garminRequiredAtLaunch && garminStatus !== "configured")
  );
}
function renderWizardNext() {
  byId("next").disabled =
    busy || (step === 2 && needsNewGarminKey() && garminDraft() !== "replace");
}
function renderStep() {
  const wizard = firstRun;
  const committed = wizard && onboarding?.settingsCommitted;
  if (committed) step = 3;
  byId("wizard").hidden = !wizard;
  byId("database-choice").hidden = !wizard;
  byId("step-heading").textContent = [
    "Local data",
    "Provider",
    "Connect Garmin",
    "Review",
  ][step];
  byId("data-step").hidden = wizard && step !== 0;
  byId("normal").hidden = wizard && step !== 1;
  byId("garmin-fields").hidden = wizard && step !== 2;
  byId("review").hidden = !wizard || step !== 3;
  byId("back").hidden = !wizard || step === 0 || committed;
  byId("next").hidden = !wizard || step === 3 || committed;
  renderWizardNext();
  byId("save").hidden = wizard && step !== 3;
  byId("save").textContent = wizard
    ? onboarding?.settingsCommitted
      ? "Retry opening saved Trainer"
      : "Finish and open Trainer"
    : "Save settings";
  byId("memory-section").hidden = wizard && step !== 3;
  byId("auto-sync-options").hidden = wizard && step !== 3;
  byId("history-options").hidden = wizard && step !== 3;
  byId("diagnostics-section").hidden = wizard;
  byId("map-section").hidden = wizard;
  renderMemory();
  renderHistory();
  byId("review-summary").textContent =
    `${byId("database-selection").value === "create-new" ? "Create new" : "Use existing"} database. Chat catalog: ${catalog.entries.length} entries (choose a model explicitly in Trainer). Garmin: ${garminDraftSummary()}. Memory: ${byId("SUMMARY_ENABLED").value === "true" ? "On" : "Off"}. Database committed: ${Boolean(onboarding?.databaseCommitted)}. Settings committed: ${Boolean(onboarding?.settingsCommitted)}.`;
}
function garminDraft() {
  const state = keyStates.get(GARMIN_SLOT);
  return state?.intent ?? "unchanged";
}
function garminDraftSummary() {
  const intent = garminDraft();
  if (intent === "replace") return "new key pending Finish";
  if (intent === "clear") return "key removal pending Finish";
  return garminStatus === "configured"
    ? "key saved"
    : needsNewGarminKey()
      ? "key required"
      : "not connected";
}
function renderConnection() {
  const intent = garminDraft();
  const action = firstRun ? "Finish" : "Save";
  byId("connection-status").textContent =
    intent === "replace"
      ? `New key entered. ${action} checks it with Garmin before saving.`
      : intent === "clear"
        ? "Key removal pending Save. You'll need to add a key the next time Outbeat opens."
        : garminStatus === "configured"
          ? "Key saved. Use Sync → Verify connection to check it again."
          : garminStatus === "reconnect-required"
            ? "Reconnect needed: Garmin access now uses your own official Personal API key. Your saved history and earlier connection files are kept unchanged."
            : "Not connected.";
  byId("garmin-required").hidden = !garminNeeded();
  byId("garmin-benefit").hidden = garminNeeded();
  byId("connection-status").hidden =
    garminNeeded() && garminStatus === "not configured";
  byId("garmin-apply-help").textContent = firstRun
    ? "Finish checks the key before saving it."
    : "Save, then quit and reopen Outbeat to use the new key.";
  renderWizardNext();
  byId("connect").textContent =
    garminStatus === "configured" ? "Replace Garmin key" : "Connect Garmin";
  renderGarminPresentation();
}
function renderGarminPresentation() {
  const focused = document.activeElement;
  const visible = garminOpen || garminNeeded() || garminDraft() !== "unchanged";
  byId("garmin-key-section").hidden = !visible;
  byId("connect").hidden = visible;
  byId("connect").disabled = busy;
  byId("garmin-back").hidden = firstRun || garminNeeded() || !visible;
  byId("garmin-back").disabled = busy;
  byId("garmin-key-link").toggleAttribute("aria-disabled", busy);
  if (byId("garmin-fields").contains(focused) && focused.closest("[hidden]"))
    byId("connection-status").focus();
}
function setBusy(value) {
  busy = value;
  byId("settings").setAttribute("aria-busy", String(value));
  const committed = firstRun && onboarding?.settingsCommitted;
  for (const element of document.querySelectorAll(
    "#settings input, #settings select, #settings button",
  ))
    if (element.id !== "cancel")
      element.disabled =
        value ||
        (committed && element.id !== "save") ||
        (element.id === "save" && loadedRevision === null);
  for (const slot of slots) renderKey(slot);
  renderKey(GARMIN_SLOT);
  for (const add of document.querySelectorAll(".catalog-add"))
    add.disabled = value || committed || catalog.entries.length >= 32;
  renderHistory();
  renderWizardNext();
  renderGarminPresentation();
  renderChatgpt();
}
async function reconcileOnboarding() {
  onboarding = await invoke("read_onboarding");
  if (onboarding?.databaseCommitted)
    byId("DATABASE_PATH").value = onboarding.database;
  renderStep();
}

function clearSecrets() {
  clearKeyDrafts();
  clearGarminDraft();
}
async function refresh() {
  closeRestart();
  clearSecrets();
  chatgptSelectionMade = false;
  try {
    const saved = await invoke("read_settings");
    if (!saved.chatCatalog || typeof saved.revision !== "string")
      throw new Error("Unsupported settings snapshot");
    catalog = { ...structuredClone(saved.chatCatalog), defaultEntryId: null };
    savedChatgptEntries = catalog.entries.filter(
      (entry) => entry.provider === "chatgpt",
    );
    loadedRevision = saved.revision;
    await refreshChatgpt();
    renderCatalog();
    onboarding = await invoke("read_onboarding");
    byId("settings").hidden = false;
    firstRun = Boolean(onboarding?.eligible && !saved.running);
    garminStatus = saved.garmin;
    for (const field of fields) {
      const input = byId(field.key);
      const value =
        saved.fields[field.key] ?? field.default ?? field.options?.[0] ?? "";
      if (field.key === "SUMMARY_MODEL") renderSummaryModels(value);
      if (
        field.key !== "SUMMARY_MODEL" &&
        field.options &&
        !field.options.includes(value)
      ) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = "Unsupported saved value — change explicitly";
        input.append(option);
      }
      input.value = value;
    }
    byId("history-limited").checked = Boolean(
      saved.fields.GARMIN_HISTORY_START_DATE,
    );
    renderHistory();
    savedMemory = Object.fromEntries(
      ["SUMMARY_ENABLED", "SUMMARY_MODEL", "SUMMARY_CHAR_LIMIT"].map((key) => [
        key,
        byId(key).value,
      ]),
    );
    resetKeys(saved.keys);
    resetGarminKey(saved.garmin);
    renderSummaryModels();
    if (firstRun && !saved.saved) {
      byId("DATABASE_PATH").value = onboarding.database;
    }
    byId("catalog-migration").hidden =
      saved.storage !== "catalog-migration-required";
    renderStep();
    renderConnection();
    status.textContent = firstRun
      ? "First run: choose new or existing data, configure a provider, connect Garmin, then Finish and open Trainer."
      : saved.saved
        ? `Saved settings loaded; keys are masked. ${saved.activation || "Live status unknown; no automatic retry."}`
        : "Outbeat couldn't open the saved settings. It won't replace them. Keep the file and try the version of Outbeat that last saved it.";
    showChatgptWelcome();
    return true;
  } catch (error) {
    loadedRevision = null;
    byId("save").disabled = true;
    resetKeys(null);
    resetGarminKey(null);
    if (error === v1Refusal) {
      firstRun = false;
      byId("wizard").hidden = true;
      byId("settings").hidden = true;
      status.textContent = v1Refusal;
    } else {
      status.textContent =
        "Outbeat couldn't read your saved settings. Your data is unchanged. Check that only your account can access the settings file, or try the Outbeat version that last saved it.";
    }
    return false;
  }
}
function createField(field) {
  const label = document.createElement("label");
  label.textContent = field.label;
  const input = document.createElement(field.options ? "select" : "input");
  input.id = field.key;
  if (field.options) {
    for (const value of field.options) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent =
        {
          GARMIN_AUTO_SYNC: { true: "On", false: "Off" },
          SUMMARY_ENABLED: { true: "On", false: "Off" },
          SUMMARY_MODEL: {
            unselected: "Unselected",
            "gpt-6-luna": "OpenAI · gpt-6-luna",
          },
        }[field.key]?.[value] ?? value;
      input.append(option);
    }
  } else {
    input.type = field.type === "number" ? "number" : "text";
    if (field.type === "date") {
      input.placeholder = "YYYY-MM-DD";
      input.pattern = "[0-9]{4}-[0-9]{2}-[0-9]{2}";
      input.maxLength = 10;
      input.addEventListener("input", renderHistory);
      input.addEventListener("change", renderHistory);
    }
    if (field.type === "number") {
      input.required = true;
      input.min = "1000";
      input.max = "20000";
      input.step = "1";
    }
    if (field.key.endsWith("_MODEL")) input.required = true;
    input.autocomplete = "off";
    input.autocapitalize = "off";
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
  }
  const preserved = field.legacy;
  if (preserved) {
    if (!field.options) input.type = "hidden";
    label.hidden = true;
  }
  label.append(input);
  if (field.key.startsWith("SUMMARY_")) {
    input.addEventListener("input", renderMemory);
    input.addEventListener("change", renderMemory);
  }
  const help = {
    SUMMARY_ENABLED: "memory-off-help",
    SUMMARY_MODEL: "memory-model-help",
    SUMMARY_CHAR_LIMIT: "memory-size-help",
    GARMIN_AUTO_SYNC: "auto-sync-help",
    GARMIN_HISTORY_START_DATE: "history-help",
  }[field.key];
  if (help) input.setAttribute("aria-describedby", help);
  const parent = byId(
    preserved
      ? "preserved-fields"
      : field.key.startsWith("SUMMARY_")
        ? "memory-control"
        : field.key === "OLLAMA_BASE_URL"
          ? "catalog-ollama-config"
          : field.key === "GARMIN_AUTO_SYNC"
            ? "auto-sync-options"
            : field.key === "GARMIN_HISTORY_START_DATE"
              ? "history-options"
              : field.key === "DATABASE_PATH"
                ? "data-fields"
                : "normal",
  );
  parent.append(label);
  if (help && field.key.startsWith("SUMMARY_")) parent.append(byId(help));
  if (["path", "directory"].includes(field.type)) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Choose…";
    button.addEventListener("click", async () => {
      try {
        const selected = await invoke("choose_path", { kind: field.type });
        if (selected) input.value = selected;
      } catch {
        status.textContent = "Path selection unavailable. No settings changed.";
      }
    });
    parent.append(button);
  }
}
async function initialize() {
  closeRestart();
  fields = await fetch("settings-fields.json").then((response) =>
    response.json(),
  );
  fields.forEach(createField);
  for (const slot of slots) {
    const label = document.createElement("label");
    label.textContent = slot.replace("_API_KEY", "");
    const state = document.createElement("span");
    state.id = `${slot}-status`;
    label.append(state);
    state.setAttribute("aria-live", "polite");
    const input = document.createElement("input");
    input.type = "password";
    input.id = slot;
    input.autocomplete = "new-password";
    input.autocapitalize = "off";
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
    input.disabled = true;
    input.setAttribute("aria-describedby", `${slot}-status`);
    input.addEventListener("input", () => editKey(slot));
    input.addEventListener("keydown", (event) => {
      if (["Backspace", "Delete"].includes(event.key))
        deleteKeyPresence(slot, event);
    });
    input.addEventListener("beforeinput", (event) => {
      if (event.inputType?.startsWith("delete")) deleteKeyPresence(slot, event);
    });
    label.append(input);
    const provider = slot.replace("_API_KEY", "").toLowerCase();
    input.setAttribute("aria-label", `${providers[provider]} API key`);
    label.className = "provider-key";
    byId(`catalog-${provider}-config`).append(label);
  }
  const mapboxInput = byId(MAPBOX_SLOT);
  mapboxInput.setAttribute("autocorrect", "off");
  mapboxInput.addEventListener("input", () => editKey(MAPBOX_SLOT));
  mapboxInput.addEventListener("keydown", (event) => {
    if (["Backspace", "Delete"].includes(event.key))
      deleteKeyPresence(MAPBOX_SLOT, event);
  });
  mapboxInput.addEventListener("beforeinput", (event) => {
    if (event.inputType?.startsWith("delete"))
      deleteKeyPresence(MAPBOX_SLOT, event);
  });
  const garminInput = byId(GARMIN_SLOT);
  garminInput.setAttribute("autocorrect", "off");
  garminInput.addEventListener("input", () => editKey(GARMIN_SLOT));
  garminInput.addEventListener("keydown", (event) => {
    if (["Backspace", "Delete"].includes(event.key))
      deleteKeyPresence(GARMIN_SLOT, event);
  });
  garminInput.addEventListener("beforeinput", (event) => {
    if (event.inputType?.startsWith("delete"))
      deleteKeyPresence(GARMIN_SLOT, event);
  });
  setBusy(true);
  await refresh();
  setBusy(false);
  const showGarminRequirement = () => {
    if (garminRequiredAtLaunch) return;
    garminRequiredAtLaunch = true;
    garminOpen = true;
    renderConnection();
    if (!byId(GARMIN_SLOT).disabled) byId(GARMIN_SLOT).focus();
  };
  await window.__TAURI__.event.listen(
    "desktop-requires-garmin",
    showGarminRequirement,
  );
  if ((await invoke("setup_requires_garmin")) === true) showGarminRequirement();
  await window.__TAURI__.event.listen("desktop-status", (event) => {
    if (!byId("settings").hidden) status.textContent = event.payload;
  });
  let beforeUpgrade = [];
  await window.__TAURI__.event.listen("desktop-upgrading", (event) => {
    const shown = [status, byId("review-garmin")].filter(
      (line) => !line.hidden,
    );
    if (event.payload) {
      beforeUpgrade = shown.map((line) => [line, line.textContent]);
      for (const line of shown)
        line.textContent = "Upgrading your data. This can take a few minutes.";
    } else for (const [line, text] of beforeUpgrade) line.textContent = text;
  });
  await window.__TAURI__.event.listen("desktop-settings-closed", () => {
    settingsEpoch++;
    const chatgptWasPending = chatgptPending;
    chatgptPending = false;
    chatgptAuthorizing = false;
    chatgptContext = null;
    chatgptSwitchChoices = null;
    chatgptWelcomeRegistration = null;
    if (chatgptWelcome.open) chatgptWelcome.close();
    closeRestart();
    clearSecrets();
    garminOpen = false;
    renderConnection();
    if (chatgptWasPending) setBusy(false);
    renderChatgpt("Connection status unavailable. Reopen Settings.");
  });
  await window.__TAURI__.event.listen("desktop-settings-opened", async () => {
    if (chatgptContext !== null) return;
    const epoch = settingsEpoch;
    renderChatgpt("Loading saved ChatGPT connection…");
    if ((await refreshChatgpt()) && epoch === settingsEpoch)
      showChatgptWelcome();
  });
  const message = await invoke("setup_status");
  if (message && !byId("settings").hidden) status.textContent = message;
}
byId("history-limited").addEventListener("change", renderHistory);
byId("settings").addEventListener("invalid", revealInvalid, true);
byId("settings").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || restartDialog.open || loadedRevision === null) return;
  if (firstRun && step !== 3) return;
  if (needsNewGarminKey() && garminDraft() !== "replace") {
    step = 2;
    renderStep();
    byId(GARMIN_SLOT).focus();
    return;
  }
  if (mapboxDraftRefused()) {
    renderMapboxError();
    status.textContent = mapboxRefusal;
    byId(MAPBOX_SLOT).focus();
    return;
  }
  const epoch = settingsEpoch;
  const ordinarySave = !firstRun;
  const priorFocus = document.activeElement;
  let showRestart = false;
  let warning = null;
  let completed = false;
  savePending = ordinarySave;
  const checking = garminDraft() === "replace";
  garminCheckPending = checking;
  const saveLabel = byId("save").textContent;
  setBusy(true);
  const busyCopy = "Checking key with Garmin…";
  status.textContent = checking
    ? busyCopy
    : firstRun
      ? "Checking local setup… Cancel retains already committed outputs."
      : "Validating settings…";
  if (checking) {
    byId("save").textContent = busyCopy;
    byId("review-garmin").hidden = ordinarySave;
    byId("review-garmin").textContent = busyCopy;
  }
  const values = fieldValues();
  const catalogDraft = structuredClone(catalog);
  const keys = takeKeyUpdates();
  const garminKey = takeGarminKeyUpdate();
  try {
    const result = await invoke(
      firstRun ? "finish_onboarding" : "save_settings",
      {
        input: firstRun
          ? {
              id: onboarding.id,
              selection: byId("database-selection").value,
              settings: {
                fields: values,
                keys,
                chatCatalog: catalog,
                expectedRevision: loadedRevision,
                garminKey,
              },
            }
          : {
              fields: values,
              keys,
              chatCatalog: catalog,
              expectedRevision: loadedRevision,
              garminKey,
            },
      },
    );
    const refreshed = await refresh();
    const message =
      result?.message ?? "Setup settled; saved settings reloaded.";
    if (refreshed) {
      status.textContent = message;
      showRestart = ordinarySave && result.restartRequired === true;
      warning =
        typeof result?.warning === "string" && result.warning
          ? result.warning
          : null;
      completed = ordinarySave || Boolean(warning);
    } else {
      unknownOutcome = true;
      status.textContent = `${message} Outbeat couldn't reload your saved settings. Quit and reopen before changing them again.`;
    }
  } catch (error) {
    if (firstRun) {
      status.textContent =
        typeof error === "string"
          ? error
          : "Outbeat couldn't confirm what setup saved. Don't repeat Finish until you know what was saved.";
      try {
        await reconcileOnboarding();
        if (checking) {
          byId("review-garmin").textContent = status.textContent;
          byId("review-garmin").hidden = false;
        }
      } catch {
        status.textContent +=
          " Quit and reopen Outbeat to check what was saved before using Finish again.";
        unknownOutcome = true;
        return;
      }
    } else {
      unknownOutcome = !(await refresh());
      catalog = catalogDraft;
      renderCatalog();
      retainDraft(values);
      status.textContent =
        (typeof error === "string"
          ? error
          : "Outbeat couldn't confirm which settings were saved or took effect. Check your settings before changing them again.") +
        " Your other edits are still in the form. Review the error and re-enter any keys you changed. " +
        (unknownOutcome
          ? "Outbeat couldn't reload Settings. Quit and reopen before saving again."
          : "Saved settings were reloaded. Outbeat didn't try to save again.");
    }
  } finally {
    for (const slot of slots) if (keys[slot].value) keys[slot].value = "";
    if (keys[MAPBOX_SLOT]?.value) keys[MAPBOX_SLOT].value = "";
    if (garminKey.value) garminKey.value = "";
    clearKeyDrafts();
    clearGarminDraft();
    garminOpen = garminRequiredAtLaunch && garminStatus !== "configured";
    if (byId("save").textContent === busyCopy)
      byId("save").textContent = saveLabel;
    if (byId("review-garmin").textContent === busyCopy)
      byId("review-garmin").hidden = true;
    renderConnection();
    setBusy(unknownOutcome);
    savePending = false;
    garminCheckPending = false;
  }
  if (!completed || epoch !== settingsEpoch || restartDialog.open) return;
  if (showRestart || warning) {
    showNotice(
      showRestart,
      warning,
      priorFocus instanceof HTMLElement && priorFocus !== document.body
        ? priorFocus
        : byId("save"),
    );
  } else if (!garminRequiredAtLaunch) await closeSettings();
});
byId("back").addEventListener("click", () => {
  if (!busy && step > 0) {
    byId("review-garmin").hidden = true;
    step--;
    renderStep();
    byId("step-heading").focus();
  }
});
byId("next").addEventListener("click", () => {
  if (!busy && !byId("next").disabled && step < 3) {
    step++;
    renderStep();
    byId("step-heading").focus();
  }
});
byId("database-selection").addEventListener("change", () => {
  status.textContent =
    byId("database-selection").value === "create-new"
      ? "Create new never overwrites an existing file, sidecar or writer lease. A custom destination needs an existing owner-private parent."
      : "Select an existing Outbeat database. An older one is backed up and upgraded; missing or unsupported files are refused, never initialized.";
});
byId("cancel").addEventListener("click", async () => {
  if (chatgptPending) {
    settingsEpoch++;
    try {
      await invoke("chatgpt_action", {
        action: "cancel",
        registrationId: null,
        context: chatgptContext,
      });
    } catch {
      byId("chatgpt-status").textContent =
        "Outbeat couldn't tell whether cancellation finished. Wait or quit Outbeat; saved connections are kept.";
      return;
    }
    chatgptPending = false;
    chatgptAuthorizing = false;
    chatgptContext = null;
    setBusy(false);
  }
  if (busy && (firstRun || garminCheckPending)) {
    status.textContent = firstRun
      ? "Cancellation requested. Wait for the operation to settle; committed database/settings remain saved."
      : "Cancellation requested. Wait for Save to settle.";
    try {
      await invoke("cancel_onboarding", { id: onboarding?.id });
    } catch {
      status.textContent =
        "Outbeat couldn't tell whether cancellation finished. Quit and reopen to check what was saved before trying again.";
    }
    return;
  }
  garminOpen = false;
  const reconciled = await refresh();
  if (!reconciled) return;
  unknownOutcome = false;
  setBusy(false);
  step = 0;
  renderStep();
  status.textContent =
    "Edits cancelled. Saved settings and current backend unchanged; any independently committed database is retained.";
  if (!firstRun && !savePending && !garminRequiredAtLaunch)
    await closeSettings();
});
byId("connect").addEventListener("click", () => {
  if (busy) return;
  garminOpen = true;
  renderConnection();
  byId(GARMIN_SLOT).focus();
});
byId("garmin-back").addEventListener("click", () => {
  if (busy || firstRun) return;
  clearGarminDraft();
  garminOpen = false;
  renderConnection();
  byId("connect").focus();
  status.textContent = "Garmin connection unchanged.";
});
byId("garmin-key-link").addEventListener("click", async (event) => {
  event.preventDefault();
  if (busy) return;
  try {
    await invoke("open_garmin_key_page");
    status.textContent =
      "Opened Garmin Connect in your browser. Create the key there, then paste it here.";
  } catch {
    status.textContent =
      "Garmin key page could not open. Visit connect.garmin.com → Settings → Personal API key in your browser.";
  }
});
byId("reveal-diagnostics").addEventListener("click", async () => {
  const result = byId("diagnostics-status");
  try {
    result.textContent = await invoke("reveal_diagnostics");
  } catch {
    result.textContent = "Diagnostics folder could not open.";
  }
});
initialize().catch(() => {
  status.textContent =
    "Outbeat couldn't load Settings. No data was changed. Quit and reopen Outbeat.";
});

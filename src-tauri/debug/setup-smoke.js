// Native-installed in the admitted debug setup window only. No IPC or general input API.
(() => {
  const empty = () => ({
    ok: true,
    ready: false,
    formVisible: false,
    manualControlsAbsent: false,
    notConnected: false,
    saved: false,
    liveApplied: false,
    liveUnknown: false,
    savedUnapplied: false,
    pendingRestart: false,
    restartVisible: false,
    restartCopyVisible: false,
    warningVisible: false,
    restartFocused: false,
    saveFocused: false,
    editsCancelled: false,
    captureFeedbackRejected: false,
    captureMaskRejected: false,
    captureViewportRejected: false,
    catalogReady: false,
    catalogExercised: false,
    catalogWithoutDefaults: false,
    emptyCatalog: false,
    keysReady: false,
    keysEdited: false,
    keysRejected: false,
    chatgptReady: false,
    chatgptExercised: false,
    chatgptChoosing: false,
  });
  const visible = (el) =>
    el instanceof HTMLElement &&
    el.isConnected &&
    !el.closest("[hidden], [inert]") &&
    getComputedStyle(el).display !== "none" &&
    getComputedStyle(el).visibility !== "hidden" &&
    el.getClientRects().length > 0;
  const byId = (id) => document.getElementById(id);
  const providers = ["openai", "deepseek", "ollama", "openrouter"];
  let exercised = false;
  const rows = (provider) =>
    Array.from(byId(`catalog-${provider}-rows`).children);
  const model = (row) => row.querySelector('input[id$="-modelId"]');
  const idOnlyRows = () =>
    Array.from(document.querySelectorAll(".catalog-row")).every(
      (row) => row.querySelectorAll("input").length === 1 && !!model(row),
    );
  function keyState(provider, state) {
    const input = byId(`${provider}_API_KEY`);
    const statuses = {
      absent: "Not configured",
      configured: "Configured — saved key hidden",
      replace: "Replacement pending Save",
      clear: "Removal pending Save",
    };
    return (
      input?.type === "password" &&
      input.value ===
        (state === "replace" ? "synthetic-openai-replacement" : "") &&
      input.placeholder ===
        (state === "configured" ? "••••••••" : "Enter API key") &&
      byId(`${provider}_API_KEY-status`)?.textContent === statuses[state]
    );
  }
  function keyless() {
    return ["OPENAI", "DEEPSEEK", "OPENROUTER"].every((provider) =>
      keyState(provider, "absent"),
    );
  }
  function keysReady() {
    return (
      keyState("OPENAI", "configured") &&
      keyState("DEEPSEEK", "configured") &&
      keyState("OPENROUTER", "absent")
    );
  }
  function keysEdited() {
    return (
      keyState("OPENAI", "replace") &&
      keyState("DEEPSEEK", "clear") &&
      keyState("OPENROUTER", "absent")
    );
  }
  function safeKeys() {
    return (
      keyless() ||
      keysReady() ||
      keysEdited() ||
      (keyState("OPENAI", "configured") &&
        keyState("DEEPSEEK", "absent") &&
        keyState("OPENROUTER", "absent"))
    );
  }
  function exerciseKeys() {
    if (!keysReady()) throw Error("Not exact synthetic provider presence");
    const openai = byId("OPENAI_API_KEY");
    openai.focus();
    openai.setSelectionRange(2, 4);
    edit(openai, "synthetic-openai-replacement");
    const deepseek = byId("DEEPSEEK_API_KEY");
    deepseek.focus();
    deepseek.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      }),
    );
    edit(byId("OPENROUTER_API_KEY"), "synthetic-temporary-draft");
    edit(byId("OPENROUTER_API_KEY"), "");
    if (!keysEdited()) throw Error("Provider edit intents failed");
  }
  function syntheticCatalog() {
    return (
      safeKeys() &&
      idOnlyRows() &&
      !byId("catalog-default") &&
      !document.querySelector('.catalog-row [aria-label^="Default"]') &&
      document.querySelectorAll(".catalog-row").length === 8 &&
      providers.every((provider) => {
        const group = rows(provider);
        return (
          group.length === 2 &&
          group[0].dataset.entryId === `entry_legacy_${provider}` &&
          /^entry_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            group[1].dataset.entryId,
          ) &&
          model(group[0])?.value === `synthetic/${provider}:Case` &&
          model(group[1])?.value === `synthetic/${provider}:Second`
        );
      })
    );
  }
  function click(element) {
    if (
      !visible(element) ||
      element.disabled ||
      (element.id && document.querySelectorAll(`#${element.id}`).length !== 1)
    )
      throw Error("Unavailable control");
    element.click();
  }
  function edit(element, value) {
    if (!visible(element) || element.disabled) throw Error("Unavailable input");
    element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function exerciseCatalog() {
    const legacyModels = [
      "gpt-6-luna",
      "deepseek-flash",
      "qwen3.5:4b",
      "nvidia/nemotron-3.5-lightning:free",
    ];
    if (
      !safeKeys() ||
      !idOnlyRows() ||
      byId("catalog-default") ||
      document.querySelector('.catalog-row [aria-label^="Default"]') ||
      document.querySelectorAll(".catalog-row").length !== 4 ||
      !providers.every(
        (provider, index) =>
          rows(provider).length === 1 &&
          rows(provider)[0].dataset.entryId === `entry_legacy_${provider}` &&
          model(rows(provider)[0]).value === legacyModels[index],
      )
    )
      throw Error("Not exact legacy catalog");
    // Actual app controls only. No application-state injection or caller input.
    for (const provider of providers) {
      edit(model(rows(provider)[0]), `synthetic/${provider}:Case`);
      click(byId(`catalog-${provider}-add`));
      if (document.activeElement !== model(rows(provider)[1]))
        throw Error("Add focus lost");
      edit(model(rows(provider)[1]), `synthetic/${provider}:Second`);
    }
    edit(model(rows("openai")[1]), "synthetic/openai:Case");
    if (
      model(rows("openai")[1]).validity.valid ||
      !rows("openai")[1]
        .querySelector(".catalog-error")
        .textContent.includes("Duplicate")
    )
      throw Error("Duplicate not explained");
    edit(model(rows("openai")[1]), "synthetic/openai:Second");
    click(byId("catalog-deepseek-add"));
    click(rows("deepseek")[2].querySelector('button[aria-label^="Remove"]'));
    if (
      document.activeElement !== model(rows("deepseek")[1]) ||
      !syntheticCatalog()
    )
      throw Error("Removal/draft identity lost");
    exercised = true;
  }
  let chatgptExercised = false;
  const chatgptIds = ["registration_11111111-1111-4111-8111-111111111111"];
  function chatgptPresentation() {
    const account = byId("chatgpt-account"),
      choice = byId("chatgpt-model");
    if (
      !keyless() ||
      !account ||
      !choice ||
      account.options.length !== 2 ||
      !account.closest("label").hidden ||
      ![...account.options].every(
        (option, index) =>
          option.value === ["", ...chatgptIds][index] &&
          option.textContent ===
            ["Connect a ChatGPT account", "synthetic@example.invalid · 1"][
              index
            ],
      )
    )
      return false;
    const group = rows("chatgpt");
    const added = group.length === 2;
    return (
      account.value === chatgptIds[0] &&
      choice.children.length === 2 &&
      [...choice.children].every((label, index) => {
        const input = label.querySelector("input");
        return (
          label.tagName === "LABEL" &&
          label.children.length === 2 &&
          input?.type === "checkbox" &&
          !input.checked &&
          input.disabled === added &&
          label.hidden === added &&
          input.value ===
            ["synthetic/chatgpt:one", "synthetic/chatgpt:three"][index]
        );
      }) &&
      byId("catalog-chatgpt-add").disabled &&
      byId("catalog-chatgpt-add").hidden === added &&
      byId("chatgpt-model-picker").hidden === added &&
      [0, 2].includes(group.length) &&
      group.every(
        (row, index) =>
          model(row)?.readOnly &&
          model(row).value ===
            ["synthetic/chatgpt:one", "synthetic/chatgpt:three"][index] &&
          row.querySelector("label span")?.textContent ===
            "synthetic@example.invalid · 1",
      )
    );
  }
  function chatgptSwitchPresentation() {
    const account = byId("chatgpt-account");
    return (
      keyless() &&
      rows("chatgpt").length === 0 &&
      account &&
      !account.closest("label").hidden &&
      account.options.length === 3 &&
      [...account.options].every(
        (option, index) =>
          option.value === ["", chatgptIds[0], "new-account"][index] &&
          option.textContent ===
            [
              "Connect a ChatGPT account",
              "synthetic@example.invalid · 1",
              "New account/workspace",
            ][index],
      ) &&
      [chatgptIds[0], "new-account"].includes(account.value) &&
      byId("chatgpt-model").children.length === 0 &&
      byId("chatgpt-model-picker").hidden &&
      byId("chatgpt-connect").hidden &&
      byId("chatgpt-switch").hidden &&
      !byId("chatgpt-switch-continue").hidden &&
      !byId("chatgpt-switch-continue").disabled &&
      !byId("chatgpt-switch-back").hidden &&
      !byId("chatgpt-switch-back").disabled
    );
  }
  function exerciseChatgpt() {
    if (!chatgptPresentation() || rows("chatgpt").length !== 0)
      throw Error("Not initial single-connection ChatGPT presentation fixture");
    const inputs = byId("chatgpt-model").querySelectorAll("input");
    click(inputs[1]);
    click(inputs[0]);
    if (byId("catalog-chatgpt-add").textContent !== "Add selected (2)")
      throw Error("Multi-model selection refused");
    click(byId("catalog-chatgpt-add"));
    if (!chatgptPresentation()) throw Error("ChatGPT exact draft row refused");
    chatgptExercised = true;
  }
  function observe() {
    const value = empty();
    value.ready =
      !!byId("AI_PROVIDER") &&
      byId("AI_PROVIDER").value === "ollama" &&
      !!byId("OPENAI_API_KEY-status");
    if (!value.ready) return value;
    value.catalogReady = syntheticCatalog();
    value.catalogExercised = exercised;
    value.catalogWithoutDefaults =
      !byId("catalog-default") &&
      !document.querySelector('.catalog-row [aria-label^="Default"]');
    value.emptyCatalog =
      safeKeys() && document.querySelectorAll(".catalog-row").length === 0;
    value.chatgptChoosing = chatgptSwitchPresentation();
    value.chatgptReady = chatgptPresentation() || value.chatgptChoosing;
    value.chatgptExercised =
      chatgptExercised && rows("chatgpt").length === 2 && value.chatgptReady;
    value.keysReady = keysReady();
    value.keysEdited = keysEdited();
    value.keysRejected =
      byId("status")?.textContent.startsWith(
        "Settings changed since this form was loaded.",
      ) === true;
    value.formVisible = visible(byId("garmin-key-section"));
    // Retired sign-in/technical controls are absent, and the private key control
    // never holds a value in any observed or captured state.
    value.manualControlsAbsent =
      [
        "GARMIN_MCP_TOKEN_DIR",
        "GARMIN_MCP_COMMAND",
        "email",
        "password",
        "mfa",
        "destination",
        "auth-parent",
      ].every((id) => !byId(id)) && byId("GARMIN_API_KEY")?.value === "";
    value.notConnected =
      byId("connection-status")?.textContent.startsWith("Not connected.") ===
      true;
    const feedback = byId("status")?.textContent ?? "";
    value.editsCancelled = feedback.startsWith("Edits cancelled.");
    value.saved = feedback.startsWith("Settings committed.");
    value.liveApplied =
      value.saved &&
      feedback.includes("Live fields applied for subsequent operations");
    value.liveUnknown =
      value.saved && feedback.includes("live outcome unknown");
    value.savedUnapplied =
      value.saved && feedback.includes("live fields not applied");
    value.pendingRestart =
      value.saved && feedback.includes("pending explicit quit/reopen");
    value.restartVisible = byId("restart-required")?.open === true;
    // One notice dialog: restart copy, a fixed native warning, or both.
    value.restartCopyVisible =
      value.restartVisible && byId("restart-description")?.hidden === false;
    value.warningVisible =
      value.restartVisible && byId("save-warning")?.hidden === false;
    value.restartFocused =
      value.restartVisible &&
      document.activeElement === byId("restart-dismiss");
    value.saveFocused = document.activeElement === byId("save");
    return value;
  }
  // Fixed native save-warning sentences (settings::save_result); any other
  // dialog text is unreviewed and refuses capture.
  const fixedWarnings = [
    "Saved; live fields not applied",
    "Saved; live outcome unknown/unconfirmed.",
    "Saved; committed state retained, live outcome unknown.",
    "Other saved settings are pending explicit quit/reopen.",
    "ChatGPT availability was not confirmed",
    "Verification/directory durability uncertain",
  ];
  const styles = new Map();
  let restoreTimer;
  let scrollPosition;
  let privacyOpen;
  function style(el, key, value) {
    if (!styles.has(el)) styles.set(el, el.style.cssText);
    el.style.setProperty(key, value, "important");
  }
  function restore() {
    clearTimeout(restoreTimer);
    for (const [el, original] of styles) el.style.cssText = original;
    styles.clear();
    if (privacyOpen !== undefined) byId("garmin-privacy").open = privacyOpen;
    privacyOpen = undefined;
    if (scrollPosition) window.scrollTo(...scrollPosition);
    scrollPosition = null;
  }
  function captureProvider(provider) {
    restore();
    if (
      !syntheticCatalog() &&
      !(observe().emptyCatalog && observe().catalogWithoutDefaults)
    )
      throw Error("Not canonical synthetic catalog");
    const root = byId(`catalog-${provider}`);
    const reveal = [root.querySelector("h2"), byId(`catalog-${provider}-add`)];
    if (
      reveal[0].textContent !==
        {
          openai: "OpenAI API key",
          deepseek: "DeepSeek",
          ollama: "Ollama",
          openrouter: "OpenRouter",
        }[provider] ||
      reveal[0].childElementCount !== 0 ||
      reveal[1].textContent.trim() !== "Add model" ||
      reveal[1].childElementCount !== 0
    )
      throw Error("Unexpected provider header");
    for (const row of rows(provider)) {
      const labels = Array.from(row.querySelectorAll("label"));
      const buttons = Array.from(row.querySelectorAll("button"));
      if (
        labels.length !== 1 ||
        buttons.length !== 1 ||
        row.querySelectorAll("input").length !== 1 ||
        labels.some(
          (label) =>
            label.childElementCount !== 1 || label.textContent !== "Model ID",
        ) ||
        buttons.some(
          (button) =>
            button.childElementCount !== 0 || button.textContent !== "Remove",
        )
      )
        throw Error("Unexpected row content");
      reveal.push(...labels, model(row), ...buttons);
    }
    if (provider !== "ollama") {
      const slot = `${provider.toUpperCase()}_API_KEY`;
      const input = byId(slot),
        state = byId(`${slot}-status`),
        label = input.parentElement;
      if (
        label.firstChild?.textContent !== provider.toUpperCase() ||
        label.childElementCount !== 2 ||
        label.textContent !== `${provider.toUpperCase()}${state.textContent}` ||
        state.childElementCount !== 0 ||
        label.querySelector("select") ||
        !safeKeys()
      )
        throw Error("Unexpected key control");
      reveal.push(label, input, state);
    }
    // No layout mutation/repositioning: scroll a real section into the viewport.
    // Reveal only individually verified nodes; unknown descendants remain masked.
    scrollPosition = [window.scrollX, window.scrollY];
    window.scrollTo(0, window.scrollY + root.getBoundingClientRect().top - 16);
    for (const el of document.body.querySelectorAll("*"))
      if (el instanceof HTMLElement) style(el, "visibility", "hidden");
    for (const el of reveal) style(el, "visibility", "visible");
    if (
      Array.from(document.body.querySelectorAll("*")).some(
        (el) =>
          el instanceof HTMLElement &&
          !reveal.includes(el) &&
          getComputedStyle(el).visibility !== "hidden" &&
          // WebKit can cache visibility inside non-rendered hidden subtrees.
          // As with live-feedback masking, any rendered leak still refuses.
          el.getClientRects().length > 0,
      )
    )
      throw Error("Ineffective mask");
    for (const el of reveal.filter((el) => el.tagName !== "OPTION")) {
      const rect = el.getBoundingClientRect();
      if (
        !visible(el) ||
        rect.left < 0 ||
        rect.right > window.innerWidth ||
        rect.top < 0 ||
        rect.bottom > window.innerHeight
      )
        throw Error("Provider overflow");
    }
    restoreTimer = setTimeout(restore, 5000);
  }
  function captureChatgpt(rowsOnly = false, controlsOnly = false) {
    restore();
    const switching = chatgptSwitchPresentation();
    if (
      (!chatgptPresentation() && !switching) ||
      byId("chatgpt-welcome").open ||
      (rowsOnly && switching)
    )
      throw Error("Not exact fictional ChatGPT presentation");
    const root = byId("catalog-chatgpt"),
      reveal = [];
    if (
      root.children.length !== 10 ||
      [...root.childNodes].some(
        (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
      ) ||
      [...root.querySelectorAll(":scope > .actions")].length !== 2 ||
      [...root.querySelectorAll(":scope > .actions")].some(
        (group, index) => group.children.length !== (index === 0 ? 7 : 3),
      )
    )
      throw Error("Unexpected ChatGPT structure");
    const verifyText = (element, text, include = !rowsOnly) => {
      if (
        !element ||
        element.textContent.replace(/\s+/g, " ").trim() !== text ||
        element.childElementCount
      )
        throw Error("Unexpected ChatGPT copy");
      if (include && visible(element)) reveal.push(element);
    };
    verifyText(root.querySelector("h2"), "ChatGPT subscription");
    verifyText(
      root.querySelector("p.helper"),
      "Eligible requests use your ChatGPT plan or credits. No OpenAI API key needed.",
    );
    verifyText(
      byId("chatgpt-status"),
      switching
        ? byId("chatgpt-account").value === "new-account"
          ? "This creates a connected app. To reconnect, choose a saved connection instead. Existing access stays active until sign-in succeeds."
          : "Continue privately in your browser to reuse this saved connection. Local labels do not identify remote app entries."
        : "synthetic@example.invalid · 1 — plan permission enabled.",
    );
    for (const [id, text] of Object.entries({
      "chatgpt-switch": "Switch account",
      "chatgpt-switch-continue": "Continue with selection",
      "chatgpt-switch-back": "Back",
      "chatgpt-activate": "Use this account",
      "chatgpt-consent": "Enable plan use",
      "chatgpt-cancel": "Cancel sign-in",
      "chatgpt-models": "Refresh models",
      "chatgpt-disconnect": "Disconnect",
      "chatgpt-usage": "Manage usage",
      "catalog-chatgpt-add": "Add selected",
    }))
      verifyText(byId(id), text);
    const connect = byId("chatgpt-connect"),
      logo = connect.querySelector("img");
    if (
      connect.textContent.trim() !== "Continue with ChatGPT" ||
      connect.childElementCount !== 1 ||
      !logo ||
      logo.getAttribute("src") !== "chatgpt-logo-white.svg" ||
      logo.getAttribute("alt") !== "" ||
      logo.childElementCount
    )
      throw Error("Unexpected ChatGPT sign-in branding");
    if (!rowsOnly && visible(connect)) reveal.push(connect, logo);
    for (const [id, caption] of [
      ["chatgpt-account", switching ? "Account to use" : "Connection to keep"],
    ]) {
      const input = byId(id),
        label = input.closest("label");
      if (
        label.childElementCount !== 2 ||
        label.querySelector("span")?.id !== "chatgpt-account-label" ||
        [...label.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
        ) ||
        [...input.children].some(
          (option) => option.tagName !== "OPTION" || option.childElementCount,
        )
      )
        throw Error("Unexpected ChatGPT picker");
      verifyText(byId("chatgpt-account-label"), caption);
      if (!rowsOnly && visible(label))
        reveal.push(label, input, ...input.options);
    }
    const picker = byId("chatgpt-model-picker");
    if (picker.children.length !== 5)
      throw Error("Unexpected model picker structure");
    verifyText(picker.querySelector("legend"), "Models to add");
    verifyText(
      picker.querySelector("p.helper"),
      "Saved models stay in the catalog below. Check only new models to add, then Save settings. Cancel discards catalog edits.",
    );
    verifyText(byId("chatgpt-select-all"), "Select all");
    verifyText(
      byId("chatgpt-model-selection"),
      switching
        ? "0 selected to add — refresh models to load available choices."
        : "0 selected to add.",
    );
    for (const [index, label] of [
      ...byId("chatgpt-model").children,
    ].entries()) {
      const checkbox = label.querySelector("input"),
        text = label.querySelector("span"),
        note = text?.querySelector("span");
      if (
        label.children.length !== 2 ||
        label.childNodes.length !== 2 ||
        label.tagName !== "LABEL" ||
        checkbox?.type !== "checkbox" ||
        checkbox.childElementCount ||
        text?.childElementCount !== 1 ||
        text.childNodes.length !== 2 ||
        note?.childElementCount ||
        note?.textContent !==
          (rows("chatgpt").length ? "Added — Save pending" : "") ||
        text.firstChild.textContent !==
          ["Authored model one", "Authored model three"][index]
      )
        throw Error("Unexpected model checkbox content");
      if (!rowsOnly && visible(label)) reveal.push(label, checkbox, text, note);
    }
    for (const [index, row] of rows("chatgpt").entries()) {
      const label = row.querySelector("label"),
        input = model(row),
        account = label.querySelector("span"),
        button = row.querySelector("button");
      if (
        label.childElementCount !== 2 ||
        label.childNodes.length !== 3 ||
        label.firstChild.textContent !== "Model ID" ||
        row.querySelectorAll("input").length !== 1 ||
        row.querySelectorAll("button").length !== 1 ||
        account?.textContent !== "synthetic@example.invalid · 1" ||
        account.childElementCount ||
        !input.readOnly ||
        input.value !==
          ["synthetic/chatgpt:one", "synthetic/chatgpt:three"][index] ||
        row.querySelector(".catalog-error")?.textContent !== ""
      )
        throw Error("Unexpected ChatGPT draft");
      verifyText(button, "Remove", !controlsOnly);
      if (!controlsOnly) reveal.push(label, input, account);
    }
    verifyText(
      root.querySelector("summary"),
      "Connection and storage",
      !controlsOnly,
    );
    if (root.querySelector("details").open)
      throw Error("Unexpected expanded ChatGPT disclosure");
    scrollPosition = [window.scrollX, window.scrollY];
    const anchor = rowsOnly ? rows("chatgpt")[0] : root;
    if (!anchor) throw Error("ChatGPT batch rows unavailable");
    window.scrollTo(
      0,
      window.scrollY + anchor.getBoundingClientRect().top - 16,
    );
    for (const element of document.body.querySelectorAll("*"))
      if (element instanceof HTMLElement)
        style(element, "visibility", "hidden");
    for (const element of reveal) style(element, "visibility", "visible");
    if (
      [...document.body.querySelectorAll("*")].some(
        (element) =>
          element instanceof HTMLElement &&
          !reveal.includes(element) &&
          getComputedStyle(element).visibility !== "hidden" &&
          element.getClientRects().length > 0,
      )
    )
      throw Error("ChatGPT mask ineffective");
    for (const element of reveal.filter(
      (element) => element.tagName !== "OPTION",
    )) {
      const rect = element.getBoundingClientRect();
      if (
        !visible(element) ||
        rect.left < 0 ||
        rect.top < 0 ||
        rect.right > innerWidth ||
        rect.bottom > innerHeight
      )
        throw Error("ChatGPT presentation overflow");
    }
    restoreTimer = setTimeout(restore, 5000);
  }
  globalThis.__trainerSetupSmokeRestore = restore;
  globalThis.__trainerSetupSmoke = (action) => {
    try {
      if (!observe().ready) throw Error("Not ready");
      const modalActions = [
        "observe",
        "restartDismiss",
        "restartEscape",
        "restartTab",
        "captureRestartWide",
        "captureRestartNarrow",
      ];
      if (observe().restartVisible && !modalActions.includes(action))
        throw Error("Dismiss modal before another Settings action");
      const clicks = {
        connect: "connect",
        later: "connect-later",
        save: "save",
        cancel: "cancel",
      };
      if (action in clicks) {
        const el = byId(clicks[action]);
        if (
          !visible(el) ||
          el.disabled ||
          document.querySelectorAll(`#${el.id}`).length !== 1
        )
          throw Error("Unavailable");
        if (action === "save") el.focus();
        el.click();
      } else if (["restartChange", "restartRestore"].includes(action)) {
        if (byId("save").disabled) throw Error("Settings busy");
        const dimensions = byId("MEMORY_EMBEDDING_DIMS");
        if (!["1536", "2048"].includes(dimensions?.value))
          throw Error("Not fixed dimensions");
        dimensions.value = action === "restartChange" ? "2048" : "1536";
        dimensions.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (
        ["restartDismiss", "restartEscape", "restartTab"].includes(action)
      ) {
        if (!observe().restartFocused) throw Error("Modal focus missing");
        const button = byId("restart-dismiss");
        if (action === "restartDismiss") click(button);
        else {
          for (const shiftKey of action === "restartTab"
            ? [false, true]
            : [false]) {
            button.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: action === "restartEscape" ? "Escape" : "Tab",
                shiftKey,
                bubbles: true,
                cancelable: true,
              }),
            );
            if (action === "restartTab" && !observe().restartFocused)
              throw Error("Focus escaped modal");
          }
        }
      } else if (
        ["captureRestartWide", "captureRestartNarrow"].includes(action)
      ) {
        restore();
        const dialog = byId("restart-required");
        const heading = byId("restart-heading");
        const description = byId("restart-description");
        const warning = byId("save-warning");
        const button = byId("restart-dismiss");
        const seen = observe();
        // Restart copy, a fixed native warning (exact allowlisted text) or both.
        const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
        const warned = seen.warningVisible;
        const reveal = [dialog, heading, button];
        if (seen.restartCopyVisible) reveal.push(description);
        if (warned) reveal.push(warning);
        if (
          !seen.restartFocused ||
          (!seen.restartCopyVisible && !warned) ||
          dialog.tagName !== "DIALOG" ||
          dialog.getAttribute("aria-labelledby") !== heading.id ||
          dialog.getAttribute("aria-describedby") !==
            [seen.restartCopyVisible && description.id, warned && warning.id]
              .filter(Boolean)
              .join(" ") ||
          dialog.children.length !== 4 ||
          dialog.children[0] !== heading ||
          dialog.children[1] !== description ||
          dialog.children[2] !== warning ||
          dialog.children[3] !== button ||
          button.type !== "button" ||
          [heading, description, warning, button].some(
            (el) => el.childElementCount,
          ) ||
          text(heading) !==
            (seen.restartCopyVisible
              ? "Restart required"
              : "Saved with a warning") ||
          text(description) !==
            "Restart the app for these changes to take effect." ||
          text(button) !== "OK" ||
          (warned
            ? !fixedWarnings.some((fixed) => text(warning).startsWith(fixed))
            : text(warning) !== "")
        )
          throw Error("Unreviewed modal");
        for (const el of document.body.querySelectorAll("*"))
          if (el instanceof HTMLElement) style(el, "visibility", "hidden");
        for (const el of reveal) style(el, "visibility", "visible");
        if (
          Array.from(document.body.querySelectorAll("*")).some(
            (el) =>
              el instanceof HTMLElement &&
              !reveal.includes(el) &&
              getComputedStyle(el).visibility !== "hidden",
          )
        )
          throw Error("Modal mask failed");
        for (const el of reveal) {
          const rect = el.getBoundingClientRect();
          if (
            !visible(el) ||
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.left < 0 ||
            rect.top < 0 ||
            rect.right > innerWidth ||
            rect.bottom > innerHeight
          )
            throw Error("Modal overflow");
        }
        restoreTimer = setTimeout(restore, 5000);
      } else if (
        ["liveCatalog", "liveRotate", "liveClear", "liveEmpty"].includes(action)
      ) {
        // Finite authored presets, actual semantic form events, never arbitrary
        // values/selectors, private readback, state injection or provider requests.
        if (byId("save").disabled) throw Error("Settings busy");
        const change = (element, value) => {
          if (!element || element.disabled) throw Error("Preset unavailable");
          element.value = value;
          element.dispatchEvent(new Event("input", { bubbles: true }));
          element.dispatchEvent(new Event("change", { bubbles: true }));
        };
        const allRows = Array.from(document.querySelectorAll(".catalog-row"));
        const openai = byId("entry_legacy_openai-modelId")?.closest(
          ".catalog-row",
        );
        if (action === "liveCatalog") {
          if (allRows.length !== 4 || !openai)
            throw Error("Preset baseline refused");
          change(openai.querySelector("input"), "Synthetic/Live:one");
          change(byId("entry_legacy_ollama-modelId"), "Synthetic/Local:two");
        } else if (action === "liveRotate") {
          change(byId("MEMORY_EMBEDDING_DIMS"), "2048");
        } else {
          const remove = (row) => {
            const button = row.querySelector('button[aria-label^="Remove"]');
            if (!button || button.disabled) throw Error("Remove refused");
            button.click();
          };
          if (action === "liveClear") {
            if (!openai) throw Error("Preset baseline refused");
            remove(openai);
          } else {
            while (document.querySelector(".catalog-row"))
              remove(document.querySelector(".catalog-row"));
          }
        }
        for (const slot of [
          "OPENAI_API_KEY",
          "DEEPSEEK_API_KEY",
          "OPENROUTER_API_KEY",
          "ANTHROPIC_API_KEY",
        ]) {
          const clear = action === "liveClear" || action === "liveEmpty";
          if (clear) {
            byId(slot).dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Backspace",
                bubbles: true,
                cancelable: true,
              }),
            );
            change(byId(slot), "");
          } else {
            change(
              byId(slot),
              `T0257-synthetic-${slot}-${action === "liveCatalog" ? "one" : "two"}`,
            );
          }
        }
      } else if (action === "captureLive") {
        restore();
        const feedback = byId("status");
        const outcome = observe();
        // Reveal only an exact allowlisted fixed message, never arbitrary status
        // text or draft fields. Unknown/vendor/private text fails closed.
        const allowed = [
          "Settings committed. Live fields applied for subsequent operations; captured work is unchanged.",
          "Settings committed. Live fields applied for subsequent operations; captured work is unchanged. Other saved settings are pending explicit quit/reopen.",
          "Settings committed. Live fields applied for subsequent operations; captured work is unchanged. Catalog migration committed; original v2 retained unchanged.",
        ];
        const message = feedback.textContent;
        // Migration suffix precedes the live result in native commit reporting.
        const migrated =
          "Settings committed. Catalog migration committed; original v2 retained unchanged. Live fields applied for subsequent operations; captured work is unchanged.";
        if (
          !outcome.liveApplied ||
          ![
            ...allowed,
            migrated,
            migrated +
              " Other saved settings are pending explicit quit/reopen.",
          ].includes(message)
        )
          throw Error("Unreviewed live feedback");
        // The background WebView may otherwise scroll its retained Save focus
        // back into view after we position the feedback. Focus-return evidence
        // was already observed before this separate masked capture.
        if (document.activeElement === byId("save")) byId("save").blur();
        scrollPosition = [window.scrollX, window.scrollY];
        window.scrollTo(
          0,
          window.scrollY + feedback.getBoundingClientRect().top - 24,
        );
        for (const el of document.body.querySelectorAll("*"))
          if (el instanceof HTMLElement) style(el, "visibility", "hidden");
        style(feedback, "visibility", "visible");
        const rect = feedback.getBoundingClientRect();
        if (
          !visible(feedback) ||
          rect.width <= 0 ||
          rect.height <= 0 ||
          rect.left < 0 ||
          rect.top < 0 ||
          rect.right > innerWidth ||
          rect.bottom > innerHeight
        )
          throw Error("Live feedback overflow");
        if (
          Array.from(document.body.querySelectorAll("*")).some(
            (el) =>
              el instanceof HTMLElement &&
              el !== feedback &&
              getComputedStyle(el).visibility !== "hidden" &&
              // WebKit can retain computed visibility on the just-closed dialog
              // subtree until layout. Non-rendered nodes cannot leak into PNGs;
              // every rendered node other than reviewed feedback must be hidden.
              el.getClientRects().length > 0,
          )
        )
          throw Error("Live mask failed");
        restoreTimer = setTimeout(restore, 5000);
      } else if (action === "chatgptSwitch") {
        if (!chatgptPresentation() || rows("chatgpt").length !== 0)
          throw Error("Not initial ChatGPT fixture");
        click(byId("chatgpt-switch"));
      } else if (action === "chatgptNew") {
        if (
          !chatgptSwitchPresentation() ||
          byId("chatgpt-account").value !== chatgptIds[0]
        )
          throw Error("Not retained choice fixture");
        byId("chatgpt-account").value = "new-account";
        byId("chatgpt-account").dispatchEvent(
          new Event("change", { bubbles: true }),
        );
      } else if (action === "chatgptSwitchBack") {
        if (!chatgptSwitchPresentation())
          throw Error("Not switch choice fixture");
        click(byId("chatgpt-switch-back"));
      } else if (action === "chatgptExercise") {
        exerciseChatgpt();
      } else if (action === "chatgptReset") {
        if (!chatgptPresentation() || rows("chatgpt").length !== 2)
          throw Error("Only the exact ChatGPT draft may be removed");
        while (rows("chatgpt").length)
          click(
            rows("chatgpt")[0].querySelector('button[aria-label^="Remove"]'),
          );
        if (byId("chatgpt-account").value !== chatgptIds[0])
          throw Error("Active connection changed during draft reset");
        if (!chatgptPresentation()) throw Error("ChatGPT draft reset refused");
      } else if (
        [
          "captureChatgptWide",
          "captureChatgptNarrow",
          "captureChatgptRowsNarrow",
        ].includes(action)
      ) {
        captureChatgpt(
          action === "captureChatgptRowsNarrow",
          action === "captureChatgptNarrow",
        );
      } else if (action === "keysExercise") {
        exerciseKeys();
      } else if (action === "catalogExercise") {
        exerciseCatalog();
      } else if (action === "catalogEmpty") {
        if (!syntheticCatalog())
          throw Error("Only canonical synthetic catalog may be removed");
        for (const provider of providers) {
          while (rows(provider).length)
            click(
              rows(provider)[0].querySelector('button[aria-label^="Remove"]'),
            );
        }
        if (!observe().emptyCatalog)
          throw Error("Catalog removal did not apply");
      } else if (
        [
          "captureOpenai",
          "captureDeepseek",
          "captureOllama",
          "captureOpenrouter",
        ].includes(action)
      ) {
        captureProvider(action.slice(7).toLowerCase());
      } else if (
        ["captureFooterWide", "captureFooterNarrow"].includes(action)
      ) {
        restore();
        const main = document.querySelector("body > main");
        const footer = byId("save")?.closest(".actions");
        const controls = footer
          ? [...footer.children].filter((el) => visible(el))
          : [];
        if (
          !main ||
          /uvx|Python|MFA/.test(main.textContent) ||
          !footer ||
          controls.length !== 2 ||
          controls[0] !== byId("save") ||
          controls[1] !== byId("cancel") ||
          controls.some(
            (el, index) =>
              el.childElementCount ||
              el.textContent.trim() !==
                ["Save settings", "Cancel edits"][index],
          ) ||
          main.lastElementChild !== byId("settings")
        )
          throw Error("Unexpected Settings footer");
        scrollPosition = [window.scrollX, window.scrollY];
        window.scrollTo(
          0,
          Math.max(0, footer.getBoundingClientRect().top + window.scrollY - 24),
        );
        for (const el of document.body.querySelectorAll("*"))
          if (el instanceof HTMLElement) style(el, "visibility", "hidden");
        for (const el of controls) style(el, "visibility", "visible");
        if (
          [...document.body.querySelectorAll("*")].some(
            (el) =>
              el instanceof HTMLElement &&
              !controls.includes(el) &&
              getComputedStyle(el).visibility !== "hidden",
          ) ||
          controls.some((el) => {
            const r = el.getBoundingClientRect();
            return (
              !visible(el) ||
              r.width <= 0 ||
              r.height <= 0 ||
              r.left < 0 ||
              r.top < 0 ||
              r.right > innerWidth ||
              r.bottom > innerHeight
            );
          })
        )
          throw Error("Footer mask refused");
        restoreTimer = setTimeout(restore, 5000);
      } else if (action === "captureIntro") {
        restore();
        const main = document.querySelector("body > main");
        const intro = main ? Array.from(main.children).slice(0, 1) : [];
        const expected = ["Settings"];
        if (
          intro.length !== 1 ||
          main.children[1] !== byId("status") ||
          byId("keys") ||
          byId("next-launch-guidance") ||
          intro.some(
            (el, index) =>
              el.tagName !== (index === 0 ? "H1" : "P") ||
              el.childElementCount !== 0 ||
              el.textContent.replace(/\s+/g, " ").trim() !== expected[index] ||
              !visible(el),
          )
        )
          throw Error("Unexpected introduction");
        // The removed prose must be absent, not hidden/moved elsewhere.
        if (
          [
            "Settings and API keys are saved locally without encryption.",
            "The app can update the selected database.",
            "Saved keys stay hidden behind a fixed mask.",
            "Choose a model explicitly in Trainer.",
            "Save can apply chat catalog and provider keys now;",
          ].some((text) => main.textContent.replace(/\s+/g, " ").includes(text))
        )
          throw Error("Removed copy remains");
        scrollPosition = [window.scrollX, window.scrollY];
        window.scrollTo(0, 0);
        // Reveal only verified static text at its actual geometry, never status/form values.
        for (const el of document.body.querySelectorAll("*"))
          if (el instanceof HTMLElement) style(el, "visibility", "hidden");
        for (const el of intro) style(el, "visibility", "visible");
        if (
          Array.from(document.body.querySelectorAll("*")).some(
            (el) =>
              el instanceof HTMLElement &&
              !intro.includes(el) &&
              getComputedStyle(el).visibility !== "hidden",
          ) ||
          intro.some((el) => {
            const rect = el.getBoundingClientRect();
            return (
              !visible(el) ||
              rect.width <= 0 ||
              rect.height <= 0 ||
              rect.left < 0 ||
              rect.top < 0 ||
              rect.right > window.innerWidth ||
              rect.bottom > window.innerHeight
            );
          })
        )
          throw Error("Introduction sanitization did not apply");
        restoreTimer = setTimeout(restore, 5000);
      } else if (
        ["capture", "captureWide", "captureNarrow", "capturePrivacy"].includes(
          action,
        )
      ) {
        if (!observe().manualControlsAbsent || !observe().notConnected)
          throw Error("Unsafe capture");
        restore();
        if (visible(byId("connect-later")) !== observe().formVisible)
          throw Error("Unexpected back action visibility");
        const root = byId("garmin-fields");
        // Fixed static allowlist only. Never reveal arbitrary subtree text or input values.
        const approved = new Map([
          [root.querySelector("legend"), "Garmin connection"],
          [
            byId("connection-status"),
            "Not connected. Connect now or later; chat and offline history remain available.",
          ],
          [
            root.querySelector(":scope > p:not([id])"),
            "Connect for fresh Garmin data and coaching grounded in it. Configured-provider chat and saved/offline history remain available without Garmin.",
          ],
          [byId("connect"), "Connect Garmin"],
          [byId("connect-later"), "Back — keep saved connection"],
          [
            byId("garmin-key-link"),
            "Create a Personal API key in Garmin Connect",
          ],
          [
            byId("garmin-privacy").querySelector("summary"),
            "Key and private storage details",
          ],
        ]);
        const steps = [...byId("garmin-key-steps").children];
        const stepText = [
          "Create a Personal API key in Garmin Connect.",
          "Paste it here; it is stored privately on this device.",
          "Save, then quit and reopen Trainer to use the new connection.",
        ];
        if (
          steps.length !== 3 ||
          steps.some(
            (el, index) =>
              el.tagName !== "LI" ||
              el.textContent.replace(/\s+/g, " ").trim() !== stepText[index],
          )
        )
          throw Error("Unexpected key steps");
        if (action === "capturePrivacy") {
          const disclosure = byId("garmin-privacy");
          const paragraphs = disclosure.querySelectorAll("p");
          if (disclosure.children.length !== 3 || paragraphs.length !== 2)
            throw Error("Unexpected disclosure structure");
          approved.set(
            paragraphs[0],
            "Uses Garmin's official Personal API with your own read-only key. Garmin decides how long a key stays valid and may revoke it; a rejected key needs a new one, not a password.",
          );
          approved.set(
            paragraphs[1],
            "The key is saved in owner-private plaintext app settings, not encryption, and is never shown again, logged or sent to AI. Do not enter it in chat.",
          );
          privacyOpen = disclosure.open;
          disclosure.open = true;
        }
        for (const [element, text] of approved) {
          if (
            !element ||
            element.childElementCount ||
            element.textContent.replace(/\s+/g, " ").trim() !== text
          )
            throw Error("Unexpected Garmin text");
        }
        // The key label caption plus its empty masked input; its live status
        // span stays hidden (not reviewed text).
        const label = byId("garmin-key-label");
        const caption = label?.firstChild;
        if (
          !label ||
          caption?.nodeType !== Node.TEXT_NODE ||
          caption.textContent.trim() !== "Garmin Personal API key" ||
          label.children.length !== 2 ||
          label.lastElementChild !== byId("GARMIN_API_KEY")
        )
          throw Error("Unexpected key label");
        const labels = [
          label,
          byId("GARMIN_API_KEY"),
          byId("garmin-key-section"),
          byId("garmin-key-steps"),
          ...steps,
        ];
        if (action !== "capturePrivacy" && byId("garmin-privacy").open)
          throw Error("Disclosure must be collapsed");
        scrollPosition = [window.scrollX, window.scrollY];
        window.scrollTo(
          0,
          Math.max(0, root.getBoundingClientRect().top + window.scrollY - 24),
        );
        const before = root.getBoundingClientRect();
        for (const el of document.body.querySelectorAll("*"))
          if (el instanceof HTMLElement) style(el, "visibility", "hidden");
        for (const el of [root, ...approved.keys(), ...labels])
          style(el, "visibility", "visible");
        const after = root.getBoundingClientRect();
        if (
          Array.from(document.body.querySelectorAll("*")).some(
            (el) =>
              el instanceof HTMLElement &&
              ![root, ...approved.keys(), ...labels].includes(el) &&
              getComputedStyle(el).visibility !== "hidden",
          ) ||
          ["left", "top", "width", "height"].some(
            (key) => before[key] !== after[key],
          ) ||
          after.left < 0 ||
          after.right > window.innerWidth ||
          after.top < 0 ||
          after.bottom > window.innerHeight
        )
          throw Error("Garmin mask or viewport refused");
        restoreTimer = setTimeout(restore, 5000);
      } else if (action !== "observe") throw Error("Unsupported");
      return observe();
    } catch (error) {
      restore();
      return {
        ...empty(),
        ok: false,
        captureFeedbackRejected: error.message === "Unreviewed live feedback",
        captureMaskRejected: ["Live mask failed", "Ineffective mask"].includes(
          error.message,
        ),
        captureViewportRejected: error.message === "Provider overflow",
      };
    }
  };
})();

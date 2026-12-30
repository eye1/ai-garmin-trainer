(() => {
  const summaryChoice = JSON.stringify({
    version: 1,
    entryId: "entry_summary_local",
    provider: "ollama",
    modelId: "synthetic-memory:small",
  });
  const cloudSummaryChoice = JSON.stringify({
    version: 1,
    entryId: "entry_summary_cloud",
    provider: "openai",
    modelId: "gpt-6-luna",
  });
  const byId = (id) => document.getElementById(id);
  const visible = (el) =>
    el instanceof HTMLElement &&
    !el.closest("[hidden], [inert]") &&
    getComputedStyle(el).display !== "none" &&
    getComputedStyle(el).visibility !== "hidden" &&
    el.getClientRects().length > 0;
  let saveSubmitted = false;
  let saveRequested = false;
  let historyValidationBlocked = false;
  let historyBadInput = false;
  let historyValueMissing = false;
  let otherValidationBlocked = false;
  document.addEventListener(
    "invalid",
    (event) => {
      if (event.target?.closest("form") !== byId("settings")) return;
      if (event.target === byId("GARMIN_HISTORY_START_DATE")) {
        historyValidationBlocked = true;
        historyBadInput = event.target.validity.badInput;
        historyValueMissing = event.target.validity.valueMissing;
      } else otherValidationBlocked = true;
    },
    true,
  );
  document.addEventListener(
    "submit",
    (event) => {
      if (event.target === byId("settings")) saveSubmitted = true;
    },
    true,
  );
  function refusedV1() {
    const status = byId("status");
    return (
      visible(status) &&
      status.childElementCount === 0 &&
      status.textContent ===
        "This version of Outbeat can't open your old settings. Your files are unchanged. Open Outbeat 0.2.0 or earlier once to update the settings." &&
      byId("settings")?.hidden === true &&
      byId("save")?.disabled === true &&
      !visible(byId("wizard"))
    );
  }
  function captureV1Refusal() {
    const heading = document.querySelector("main > h1");
    if (heading?.childElementCount !== 0 || heading.textContent !== "Settings")
      throw Error("Unknown Settings heading");
    restore();
    scroll = window.scrollY;
    const reveal = new Set([heading, byId("status")]);
    globalThis.__trainerCaptureMask.revealPath(reveal, {
      mark: (el) => reveal.add(el),
    });
    for (const el of document.body.querySelectorAll("*"))
      if (el instanceof HTMLElement)
        style(el, "visibility", reveal.has(el) ? "visible" : "hidden");
    globalThis.__trainerCaptureMask.assertNoRenderedLeak((el) =>
      reveal.has(el),
    );
    timer = setTimeout(restore, 10000);
  }
  function observe() {
    const date = byId("GARMIN_HISTORY_START_DATE");
    const status = byId("status")?.textContent ?? "";
    return {
      ok: true,
      ready: !!date && !!byId("DATABASE_PATH") && !byId("save").disabled,
      formValid: [
        ...document.querySelectorAll("#settings input, #settings select"),
      ].every((el) => !el.willValidate || el.validity.valid),
      firstRun: visible(byId("wizard")),
      dataStep: visible(byId("database-choice")) && visible(byId("data-step")),
      reviewStep: visible(byId("review")),
      garminStep: visible(byId("wizard")) && visible(byId("garmin-fields")),
      garminRequired: visible(byId("garmin-required")),
      garminFocused: document.activeElement === byId("GARMIN_API_KEY"),
      garminWaitingForKey: visible(byId("next")) && byId("next").disabled,
      garminWarning:
        visible(byId("save-warning")) &&
        byId("save-warning").textContent ===
          "Garmin couldn't check the key. It was saved; use Sync → Verify connection later.",
      automaticHistory:
        !byId("history-limited")?.checked &&
        date?.disabled === true &&
        date?.closest("label")?.hidden === true,
      historyDateVisible: visible(date),
      historyDateRequired: date?.required === true,
      technicalControlsAbsent: technicalControlsAbsent(),
      legacyLimit:
        byId("history-limited")?.checked === true &&
        date?.value === "2024-01-01",
      autoSyncOn: byId("GARMIN_AUTO_SYNC")?.value === "true",
      autoSyncOff: byId("GARMIN_AUTO_SYNC")?.value === "false",
      summaryScalar:
        byId("SUMMARY_MODEL")?.value === "gpt-6-luna" &&
        visible(byId("memory-bind-catalog")),
      summaryBound:
        byId("SUMMARY_MODEL")?.value === cloudSummaryChoice &&
        !visible(byId("memory-bind-catalog")),
      summaryOn:
        byId("SUMMARY_ENABLED")?.value === "true" &&
        byId("SUMMARY_MODEL")?.value === summaryChoice &&
        byId("SUMMARY_CHAR_LIMIT")?.value === "6000",
      summaryOff:
        byId("SUMMARY_ENABLED")?.value === "false" &&
        [
          "unselected",
          summaryChoice,
          "gpt-6-luna",
          cloudSummaryChoice,
        ].includes(byId("SUMMARY_MODEL")?.value) &&
        byId("SUMMARY_CHAR_LIMIT")?.value === "6000",
      saveSubmitted,
      saveRequested,
      historyValidationBlocked,
      historyBadInput,
      historyValueMissing,
      otherValidationBlocked,
      documentVisible: document.visibilityState === "visible",
      formConnected: byId("settings")?.isConnected === true,
      saveRejected: status.includes("Your other edits are still in the form."),
      settingsUnavailable:
        refusedV1() ||
        status.startsWith("Outbeat couldn't read your saved settings."),
      commandPermissionDenied: status.includes("not allowed"),
      commandArgumentsInvalid: status.startsWith("invalid args"),
      savedForNextLaunch: [
        "Settings committed. Quit and reopen to apply; the running backend is unchanged.",
        "Settings committed. Live fields applied for subsequent operations; captured work is unchanged. Other saved settings are pending explicit quit/reopen.",
      ].includes(status),
      privateControlsAbsent: [
        "GARMIN_MCP_TOKEN_DIR",
        "GARMIN_MCP_COMMAND",
        "email",
        "password",
        "destination",
        "auth-parent",
      ].every((id) => !byId(id)),
    };
  }
  const styles = new Map();
  let scroll = 0;
  let timer;
  function restore() {
    clearTimeout(timer);
    for (const [el, css] of styles) el.style.cssText = css;
    styles.clear();
    window.scrollTo(0, scroll);
  }
  const style = (el, property, value) => {
    if (!styles.has(el)) styles.set(el, el.style.cssText);
    el.style.setProperty(property, value, "important");
  };
  const click = (id) => {
    const el = byId(id);
    if (!visible(el) || el.disabled) throw Error("Unavailable");
    el.click();
  };
  const set = (el, value) => {
    if (!visible(el) || el.disabled || el.readOnly) throw Error("Unavailable");
    Object.getOwnPropertyDescriptor(
      el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype,
      "value",
    ).set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const preservedFieldIds = [
    "AI_MODEL",
    "AI_PROVIDER",
    "DEEPSEEK_MODEL",
    "OLLAMA_MODEL",
    "OPENROUTER_MODEL",
    "SUMMARY_CONTRACT_VERSION",
  ];
  const technicalControlsAbsent = () =>
    [
      "advanced-settings",
      "memory-configuration",
      "memory-technical",
      "external-tools",
      "advanced",
      "extraction-compatibility",
      "memory-active",
      "memory-check",
    ].every((id) => !byId(id)) &&
    !document.querySelector('[id^="MEMORY_"]') &&
    Array.from(
      document.querySelectorAll(
        "#preserved-fields input, #preserved-fields select",
      ),
      (element) => element.id,
    )
      .sort()
      .join(",") === preservedFieldIds.join(",") &&
    byId("preserved-fields")?.matches("[hidden][inert]") === true;
  const summarySection = () => {
    if (!visible(byId("memory-section"))) throw Error("Unavailable Memory");
  };
  const staticCopy = (id, text) => {
    const el = byId(id);
    if (
      !el ||
      el.childElementCount ||
      el.textContent.replace(/\s+/g, " ").trim() !== text
    )
      throw Error("Unknown static copy");
    return el;
  };
  function summaryLabels() {
    const specs = [
      [
        "SUMMARY_ENABLED",
        "Remember across chats",
        [
          ["false", "Off"],
          ["true", "On"],
        ],
      ],
      [
        "SUMMARY_MODEL",
        "Memory and automatic chat-title model",
        [
          ["unselected", "Unselected"],
          [summaryChoice, "Ollama / synthetic-memory:small"],
          [
            byId("SUMMARY_MODEL")?.value === "gpt-6-luna"
              ? "gpt-6-luna"
              : cloudSummaryChoice,
            "OpenAI / gpt-6-luna — key unavailable",
          ],
          [
            JSON.stringify({
              version: 1,
              entryId: "entry_summary_other",
              provider: "ollama",
              modelId: "synthetic-chat:large",
            }),
            "Ollama / synthetic-chat:large",
          ],
        ],
      ],
      ["SUMMARY_CHAR_LIMIT", "Generated summary target (characters)", null],
    ];
    return specs.map(([id, text, options]) => {
      const control = byId(id),
        label = control?.parentElement;
      if (
        !label ||
        label.tagName !== "LABEL" ||
        label.childNodes.length !== 2 ||
        label.firstChild.textContent !== text ||
        label.childElementCount !== 1 ||
        label.firstElementChild !== control
      )
        throw Error("Unknown summary copy/nesting");
      if (options) {
        if (
          !(control instanceof HTMLSelectElement) ||
          control.options.length !== options.length ||
          [...control.options].some(
            (option, index) =>
              option.childElementCount ||
              option.value !== options[index][0] ||
              option.textContent !== options[index][1],
          )
        )
          throw Error("Unknown summary options");
      } else if (
        !(control instanceof HTMLInputElement) ||
        control.type !== "number" ||
        control.value !== "6000"
      )
        throw Error("Noncanonical summary cap");
      return label;
    });
  }
  globalThis.__trainerHistoryRestore = restore;
  globalThis.__trainerHistorySetup = (action) => {
    try {
      if (action === "observe") return observe();
      if (action === "capture" && refusedV1()) {
        captureV1Refusal();
        return observe();
      }
      if (!observe().ready) throw Error("Not ready");
      if (byId("restart-required")?.open && action !== "dismissRestart")
        throw Error("Dismiss restart notice first");
      switch (action) {
        case "dismissRestart":
          if (
            !byId("restart-required")?.open ||
            document.activeElement !== byId("restart-dismiss")
          )
            throw Error("No focused restart notice");
          click("restart-dismiss");
          break;
        case "observe":
          break;
        case "createNew":
          set(byId("database-selection"), "create-new");
          break;
        case "useExisting":
          set(byId("database-selection"), "use-existing");
          break;
        case "next":
          click("next");
          break;
        case "garminFixtureKey": {
          const input = byId("GARMIN_API_KEY");
          if (
            !visible(input) ||
            input.type !== "password" ||
            input.value !== "" ||
            input.disabled
          )
            throw Error("No empty masked Garmin field");
          set(input, "synthetic-history-personal-api-key");
          break;
        }
        case "captureGarmin": {
          const input = byId("GARMIN_API_KEY");
          const fields = byId("garmin-fields");
          if (
            !observe().garminRequired ||
            !visible(input) ||
            input.value !== "" ||
            input.type !== "password"
          )
            throw Error("Unreviewed Garmin capture");
          const approved = [
            [fields.querySelector("legend"), "Garmin connection"],
            [
              byId("garmin-required"),
              "Outbeat needs your Garmin Personal API key to start.",
            ],
            [
              byId("garmin-paste-help"),
              "Paste it here; it is stored privately on this device.",
            ],
            [
              byId("garmin-key-link"),
              "Create a Personal API key in Garmin Connect",
            ],
            [
              byId("garmin-apply-help"),
              observe().firstRun
                ? "Finish checks the key before saving it."
                : "Save, then quit and reopen Outbeat to use the new key.",
            ],
          ];
          for (const [el, text] of approved)
            if (
              !visible(el) ||
              el.childElementCount ||
              el.textContent.trim() !== text
            )
              throw Error("Unexpected Garmin capture copy");
          restore();
          scroll = window.scrollY;
          fields.scrollIntoView({ block: "start" });
          const label = byId("garmin-key-label");
          const keyStatus = byId("GARMIN_API_KEY-status");
          const linkRow = byId("garmin-key-link").parentElement;
          const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
          if (
            label.children.length !== 2 ||
            label.lastElementChild !== input ||
            text(label) !== "Garmin Personal API keyNot configured" ||
            text(keyStatus) !== "Not configured" ||
            linkRow.children.length !== 1 ||
            text(linkRow) !== "Create a Personal API key in Garmin Connect."
          )
            throw Error("Unexpected masked key form");
          const reveal = new Set([
            ...approved.map(([el]) => el),
            label,
            keyStatus,
            input,
          ]);
          if (
            observe().firstRun &&
            byId("step-heading").textContent === "Connect Garmin"
          )
            reveal.add(byId("step-heading"));
          globalThis.__trainerCaptureMask.revealPath(reveal, {
            mark: (el) => reveal.add(el),
            allowText: (el) => el === label || el === linkRow,
          });
          for (const el of document.body.querySelectorAll("*"))
            if (el instanceof HTMLElement)
              style(el, "visibility", reveal.has(el) ? "visible" : "hidden");
          globalThis.__trainerCaptureMask.assertNoRenderedLeak((el) =>
            reveal.has(el),
          );
          timer = setTimeout(restore, 10000);
          break;
        }
        case "finish":
          if (
            !observe().firstRun ||
            !observe().reviewStep ||
            !observe().automaticHistory
          )
            throw Error("Wrong first run");
          click("save");
          break;
        case "save":
          if (observe().firstRun) throw Error("Finish required");
          saveSubmitted = false;
          saveRequested = true;
          historyValidationBlocked = false;
          historyBadInput = false;
          historyValueMissing = false;
          otherValidationBlocked = false;
          {
            const form = byId("settings");
            const button = byId("save");
            if (
              !visible(button) ||
              button.matches(":disabled") ||
              button.form !== form
            )
              throw Error("Unavailable");
            form.requestSubmit(button);
          }
          break;
        case "cancelDraft":
          if (observe().firstRun)
            throw Error("Existing-installation scope required");
          click("cancel");
          break;
        case "bindSummary":
          if (
            observe().firstRun ||
            byId("SUMMARY_MODEL")?.value !== "gpt-6-luna" ||
            byId("SUMMARY_ENABLED")?.value !== "false"
          )
            throw Error("Fixed keyless scalar scope required");
          summaryLabels();
          click("memory-bind-catalog");
          if (byId("SUMMARY_MODEL").value !== cloudSummaryChoice)
            throw Error("Exact catalog binding required");
          break;
        case "autoSyncOn":
        case "autoSyncOff":
          if (observe().firstRun)
            throw Error("Existing-installation scope required");
          set(
            byId("GARMIN_AUTO_SYNC"),
            action === "autoSyncOn" ? "true" : "false",
          );
          break;
        case "summaryOn":
        case "summaryOff":
          if (observe().firstRun)
            throw Error("Existing-installation summary scope required");
          summarySection();
          set(
            byId("SUMMARY_ENABLED"),
            action === "summaryOn" ? "true" : "false",
          );
          if (
            ![...byId("SUMMARY_MODEL").options].some(
              (option) => option.value === summaryChoice,
            )
          )
            throw Error("Missing authored catalog choice");
          set(byId("SUMMARY_MODEL"), summaryChoice);
          set(byId("SUMMARY_CHAR_LIMIT"), "6000");
          break;
        case "automatic":
        case "legacyLimit":
        case "historyRequired":
          if (byId("history-limited").checked !== (action !== "automatic"))
            click("history-limited");
          if (action !== "automatic")
            set(
              byId("GARMIN_HISTORY_START_DATE"),
              action === "legacyLimit" ? "2024-01-01" : "",
            );
          break;
        case "captureSummaryWide":
        case "captureSummaryNarrow":
        case "captureHistoryWide":
        case "captureHistoryNarrow": {
          const state = observe();
          if (
            !state.privateControlsAbsent ||
            !state.technicalControlsAbsent ||
            state.firstRun ||
            (!state.summaryOn && !state.summaryOff)
          )
            throw Error("Noncanonical summary capture");
          restore();
          scroll = window.scrollY;
          summarySection();
          const history = action.startsWith("captureHistory");
          let labels;
          if (history) {
            const choice = byId("history-limited"),
              date = byId("GARMIN_HISTORY_START_DATE");
            const label = choice?.parentElement;
            if (
              !label ||
              label.tagName !== "LABEL" ||
              label.childNodes.length !== 2 ||
              label.firstElementChild !== choice ||
              label.childElementCount !== 1 ||
              label.lastChild.textContent.replace(/\s+/g, " ").trim() !==
                "Limit how far back to import" ||
              choice.type !== "checkbox" ||
              date.type !== "text" ||
              date.placeholder !== "YYYY-MM-DD" ||
              date.pattern !== "[0-9]{4}-[0-9]{2}-[0-9]{2}" ||
              date.closest("label").firstChild.textContent !== "Import from" ||
              date.closest("label").childNodes.length !== 2 ||
              (!state.automaticHistory &&
                !state.legacyLimit &&
                !(
                  state.historyDateVisible &&
                  state.historyDateRequired &&
                  date.value === ""
                ))
            )
              throw Error("Noncanonical history copy/state");
            labels = [
              byId("history-options").querySelector("legend"),
              label,
              staticCopy(
                "history-help",
                "Limits older exploration, not latest sync. Off allows automatic discovery; a limit does not prove remote coverage. Save, then quit and reopen to apply.",
              ),
            ];
            if (
              labels[0].childElementCount ||
              labels[0].textContent !== "Garmin history"
            )
              throw Error("Unknown history heading");
            if (choice.checked) labels.push(date.closest("label"));
            const auto = byId("GARMIN_AUTO_SYNC");
            const autoLabel = auto?.parentElement;
            const autoLegend =
              byId("auto-sync-options")?.querySelector("legend");
            if (
              !autoLabel ||
              autoLabel.tagName !== "LABEL" ||
              autoLabel.childNodes.length !== 2 ||
              autoLabel.firstChild.textContent !== "Auto-sync" ||
              autoLabel.childElementCount !== 1 ||
              autoLabel.firstElementChild !== auto ||
              !(auto instanceof HTMLSelectElement) ||
              !["true", "false"].includes(auto.value) ||
              auto.options.length !== 2 ||
              [...auto.options].some(
                (option, index) =>
                  option.childElementCount ||
                  option.value !== ["true", "false"][index] ||
                  option.textContent !== ["On", "Off"][index],
              ) ||
              !autoLegend ||
              autoLegend.childElementCount ||
              autoLegend.textContent !== "Garmin auto-sync"
            )
              throw Error("Unknown auto-sync copy/state");
            labels.push(
              autoLegend,
              autoLabel,
              staticCopy(
                "auto-sync-help",
                "Refresh latest data hourly after history import completes, only while the app runs. Save, then quit and reopen to apply.",
              ),
            );
          } else {
            labels = [
              ...summaryLabels(),
              staticCopy(
                "memory-help",
                "Keep useful decisions, preferences and constraints between chats. Eligible conversation context may be sent to the selected provider. Larger memory can cost more.",
              ),
              staticCopy(
                "memory-model-help",
                "Shared by memory summaries and automatic chat titles, separate from Trainer’s chat model. A smaller, cheaper model is usually sufficient for memory summaries and chat titles. Saved memory can be used with any configured chat model; provider support is not guaranteed.",
              ),
              staticCopy(
                "memory-size-help",
                "Aim for 1,000–20,000 Unicode characters of generated text, not a maximum. Separately saved preferences do not count toward this target.",
              ),
              staticCopy(
                "memory-off-help",
                "Automatic processing may incur charges and has no daily spending cap. Off stops summary use and new processing. Stored data stays; automatic titles continue. Trainer → Memory disables memory immediately; saving On does not undo it.",
              ),
            ];
            const bind = byId("memory-bind-catalog");
            if (visible(bind)) {
              if (
                byId("SUMMARY_MODEL").value !== "gpt-6-luna" ||
                bind.childElementCount ||
                bind.textContent.replace(/\s+/g, " ").trim() !==
                  "Use this catalog entry on Save"
              )
                throw Error("Unknown explicit binding control");
              labels.push(bind);
            }
            const legend = byId("memory-section").querySelector("legend");
            if (legend.childElementCount || legend.textContent !== "Memory")
              throw Error("Unknown Memory heading");
            labels.push(legend);
            const draft = byId("memory-draft");
            if (
              !draft ||
              draft.childElementCount ||
              !/^Draft: (On|Off)\. Saved startup setting: (On|Off)\. (Unsaved changes\. )?Save, then quit and reopen to apply memory changes\.$/.test(
                draft.textContent,
              )
            )
              throw Error("Unknown draft copy");
            labels.push(draft);
          }
          byId(history ? "auto-sync-options" : "memory-section").scrollIntoView(
            {
              block: "start",
            },
          );
          for (const el of document.body.querySelectorAll("*"))
            if (el instanceof HTMLElement) style(el, "visibility", "hidden");
          const containers = new Set();
          try {
            globalThis.__trainerCaptureMask.revealPath(labels, {
              mark: (node) => containers.add(node),
            });
          } catch {
            throw Error("Summary capture refuses direct ancestor text");
          }
          for (const label of labels)
            for (const el of [label, ...label.querySelectorAll("*")])
              style(el, "visibility", "visible");
          for (const container of containers)
            style(container, "visibility", "visible");
          try {
            globalThis.__trainerCaptureMask.assertNoRenderedLeak(
              (el) =>
                containers.has(el) ||
                labels.some((label) => el === label || label.contains(el)),
            );
          } catch {
            throw Error("Summary mask refused");
          }
          timer = setTimeout(restore, 10000);
          break;
        }
        case "capture": {
          const state = observe();
          if (
            !state.privateControlsAbsent ||
            (!state.automaticHistory && !state.legacyLimit)
          )
            throw Error("Unsafe capture");
          restore();
          scroll = window.scrollY;
          (state.dataStep
            ? byId("data-step")
            : state.firstRun
              ? byId("review")
              : byId("history-options")
          ).scrollIntoView({ block: "start" });
          for (const el of document.body.querySelectorAll("*"))
            if (el instanceof HTMLElement) style(el, "visibility", "hidden");
          for (const el of document.querySelectorAll(
            "h1, #wizard, #wizard p, #data-step legend, #data-step label, #database-selection, #database-selection option, #history-options, #history-options *, #review h2, #save, #back, #next, #cancel",
          )) {
            if (el instanceof HTMLElement) style(el, "visibility", "visible");
          }
          for (const el of document.querySelectorAll(
            "input:not(#GARMIN_HISTORY_START_DATE):not(#history-limited), #connection-status, #review-summary, #status, #garmin-key-section, #keys, #catalog-entries",
          ))
            style(el, "visibility", "hidden");
          if (getComputedStyle(byId("DATABASE_PATH")).visibility !== "hidden")
            throw Error("Mask refused");
          timer = setTimeout(restore, 10000);
          break;
        }
        default:
          throw Error("Unsupported");
      }
      return observe();
    } catch {
      if (
        [
          "capture",
          "captureSummaryWide",
          "captureSummaryNarrow",
          "captureHistoryWide",
          "captureHistoryNarrow",
          "captureGarmin",
        ].includes(action)
      )
        restore();
      return { ...observe(), ok: false };
    }
  };
})();

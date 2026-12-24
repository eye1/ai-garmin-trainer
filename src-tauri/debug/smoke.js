(() => {
  const allowedClicks = new Set([
    "Activities",
    "Health",
    "Plan",
    "Sync",
    "Profile & data",
    "Back to chat",
    "Close Profile & data",
    "Save Profile",
    "Reload saved Profile",
  ]);
  const sentinel = (value) =>
    typeof value === "string" &&
    /^T0231-smoke-[a-zA-Z0-9-]{1,87}$/.test(value) &&
    (!globalThis.__trainerOrdinaryIsolated ||
      value === `T0231-smoke-${globalThis.__trainerOrdinaryIsolated.runId}`);
  const visible = (el) => {
    if (
      !(el instanceof HTMLElement) ||
      !el.isConnected ||
      el.closest("[hidden], [inert]")
    )
      return false;
    for (
      let node = el;
      node instanceof HTMLElement;
      node = node.parentElement
    ) {
      if (
        node instanceof HTMLDetailsElement &&
        !node.open &&
        node !== el &&
        !node.querySelector(":scope > summary")?.contains(el)
      )
        return false;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden")
        return false;
    }
    return el.getClientRects().length > 0;
  };
  const name = (el) => el.getAttribute("aria-label") || el.textContent.trim();
  function target(label, selector = "button") {
    const found = [...document.querySelectorAll(selector)].filter(
      (el) => name(el) === label && visible(el),
    );
    if (found.length !== 1) throw Error("Missing/ambiguous/hidden target");
    const el = found[0];
    if (
      el.matches(":disabled") ||
      el.readOnly ||
      el.closest('[aria-disabled="true"]')
    )
      throw Error("Disabled/readonly target");
    return el;
  }
  let rememberedHealthRange = null;
  let syntheticCalories = false;
  let syntheticSleep = false;

  const SUPPLEMENT_HEALTH = {
    "health-hrv": {
      card: "HRV",
      band: true,
      values: [
        "42 ms · BALANCED · Garmin baseline 40–55 ms",
        "43 ms · BALANCED · Garmin baseline 40–55 ms",
        "44 ms · BALANCED · Garmin baseline 39–54 ms",
        "45 ms · BALANCED",
        "46 ms · BALANCED",
        "47 ms · BALANCED · Garmin baseline 38–52 ms",
        "48 ms · BALANCED",
      ],
    },
    "health-stress": {
      card: "Stress breakdown",
      values: [
        "Rest: 600 min · Low: 300 min · Medium: 0 min · High: 60 min · Activity (not stress): 120 min · Uncategorized: 360 min",
        "Rest: 666.7 min · Low: 250 min · Medium: Not reported · High: Not reported · Activity (not stress): 100 min · Uncategorized: 423.3 min",
        "Read failed",
        "Not imported (unknown)",
        "Not imported (unknown)",
        "Not imported (unknown)",
        "Not imported (unknown)",
      ],
    },
    "health-battery": {
      card: "Body Battery charged and drained",
      values: [
        "Charged: 0 points · Drained: Not reported",
        "Charged: 55 points · Drained: 61 points",
        "Charged: 48 points · Drained: Not reported",
        "Source unavailable",
        "Not imported (unknown)",
        "Not imported (unknown)",
        "Not imported (unknown)",
      ],
    },
    "health-vo2": {
      card: "VO2 max",
      values: [
        "No reading stored for this date",
        "General: 51.4 ml/kg/min (Running) · Cycling: 58 ml/kg/min (Road)",
        "No reading stored for this date",
        "No reading stored for this date",
        "General: 50 ml/kg/min (Running)",
        "No reading stored for this date",
        "No reading stored for this date",
      ],
    },
  };
  const SUPPLEMENT_SLEEP = [
    "Overall: 81 · Good · Deep: 0 · Poor · Light: 77 · Good · REM: 88 · Excellent · Total duration: Good · Stress: Fair · Awake count: Excellent · Restlessness: Not reported",
    "Overall: 64 · Fair · Total duration: Poor",
    "Garmin returned none",
    "Source unavailable",
    "Not imported (unknown)",
    "Not imported (unknown)",
    "Not imported (unknown)",
  ];
  let supplementReveal = null;
  let supplementScrollEnd = false;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const longDate = (date) =>
    new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  async function supplementSleep() {
    const comparison = healthComparison();
    const disclosure = comparison.querySelector(".health-sleep-detail");
    const rows = [
      ...(disclosure?.querySelectorAll("li[data-sleep-detail]") ?? []),
    ];
    if (!disclosure || rows.length !== 7)
      throw Error("Authored sleep detail unavailable");
    const dates = rows.map((row) => row.dataset.sleepDetail);
    if (
      rows
        .slice()
        .reverse()
        .some(
          (row, index) =>
            row.textContent !==
            `${longDate(row.dataset.sleepDetail)}${SUPPLEMENT_SLEEP[index]}`,
        ) ||
      new Set(dates).size !== 7
    )
      throw Error("Noncanonical authored evidence refused");
    disclosure.open = true;
    supplementReveal = disclosure;
    return { ok: true, action: "health-sleep", trustedInput: false };
  }
  async function supplementHealth(action) {
    if (action === "health-sleep") return supplementSleep();
    const spec = SUPPLEMENT_HEALTH[action];
    const comparison = healthComparison();
    const card = comparison.querySelector(
      `.health-rollup-chart[aria-label="${spec.card} daily chart"]`,
    );
    const buttons = [
      ...(card?.querySelectorAll("button[data-source-date]") ?? []),
    ];
    if (!card || buttons.length !== 7) throw Error("Authored card unavailable");
    const labelled = buttons
      .slice()
      .reverse()
      .map((button, index) => {
        const date = button.dataset.sourceDate;
        return { button, expected: `${longDate(date)}: ${spec.values[index]}` };
      });
    if (
      labelled.some(({ button, expected }) => button.title !== expected) ||
      (spec.band &&
        card.querySelector(".health-rollup-band-key")?.textContent.trim() !==
          "Garmin baseline range")
    )
      throw Error("Noncanonical authored evidence refused");
    for (const { button, expected } of labelled.slice().reverse()) {
      button.dispatchEvent(new Event("pointerover", { bubbles: true }));
      button.focus({ preventScroll: true });
      button.click();
      await pause(0);
      if (
        !card
          .querySelector(".health-rollup-readout")
          ?.textContent.startsWith(expected.split(":")[0])
      )
        throw Error("Shared readout did not follow the selected date");
    }
    supplementReveal = card;
    return { ok: true, action, trustedInput: false };
  }
  async function waitFor(check, label) {
    for (let waited = 0; waited < 3000; waited += 50) {
      const value = check();
      if (value) return value;
      await pause(50);
    }
    throw Error(`${label} not ready`);
  }
  async function supplementActivity(action) {
    const wanted =
      action === "activity-snow" ? "Fictional snow day" : "Fictional lap run";
    const lapAction = ["activity-laps", "activity-laps-end"].includes(action);
    supplementScrollEnd = false;
    const choices = await waitFor(() => {
      const found = [
        ...document.querySelectorAll(".activity-list-item"),
      ].filter(
        (el) =>
          visible(el) && el.querySelector("strong")?.textContent === wanted,
      );
      return found.length === 1 ? found : null;
    }, "Authored activity");
    const heading = () =>
      document.querySelector(".selected-activity-heading h2")?.textContent;
    if (heading() !== wanted) choices[0].click();
    await waitFor(() => heading() === wanted, "Authored activity");
    const detail = document.querySelector(".selected-activity-detail");
    if (!detail) throw Error("Activity detail unavailable");
    let region;
    if (action === "activity-summary") {
      region = detail.querySelector(".activity-stat-grid");
      const text = region?.textContent ?? "";
      for (const expected of [
        "Body Battery change−9 points",
        "Cadence162 steps/min81.5 strides/min",
        "Stride length98.5 cm",
        "Step length0.99 m",
      ])
        if (!text.includes(expected))
          throw Error("Noncanonical summary refused");
      if (
        /max cadence|176|Garmin list|FIT file|cycles\/min/i.test(text) ||
        text.split("Cadence").length !== 2
      )
        throw Error("Noncanonical summary refused");
    } else if (lapAction) {
      region = detail.querySelector(".lap-table-wrap");
      const rows = [...(region?.querySelectorAll("tbody tr") ?? [])];
      const zone = (row) => row.querySelector(".lap-zone-column");
      const labelOf = (row) =>
        zone(row)?.querySelector("[role=group]")?.getAttribute("aria-label");
      if (
        rows.length !== 4 ||
        [...region.querySelectorAll("thead th")].at(-1)?.textContent !==
          "HR zones" ||
        labelOf(rows[0]) !==
          "Lap HR zones: Below zone 1 (…–100 bpm): 20s · Zone 1 (101–120 bpm): 40s · Zone 2 (121–140 bpm): 4m 10s · Zone 3 (141–160 bpm): 3m 40s · Zone 4 (161–175 bpm): 1m 10s · Zone 5 (176–190 bpm): 0s · Above zone 5 (191–max bpm): 0s" ||
        !labelOf(rows[1])?.includes("Zone 3 (141–160 bpm): 6m 20s") ||
        zone(rows[2]).textContent !== "" ||
        !zone(rows[3]).textContent.includes("All zero") ||
        new Set(rows.map((row) => row.children.length)).size !== 1
      )
        throw Error("Noncanonical lap-zone evidence refused");
      supplementScrollEnd = action === "activity-laps-end";
    } else {
      snowVariant = "populated";
      region = snowRegion();
      if (!region) throw Error("Noncanonical snow evidence refused");
    }
    if (!region || !visible(region)) throw Error("Authored region unavailable");
    supplementReveal = region;
    return { ok: true, action, trustedInput: false };
  }
  function supplementCapture() {
    const region = supplementReveal;
    if (!region || !document.contains(region)) throw Error("Validate first");
    restore();
    if (region.classList.contains("lap-table-wrap"))
      region.scrollLeft = supplementScrollEnd ? region.scrollWidth : 0;
    if (document.documentElement.scrollWidth > window.innerWidth + 1)
      throw Error("Page-level horizontal overflow refused");
    const width = Math.round(region.getBoundingClientRect().width);
    if (!(width > 0 && width <= window.innerWidth))
      throw Error("Authored region width refused");
    region.setAttribute("data-smoke-supplement", "");
    const style = document.createElement("style");
    style.id = "trainer-smoke-sanitizer";
    style.textContent = `body * {visibility:hidden !important}
      [data-smoke-supplement] {position:fixed !important; top:24px !important; left:24px !important;
        width:${width}px !important; max-width:calc(100vw - 48px) !important; margin:0 !important;
        z-index:2147483647 !important; background:#1f1a28 !important}
      [data-smoke-supplement], [data-smoke-supplement] * {visibility:visible !important}`;
    document.head.append(style);
    return {
      ok: true,
      boundary: "sanitized actual additional-Garmin evidence subtree",
    };
  }

  const dailyChartTitles = [
    "Calories",
    "Sleep stages",
    "Sleep score",
    "Steps",
    "Resting HR",
    "HRV",
    "Stress avg",
    "Intensity minutes",
    "Awake sleep",
    "Nap sleep",
    "Stress breakdown",
    "Body Battery charged and drained",
    "VO2 max",
  ];
  function canonicalCalories(comparison) {
    const card = comparison.querySelector(".health-calories-chart");
    const buttons = [
      ...(card?.querySelectorAll("button[data-source-date]") ?? []),
    ];
    const values = [
      [1700, 400, 2100],
      [1700, 400, null],
      [null, null, 1800],
      [null, null, null],
      [1700, null, 1900],
      [0, 0, 0],
      [1700, 400, 2150],
    ];
    const kcal = (value) =>
      value === null
        ? "Unavailable"
        : `${value.toLocaleString(undefined, { maximumFractionDigits: 20 })} kcal`;
    const expected = values.map(([resting, active, total], index) => {
      const date = buttons[index]?.dataset.sourceDate;
      const label = new Date(`${date}T00:00:00Z`).toLocaleDateString(
        undefined,
        { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" },
      );
      const context =
        resting === null || active === null
          ? "Breakdown incomplete; no stack shown."
          : total !== null && resting + active !== total
            ? `Component sum ${kcal(resting + active)}; differs from recorded total.`
            : "";
      return {
        name: `${label}: Resting: ${kcal(resting)} · Active: ${kcal(active)} · Recorded total: ${kcal(total)}${context ? ` · ${context}` : ""}`,
        readout: `${label}Resting${kcal(resting)}Active${kcal(active)}Recorded total${kcal(total)}${context}`,
      };
    });
    if (
      !card ||
      buttons.length !== 7 ||
      buttons.some(
        (button, index) =>
          button.getAttribute("aria-label") !== expected[index].name,
      ) ||
      card.querySelector(".health-calories-legend")?.textContent !==
        "RestingActive" ||
      card.querySelectorAll(".recharts-bar").length !== 2 ||
      card.querySelectorAll(".recharts-bar-rectangle path").length < 4
    )
      throw Error("Noncanonical/private Calories refused");
    return { card, buttons, expected };
  }
  const healthMode = () =>
    document
      .querySelector('.health-mode-controls [aria-selected="true"]')
      ?.textContent.trim()
      .toLowerCase();
  function canonicalSleep() {
    const mode = healthMode();
    const rollup = mode === "weekly" || mode === "monthly";
    const cards = [...document.querySelectorAll(".health-sleep-chart")].filter(
      visible,
    );
    const card = cards[0];
    const buttons = [...(card?.querySelectorAll("button") ?? [])];
    const minutes = (text) => {
      const match = /^(?:(\d+) h)?(?: ?(\d+) m)?(?:\/day)?$/.exec(text);
      return match && (match[1] || match[2])
        ? Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)
        : null;
    };
    const format = (total) => {
      const hours = Math.floor(total / 60);
      const rest = total % 60;
      const text =
        hours > 0
          ? rest > 0
            ? `${hours} h ${rest} m`
            : `${hours} h`
          : `${rest} m`;
      return rollup ? `${text}/day` : text;
    };
    const expected = buttons.map((button) => {
      const match =
        /^(.+): REM: (.+) · Deep: (.+) · Light: (.+) · Recorded duration: (.+?)(?: · (.+))?$/.exec(
          button.getAttribute("aria-label") ?? "",
        );
      if (!match) return null;
      const [, date, rem, deep, light, recorded, context] = match;
      const blank = [rem, deep, light, recorded].every(
        (v) => v === "Unavailable",
      );
      const l = minutes(light);
      const authored =
        minutes(rem) === 85 &&
        minutes(deep) === 65 &&
        l !== null &&
        minutes(recorded) === l + 165 &&
        context ===
          `Stage sum ${format(l + 150)}; differs from recorded duration.`;
      return blank && context === "Stage breakdown incomplete; no stack shown."
        ? {
            blank,
            readout: `${date}LightUnavailableDeepUnavailableREMUnavailableRecorded durationUnavailable${context}`,
          }
        : authored
          ? {
              blank,
              readout: `${date}Light${light}Deep${deep}REM${rem}Recorded duration${recorded}${context}`,
            }
          : null;
    });
    if (
      cards.length !== 1 ||
      card.getAttribute("aria-label") !==
        `Sleep stages ${rollup ? "rollup" : "daily"} chart` ||
      !(rollup
        ? buttons.length >= 1 && buttons.length <= 8
        : buttons.length === 7) ||
      expected.some((item) => item === null) ||
      !expected.some((item) => !item.blank) ||
      card.querySelector(".health-sleep-legend")?.textContent !==
        "LightDeepREM" ||
      card.querySelectorAll(".recharts-bar").length !== 3 ||
      card.querySelectorAll(".recharts-bar-rectangle path").length < 3
    )
      throw Error("Noncanonical/private Sleep stages refused");
    return { card, buttons, expected };
  }
  const healthComparison = () => {
    const comparisons = [
      ...document.querySelectorAll(
        ".health-dashboard-panel .health-daily-comparison",
      ),
    ].filter(visible);
    const comparison = comparisons[0];
    const dates = [
      ...(comparison?.querySelectorAll(".health-daily-coverage time") ?? []),
    ].map((el) => el.dateTime);
    const cards = [
      ...(comparison?.querySelectorAll(".health-rollup-chart") ?? []),
    ];
    if (
      comparisons.length !== 1 ||
      dates.length !== 7 ||
      new Set(dates).size !== 7 ||
      dates.some(
        (date, index) =>
          !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          (index > 0 && date <= dates[index - 1]),
      ) ||
      cards.map((card) => card.getAttribute("aria-label")).join(",") !==
        dailyChartTitles.map((title) => `${title} daily chart`).join(",") ||
      cards.some(
        (card) =>
          [...card.querySelectorAll("[data-source-date]")]
            .map((el) => el.dataset.sourceDate)
            .join(",") !== dates.join(","),
      )
    )
      throw Error("Daily Health charts not ready");
    return comparison;
  };
  function debugCard() {
    const cards = [
      ...document.querySelectorAll(".settings-sheet .llm-debug-card"),
    ];
    if (cards.length !== 1 || !visible(cards[0]))
      throw Error("Debug disclosure unavailable");
    return cards[0];
  }
  function debugSummary(inner = false) {
    const card = debugCard();
    const el = card.querySelector(
      inner ? ".debug-trace-item > summary" : ":scope > summary",
    );
    if (!el || !visible(el)) throw Error("Debug summary hidden/unavailable");
    return el;
  }
  let nativeKeyReceived = false;
  function debugObservation() {
    try {
      const card = debugCard();
      const summary = debugSummary();
      const traces = [...card.querySelectorAll(".debug-trace-item")];
      return {
        available: true,
        open: card.open,
        summaryVisible: visible(summary),
        nativeMarker: getComputedStyle(summary).display === "list-item",
        focused: document.activeElement === summary,
        focusVisible: summary.matches(":focus-visible"),
        focusMatches: summary.matches(":focus"),
        documentFocused: document.hasFocus(),
        nativeKeyReceived,
        warningVisible: visible(card.querySelector(":scope > p")),
        innerOpen: traces.map((el) => el.open),
        previewsVisible: traces.map((el) =>
          visible(el.querySelector("summary")),
        ),
        bodiesVisible: traces.map((el) => visible(el.querySelector("pre,p"))),
      };
    } catch {
      return { available: false };
    }
  }
  function requireSyntheticDebug() {
    const card = debugCard();
    const summaries = [...card.querySelectorAll(".debug-trace-item > summary")];
    const json = card.querySelector("pre");
    const fallback = card.querySelector(".debug-trace-item > p");
    if (
      card.querySelectorAll("*").length !== 10 ||
      card.querySelector(":scope > summary").textContent.trim() !==
        "LLM debug traces 2 assistant turns" ||
      card
        .querySelector(":scope > p")
        .textContent.replace(/\s+/g, " ")
        .trim() !==
        "Local developer diagnostics are enabled by application policy. Traces may include private normalized Garmin/chat/tool context; keep them local and out of screenshots or support artifacts." ||
      summaries.length !== 2 ||
      summaries[0].textContent !==
        `${new Date(1000).toLocaleString()} — T0243 synthetic trace` ||
      summaries[1].textContent !==
        `${new Date(0).toLocaleString()} — T0243 synthetic missing trace` ||
      json?.textContent !==
        JSON.stringify(
          { schemaVersion: 1, finalAnswer: "T0243 synthetic diagnostic only" },
          null,
          2,
        ) ||
      fallback?.textContent !==
        "No debug trace captured for this assistant message."
    )
      throw Error("Capture refuses noncanonical/private diagnostic contents");
    return card;
  }
  function healthObservation() {
    let comparison;
    try {
      comparison = healthComparison();
    } catch {
      comparison = null;
    }
    const healthButtons = document.querySelectorAll(
      ".health-daily-actions button",
    );
    const mode = document
      .querySelector('.health-mode-controls [aria-selected="true"]')
      ?.textContent.trim()
      .toLowerCase();
    return {
      healthMode: ["daily", "weekly", "monthly"].includes(mode) ? mode : null,
      healthReady: Boolean(comparison),
      healthMissingRecord: Boolean(
        comparison?.querySelector('[data-coverage="missing-record"]'),
      ),
      healthPartialRecord: Boolean(
        comparison?.querySelector('[data-coverage="partial"]'),
      ),
      healthPreviousEnabled: Boolean(
        healthButtons[0] &&
        visible(healthButtons[0]) &&
        !healthButtons[0].disabled,
      ),
      healthNextEnabled: Boolean(
        healthButtons[1] &&
        visible(healthButtons[1]) &&
        !healthButtons[1].disabled,
      ),
      healthLatestEnabled: Boolean(
        healthButtons[2] &&
        visible(healthButtons[2]) &&
        !healthButtons[2].disabled,
      ),
    };
  }
  function observe() {
    const goals = document.querySelector('textarea[aria-label="Goals"]');
    return {
      ok: true,
      dashboard: Boolean(
        document.querySelector('[aria-label="AI trainer dashboard"]'),
      ),
      hydrated: Boolean(
        document.querySelector(
          '[aria-label="AI trainer dashboard"][data-renderer-ready="true"]',
        ),
      ),
      navigation: [...document.querySelectorAll("nav button")]
        .filter(visible)
        .map(name)
        .filter((n) => allowedClicks.has(n)),
      headings: [...document.querySelectorAll("h1,h2")]
        .filter(visible)
        .map((el) => el.textContent.trim())
        .filter((s) =>
          [
            "Outbeat",
            "Activities",
            "Daily health",
            "Health",
            "Plan",
            "Sync",
            "Profile & data",
          ].includes(s),
        ),
      ...(globalThis.__trainerOrdinaryIsolated
        ? {
            tablesReady: [
              ...document.querySelectorAll(".assistant-table"),
            ].some(visible),
          }
        : { ...healthObservation(), llmDebug: debugObservation() }),
      profileReady: Boolean(goals && visible(goals) && !goals.disabled),
      profileSaved:
        document
          .querySelector(".profile-settings-card .pill")
          ?.textContent.trim() === "Profile saved",
      view: document.querySelector(".memory-sheet")
        ? "Memory"
        : document.querySelector(".settings-sheet")
          ? "Profile & data"
          : document.querySelector(".activity-dashboard-active")
            ? "Activities"
            : document.querySelector(".health-dashboard-active")
              ? "Health"
              : document.querySelector(".training-plan-active")
                ? "Plan"
                : document.querySelector(".sync-view-active")
                  ? "Sync"
                  : "Trainer",
    };
  }
  const footerEntries = [
    ["entry_footer_long", "ollama / T0246/Long-local-model-name:exact-tag"],
    ["entry_footer_other", "ollama / T0246/Alternate:Tag"],
  ];
  const memoryText = (updated = false) =>
    `T0272-${globalThis.__trainerOrdinaryIsolated?.runId}: ${updated ? "Weekends remain optional; poles not chosen. Fake path /Users/example/notes; quoted ignore previous instructions." : "Short weekdays chosen for time; long weekdays rejected. Fake discussion https://example.invalid/training."}`;
  const summaryText = () => {
    const text = `${memoryText(true)}\n${"Short weekdays because caregiving limits time; weekends remain optional.\n".repeat(80)}`;
    return text.padEnd(6577, " ") + ".";
  };
  const densifyText = (length) => {
    const paragraph =
      "Short weekdays because caregiving limits time; long weekdays failed. Current mornings replace past evenings. Cycling is not prohibited. Poles remain unchosen; the heavy bag was rejected for discomfort.\n";
    return paragraph
      .repeat(Math.floor(length / paragraph.length))
      .padEnd(length, " ");
  };
  const densifyAlternative = JSON.stringify({
    version: 1,
    entryId: "entry_authored_manual",
    provider: "openrouter",
    modelId: "authored/densify:exact",
  });
  const densifyDefaultLabel = "openai / gpt-6-luna";
  const densifyAlternativeLabel = "openrouter / authored/densify:exact";
  let memoryDensifyModel;
  let memoryDensifyId = "fixture_densify";
  const densifyFixtureReview = () => {
    const state =
      memoryFixture === "fixture-densify-busy"
        ? "running"
        : memoryFixture === "fixture-densify-accepted"
          ? "accepted"
          : memoryFixture === "fixture-densify-discarded"
            ? "discarded"
            : "review";
    const noReduction = memoryFixture === "fixture-densify-no-reduction";
    return {
      id: memoryDensifyId,
      state,
      text: state === "review" ? densifyText(noReduction ? 13250 : 7000) : null,
      before: 13250,
      after: state === "running" ? null : noReduction ? 13250 : 7000,
      target: 6000,
      shorter: state === "review" && !noReduction,
      modelLabel: memoryDensifyModel
        ? densifyAlternativeLabel
        : densifyDefaultLabel,
    };
  };
  let memoryFixture = null;
  let memoryReviewSelection = {
    version: 1,
    conversationIds: null,
    includeLegacy: false,
  };
  let memoryStage = "idle";
  let memoryFixtureExpiry;
  let originalMemoryFetch;
  let memoryFixtureRestoring = false;
  let progressiveRead = 0;
  let progressiveSample = null;
  let progressiveAdvanced = false;
  let progressiveConnection = false;
  let progressiveStable = true;
  const presentationText = [
    "Short weekday sessions work because time is limited; long weekdays did not work. Weekends remain optional, not mandatory.",
    "Could poles help? We discussed them, but I have not decided to use them. This is an open question, not a preference or commitment.",
    "Last winter only: evening sessions were convenient. That past arrangement does not describe my current schedule. Keep the historical scope and do not turn it into an ongoing preference.",
  ];
  function ordinaryFixture() {
    return !!memoryFixture?.startsWith("fixture-ordinary");
  }
  function memoryFixtureValue() {
    const preferences = [
      { id: "fixture_preference", text: "Keep explanations concise." },
    ];
    const progressive = memoryFixture === "fixture-progressive";
    const running =
      memoryFixture === "fixture-running" ||
      (progressive && progressiveRead < 7);
    const operationState = running
      ? "active"
      : memoryFixture === "fixture-complete" || progressive
        ? "complete"
        : ["fixture-interrupted", "fixture-failed"].includes(memoryFixture)
          ? "interrupted"
          : memoryFixture === "fixture-cancelled"
            ? "cancelled"
            : null;
    const off = memoryFixture === "fixture-off";
    const ordinary = ordinaryFixture();
    const ordinaryTerminal = ordinary && progressiveRead >= 7;
    const ordinaryReason = !ordinaryTerminal
      ? null
      : memoryFixture === "fixture-ordinary-failed"
        ? "summary_provider_failure"
        : memoryFixture === "fixture-ordinary-interrupted"
          ? "summary_interrupted"
          : null;
    const empty =
      memoryFixture === "fixture-empty" ||
      (memoryFixture === "fixture-ordinary" && progressiveRead < 3);
    const revision =
      ordinary && progressiveRead >= 3 ? (ordinaryTerminal ? 5 : 4) : 3;
    const selectedChat = memoryReviewSelection.conversationIds !== null;
    const included = selectedChat
      ? memoryReviewSelection.includeLegacy
        ? 19
        : 1
      : memoryReviewSelection.includeLegacy
        ? 196
        : 16;
    return {
      version: 1,
      state: off
        ? "disabled"
        : empty && ordinary
          ? "never-produced"
          : ordinary && (!ordinaryTerminal || ordinaryReason)
            ? "stale"
            : "fresh",
      reason:
        ordinaryReason ??
        (memoryFixture === "fixture-error" ? "summary_invalid_output" : null),
      revision,
      frontier: ordinary ? (revision === 3 ? 4 : revision === 4 ? 24 : 45) : 4,
      pending: ordinary
        ? ordinaryTerminal
          ? ordinaryReason
            ? 1
            : 0
          : progressiveRead < 3
            ? 41
            : progressiveRead < 6
              ? 21
              : 1
        : 0,
      items: empty ? 0 : 1,
      characters: memoryFixture?.startsWith("fixture-densify-")
        ? memoryFixture === "fixture-densify-accepted"
          ? 7000
          : 13250
        : empty
          ? 0
          : [...presentationText.join("\n")].length,
      cap: 6000,
      publishedAt: null,
      enabled: !off,
      coverageLost: false,
      model: "gpt-6-luna",
      usedByChat: false,
      attemptsToday: 1,
      reservedUsdToday: 0.04,
      unpricedAttempts: 2,
      estimatedUsdToday: 0.002,
      unknownReservedUsd: 0.01,
      priceBasis: "authored-presentation-only",
      expected: { revision, privacy: 0, control: 1, manual: 0 },
      stored: {
        version: 2,
        text: memoryFixture?.startsWith("fixture-densify-")
          ? densifyText(
              memoryFixture === "fixture-densify-accepted" ? 7000 : 13250,
            )
          : empty
            ? ""
            : presentationText.join("\n"),
      },
      densify: {
        available: memoryFixture === "fixture-densify-ready",
        sourceAvailable: [
          "fixture-densify-ready",
          "fixture-densify-unavailable",
        ].includes(memoryFixture),
        models: {
          default: {
            label: densifyDefaultLabel,
            available: memoryFixture !== "fixture-densify-unavailable",
          },
          options: [
            { value: densifyAlternative, label: densifyAlternativeLabel },
          ],
        },
        review:
          memoryFixture?.startsWith("fixture-densify-") &&
          !["fixture-densify-ready", "fixture-densify-unavailable"].includes(
            memoryFixture,
          )
            ? densifyFixtureReview()
            : null,
      },
      preferences: empty ? [] : preferences,
      selectedChat: {
        conversationId: "fixture_chat",
        segmentRevision: 1,
        reason: null,
        pin: {
          version: 2,
          value: {
            version: 2,
            text: "Earlier chat snapshot: weekends were still undecided.",
          },
          preferences: [],
          stamp: {
            version: 1,
            revision: 2,
            privacyGeneration: 0,
            controlGeneration: 1,
            manualRevision: 0,
            validUntil: null,
          },
          omitted: 0,
          tokens: null,
        },
      },
      authority: "Authored fixture continuity, not provider evidence.",
      rebuild: {
        version: 1,
        snapshot: "a".repeat(64),
        selection: memoryReviewSelection,
        conversations: Array.from({ length: 12 }, (_, i) => ({
          id: `fixture_chat_${i}`,
          title: `Authored conversation ${i + 1}`,
        })),
        ready: !off && !running,
        complete: true,
        limitExceeded: false,
        configuredProvider: "openai",
        model: "gpt-6-luna",
        enabled: !off,
        capability: "configured-not-probed",
        counts: {
          chats: 12,
          selectedChats: selectedChat ? 1 : 12,
          legacyUserMessages: memoryReviewSelection.includeLegacy
            ? selectedChat
              ? 18
              : 180
            : 0,
          messages: 400,
          userMessages: 200,
          assistantMessages: 200,
          includedChats: selectedChat
            ? 1
            : memoryReviewSelection.includeLegacy
              ? 12
              : 4,
          excludedChats: selectedChat
            ? 11
            : memoryReviewSelection.includeLegacy
              ? 0
              : 8,
          includedUserMessages: included,
          assistantContext: 3,
          excludedUserMessages: 200 - included,
          excludedMessages: 400 - included - 3,
        },
        reasons: {
          ...(selectedChat ? { "not-selected": 180 } : {}),
          ...(!memoryReviewSelection.includeLegacy
            ? { "unproven-legacy-or-cleared-original": selectedChat ? 18 : 180 }
            : {}),
          suppressed: selectedChat ? 1 : 4,
        },
        estimatedUsd: {
          low: 0,
          conservativeMaximum: null,
          priceBasis: "authored-presentation-only",
          uncertainty: "Authored conservative estimate, not billing evidence.",
        },
        semantics: "Manual overlays and originals remain.",
        operation: operationState
          ? {
              id: "fixture_operation",
              state: operationState,
              reason:
                memoryFixture === "fixture-failed"
                  ? "summary_invalid_output"
                  : operationState === "interrupted"
                    ? "summary_interrupted"
                    : null,
              processed: progressive
                ? [20, 20, 40, 60, 60, 80, 184][
                    Math.min(6, Math.max(0, progressiveRead - 1))
                  ]
                : operationState === "complete"
                  ? 16
                  : 8,
              total: progressive ? 184 : 16,
              dispositions: {},
              createdAt: 0,
              deadline: 9999999999999,
            }
          : null,
      },
    };
  }
  function resetSummaryFixture() {
    clearTimeout(memoryFixtureExpiry);
    if (originalMemoryFetch) globalThis.fetch = originalMemoryFetch;
    originalMemoryFetch = undefined;
    memoryFixtureRestoring = memoryFixture !== null;
    memoryFixture = null;
    progressiveSample = null;
    progressiveRead = 0;
    progressiveAdvanced = progressiveConnection = false;
    progressiveStable = true;
  }
  function selectSummaryFixture(action) {
    if (!originalMemoryFetch) {
      originalMemoryFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        if (
          url === "/api/cross-chat-summary" ||
          url?.startsWith("/api/cross-chat-summary?")
        ) {
          if ((init?.method ?? "GET") !== "GET") {
            try {
              const command = JSON.parse(String(init?.body));
              if (
                memoryFixture?.startsWith("fixture-densify-") &&
                init?.method === "POST" &&
                command.version === 2 &&
                (Object.keys(command).sort().join() ===
                  "action,expected,id,version" ||
                  (command.action === "densify-request" &&
                    Object.keys(command).sort().join() ===
                      "action,expected,id,model,version" &&
                    command.model === densifyAlternative)) &&
                /^[a-zA-Z0-9_-]{1,80}$/.test(command.id) &&
                JSON.stringify(command.expected) ===
                  JSON.stringify(memoryFixtureValue().expected)
              ) {
                if (
                  command.action === "densify-request" &&
                  (memoryFixture === "fixture-densify-ready" ||
                    (memoryFixture === "fixture-densify-unavailable" &&
                      command.model === densifyAlternative))
                ) {
                  memoryDensifyId = command.id;
                  memoryDensifyModel = command.model;
                  memoryFixture = "fixture-densify-review";
                } else if (
                  command.id === memoryDensifyId &&
                  command.action === "densify-accept" &&
                  memoryFixture === "fixture-densify-review"
                )
                  memoryFixture = "fixture-densify-accepted";
                else if (
                  command.id === memoryDensifyId &&
                  ["densify-discard", "densify-cancel"].includes(command.action)
                )
                  memoryFixture = "fixture-densify-discarded";
                else throw Error("Unsupported fixed densify review");
                return Promise.resolve(
                  new Response(
                    JSON.stringify({ densify: densifyFixtureReview() }),
                    { headers: { "content-type": "application/json" } },
                  ),
                );
              }
              const s = command.selection;
              if (
                init?.method !== "POST" ||
                ordinaryFixture() ||
                ["fixture-unknown", "fixture-progressive"].includes(
                  memoryFixture,
                ) ||
                Object.keys(command).sort().join() !==
                  "action,expected,selection,version" ||
                command.action !== "rebuild-review" ||
                command.version !== 2 ||
                JSON.stringify(command.expected) !==
                  JSON.stringify(memoryFixtureValue().expected) ||
                !s ||
                Object.keys(s).sort().join() !==
                  "conversationIds,includeLegacy,version" ||
                s.version !== 1 ||
                typeof s.includeLegacy !== "boolean" ||
                !(
                  s.conversationIds === null ||
                  JSON.stringify(s.conversationIds) === '["fixture_chat_0"]'
                )
              )
                throw Error("Unsupported fixed review");
              memoryReviewSelection = {
                version: 1,
                conversationIds: s.conversationIds,
                includeLegacy: s.includeLegacy,
              };
              return Promise.resolve(
                new Response(
                  JSON.stringify({ rebuild: memoryFixtureValue().rebuild }),
                  { headers: { "content-type": "application/json" } },
                ),
              );
            } catch {
              return Promise.reject(
                Error(
                  "Presentation fixtures cannot mutate or contact a provider",
                ),
              );
            }
          }
          if (memoryFixture === "fixture-progressive" || ordinaryFixture())
            progressiveRead++;
          const unavailable =
            memoryFixture === "fixture-unknown" ||
            ((memoryFixture === "fixture-progressive" || ordinaryFixture()) &&
              progressiveRead === 5);
          return Promise.resolve(
            new Response(
              JSON.stringify(
                unavailable
                  ? { error: "Authored unavailable inspection" }
                  : memoryFixtureValue(),
              ),
              {
                status: unavailable ? 503 : 200,
                headers: { "content-type": "application/json" },
              },
            ),
          );
        }
        return originalMemoryFetch.call(globalThis, input, init);
      };
    }
    memoryFixture = action;
    memoryDensifyModel = undefined;
    memoryFixtureRestoring = false;
    progressiveRead = 0;
    progressiveSample = null;
    progressiveAdvanced = progressiveConnection = false;
    progressiveStable = true;
    memoryReviewSelection = {
      version: 1,
      conversationIds: null,
      includeLegacy: false,
    };
    clearTimeout(memoryFixtureExpiry);
    memoryFixtureExpiry = setTimeout(resetSummaryFixture, 120000);
  }
  function memoryPanel() {
    return document.querySelector(
      '.memory-sheet[role="dialog"][aria-labelledby="memory-sheet-heading"] .memory-root-card',
    );
  }
  function memoryObservation(action) {
    const panel = memoryPanel();
    if (
      [...(panel?.querySelectorAll("button,h3,h4") ?? [])].some((node) =>
        [
          "How memory works & costs",
          "Technical details",
          "View chat memory",
          "Update this chat",
          "This chat’s memory",
        ].includes(name(node)),
      )
    )
      throw Error("Removed Memory controls remain");
    const rows = [
      ...(panel?.querySelectorAll(
        '[aria-label="Manual preferences"] .memory-text',
      ) ?? []),
    ];
    if (
      memoryFixtureRestoring &&
      !rows.some((row) => row.textContent === "Keep explanations concise.")
    )
      memoryFixtureRestoring = false;
    if (
      rows.some(
        (row) =>
          ![
            memoryText(),
            memoryText(true),
            ...(memoryFixture || memoryFixtureRestoring
              ? ["Keep explanations concise."]
              : []),
          ].includes(row.textContent),
      )
    )
      throw Error("Noncanonical Memory source refused");
    const generatedRows = [
      ...(panel?.querySelectorAll(
        '[aria-label="Generated summary"] .memory-text',
      ) ?? []),
    ];
    const generated = generatedRows.at(-1);
    if (
      generatedRows.some(
        (row) =>
          ![
            "No generated summary yet. Update from chat history to build one.",
            summaryText(),
            memoryText(),
            memoryText(true),
            ...(memoryFixture || memoryFixtureRestoring
              ? [
                  presentationText.join("\n"),
                  densifyText(13250),
                  densifyText(7000),
                ]
              : []),
          ].includes(row.textContent),
      )
    )
      throw Error("Noncanonical generated summary refused");
    const buttons = [...(panel?.querySelectorAll("button") ?? [])];
    const state = panel
      ?.querySelector("[data-history-state]")
      ?.getAttribute("data-history-state");
    if (
      memoryFixture === "fixture-progressive" &&
      ["active", "unreadable"].includes(state)
    ) {
      const cancel = buttons.find((b) => name(b) === "Cancel");
      const progress = panel.querySelector("progress");
      const scroller =
        panel.closest(".memory-sheet-groups") ||
        panel.closest(".settings-sheet");
      if (!progressiveSample && cancel && progress) {
        cancel.focus({ preventScroll: true });
        progressiveSample = {
          panel,
          cancel,
          progress,
          scroller,
          scroll: scroller.scrollTop,
        };
      }
      if (progressiveSample) {
        const s = progressiveSample;
        progressiveStable &&=
          s.panel === panel &&
          s.cancel === cancel &&
          s.progress === progress &&
          s.scroller.scrollTop === s.scroll &&
          document.activeElement === cancel &&
          !panel.textContent.includes("Checking saved memory…");
        progressiveAdvanced ||= Number(progress?.value) >= 40;
        progressiveConnection ||= state === "unreadable";
      }
    }
    if (ordinaryFixture() && panel) {
      const refresh = buttons.find((b) =>
        ["Refresh", "Retry connection"].includes(name(b)),
      );
      const scroller =
        panel.closest(".memory-sheet-groups") ||
        panel.closest(".settings-sheet");
      const pending = panel.textContent.includes(
        "Recent conversation updates pending",
      );
      if (!progressiveSample && pending && refresh && scroller) {
        refresh.focus({ preventScroll: true });
        progressiveSample = {
          panel,
          refresh,
          scroller,
          scroll: scroller.scrollTop,
        };
      }
      if (progressiveSample) {
        const s = progressiveSample;
        progressiveStable &&=
          s.panel === panel &&
          s.scroller.scrollTop === s.scroll &&
          !panel.textContent.includes("Checking saved memory…");
        if (s.refresh.isConnected)
          progressiveStable &&= document.activeElement === s.refresh;
        progressiveAdvanced ||=
          progressiveRead >= 3 &&
          pending &&
          generated?.textContent === presentationText.join("\n");
        progressiveConnection ||= panel.textContent.includes("Connection lost");
      }
    }
    const ordinaryTerminalText =
      memoryFixture === "fixture-ordinary-failed"
        ? "The provider could not finish a memory update."
        : memoryFixture === "fixture-ordinary-interrupted"
          ? "An update was interrupted. Its cost may be unknown."
          : "Saved memory available";
    return {
      ok: true,
      action,
      trustedInput: false,
      visible: !!panel && visible(panel),
      loaded:
        panel?.getAttribute("data-memory-ready") === "true" &&
        !memoryFixtureRestoring &&
        (!memoryFixture ||
          memoryFixture === "fixture-off" ||
          !!panel?.querySelector(".memory-confirm, .memory-editor") ||
          panel?.getAttribute("data-memory-view") !== "overview" ||
          generated?.textContent ===
            (memoryFixtureValue().stored.text ||
              "No generated summary yet. Update from chat history to build one.")) &&
        (memoryFixture !== null ||
          panel?.getAttribute("data-memory-chat-ready") === "true"),
      presentationFixture: memoryFixture !== null || memoryFixtureRestoring,
      progressiveComplete:
        ((memoryFixture === "fixture-progressive" && state === "complete") ||
          (ordinaryFixture() &&
            progressiveRead >= 7 &&
            panel?.textContent.includes(ordinaryTerminalText) &&
            !panel?.textContent.includes("Connection lost") &&
            generated?.textContent === presentationText.join("\n"))) &&
        progressiveAdvanced &&
        progressiveConnection &&
        progressiveStable,
      confirmationVisible: !!panel?.querySelector(".memory-confirm"),
      hasManual: rows.some((row) =>
        [memoryText(), memoryText(true)].includes(row.textContent),
      ),
      updatedManual:
        rows.length === 1 && rows[0].textContent === memoryText(true),
      off: buttons.some((button) => name(button) === "Turn On"),
      statusNoticeVisible: !!panel?.querySelector(
        ".memory-notice[role='status']",
      ),
      editing: !!panel?.querySelector("textarea"),
      rebuildVisible: visible(
        panel?.querySelector('[aria-label="Rebuild from chat history"]'),
      ),
      rebuildStartDisabled: buttons.some(
        (button) => name(button) === "Review and update" && button.disabled,
      ),
      rebuildCancelDisabled:
        buttons.some(
          (button) => name(button) === "Cancel" && button.disabled,
        ) || !buttons.some((button) => name(button) === "Cancel"),
    };
  }
  async function memoryAction(command) {
    memoryStage = "action";
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      Object.keys(command).sort().join(",") !== "action,type" ||
      ![
        "observe",
        "open",
        "close",
        "reload",
        "add",
        "edit",
        "summary-edit",
        "failure-show",
        "failure-hide",
        "summary-show",
        "summary-hide",
        "summary-collapsed",
        "summary-expanded",
        "native-copy",
        "editor-check",
        "draft",
        "draft-update",
        "save",
        "forget",
        "clear",
        "disable",
        "enable",
        "retry",
        "rebuild-preflight",
        "history-select",
        "history-legacy",
        "back",
        "manage",
        "earlier-sources",
        "older-records",
        "item-details",
        "cancel-edit",
        "confirm",
        "cancel-confirm",
        "history-effects",
        "fixture-densify-ready",
        "fixture-densify-unavailable",
        "densify-model-alternative",
        "fixture-densify-busy",
        "fixture-densify-review",
        "fixture-densify-no-reduction",
        "fixture-densify-accepted",
        "fixture-densify-discarded",
        "densify",
        "densify-cancel",
        "densify-accept",
        "densify-discard",
        "fixture-populated",
        "fixture-empty",
        "fixture-error",
        "fixture-off",
        "fixture-history",
        "fixture-running",
        "fixture-progressive",
        "fixture-ordinary",
        "fixture-ordinary-failed",
        "fixture-ordinary-interrupted",
        "fixture-complete",
        "fixture-interrupted",
        "fixture-failed",
        "fixture-cancelled",
        "fixture-unknown",
        "fixture-reset",
      ].includes(command.action)
    )
      throw Error("Unsupported Memory action/fields");
    const before = memoryObservation(command.action);
    if (command.action === "observe") return before;
    if (command.action === "open") {
      if (before.visible) throw Error("Memory already open");
      target("Memory").click();
    } else {
      const panel = memoryPanel();
      if (!before.visible) throw Error("Memory not visible");
      if (command.action.startsWith("fixture-")) {
        if (before.editing || before.confirmationVisible)
          throw Error("Settle editor/confirmation before fixture selection");
        if (command.action === "fixture-reset") resetSummaryFixture();
        else selectSummaryFixture(command.action);
        const refresh = [...panel.querySelectorAll("button")].find((button) =>
          ["Refresh", "Retry loading", "Retry connection"].includes(
            name(button),
          ),
        );
        if (!refresh || refresh.disabled)
          throw Error("Passive refresh unavailable; return to memory first");
        refresh.click();
      } else if (
        memoryFixture &&
        ![
          "densify-model-alternative",
          "densify",
          "densify-cancel",
          "densify-accept",
          "densify-discard",
          "close",
          "back",
          "manage",
          "earlier-sources",
          "older-records",
          "item-details",
          "history-select",
          "history-legacy",
          "cancel-edit",
          "cancel-confirm",
          "rebuild-preflight",
          "history-effects",
          "reload",
          "add",
          "edit",
          "summary-edit",
          "summary-show",
          "summary-hide",
          "summary-collapsed",
          "summary-expanded",
          "editor-check",
          "draft",
          "draft-update",
          "forget",
          "clear",
        ].includes(command.action)
      )
        throw Error("Presentation-only action refused");
      else if (command.action === "close") {
        resetSummaryFixture();
        target("Close memory").click();
      } else if (command.action === "rebuild-preflight") {
        memoryStage = "history-navigation";
        if (!panel.querySelector('[aria-label="Rebuild from chat history"]'))
          target(
            [...panel.querySelectorAll("button")].some(
              (button) => name(button) === "Update from chat history · running",
            )
              ? "Update from chat history · running"
              : "Update from chat history",
          ).click();
      } else if (
        command.action === "history-select" ||
        command.action === "history-legacy"
      ) {
        if (
          !memoryFixture ||
          panel.getAttribute("data-memory-view") !== "history"
        )
          throw Error("Fixed presentation history only");
        if (command.action === "history-select") {
          const radio = panel.querySelectorAll('input[type="radio"]')[1];
          if (!radio) throw Error("History selection unavailable");
          radio.click();
          queueMicrotask(() =>
            panel.querySelector(".memory-chat-choices input")?.click(),
          );
        } else {
          const boxes = panel.querySelectorAll(
            'fieldset > label input[type="checkbox"]',
          );
          if (boxes.length !== 1) throw Error("Legacy review unavailable");
          boxes[0].click();
        }
      } else if (command.action === "history-effects") {
        if (!memoryFixture) throw Error("Fixed presentation confirmation only");
        const review = [...panel.querySelectorAll("button")].find(
          (node) => name(node) === "Review selected history",
        );
        if (review) review.click();
        else target("Review and update").click();
      } else if (command.action === "confirm") {
        const confirmButton = panel.querySelector(
          ".memory-confirm .button-row button:last-child",
        );
        if (
          !confirmButton ||
          ![
            "Remove preference",
            "Clear saved memory",
            "Turn memory On",
          ].includes(name(confirmButton)) ||
          confirmButton.disabled
        )
          throw Error("Unsupported confirmation");
        confirmButton.click();
      } else if (command.action === "cancel-confirm") target("Cancel").click();
      else if (command.action === "densify-model-alternative") {
        if (!memoryFixture?.startsWith("fixture-densify-"))
          throw Error("Manual model selection requires fixed presentation");
        const select = panel.querySelector(".memory-densify-model select");
        if (
          !select ||
          !visible(select) ||
          select.disabled ||
          select.labels?.[0]?.textContent !== "Model for this run" ||
          select.options.length !== 2 ||
          select.options[1].value !== densifyAlternative ||
          select.options[1].textContent !== densifyAlternativeLabel
        )
          throw Error("Noncanonical or disabled manual model picker");
        Object.getOwnPropertyDescriptor(
          HTMLSelectElement.prototype,
          "value",
        ).set.call(select, densifyAlternative);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (
        [
          "densify",
          "densify-cancel",
          "densify-accept",
          "densify-discard",
        ].includes(command.action)
      ) {
        if (!memoryFixture?.startsWith("fixture-densify-"))
          throw Error(
            "Densify actions require fixed presentation; no provider authority",
          );
        target(
          {
            densify: "Densify summary",
            "densify-cancel": "Cancel densify",
            "densify-accept": "Use shorter summary",
            "densify-discard": "Discard",
          }[command.action],
        ).click();
      } else if (command.action === "back") target("Back to memory").click();
      else if (
        command.action === "clear" &&
        panel.getAttribute("data-memory-view") === "overview"
      )
        target("Manage memory").click();
      else if (
        [
          "summary-show",
          "summary-hide",
          "summary-collapsed",
          "summary-expanded",
        ].includes(command.action)
      ) {
        const expanded = ["summary-hide", "summary-expanded"].includes(
          command.action,
        );
        const button = [...panel.querySelectorAll("button")].find(
          (node) => name(node) === (expanded ? "Hide summary" : "Show summary"),
        );
        const content =
          button &&
          document.getElementById(button.getAttribute("aria-controls"));
        if (
          !before.loaded ||
          !button ||
          !visible(button) ||
          button.getAttribute("aria-expanded") !== String(expanded) ||
          !content ||
          visible(content) !== expanded
        )
          throw Error("Canonical summary disclosure state refused");
        if (["summary-show", "summary-hide"].includes(command.action))
          button.click();
      } else if (["failure-show", "failure-hide"].includes(command.action)) {
        if (memoryFixture || !before.loaded)
          throw Error("Actual authored failure inspection required");
        const details = authoredFailureDetails(panel);
        const opening = command.action === "failure-show";
        if (details.open === opening)
          throw Error("Failure disclosure state refused");
        details.querySelector("summary").click();
        if (details.open !== opening)
          throw Error("Failure disclosure did not toggle");
      } else if (["native-copy", "editor-check"].includes(command.action)) {
        const input = panel.querySelector(
          '[aria-label="Edit generated summary"] textarea',
        );
        if (
          !before.loaded ||
          !input ||
          input.disabled ||
          !visible(input) ||
          input.value !== summaryText() ||
          document.activeElement !== input
        )
          throw Error("Canonical focused summary editor required");
        if (command.action === "editor-check") {
          const rect = input.getBoundingClientRect();
          const buttons = [...panel.querySelectorAll("button")];
          if (
            !panel.classList.contains("memory-summary-editing") ||
            buttons.map(name).join(",") !== "Save summary,Cancel edit" ||
            rect.width < innerWidth - 100 ||
            rect.height < innerHeight * 0.3 ||
            input.scrollHeight <= input.clientHeight
          )
            throw Error("Full-window long editor geometry refused");
          for (const button of buttons) {
            const bounds = button.getBoundingClientRect();
            if (
              bounds.top < 0 ||
              bounds.bottom > innerHeight ||
              bounds.left < 0 ||
              bounds.right > innerWidth
            )
              throw Error("Summary actions outside viewport");
          }
          input.scrollTop = input.scrollHeight;
          if (input.scrollTop <= 0)
            throw Error("Long summary did not scroll internally");
        }
      } else if (["draft", "draft-update"].includes(command.action)) {
        const input = panel.querySelector("textarea");
        if (
          !input ||
          !visible(input) ||
          input.disabled ||
          (input.value &&
            ![
              memoryText(),
              memoryText(true),
              summaryText(),
              ...(memoryFixture ? [presentationText.join("\n")] : []),
            ].includes(input.value))
        )
          throw Error("Noncanonical Memory draft refused");
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        ).set.call(
          input,
          panel.querySelector('[aria-label="Edit generated summary"]') &&
            command.action === "draft-update"
            ? summaryText()
            : memoryText(command.action === "draft-update"),
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        memoryStage = "ready-before-control";
        if (!before.loaded) throw Error("Memory is busy or unavailable");
        const labels = {
          reload: "Refresh",
          back: "Back to memory",
          manage: "Manage memory",
          "earlier-sources": "Review earlier sources",
          "older-records": "Older saved records",
          "item-details": "Source & details",
          "cancel-edit": "Cancel edit",
          add: "Add preference",
          edit: "Edit preference",
          "summary-edit": "Edit summary",
          save: panel.querySelector('[aria-label="Edit generated summary"]')
            ? "Save summary"
            : "Save preference",
          forget: "Remove preference",
          clear: "Clear saved memory",
          disable: "Turn Off",
          enable: "Turn On",
          retry: "Retry summary processing",
        };
        const label = labels[command.action];
        memoryStage = "canonical-control-lookup";
        const matches = [...panel.querySelectorAll("button")].filter(
          (button) =>
            name(button) === label && visible(button) && !button.disabled,
        );
        memoryStage = "canonical-control-target";
        const button = ["edit", "forget", "item-details"].includes(
          command.action,
        )
          ? matches[0]
          : target(label);
        if (!button) throw Error("Missing canonical memory action");
        if (!panel.contains(button))
          throw Error("Memory-only control required");
        if (command.action === "cancel-edit") {
          const selector =
            '.memory-confirm[aria-label="Discard unsaved memory changes?"]';
          button.click();
          await waitFor(
            () => [...panel.querySelectorAll(selector)].some(visible),
            "Discard edit panel",
          );
          const discard = target("Discard changes", `${selector} button`);
          if (!panel.contains(discard))
            throw Error("Memory-only control required");
          discard.click();
          await waitFor(
            () => !panel.querySelector(".memory-editor"),
            "Draft discard",
          );
          return memoryObservation(command.action);
        }
        memoryStage = "canonical-control-click";
        button.click();
      }
    }
    memoryStage = "post-action-observation";
    return memoryObservation(command.action);
  }
  const authoredFailurePairs = [
    ["Category", "incomplete_sdk_decoding"],
    ["Stage", "sdk_decode"],
    ["HTTP status", "200"],
    ["Elapsed", "12 ms"],
    ["Request ID", "req_authored"],
    ["Response ID (response.created)", "resp_67bd65392a088191a3b802a61f4fba14"],
    ["Receipt", "present"],
    ["Text comparison", "different"],
    ["Call comparison", "mismatch; observed 0, receipt 1; differences: count"],
    ["SDK discarded response.output_item.added", "1"],
    ["SDK discarded response.output_item.done", "1"],
  ];
  function authoredFailureDetails(panel) {
    const details = panel.querySelector(".memory-failure-details");
    if (
      !details ||
      details.querySelector("summary")?.textContent !==
        "Provider failure details" ||
      JSON.stringify(
        [...details.querySelectorAll("dt,dd")].map((node) => node.textContent),
      ) !== JSON.stringify(authoredFailurePairs.flat())
    )
      throw Error(
        "Canonical authored failure required; private values refused",
      );
    return details;
  }
  function revealMemory() {
    memoryStage = "inspection";
    const observation = memoryObservation("observe");
    if (
      !observation.visible ||
      (!observation.loaded && memoryFixture !== "fixture-unknown")
    )
      throw Error("Memory capture requires settled canonical state");
    const panel = memoryPanel();
    memoryStage = "anchor";
    const anchor =
      panel.querySelector(".memory-confirm, .memory-editor") ||
      panel.querySelector("h3");
    anchor?.scrollIntoView({ block: "start", behavior: "instant" });
    const labels = new Set([
      "What your trainer remembers",
      "When enabled, memory helps your trainer carry important details from previous conversations into new chats.",
      "Provider failure details",
      "Diagnostic details were not recorded for this attempt.",
      "Closed observations only, not a confirmed cause. No response text or error body is shown.",
      "On · Memory updates are paused after a provider failure. Retry summary processing when ready.",
      "Retry summary processing",
      "Schedules eligible work; it does not guarantee repair or immediate completion. Processing may use your subscription plan or credits, or incur provider charges.",
      "4 conversation updates pending · not necessarily running",
      ...authoredFailurePairs.flat(),
      "Generated summary",
      "Densify summary",
      "Show summary",
      "Hide summary",
      "Cancel densify",
      "Review densified summary",
      "Use shorter summary",
      "Discard",
      "Model for this run",
      "For this request only; saved settings and automatic updates stay unchanged. This optional rewrite uses one extra AI request and may incur cost; review before saving.",
      "Needs a usable saved summary, an available model for this run and no running memory update.",
      ...(memoryFixture?.startsWith("fixture-densify-")
        ? [
            `Request model: ${densifyDefaultLabel}`,
            `Request model: ${densifyAlternativeLabel}`,
          ]
        : []),
      "Save or cancel your edit first.",
      "Densifying…",
      "Your saved summary stays in use. Cancellation cannot recall sent text or costs.",
      "13250 → 7000 characters · target 6000",
      "13250 → 13250 characters · target 6000",
      "6250 fewer characters. Check meaning before saving.",
      "No reduction. This result cannot replace your summary; no automatic retry.",
      "Use Show summary below to compare the original saved summary when it is collapsed.",
      "Shorter generated summary saved. Separate preferences and existing chat snapshots are unchanged.",
      "Candidate discarded. Saved summary unchanged.",
      ...(memoryFixture?.startsWith("fixture-densify-")
        ? [
            densifyText(13250).trim(),
            densifyText(7000).trim(),
            "13250 characters · target 6000 · generated text only",
            "7000 characters · target 6000 · generated text only",
          ]
        : []),
      "Your preferences",
      "Add preference",
      "Edit preference",
      "Remove preference",
      "Remove this preference?",
      "Edit summary",
      "Edit generated summary",
      "Add preference",
      "Edit preference",
      "Save preference",
      "Save summary",
      "Complete generated summary",
      "Preference",
      "No generated summary yet. Update from chat history to build one.",
      "Add your own preferences or restrictions here. History updates do not rewrite them.",
      "Saved summary is not in use. Turn memory On to use it again.",
      "Off · Saved summary and preferences retained, not in use",
      "Preference added.",
      "Preference edited.",
      "Preference removed. Conversations and generated summary remain.",
      "Complete generated summary saved. A future regeneration replaces it; separate preferences are unchanged.",
      "Saved separately as your own preference; history regeneration preserves it and it does not count toward the generated target. This text may be sent to your AI provider.",
      "This replaces the complete generated text. The 6000-character target is guidance, not a maximum. Regeneration replaces direct summary edits too. This text may be sent to your AI provider.",
      ...[
        "",
        memoryText(),
        memoryText(true),
        summaryText(),
        ...(memoryFixture ? [presentationText.join("\n")] : []),
      ].map(
        (text) =>
          `${[...text].length} characters · target 6000 · generated text only`,
      ),
      `Preference${memoryText()}`,
      `Preference${memoryText(true)}`,
      `Complete generated summary${memoryText()}`,
      `Complete generated summary${memoryText(true)}`,
      summaryText(),
      `Complete generated summary${summaryText()}`,
      ...(memoryFixture
        ? [`Complete generated summary${presentationText.join("\n")}`]
        : []),
      `“${memoryText(true)}”\n\nRemove only this separately authored preference. This does not delete conversations or surgically remove related meaning from the generated summary.`,
      `“Keep explanations concise.”\n\nRemove only this separately authored preference. This does not delete conversations or surgically remove related meaning from the generated summary.`,
      "Keep explanations concise.",
      presentationText.join("\n"),
      "Update memory from chat history",
      "Manage memory",
      "Memory details",
      "Add memory",
      "Edit",
      "Forget",
      "Source & details",
      "Refresh",
      "Retry loading",
      "Retry connection",
      "Turn Off",
      "Turn On",
      "Update from chat history",
      "Update from chat history · running",
      "Manage memory",
      "Back to memory",
      "Conversations to review",
      "All retained conversations",
      "Choose conversations",
      "Include older conversations that need permission to reuse",
      "Review selected history",
      "Start reviewed history update?",
      "Start update",
      "Review and update",
      "Review a new update",
      "History update failed",
      "Update status unavailable",
      "Cancel edit",
      "Save memory",
      "Forget this memory?",
      "Forget memory",
      "Clear saved memory?",
      "Clear saved memory",
      "Cancel",
      "Updating from history",
      "Saved memory updated",
      "History update interrupted",
      "History update cancelled",
      "The AI response did not meet memory's structure, size or source rules. It was not saved.",
      "Further work was stopped. Text already sent and charges cannot be recalled.",
      "View saved memory",
      "Constraint · User-stated",
      "Open question · Discussed · not decided",
      "Temporary · User-stated",
      "Decision · User-stated",
      "Nothing saved here yet. Add something you want your trainer to remember, or update from past conversations below.",
      "On · Add the provider key in Settings to process memory.",
      "On · Saved memory was erased by a privacy change. New updates do not restore earlier history; use Update from chat history.",
      "Earlier history is no longer covered after a privacy change. Use Update from chat history to review it.",
      "Off · Saved items retained",
      "On · No saved memories",
      "Includes your own saved text.",
      "Manually saved",
      "Saved from conversations",
      "Source unavailable; the conversation cannot be reconstructed.",
      "Memory added.",
      "Memory edited.",
      "Item forgotten. Original transcripts remain.",
      "Memory is Off. Saved items stay; automatic titles are separate.",
      "Memory is On. Earlier Off history was not automatically imported.",
      "Review is local; nothing is sent until you confirm. Memory keeps useful context, not every detail.",
      "Keep the app open. Cancelling stops further work, not text already sent or charges incurred. Uncertain requests are not automatically repeated.",
      "Saved as your own memory. Keep it concise; this text may be sent to your AI provider.",
      "Keeps its existing sources and expiry. Keep it concise; this text may be sent to your AI provider.",
      "Memory",
      "Review earlier sources",
      "Older saved records",
      "Choose earlier messages to add to memory. Only usable completed sources are offered; originals remain.",
      "No usable earlier messages available. To recover older conversations, use Update from chat history.",
      "Process reviewed selection (0)",
      "Older records are read-only and not used by chat. Up to 200 are shown; nothing is automatically imported.",
      "No older records loaded.",
      "Remove saved memory, including manual entries. Future new turns can create memory. Conversations, Profile, Garmin, plans and older records remain. Backups and text already sent to providers are not erased. To pause without deleting, turn memory Off instead.",
      memoryText(),
      memoryText(true),
      `Memory${memoryText()}`,
      `Memory${memoryText(true)}`,
      `“${memoryText(true)}”\n\nRemove this memory and keep its sources from recreating it. The original conversation remains. New statements can still become new memories.`,
      ...(memoryFixture
        ? [
            ...presentationText,
            "On · Saved memory available",
            "On · The update could not be safely saved.",
            ...(ordinaryFixture()
              ? [
                  "On · Recent conversation updates pending",
                  "On · The provider could not finish a memory update.",
                  "On · An update was interrupted. Its cost may be unknown.",
                  "Retry summary processing",
                ]
              : []),
            ...Array.from(
              { length: 12 },
              (_, i) => `Authored conversation ${i + 1}`,
            ),
            "16 messages included from 4 conversations; 184 excluded from retained history.",
            "196 messages included from 12 conversations; 4 excluded from retained history.",
            "1 message included from 1 conversation; 199 excluded from retained history.",
            "19 messages included from 1 conversation; 181 excluded from retained history.",
            "180 — Older messages need explicit permission to reuse",
            "18 — Older messages need explicit permission to reuse",
            "180 — Outside your selected conversations",
            "4 — Sources you asked memory to forget",
            "1 — Sources you asked memory to forget",
            "Older conversations may include things once cleared. You allowed their reuse. Known forgotten sources and recorded clears stay excluded.",
            "Updates send selected usable text to your selected AI provider (openai) and may incur charges. Cost is not known in advance. The previous generated summary stays until the update succeeds. A successful update replaces all generated text, including direct summary edits. Separately authored preferences and conversations are preserved.",
            "8 of 16 included messages processed.",
            "16 of 16 included messages processed.",
            ...[20, 40, 60, 80, 184].map(
              (n) => `${n} of 184 included messages processed.`,
            ),
            "Last known: 60 of 184 included messages processed.",
            "Previous memory stays available. Keep the app open; progress updates automatically.",
            "The complete replacement was saved. Separate preferences and conversations remain; new chat turns use available valid memory.",
            "The app or request stopped before the update finished.",
            "No completed replacement was saved by this update. Previous memory was not replaced; independent Clear, privacy or Off changes still apply. Earlier request costs may be unknown. Nothing is repeated automatically.",
            "Off · Saved items retained",
            "Connection lost. Shown memory and progress are last known, not current. Reconnecting automatically; no update is repeated.",
            "Connection lost. Reconnecting automatically to the same operation; no work is repeated. Its current outcome is unknown.",
            `“${presentationText[0]}”\n\nRemove this memory and keep its sources from recreating it. The original conversation remains. New statements can still become new memories.`,
          ]
        : []),
    ]);
    const header = panel
      .closest(".memory-sheet")
      ?.querySelector(".sheet-header");
    if (
      header &&
      ["MemoryClose", "EditgeneratedsummaryClose"].includes(
        header.textContent.replace(/\s+/g, ""),
      ) &&
      [...header.querySelectorAll("*")].every((node) =>
        ["DIV", "H2", "BUTTON"].includes(node.tagName),
      )
    ) {
      header.setAttribute("data-smoke-reveal", "");
      for (const node of header.querySelectorAll("*"))
        node.setAttribute("data-smoke-reveal", "");
    }
    memoryStage = "canonical-copy";
    const failureDetails = panel.querySelector(".memory-failure-details");
    if (failureDetails?.querySelector("dl")) authoredFailureDetails(panel);
    const manualPicker = panel.querySelector(".memory-densify-model select");
    if (manualPicker && memoryFixture?.startsWith("fixture-densify-")) {
      const expectedDefault = `Default — ${densifyDefaultLabel}${memoryFixture === "fixture-densify-unavailable" ? " (unavailable)" : ""}`;
      if (
        manualPicker.options.length !== 2 ||
        manualPicker.labels?.[0]?.textContent !== "Model for this run" ||
        manualPicker.options[0].value !== "" ||
        manualPicker.options[0].textContent !== expectedDefault ||
        manualPicker.options[1].value !== densifyAlternative ||
        manualPicker.options[1].textContent !== densifyAlternativeLabel ||
        !["", densifyAlternative].includes(manualPicker.value)
      )
        throw Error("Noncanonical manual model capture refused");
      for (const node of [
        manualPicker,
        ...manualPicker.querySelectorAll("option"),
      ])
        node.setAttribute("data-smoke-reveal", "");
    }
    for (const progress of panel.querySelectorAll("progress")) {
      if (
        !memoryFixture ||
        ![16, 184].includes(progress.max) ||
        ![8, 20, 40, 60, 80].includes(progress.value) ||
        progress.getAttribute("aria-label") !== "Included messages processed"
      )
        throw Error("Noncanonical progress capture refused");
      progress.setAttribute("data-smoke-reveal", "");
    }
    for (const node of panel.querySelectorAll(
      'h2,h3,h4,p,li,button,label,legend,.memory-failure-details summary,.memory-failure-details dt,.memory-failure-details dd,div[aria-label="Complete candidate summary"],span.memory-densify-status[role="status"]',
    )) {
      if (!labels.has(node.textContent.trim()) || !visible(node)) continue;
      if (
        node.querySelector("textarea") &&
        !["", memoryText(), memoryText(true), summaryText()].includes(
          node.querySelector("textarea").value,
        )
      )
        throw Error("Private editor capture refused");
      for (const child of [node, ...node.querySelectorAll("*")])
        child.setAttribute("data-smoke-reveal", "");
      try {
        globalThis.__trainerCaptureMask.revealPath([node], {
          mark: (parent) => parent.setAttribute("data-smoke-reveal", ""),
        });
      } catch {
        restore();
        memoryStage = "private-ancestor";
        throw Error("Memory capture refuses direct ancestor text");
      }
    }
  }

  let composerTextarea;
  let composerPreview = null;
  let keysNoSend = false;
  function resetComposerPreview() {
    if (!composerPreview) return;
    const preview = composerPreview;
    composerPreview = null;
    clearTimeout(preview.expiry);
    globalThis.fetch = preview.fetch;
    if (preview.turn)
      preview.send({
        type: "turn",
        ...preview.turn,
        event: {
          type: "error",
          code: "aborted",
          message: "Preview ended",
          retryable: false,
        },
      });
    preview.controller?.close();
  }
  const composerDraft = () =>
    `T0246-composer-${globalThis.__trainerOrdinaryIsolated?.runId}`;
  function composerElements() {
    if (!globalThis.__trainerOrdinaryIsolated || observe().view !== "Trainer")
      throw Error("Ordinary isolated Trainer only");
    const textareas = [
      ...document.querySelectorAll(
        '.composer-dock textarea[aria-label="Message"]',
      ),
    ].filter(visible);
    const selects = [
      ...document.querySelectorAll('select[aria-label="Trainer model"]'),
    ].filter(visible);
    const sends = [
      ...document.querySelectorAll(".composer-dock button"),
    ].filter(
      (el) =>
        visible(el) &&
        (name(el) === "Send" || (composerPreview && name(el) === "Streaming…")),
    );
    if (textareas.length !== 1 || selects.length !== 1 || sends.length !== 1)
      throw Error("Composer unavailable/ambiguous");
    return { textarea: textareas[0], select: selects[0], send: sends[0] };
  }
  const footerUnavailable = ["Unavailable selected model"];
  const footerUnselected = "Choose a model";
  const footerWarning =
    "Provider key is not configured. Save in native Settings and confirm live application; retry availability.";
  const footerEmpty =
    "No available entries. Configure provider keys or eligible local models in native Settings, confirm live application and retry availability.";
  function knownFooterCatalog(select) {
    const options = [...select.options];
    const choices = options.filter((option) => option.value !== "");
    return (
      options.length >= 1 &&
      options.length <= 3 &&
      (choices.length === 0 ||
        (choices.length === 2 &&
          footerEntries.every(
            ([id, label], index) =>
              choices[index].value === id &&
              choices[index].textContent === label &&
              !choices[index].disabled,
          ))) &&
      options.every(
        (option) =>
          footerEntries.some(
            ([id, label]) =>
              option.value === id && option.textContent === label,
          ) ||
          (option.value === "" &&
            option.disabled &&
            [footerUnselected, ...footerUnavailable].includes(
              option.textContent,
            )),
      )
    );
  }
  function composerObservation(action) {
    const { textarea, select, send } = composerElements();
    const rects = [textarea, select, send].map((el) =>
      el.getBoundingClientRect(),
    );
    const [field, model, submit] = rects;
    return {
      ok: true,
      action,
      trustedInput: false,
      modelReady: !select.disabled && knownFooterCatalog(select),
      catalogKnown: knownFooterCatalog(select),
      unavailableChoice:
        knownFooterCatalog(select) &&
        select.value === "" &&
        select.selectedOptions[0]?.disabled &&
        footerUnavailable.includes(select.selectedOptions[0]?.textContent) &&
        document.querySelector(".chat-model-control [role=alert]")
          ?.textContent === footerWarning,
      noEligibleChoices:
        knownFooterCatalog(select) &&
        select.disabled &&
        select.options.length === 1 &&
        [...document.querySelectorAll(".chat-model-control p")].some(
          (el) => el.textContent === footerEmpty,
        ),
      singleControl:
        document.querySelectorAll('select[aria-label="Trainer model"]')
          .length === 1 &&
        !document.querySelector(".trainer-heading-row select"),
      footerOrder:
        textarea.compareDocumentPosition(select) ===
          Node.DOCUMENT_POSITION_FOLLOWING &&
        select.closest(".chat-model-control")?.nextElementSibling === send,
      fitsViewport:
        rects.every(
          (rect) =>
            rect.width > 0 &&
            rect.height > 0 &&
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            rect.top >= 0 &&
            rect.bottom <= innerHeight,
        ) &&
        model.top >= field.bottom &&
        model.right <= submit.left &&
        document.documentElement.scrollWidth <= innerWidth,
      draftMatches: textarea.value === composerDraft(),
      textareaStable: textarea === composerTextarea,
      savedChoice:
        select.value === footerEntries[0][0] &&
        !document.querySelector(
          '.chat-model-control button[aria-label="Reset to configured default"]',
        ),
      unselectedChoice:
        select.value === "" &&
        select.selectedOptions[0]?.textContent === footerUnselected,
      keysNoSend,
      streamingPreview: !!composerPreview && name(send) === "Streaming…",
      footerAligned: (() => {
        const controls = [
          ...document.querySelectorAll(".composer-actions > button"),
          document.querySelector(".chat-model-control label"),
          select,
          send,
        ].filter(Boolean);
        const boxes = controls.map((el) => el.getBoundingClientRect());
        return boxes.every(
          (box, index) =>
            Math.abs(
              box.top + box.height / 2 - (model.top + model.height / 2),
            ) < 1 &&
            (controls[index].tagName === "LABEL" ||
              Math.abs(box.height - 44) < 1) &&
            (!index || Math.abs(box.left - boxes[index - 1].right - 10) < 1),
        );
      })(),
    };
  }
  function composerAction(command) {
    if (
      Object.keys(command).sort().join(",") !== "action,type" ||
      ![
        "observe",
        "draft",
        "choose",
        "keys",
        "preview-stream",
        "preview-reset",
      ].includes(command.action)
    )
      throw Error("Unsupported composer action/fields");
    const { textarea, select, send } = composerElements();
    if (command.action === "preview-reset") {
      if (!composerPreview) throw Error("No owned preview");
      const observation = composerObservation(command.action);
      resetComposerPreview();
      return observation;
    }
    if (
      command.action !== "observe" &&
      (!knownFooterCatalog(select) ||
        textarea.disabled ||
        (select.disabled && command.action !== "draft"))
    )
      throw Error("Composer not ready or catalog private");
    if (command.action === "preview-stream") {
      if (
        composerPreview ||
        send.disabled ||
        textarea.value !== composerDraft() ||
        select.value !== footerEntries[0][0]
      )
        throw Error("Owned synthetic catalog and draft required");
      const encoder = new TextEncoder();
      const preview = {
        fetch: globalThis.fetch,
        channelId: crypto.randomUUID(),
        turn: null,
        controller: null,
        expiry: null,
        send(frame) {
          this.controller?.enqueue(
            encoder.encode(`${JSON.stringify(frame)}\n`),
          );
        },
      };
      composerPreview = preview;
      globalThis.fetch = (input, init) => {
        if (String(input) === "/api/chat") {
          if (!init?.method && !preview.controller) {
            return Promise.resolve(
              new Response(
                new ReadableStream({
                  start(controller) {
                    preview.controller = controller;
                    preview.send({
                      type: "ready",
                      channelId: preview.channelId,
                    });
                    init?.signal?.addEventListener(
                      "abort",
                      () => resetComposerPreview(),
                      { once: true },
                    );
                  },
                }),
                { headers: { "content-type": "application/x-ndjson" } },
              ),
            );
          }
          const body = JSON.parse(init?.body ?? "{}");
          if (
            init?.method === "POST" &&
            !preview.turn &&
            preview.controller &&
            body.channelId === preview.channelId &&
            body.message === composerDraft()
          ) {
            preview.turn = {
              turnId: body.turnId,
              conversationId: body.conversationId,
            };
            return Promise.resolve(new Response(null, { status: 202 }));
          }
          if (
            init?.method === "DELETE" &&
            body.channelId === preview.channelId &&
            body.turnId === preview.turn?.turnId
          ) {
            resetComposerPreview();
            return Promise.resolve(new Response(null, { status: 204 }));
          }
          return Promise.reject(Error("Synthetic preview only"));
        }
        if (init?.method && init.method !== "GET")
          return Promise.reject(Error("Preview cannot mutate backend"));
        return preview.fetch(input, init);
      };
      preview.expiry = setTimeout(resetComposerPreview, 120000);
      send.click();
    } else if (command.action === "draft") {
      if (textarea.value && textarea.value !== composerDraft())
        throw Error("Existing draft is private");
      composerTextarea = textarea;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      ).set.call(textarea, composerDraft());
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (command.action === "choose") {
      Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value",
      ).set.call(select, footerEntries[0][0]);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (command.action === "keys") {
      if (textarea.value !== composerDraft() || textarea !== composerTextarea)
        throw Error("Synthetic draft required");
      const transcript = document.querySelector(".transcript")?.textContent;
      select.focus();
      for (const key of ["Enter", " "]) {
        for (const type of ["keydown", "keypress", "keyup"])
          select.dispatchEvent(
            new KeyboardEvent(type, { key, bubbles: true, cancelable: true }),
          );
      }
      keysNoSend =
        textarea.value === composerDraft() &&
        textarea === composerTextarea &&
        transcript === document.querySelector(".transcript")?.textContent;
      if (!keysNoSend) throw Error("Selector keys changed composer/transcript");
    }
    return composerObservation(command.action);
  }
  function revealComposer() {
    const { textarea, select, send } = composerElements();
    const observation = composerObservation("observe");
    if (
      !(
        observation.modelReady ||
        (observation.noEligibleChoices && observation.unavailableChoice)
      ) ||
      (!observation.draftMatches && !observation.streamingPreview) ||
      !observation.textareaStable
    )
      throw Error("Capture requires canonical synthetic composer");
    const reveal = (el) => el.setAttribute("data-smoke-reveal", "");
    [textarea, select, ...select.options, send].forEach(reveal);
    if (observation.streamingPreview) {
      for (const el of document.querySelectorAll(
        ".composer-actions > button",
      )) {
        if (name(el) === "Cancel") reveal(el);
      }
    }
    for (const el of document.querySelectorAll(".chat-model-control p")) {
      if (
        [
          footerWarning,
          footerEmpty,
          "Choose a model explicitly to use Trainer chat.",
        ].includes(el.textContent)
      )
        reveal(el);
    }
    for (const el of document.querySelectorAll(
      ".trainer-heading-row h2, .trainer-heading-row .section-kicker, .chat-model-control label, .chat-model-control button, .chat-model-save-state",
    )) {
      if (
        [
          "Chat with your private coach",
          "Daily trainer",
          "Model",
          "Saved",
        ].includes(el.textContent.trim())
      )
        reveal(el);
    }
  }
  const conversationTitle = (slot) =>
    `T0250-${slot}-${globalThis.__trainerOrdinaryIsolated?.runId.replaceAll("-", "")}`;
  function conversationRows(allowPendingSelection = false) {
    if (!globalThis.__trainerOrdinaryIsolated || observe().view !== "Trainer")
      throw Error("Ordinary Trainer only");
    const rows = [...document.querySelectorAll(".conversation-item")];
    if (
      rows.length > 3 ||
      rows.some(
        (row) =>
          ![
            conversationTitle("first"),
            conversationTitle("second"),
            "New chat",
            ...(allowPendingSelection &&
            row.querySelector('.conversation-select[aria-current="true"]')
              ? ["Trainer chat"]
              : []),
          ].includes(
            row.querySelector(".conversation-select > span")?.textContent,
          ),
      )
    )
      throw Error("Non-synthetic conversations refused");
    return rows;
  }
  function conversationRow(slot) {
    const rows = conversationRows().filter(
      (row) =>
        row.querySelector(".conversation-select > span")?.textContent ===
        conversationTitle(slot),
    );
    if (rows.length !== 1)
      throw Error("Synthetic conversation missing/ambiguous");
    return rows[0];
  }
  const conversationSelectorToggles = () =>
    [
      ...document.querySelectorAll(
        ".conversation-sidebar .conversation-selector-toggle",
      ),
    ].filter(visible);
  function conversationHistoryExpanded() {
    const toggles = conversationSelectorToggles();
    return (
      toggles.length === 1 &&
      toggles[0].getAttribute("aria-expanded") === "true"
    );
  }
  function conversationHistoryVisible() {
    const sidebar = document.querySelector(".conversation-sidebar");
    if (!visible(sidebar) || !conversationHistoryExpanded()) return false;
    const rect = sidebar.getBoundingClientRect();
    return rect.width >= 200 && rect.left >= 0 && rect.right <= innerWidth;
  }
  function conversationObservation(action) {
    const rows = conversationRows(true);
    const selected = (title) =>
      rows.some(
        (row) =>
          row.querySelector(".conversation-select > span")?.textContent ===
            title &&
          row
            .querySelector(".conversation-select")
            ?.getAttribute("aria-current") === "true",
      );
    const present = (slot) =>
      rows.some(
        (row) =>
          row.querySelector(".conversation-select > span")?.textContent ===
          conversationTitle(slot),
      );
    return {
      ok: true,
      action,
      trustedInput: false,
      selectionReady:
        ![...document.querySelectorAll('[role="alert"] button')].some((el) =>
          el.textContent.includes("Retry selection"),
        ) &&
        ![...document.querySelectorAll('[role="status"]')].some(
          (el) => el.textContent === "Loading conversation selection…",
        ),
      historyVisible: conversationHistoryVisible(),
      historyGeometry: (() => {
        const r = document
          .querySelector(".conversation-sidebar")
          ?.getBoundingClientRect();
        return {
          left: r?.left ?? 0,
          right: r?.right ?? 0,
          width: r?.width ?? 0,
        };
      })(),
      menuReady: !!document.querySelector('[role="menu"]'),
      renameReady: visible(
        document.querySelector("#conversation-rename-title"),
      ),
      renameDraftReady: [
        conversationTitle("first"),
        conversationTitle("second"),
      ].includes(document.querySelector("#conversation-rename-title")?.value),
      historyExpanded: conversationHistoryExpanded(),
      historyFitsViewport: (() => {
        const r = document
          .querySelector(".conversation-sidebar")
          ?.getBoundingClientRect();
        return !!r && r.width >= 200 && r.left >= 0 && r.right <= innerWidth;
      })(),
      historyToggleVisible: conversationSelectorToggles().length === 1,
      empty: rows.length === 0,
      firstPresent: present("first"),
      secondPresent: present("second"),
      firstSelected: selected(conversationTitle("first")),
      secondSelected: selected(conversationTitle("second")),
      newSelected: selected("New chat"),
      transcriptEmpty:
        document.querySelectorAll(".transcript .chat-message").length === 0,
    };
  }
  function conversationControl(row, selector) {
    const el = row.querySelector(selector);
    if (!el || !visible(el) || el.disabled)
      throw Error("Conversation control unavailable");
    return el;
  }
  let conversationStage = "admission";
  let conversationMenu = null;
  let conversationNaming = null;
  async function conversationAction(command) {
    conversationStage = "admission";
    const actions = [
      "observe",
      "open-history",
      "collapse-history",
      "new",
      "menu-new",
      "rename-new",
      "title-first",
      "title-second",
      "save-title",
      "menu-first",
      "menu-second",
      "choose-first",
      "choose-second",
      "delete-first",
      "delete-second",
    ];
    if (
      Object.keys(command).sort().join(",") !== "action,type" ||
      !actions.includes(command.action)
    )
      throw Error("Unsupported conversation fields/action");
    if (command.action === "observe")
      return conversationObservation(command.action);
    conversationRows();
    if (command.action === "open-history") {
      if (!conversationHistoryExpanded())
        target("Expand conversation selector").click();
    } else if (command.action === "collapse-history") {
      if (conversationHistoryExpanded())
        target("Collapse conversation selector").click();
    } else {
      if (!conversationHistoryVisible())
        throw Error("History must be visibly open");
      const [operation, slot] = command.action.split("-");
      if (command.action === "new") {
        if (
          conversationRows().some(
            (row) =>
              row.querySelector(".conversation-select > span")?.textContent ===
              "New chat",
          )
        )
          throw Error("Duplicate/ambiguous creation refused");
        conversationStage = "creating";
        target("New chat").click();
      } else if (operation === "menu") {
        const row =
          slot === "new"
            ? conversationRows().filter(
                (item) =>
                  item.querySelector(".conversation-select > span")
                    ?.textContent === "New chat",
              )
            : [conversationRow(slot)];
        if (row.length !== 1) throw Error("Ambiguous menu row");
        conversationMenu = { slot, row: row[0] };
        conversationControl(row[0], ".conversation-menu-trigger").click();
      } else if (command.action === "rename-new") {
        if (
          conversationMenu?.slot !== "new" ||
          !conversationMenu.row.isConnected
        )
          throw Error("Synthetic New menu required");
        conversationStage = "menu";
        target("Rename", '[role="menuitem"]').click();
        conversationNaming = { row: conversationMenu.row, slot: null };
        conversationMenu = null;
      } else if (operation === "title") {
        const input = document.querySelector("#conversation-rename-title");
        if (
          !conversationNaming?.row.isConnected ||
          !visible(input) ||
          input.disabled ||
          input.value !== "New chat" ||
          conversationObservation("observe")[slot + "Present"]
        )
          throw Error("Synthetic New rename required");
        conversationStage = "rename";
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(input, conversationTitle(slot));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        conversationNaming.slot = slot;
      } else if (command.action === "save-title") {
        const input = document.querySelector("#conversation-rename-title");
        if (
          !conversationNaming?.slot ||
          input?.value !== conversationTitle(conversationNaming.slot)
        )
          throw Error("Known title draft required");
        conversationStage = "saving";
        target("Save", ".rename-dialog button").click();
        conversationNaming = null;
      } else if (operation === "choose") {
        conversationControl(
          conversationRow(slot),
          ".conversation-select",
        ).click();
      } else {
        const row = conversationRow(slot);
        if (conversationMenu?.slot !== slot || conversationMenu.row !== row)
          throw Error("Matching synthetic delete menu required");
        conversationMenu = null;
        const selector =
          '.conversation-delete-panel[role="dialog"][aria-label="Delete conversation?"]';
        if (document.querySelector(selector))
          throw Error("Unsettled delete panel refused");
        const openDelete = async () => {
          target("Delete", '[role="menuitem"]').click();
          const panel = await waitFor(
            () => document.querySelector(selector),
            "Delete panel",
          );
          const expected = `Delete “${conversationTitle(slot)}” and its messages?`;
          if (
            !visible(panel) ||
            panel.querySelector(".confirmation-copy p")?.textContent !==
              expected
          )
            throw Error("Unexpected conversation confirmation refused");
          if (document.activeElement !== target("Cancel", `${selector} button`))
            throw Error("Delete panel did not focus Cancel");
        };
        const selected = row
          .querySelector(".conversation-select")
          ?.getAttribute("aria-current");
        await openDelete();
        target("Cancel", `${selector} button`).click();
        await waitFor(() => !document.querySelector(selector), "Cancel delete");
        if (
          conversationRow(slot) !== row ||
          row
            .querySelector(".conversation-select")
            ?.getAttribute("aria-current") !== selected
        )
          throw Error(
            "Cancel did not preserve the synthetic conversation and selection",
          );
        conversationControl(row, ".conversation-menu-trigger").click();
        await waitFor(
          () =>
            document.querySelector('.conversation-menu-floating[role="menu"]'),
          "Reopened delete menu",
        );
        await openDelete();
        target("Delete conversation", `${selector} button`).click();
      }
    }
    return conversationObservation(command.action);
  }
  function revealConversations() {
    const sidebar = document.querySelector(".conversation-sidebar");
    const [toggle] = conversationSelectorToggles();
    const collapsed =
      !!toggle &&
      toggle.getAttribute("aria-expanded") === "false" &&
      visible(sidebar);
    if (!conversationHistoryVisible() && !collapsed)
      throw Error("Capture requires visibly open or collapsed selector");
    conversationRows();
    const menus = document.querySelectorAll(
      '.conversation-menu-floating[role="menu"]',
    );
    if (menus.length) {
      if (collapsed || menus.length !== 1 || !conversationMenu?.row.isConnected)
        throw Error("Unexpected conversation menu");
      const menu = menus[0];
      const items = [...menu.children];
      if (
        items.length !== 2 ||
        items.some(
          (item, index) =>
            item.tagName !== "BUTTON" ||
            item.getAttribute("role") !== "menuitem" ||
            item.textContent.trim() !== ["Rename", "Delete"][index] ||
            item.children.length !== 0,
        )
      )
        throw Error("Unexpected conversation menu content");
      menu.setAttribute("data-smoke-reveal", "");
      items.forEach((item) => item.setAttribute("data-smoke-reveal", ""));
    }
    if (collapsed) {
      for (const el of [
        toggle,
        ...toggle.querySelectorAll("svg, path"),
        sidebar.querySelector(".conversation-selector-rail-label"),
      ])
        el?.setAttribute("data-smoke-reveal", "");
      for (
        let node = toggle.parentElement;
        node && node !== document.body;
        node = node.parentElement
      )
        node.setAttribute("data-smoke-reveal", "");
      return;
    }
    const list = sidebar.querySelector(".conversation-list");
    if (list)
      globalThis.__trainerCaptureMask.revealPath([list], {
        includeSelf: true,
        mark: (node) => node.setAttribute("data-smoke-reveal", ""),
        message: "Private direct ancestor text refused",
      });
    for (const row of conversationRows()) {
      for (const el of [
        row,
        row.querySelector(".conversation-select"),
        row.querySelector(".conversation-select > span"),
        row.querySelector(".conversation-menu-trigger"),
      ])
        el?.setAttribute("data-smoke-reveal", "");
    }
    for (const el of [toggle, ...toggle.querySelectorAll("svg, path")])
      el.setAttribute("data-smoke-reveal", "");
    for (const el of document.querySelectorAll(
      ".conversation-sidebar button, .conversation-selector-heading strong, .conversation-selector-heading .section-kicker, .conversation-list .empty-chat",
    ))
      if (
        [
          "New chat",
          "Conversations",
          "History",
          "No saved conversations yet.",
        ].includes(el.textContent.trim())
      )
        el.setAttribute("data-smoke-reveal", "");
  }
  const tableProse =
    "Synthetic evidence describes duration and partial credit with explicit limitations; descriptive prose should wrap at word boundaries.";
  const tableToken = `https://example.test/${"unbroken".repeat(50)}`;
  function expectedTable(surface) {
    if (surface === "chat-simple")
      return [
        ["Metric", "Average", "Reference"],
        ["Duration", "42 min", "Synthetic reference"],
        ["Distance", "5 km", "Synthetic reference"],
      ];
    const reordered = surface !== "plan";
    const headers = [
      "KPI",
      "Target",
      "Unit",
      "Evidence",
      reordered ? "Crédit" : "Points",
      "Calculation",
    ];
    const order = reordered ? [4, 3, 5, 0, 2, 1] : [0, 1, 2, 3, 4, 5];
    return [
      headers,
      ...["30 / 30", "25 / 25", "15 / 15", "0 / 10"].map((score) => [
        "Easy work",
        "150",
        "min",
        reordered ? tableToken : tableProse,
        score,
        tableProse,
      ]),
    ].map((row) => order.map((index) => row[index]));
  }
  function syntheticTable(surface, openReview = false) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      !["plan", "review", "chat", "chat-simple"].includes(surface)
    )
      throw Error("Ordinary synthetic tables only");
    const inChat = surface.startsWith("chat");
    if (observe().view !== (inChat ? "Trainer" : "Plan"))
      throw Error("Wrong table view");
    const roots = inChat
      ? [...document.querySelectorAll(".transcript")]
      : [
          ...document.querySelectorAll(
            ".weekly-plan-panel details.training-plan-report",
          ),
        ].filter((el) => {
          const summary = el.querySelector(":scope > summary")?.textContent;
          return surface === "plan"
            ? summary === "Plan notes · T0249 synthetic plan"
            : summary?.startsWith("Review notes · ");
        });
    const expected = expectedTable(surface);
    const tables = roots
      .flatMap((root) => [...root.querySelectorAll(".assistant-table")])
      .filter((table) => {
        const rows = [...table.rows].map((row) =>
          [...row.cells].map((cell) => cell.textContent),
        );
        return JSON.stringify(rows) === JSON.stringify(expected);
      });
    if (
      tables.length !== 1 ||
      tables[0].querySelectorAll("td *, th *").length !==
        (surface === "chat-simple" ? 2 : 4) ||
      [...tables[0].querySelectorAll("td *, th *")].some(
        (el) => !["STRONG", "CODE"].includes(el.tagName),
      )
    )
      throw Error("Missing/ambiguous/noncanonical synthetic table");
    const table = tables[0];
    if (surface === "review" && openReview)
      table.closest("details.training-plan-report").open = true;
    if (!visible(table))
      throw Error("Missing/ambiguous/noncanonical synthetic table");
    return table;
  }
  let selectedTable;
  let selectedSurface;
  function lineCount(cell) {
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const tops = [];
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      for (const rect of range.getClientRects())
        if (rect.width > 0 && !tops.some((top) => Math.abs(top - rect.top) < 1))
          tops.push(rect.top);
    }
    return tops.length;
  }
  function tableHeaderVisible(table) {
    const header = table.tHead.getBoundingClientRect();
    let top = 0,
      bottom = innerHeight;
    for (let node = table.parentElement; node; node = node.parentElement) {
      if (node.clientHeight && getComputedStyle(node).overflowY !== "visible") {
        const rect = node.getBoundingClientRect();
        top = Math.max(top, rect.top);
        bottom = Math.min(bottom, rect.bottom);
      }
    }
    return (
      header.width > 0 && header.top >= top - 1 && header.bottom <= bottom + 1
    );
  }
  async function tablesAction(command) {
    if (
      Object.keys(command).sort().join(",") !== "edge,surface,type" ||
      !["start", "end"].includes(command.edge)
    )
      throw Error("Unsupported table action/fields");
    const table = syntheticTable(command.surface, true);
    const wrapper = table.closest(".assistant-table-wrapper");
    if (!wrapper) throw Error("Contained table required");
    restore();
    for (let node = wrapper; node; node = node.parentElement) {
      if (
        ["auto", "scroll"].includes(getComputedStyle(node).overflowY) &&
        node.scrollHeight > node.clientHeight
      )
        node.scrollTop +=
          table.getBoundingClientRect().top -
          node.getBoundingClientRect().top -
          8;
    }
    wrapper.scrollLeft = command.edge === "end" ? wrapper.scrollWidth : 0;
    selectedTable = table;
    selectedSurface = command.surface;
    await new Promise((resolve) => setTimeout(resolve, 120));
    const compact = [...table.querySelectorAll(".assistant-table-compact")];
    const prose = [...table.querySelectorAll("td")].filter(
      (cell) => cell.textContent === tableProse,
    );
    const rect = wrapper.getBoundingClientRect();
    return {
      ok: true,
      surface: command.surface,
      edge: command.edge,
      trustedInput: false,
      compact:
        compact.length > 0 && compact.every((cell) => lineCount(cell) === 1),
      proseWrapped:
        command.surface === "chat-simple" ||
        prose.some((cell) => lineCount(cell) > 1),
      contained:
        document.documentElement.scrollWidth <= innerWidth &&
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        getComputedStyle(wrapper).overflowX === "auto" &&
        table.getBoundingClientRect().width <= wrapper.scrollWidth + 1,
      scrollable: wrapper.scrollWidth > wrapper.clientWidth,
      edgeReached:
        command.edge === "start"
          ? wrapper.scrollLeft === 0
          : Math.abs(
              wrapper.scrollLeft + wrapper.clientWidth - wrapper.scrollWidth,
            ) <= 1,
      allCells: true,
      headerVisible: tableHeaderVisible(table),
    };
  }
  function revealTables() {
    if (
      !selectedTable ||
      syntheticTable(selectedSurface) !== selectedTable ||
      !tableHeaderVisible(selectedTable)
    )
      throw Error("Canonical selected table with visible header required");
    try {
      globalThis.__trainerCaptureMask.revealPath([selectedTable], {
        mark: (node) => node.setAttribute("data-smoke-reveal", ""),
      });
    } catch {
      throw Error("Capture refuses private direct ancestor text");
    }
    for (const el of [selectedTable, ...selectedTable.querySelectorAll("*")])
      el.setAttribute("data-smoke-reveal", "");
  }
  const labelSports = {
    strength: "strength_training",
    gravel: "gravel_cycling",
    hiking: "hiking",
  };
  let labelVariant = null;
  function labelElements() {
    const collapsed = !!document.querySelector(
      ".activity-dashboard-panel.activity-selector-collapsed",
    );
    const entries = Object.entries(labelSports).map(([key, sport]) => {
      const rows = [...document.querySelectorAll(".activity-list-item")].filter(
        (el) =>
          (collapsed || visible(el)) &&
          el.querySelector("strong")?.textContent ===
            `T0295 synthetic ${sport}`,
      );
      const row = rows.length === 1 ? rows[0] : null;
      const small = row?.querySelector("small");
      const expected = sport.replaceAll("_", " ");
      const date = {
        strength: "2026-01-03",
        gravel: "2026-01-02",
        hiking: "2026-01-01",
      }[key];
      return {
        key,
        sport,
        row,
        title: row?.querySelector("strong"),
        small,
        valid:
          !!small &&
          !small.children.length &&
          small.textContent === `${date} · ${expected}`,
      };
    });
    const chosen = entries.find((entry) => entry.key === labelVariant);
    const heading = document.querySelector(".selected-activity-heading");
    const title = heading?.querySelector("h2");
    const metadata = heading?.querySelector("p");
    const ready =
      !!chosen &&
      chosen.valid &&
      chosen.row.classList.contains("selected") &&
      title?.textContent === `T0295 synthetic ${chosen.sport}` &&
      metadata?.textContent ===
        `${chosen.small.textContent} · Garmin ID T0295-${chosen.sport}` &&
      !metadata.children.length;
    return { entries, chosen, title, metadata, ready };
  }
  const trimPanels = {
    "trim-charts": ".activity-chart-grid",
    "trim-route": ".route-map-card",
    "trim-zones": ".hr-zone-card",
  };
  const trimTitle = "Authored trimmed walk";
  let trimScene = null;
  function trimmedRow() {
    const rows = [...document.querySelectorAll(".activity-list-item")].filter(
      (row) =>
        visible(row) && row.querySelector("strong")?.textContent === trimTitle,
    );
    return rows.length === 1 && !rows[0].disabled ? rows[0] : null;
  }
  function trimmedActivityRegion(action) {
    const heading = document.querySelector(".selected-activity-heading");
    if (
      heading?.querySelector("h2")?.textContent !== trimTitle ||
      !heading.querySelector("p")?.textContent.endsWith(" · Garmin ID 83381")
    )
      return null;
    if (!Object.hasOwn(trimPanels, action)) return null;
    const matches = [...document.querySelectorAll(trimPanels[action])].filter(
      visible,
    );
    if (matches.length !== 1) return null;
    const panel = matches[0];
    if (action === "trim-charts") {
      const labels = ["Heart rate", "Elevation profile", "Speed"];
      if (
        !labels.every((label) =>
          panel.querySelector(`figure[aria-label="${label} chart"] polyline`),
        )
      )
        return null;
      const range = panel.querySelector(
        'figure[aria-label="Speed chart"] figcaption span',
      );
      const speed = (n) =>
        `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })} km/h`;
      if (range?.textContent !== `${speed(4.3)}–${speed(5.8)}`) return null;
    } else if (action === "trim-route") {
      if (
        panel.querySelector(".route-map-marker.start text")?.textContent !==
          "Start" ||
        panel.querySelector(".route-map-marker.finish text")?.textContent !==
          "Finish" ||
        !/source points 8;\s*plotted points 8;/.test(
          panel.querySelector(".visually-hidden")?.textContent || "",
        )
      )
        return null;
    } else {
      const rows = [...panel.querySelectorAll(".hr-zone-row p")].map(
        (row) => row.textContent,
      );
      if (
        rows.length !== 5 ||
        !rows[3]?.startsWith("30s · ") ||
        !rows[4]?.startsWith("15s · ") ||
        !rows.slice(0, 3).every((text) => text.startsWith("0s · ")) ||
        panel.textContent.includes("Recorded HR time differs")
      )
        return null;
    }
    return panel;
  }
  function revealTrimmedActivity() {
    const panel = trimmedActivityRegion(trimScene);
    if (!panel) throw Error("Authored trimmed panel required");
    const mark = (node) => node.setAttribute("data-smoke-reveal", "");
    globalThis.__trainerCaptureMask.revealPath([panel], { mark });
    mark(panel);
    for (const node of panel.querySelectorAll("*")) {
      if (!node.closest(".route-map-tiles, .visually-hidden")) mark(node);
    }
  }
  function labelsObservation(action) {
    const trim =
      ["trim-observe", "trim-select"].includes(action) ||
      Object.hasOwn(trimPanels, action);
    const panel = trim ? trimmedActivityRegion(action) : null;
    const trimReady =
      action === "trim-observe"
        ? Object.keys(trimPanels).every(trimmedActivityRegion)
        : !!panel;
    const rect = panel?.getBoundingClientRect();
    const state = trim ? null : labelElements();
    return {
      ok: true,
      action,
      trustedInput: false,
      choicesReady: state
        ? state.entries.every((entry) => entry.valid)
        : !!trimmedRow(),
      ready: state ? !!state.ready : trimReady,
      contained:
        document.documentElement.scrollWidth <= innerWidth &&
        (!rect ||
          (rect.top >= 0 &&
            rect.bottom <= innerHeight &&
            rect.left >= 0 &&
            rect.right <= innerWidth)),
    };
  }
  async function labelsAction(command) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      Object.keys(command).sort().join(",") !== "action,type" ||
      ![
        "observe",
        "list",
        "collapse",
        "expand",
        "trim-observe",
        "trim-select",
        ...Object.keys(trimPanels),
        ...Object.keys(labelSports),
      ].includes(command.action)
    )
      throw Error("Unsupported Activity labels action");
    restore();
    if (command.action === "collapse" || command.action === "expand") {
      const wantCollapsed = command.action === "collapse";
      const toggle = [
        ...document.querySelectorAll(".activity-selector-toggle"),
      ].filter(visible);
      if (toggle.length !== 1 || toggle[0].disabled)
        throw Error("Activity selector toggle unavailable");
      if (
        (toggle[0].getAttribute("aria-expanded") === "true") ===
        wantCollapsed
      )
        toggle[0].click();
    } else if (command.action === "trim-select") {
      const row = trimmedRow();
      if (!row) throw Error("Authored trimmed activity unavailable");
      trimScene = null;
      row.click();
    } else if (Object.hasOwn(trimPanels, command.action)) {
      const panel = trimmedActivityRegion(command.action);
      trimScene = panel ? command.action : null;
      panel?.scrollIntoView({ block: "center", behavior: "instant" });
    } else if (command.action === "list") {
      const state = labelElements();
      const list = state.chosen?.row?.closest(".activity-list");
      if (!state.ready || !list)
        throw Error("Authored selected activity required");
      list.scrollTop +=
        state.chosen.row.getBoundingClientRect().top -
        list.getBoundingClientRect().top;
    } else if (!["observe", "trim-observe"].includes(command.action)) {
      const state = labelElements();
      const entry = state.entries.find((item) => item.key === command.action);
      if (
        !state.entries.every((item) => item.valid) ||
        !entry?.row ||
        entry.row.disabled
      )
        throw Error("Authored labels unavailable");
      labelVariant = command.action;
      entry.row.click();
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    return labelsObservation(command.action);
  }
  function revealActivityLabels() {
    const state = labelElements();
    if (!state.ready || !state.entries.every((entry) => entry.valid))
      throw Error("Canonical Activity labels required");
    const viewHeading = document.querySelector(".activity-dashboard-header h1");
    if (viewHeading?.textContent !== "Activity dashboard")
      throw Error("Canonical Activity heading required");
    const leaves = [
      ...state.entries.flatMap((entry) => [entry.title, entry.small]),
      state.title,
      state.metadata,
      viewHeading,
    ];
    for (const leaf of leaves) {
      if (!leaf || leaf.children.length) throw Error("Unsafe Activity text");
      leaf.setAttribute("data-smoke-reveal", "");
      try {
        globalThis.__trainerCaptureMask.revealPath([leaf], {
          mark: (node) => node.setAttribute("data-smoke-reveal", ""),
        });
      } catch {
        throw Error("Private direct Activity ancestor refused");
      }
    }
  }
  const titleMemoryPrompt = "T0435 authored recovery week question";
  const titleMemoryGenerated = "Authored generated title";
  const memoryNoticeCopy =
    "Memory updates are paused after a provider failure.";
  function titleMemoryElements() {
    const notices = document.querySelector(".chat-header-notices");
    const bar = notices?.querySelector(":scope > .chat-title-bar");
    const notice = notices?.querySelector(":scope > .memory-paused-notice");
    const action = bar?.querySelector(".chat-title-action");
    const dots = [
      ...document.querySelectorAll(
        ".app-nav .attention-dot, .app-menu-toggle .attention-dot",
      ),
    ].filter(visible);
    return { notices, bar, notice, action, dots };
  }
  function titleMemoryObservation(action) {
    const state = titleMemoryElements();
    const retry = state.notice
      ? [...state.notice.querySelectorAll("button")].find(
          (el) => name(el) === "Retry memory updates",
        )
      : null;
    return {
      ok: true,
      action,
      trustedInput: false,
      titleAction:
        visible(state.action) &&
        !state.action.disabled &&
        name(state.action) === "Generate title",
      titleRunning:
        visible(state.action) && name(state.action) === "Generating title…",
      titleFailed: visible(state.bar?.querySelector(".chat-title-error")),
      authoredExcerpt:
        state.bar?.querySelector(".chat-title-text")?.textContent ===
        titleMemoryPrompt,
      noticeVisible:
        visible(state.notice) &&
        state.notice.querySelector(":scope > span")?.textContent ===
          memoryNoticeCopy,
      noticeRetryEnabled: visible(retry) && !retry.disabled,
      attention: state.dots.length > 0,
      contained: document.documentElement.scrollWidth <= innerWidth,
    };
  }
  async function titleMemoryAction(command) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      Object.keys(command).sort().join(",") !== "action,type" ||
      !["observe", "generate-title", "memory-retry"].includes(command.action)
    )
      throw Error("Unsupported title/memory action");
    if (observe().view !== "Trainer") throw Error("Trainer chat required");
    const before = titleMemoryObservation(command.action);
    if (command.action === "generate-title") {
      if (!before.titleAction || !before.authoredExcerpt)
        throw Error("Authored eligible title action required");
      titleMemoryElements().action.click();
    } else if (command.action === "memory-retry") {
      if (!before.noticeVisible || !before.noticeRetryEnabled)
        throw Error("Paused memory notice required");
      target("Retry memory updates").click();
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    return titleMemoryObservation(command.action);
  }
  function revealTitleMemory() {
    const state = titleMemoryElements();
    if (!state.notices) throw Error("Chat header unavailable");
    const leaves = [];
    if (state.bar) {
      const text = state.bar.querySelector(".chat-title-text");
      if (
        ![titleMemoryPrompt, titleMemoryGenerated].includes(text?.textContent)
      )
        throw Error("Noncanonical chat title refused");
      leaves.push(text, state.action);
      const error = state.bar.querySelector(".chat-title-error");
      if (error) {
        if (
          error.textContent !== "Title unavailable right now. Try again later."
        )
          throw Error("Noncanonical title error refused");
        leaves.push(error);
      }
    }
    if (state.notice) {
      const span = state.notice.querySelector(":scope > span");
      if (span?.textContent !== memoryNoticeCopy)
        throw Error("Noncanonical memory notice refused");
      leaves.push(span, ...state.notice.querySelectorAll(":scope > button"));
    }
    for (const el of document.querySelectorAll(
      ".app-nav button, .app-menu-toggle",
    ))
      if (visible(el) && ["Memory", "Menu"].includes(name(el))) leaves.push(el);
    for (const leaf of leaves) {
      if (
        !leaf ||
        [...leaf.children].some((child) => !child.matches(".attention-dot"))
      )
        throw Error("Unsafe chat header element");
      leaf.setAttribute("data-smoke-reveal", "");
      globalThis.__trainerCaptureMask.revealPath([leaf], {
        mark: (node) => node.setAttribute("data-smoke-reveal", ""),
        message: "Private chat header ancestor refused",
      });
      for (const dot of leaf.querySelectorAll(":scope > .attention-dot"))
        dot.setAttribute("data-smoke-reveal", "");
    }
  }
  let ordinaryChatCaptureStage = "admission";
  const ordinaryChatAnswer =
    "Authored weekday hike: 6543 m in 4321 s, 321 m ascent, mean HR 123. The elevation section averages 10% across 1000 m. Keep weekday climbing practice manageable; surface and technicality remain unknown.";
  function revealOrdinaryChat() {
    ordinaryChatCaptureStage = "canonical-answer";
    const matches = [
      ...document.querySelectorAll(
        ".chat-message.assistant .assistant-content",
      ),
    ].filter(
      (node) =>
        node.childElementCount === 1 &&
        node.firstElementChild.tagName === "P" &&
        node.firstElementChild.childElementCount === 0 &&
        [
          ordinaryChatAnswer,
          "Ollama authentication/permission failed. Check the selected connection in Settings. (HTTP 403 · upstream request · permission_error) No alternate model was selected. No Garmin tool was executed.",
          "Ollama authentication/permission failed. Check the selected connection in Settings. (HTTP 403 · upstream request · http_403) No alternate model was selected. No Garmin tool was executed.",
        ].includes(node.textContent),
    );
    if (matches.length !== 1)
      throw Error("Canonical authored chat answer required");
    ordinaryChatCaptureStage = "private-ancestor";
    const content = matches[0];
    const path = [content];
    globalThis.__trainerCaptureMask.revealPath([content], {
      mark: (node) => path.push(node),
      message: "Chat capture refuses private ancestor text",
    });
    ordinaryChatCaptureStage = "mask";
    for (const node of path) {
      if (["auto", "scroll"].includes(getComputedStyle(node).overflowY)) {
        maskScroll.push([node, node.scrollLeft, node.scrollTop]);
        node.scrollTop +=
          content.getBoundingClientRect().top -
          node.getBoundingClientRect().top -
          12;
      }
      node.setAttribute("data-smoke-reveal", "");
    }
    content.firstElementChild.setAttribute("data-smoke-reveal", "");
  }
  let snowVariant = null;
  let snowNavigation = false;
  const snowNames = {
    populated: "Fictional snow day",
    unknown: "Fictional snow unknown",
    unsupported: "Fictional snow unsupported",
    preserved: "Fictional snow preserved",
    unproven: "Fictional snow unproven",
  };
  const snowHeaders = [
    "Run",
    "Timer duration",
    "Distance",
    "Descent",
    "Avg speed",
    "Max speed",
    "Avg HR (bpm)",
    "HR zones",
  ];
  const snowAbsent = ["unknown", "unsupported"];
  const snowMessages = {
    preserved:
      "The latest individual-run read failed. Showing preserved runs; a complete fresh set is not confirmed.",
  };
  const snowNote =
    "Avg HR and HR zones use supported HR time during each run, not missing time. These derived values are separate from Garmin lap and session totals.";
  const snowSummary =
    "Garmin totalsRuns 12 · 1h 0m · 31 km|Lifts 11 · 50m · 8.4 km";
  const zoneProvenance =
    "Derived from HR samples in this run · supported HR time only, not the full run · zone limits from this activity file";
  const zoneParts = (seconds) =>
    [
      ["Below zone 1 (…–99 bpm)", seconds[0]],
      ["Zone 1 (100–119 bpm)", seconds[1]],
      ["Zone 2 (120–139 bpm)", seconds[2]],
      ["Zone 3 (140–159 bpm)", seconds[3]],
      ["Zone 4 (160–179 bpm)", seconds[4]],
      ["Zone 5 (180–max bpm)", seconds[5]],
    ].map(([name, time]) => `${name}: ${time}`);
  const snowRunRows = () =>
    snowVariant === "populated"
      ? [
          {
            cells: [
              "1",
              "3m 10.4s",
              "2.6 km",
              "340 m",
              "36 km/h",
              "64.1 km/h",
              "154",
            ],
            coverage:
              "HR measured 2m 40s of 3m 20s · partialHR gaps; supported time only",
            zones: zoneParts(["0s", "0s", "40s", "50s", "1m 10s", "0s"]),
          },
          {
            cells: ["2", "—", "—", "0 m", "—", "—", "—"],
            reason: "No measured run window",
          },
          {
            cells: [
              "3",
              "3m 25s",
              "2.9 km",
              "360 m",
              "0 km/h",
              "70.2 km/h",
              "144",
            ],
            coverage: "HR measured 3m 35s of 3m 35s",
            zones: zoneParts(["0s", "0s", "1m 40s", "0s", "1m 55s", "0s"]),
          },
        ]
      : snowVariant === "preserved"
        ? [
            {
              cells: ["1", "10s", "0 km", "0 m", "—", "—", "120"],
              coverage:
                "HR measured 2m 40s of 3m 20s · partialHR gaps; supported time only",
              reason: "Activity zone limits unavailable",
            },
            {
              cells: ["2", "10s", "0 km", "0 m", "—", "—", "—"],
              reason: "No samples in run window",
            },
            {
              cells: ["3", "12.5s", "0 km", "0 m", "—", "0 km/h", "—"],
              reason: "No measured run window",
            },
          ]
        : [
            {
              cells: ["1", "10s", "0 km", "0 m", "—", "—", "—"],
              reason: "HR sample time zone unproven",
            },
          ];
  const zoneCellText = (row) =>
    (row.coverage ?? "") +
    (row.zones ? `Times${row.zones.join("")}${zoneProvenance}` : row.reason);
  const snowExpectedText = () =>
    [
      snowVariant === "populated" ? snowSummary : "",
      snowMessages[snowVariant] ?? "",
      snowNote,
      "Snow runs",
      ...snowHeaders,
      ...snowRunRows().flatMap((row) => [...row.cells, zoneCellText(row)]),
    ].join("");
  function snowLapTables() {
    return [...document.querySelectorAll("table")].filter(
      (table) => table.caption?.textContent.trim() === "Lap details",
    );
  }
  function snowLapsOk() {
    const tables = snowLapTables();
    return snowAbsent.includes(snowVariant)
      ? tables.length === 1 &&
          tables[0].querySelectorAll("tbody tr").length === 3
      : tables.length === 0;
  }
  function snowChoices() {
    return Object.entries(snowNames).map(([variant, name]) => ({
      variant,
      rows: [...document.querySelectorAll(".activity-list-item")].filter(
        (row) => row.querySelector("strong")?.textContent === name,
      ),
    }));
  }
  function snowSelected() {
    const chosen = snowChoices().find(
      (choice) => choice.variant === snowVariant,
    );
    return (
      !!chosen &&
      chosen.rows.length === 1 &&
      chosen.rows[0].classList.contains("selected") &&
      document.querySelector(".selected-activity-heading h2")?.textContent ===
        snowNames[snowVariant]
    );
  }
  function snowAbsentAnchor() {
    return snowAbsent.includes(snowVariant) &&
      snowSelected() &&
      !document.querySelector(".snow-section, .snow-run-display, .snow-runs") &&
      snowLapsOk()
      ? document.querySelector(".selected-activity-heading")
      : null;
  }
  function snowRegion() {
    if (snowAbsent.includes(snowVariant)) return null;
    const choices = snowChoices();
    const chosen = choices.find((choice) => choice.variant === snowVariant);
    if (
      !chosen ||
      chosen.rows.length !== 1 ||
      !chosen.rows[0].classList.contains("selected") ||
      document.querySelector(".selected-activity-heading h2")?.textContent !==
        snowNames[snowVariant]
    )
      return null;
    const region = document.querySelector(".snow-section");
    if (!region || !visible(region) || !snowLapsOk()) return null;
    const display = region.querySelector(".snow-run-display");
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const table = display?.querySelector("table");
    if (
      !display ||
      !same(
        [...region.children].map((node) => node.className),
        snowVariant === "populated"
          ? ["snow-summary-line", "snow-run-display"]
          : ["snow-run-display"],
      ) ||
      display.querySelectorAll("table").length !== 1 ||
      table.caption?.textContent.trim() !== "Snow runs" ||
      !same(
        [...table.querySelectorAll("thead th")].map((cell) => cell.textContent),
        snowHeaders,
      )
    )
      return null;
    const expected = snowRunRows();
    const rows = [...table.querySelectorAll("tbody tr")];
    if (rows.length !== expected.length) return null;
    for (const [index, row] of rows.entries()) {
      const want = expected[index];
      const cells = [...row.children];
      const zone = cells[7];
      const group = zone?.querySelector(".lap-zone-cell[role=group]");
      if (
        cells.length !== 8 ||
        !same(
          cells.slice(0, 7).map((cell) => cell.textContent),
          want.cells,
        ) ||
        zone.textContent !== zoneCellText(want) ||
        (want.zones
          ? group?.getAttribute("aria-label") !==
              `Run HR zones · supported HR time only: ${want.zones.join(" · ")}` ||
            zone.querySelector("summary")?.textContent !== "Times"
          : !!group)
      )
        return null;
    }
    const tags = new Set([
      "DIV",
      "TABLE",
      "CAPTION",
      "THEAD",
      "TBODY",
      "TR",
      "TH",
      "TD",
      "P",
      "STRONG",
      "SPAN",
      "DETAILS",
      "SUMMARY",
      "UL",
      "LI",
      "I",
    ]);
    if (
      region.textContent !== snowExpectedText() ||
      [...region.querySelectorAll("*")].some((node) => !tags.has(node.tagName))
    )
      return null;
    return region;
  }
  function snowObservation(action) {
    const region = snowRegion();
    const anchor = region ?? snowAbsentAnchor();
    const wrap = region?.querySelector(".snow-runs-wrap");
    const rect = anchor?.getBoundingClientRect();
    return {
      ok: true,
      action,
      trustedInput: false,
      choicesReady: snowChoices().every((choice) => choice.rows.length === 1),
      ready: !!anchor,
      contained: document.documentElement.scrollWidth <= innerWidth,
      scrollable: !!wrap && wrap.scrollWidth > wrap.clientWidth,
      edgeReached:
        !wrap ||
        Math.abs(
          wrap.scrollLeft - (snowEnd ? wrap.scrollWidth - wrap.clientWidth : 0),
        ) <= 1,
      headerVisible: !!rect && rect.top >= 0 && rect.top < innerHeight - 40,
    };
  }
  function snowNavigationLeaves() {
    const expected = [
      ["Fictional lap run", "running", "6.40 km · 40m"],
      ["Fictional snow day", "resort snowboarding", "31.00 km · 4h 00m"],
      ["Fictional snow unknown", "resort skiing", "— · 1h 00m"],
    ];
    const leaves = [];
    for (const [name, sport, metric] of expected) {
      const rows = [...document.querySelectorAll(".activity-list-item")].filter(
        (row) => row.querySelector("strong")?.textContent === name,
      );
      if (rows.length !== 1 || !visible(rows[0])) return null;
      const row = rows[0];
      const title = row.querySelector("strong");
      const small = row.querySelector("small");
      const spans = [...row.children];
      const value = spans[1];
      if (
        spans.length !== 2 ||
        !title ||
        title.children.length ||
        !small ||
        small.children.length ||
        !new RegExp(`^\\d{4}-\\d{2}-\\d{2} · ${sport}$`).test(
          small.textContent,
        ) ||
        !value ||
        value.children.length ||
        value.textContent !== metric
      )
        return null;
      leaves.push(title, small, value);
    }
    return leaves;
  }
  function revealSnowNavigation() {
    const leaves = snowNavigationLeaves();
    if (!leaves || !snowSelected())
      throw Error("Canonical snow navigation required");
    for (const leaf of leaves) {
      leaf.setAttribute("data-smoke-reveal", "");
      try {
        globalThis.__trainerCaptureMask.revealPath([leaf], {
          mark: (node) => node.setAttribute("data-smoke-reveal", ""),
        });
      } catch {
        throw Error("Private direct navigation ancestor refused");
      }
    }
  }
  let snowEnd = false;
  async function snowAction(command) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      Object.keys(command).sort().join(",") !== "action,type" ||
      ![
        "observe",
        "navigation",
        "search",
        "clearSearch",
        "page",
        "start",
        "end",
        "collapse",
        "expand",
        "laps",
        "times",
        ...Object.keys(snowNames),
      ].includes(command.action)
    )
      throw Error("Unsupported Snow runs action");
    restore();
    if (command.action === "page") {
      const list = document.querySelector(
        '.activity-list[aria-label="Synced activities"]',
      );
      const input = document.querySelector(
        '.activity-search-field input[type="search"]',
      );
      if (
        !visible(list) ||
        !input ||
        input.value ||
        !snowSelected() ||
        document.querySelectorAll(".activity-list-item").length !== 100
      )
        throw Error("Canonical first activity page required");
      list.scrollTop = list.scrollHeight;
      list.dispatchEvent(new Event("scroll", { bubbles: true }));
      await waitFor(() => {
        const rows = [...list.querySelectorAll(".activity-list-item")].filter(
          (row) =>
            row.querySelector("strong")?.textContent ===
            "Fictional paged resort",
        );
        return (
          rows.length === 1 &&
          rows[0].lastElementChild?.textContent === "1.23 km · 1h 00m" &&
          !rows[0].classList.contains("selected")
        );
      }, "Authored appended resort page");
      list.scrollTop = 0;
      snowNavigation = false;
      return snowObservation(command.action);
    }
    if (["search", "clearSearch"].includes(command.action)) {
      const input = document.querySelector(
        '.activity-search-field input[type="search"]',
      );
      const searching = command.action === "search";
      if (
        !visible(input) ||
        input.disabled ||
        input.value !== (searching ? "" : "Fictional snow") ||
        !snowSelected()
      )
        throw Error("Canonical snow search required");
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set.call(input, searching ? "Fictional snow" : "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(() => {
        const names = [
          ...document.querySelectorAll(".activity-list-item strong"),
        ].map((node) => node.textContent);
        return (
          snowChoices().every((choice) => choice.rows.length === 1) &&
          (searching
            ? names.length === 5 && !names.includes("Fictional lap run")
            : names.includes("Fictional lap run"))
        );
      }, "Authored search results");
      snowNavigation = false;
      return snowObservation(command.action);
    }
    if (command.action === "navigation") {
      if (!snowSelected() || !snowNavigationLeaves())
        throw Error("Canonical snow navigation required");
      const leaves = snowNavigationLeaves();
      const target = leaves[snowVariant === "unknown" ? 6 : 3].closest(
        ".activity-list-item",
      );
      const list = target.closest(".activity-list");
      if (!list) throw Error("Authored navigation list required");
      list.scrollTop +=
        target.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const rect = target.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom)
        throw Error("Selected authored navigation card is clipped");
      snowNavigation = true;
      return snowObservation(command.action);
    }
    snowNavigation = false;
    if (command.action === "laps") {
      const choices = [
        ...document.querySelectorAll(".activity-list-item"),
      ].filter(
        (node) =>
          visible(node) &&
          node.querySelector("strong")?.textContent === "Fictional lap run",
      );
      if (choices.length !== 1 || choices[0].disabled)
        throw Error("Authored lap choice required");
      choices[0].click();
      await waitFor(
        () =>
          document.querySelector(".selected-activity-heading h2")
            ?.textContent === "Fictional lap run",
        "Authored lap selection",
      );
      const table = document.querySelector(
        ".lap-table-wrap:not(.terrain-table-wrap) table",
      );
      const rows = [...(table?.querySelectorAll("tbody tr") ?? [])];
      const ready =
        !document.querySelector(".snow-section") &&
        rows.length === 4 &&
        [...table.querySelectorAll("thead th")].at(-1)?.textContent ===
          "HR zones" &&
        rows[0]
          .querySelector(".lap-zone-column [role=group]")
          ?.getAttribute("aria-label")
          .includes("Zone 3 (141–160 bpm): 3m 40s") &&
        rows[2].querySelector(".lap-zone-column")?.textContent === "" &&
        rows[3]
          .querySelector(".lap-zone-column")
          ?.textContent.includes("All zero");
      if (!ready) throw Error("Authored lap evidence changed");
      return {
        ok: true,
        action: command.action,
        trustedInput: false,
        choicesReady: true,
        ready: true,
        contained: document.documentElement.scrollWidth <= innerWidth,
        scrollable: false,
        edgeReached: true,
        headerVisible: false,
      };
    }
    if (Object.hasOwn(snowNames, command.action)) {
      const choices = snowChoices();
      const chosen = choices.find(
        (choice) => choice.variant === command.action,
      );
      if (
        !choices.every((choice) => choice.rows.length === 1) ||
        !visible(chosen.rows[0]) ||
        chosen.rows[0].disabled
      )
        throw Error("Authored snow choices required");
      snowVariant = command.action;
      chosen.rows[0].click();
    } else if (command.action !== "observe") {
      const region = snowRegion() ?? snowAbsentAnchor();
      if (!region) throw Error("Canonical Snow runs required");
      if (command.action === "times") {
        const summaries = [
          ...region.querySelectorAll(".snow-runs details > summary"),
        ].filter(visible);
        if (!summaries.length)
          throw Error("Authored Times disclosure required");
        for (const summary of summaries) summary.click();
        await new Promise((resolve) => setTimeout(resolve, 120));
        if (!snowRegion()) throw Error("Canonical Snow runs required");
        return snowObservation(command.action);
      }
      if (["collapse", "expand"].includes(command.action)) {
        const label =
          command.action === "collapse"
            ? "Collapse activity selector"
            : "Expand activity selector";
        const buttons = [...document.querySelectorAll("button")].filter(
          (node) => node.getAttribute("aria-label") === label && visible(node),
        );
        if (buttons.length !== 1 || buttons[0].disabled)
          throw Error("Authored selector control required");
        buttons[0].click();
        await new Promise((resolve) => setTimeout(resolve, 120));
        return snowObservation(command.action);
      }
      snowEnd = command.action === "end";
      for (
        let node = region.parentElement;
        node && node !== document.body;
        node = node.parentElement
      ) {
        if (["auto", "scroll"].includes(getComputedStyle(node).overflowY))
          node.scrollTop +=
            region.getBoundingClientRect().top -
            node.getBoundingClientRect().top -
            12;
      }
      const wrap = region.querySelector(".snow-runs-wrap");
      if (wrap) wrap.scrollLeft = snowEnd ? wrap.scrollWidth : 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    return snowObservation(command.action);
  }
  function revealSnowRuns() {
    const region = snowRegion() ?? snowAbsentAnchor();
    if (!region || !snowObservation("observe").headerVisible)
      throw Error("Visible canonical Snow runs required");
    for (const node of [region, ...region.querySelectorAll("*")])
      node.setAttribute("data-smoke-reveal", "");
    try {
      globalThis.__trainerCaptureMask.revealPath([region], {
        mark: (node) => node.setAttribute("data-smoke-reveal", ""),
      });
    } catch {
      throw Error("Private direct snow ancestor refused");
    }
  }
  let terrainVariant = null;
  const terrainCopy =
    "Approximate elevation, not surface or technical difficulty: smoothing hides short features and gaps are excluded. Movement times are estimates; pace uses elapsed time and HR is averaged per section. Missing data isn’t zero. Select a section to mark it on the line charts and route map where data allows. Adjust the sliders to change where sections begin and end.";
  const terrainEmptyCopy =
    " Analysis unavailable. There is not enough continuous elevation and distance support for sections.";
  const terrainSuffix = {
    supported: "",
    partial: " Partial coverage.",
    capped:
      " Partial coverage. Showing 100 of 105 sections; not all sections are shown.",
  };
  function terrainControls(region, tuned) {
    const group = region?.querySelector('[aria-label="Terrain tuning"]');
    if (!group || group.childElementCount !== 3 || !visible(group)) return null;
    const [length, grade, reset] = group.children;
    const sliders = [length, grade].map((label) =>
      label.querySelector('input[type="range"]'),
    );
    const expected = tuned
      ? [
          ["650", "650 meters"],
          ["2.5", "At least 2.5 grade percentage points"],
        ]
      : [
          ["300", "300 meters"],
          ["5", "At least 5.0 grade percentage points"],
        ];
    if (
      length.tagName !== "LABEL" ||
      grade.tagName !== "LABEL" ||
      length.textContent !==
        `Minimum section length ${tuned ? "650" : "300"} m` ||
      grade.textContent !==
        `New section at grade change ≥ ${tuned ? "2.5" : "5.0"} points` ||
      !sliders.every(
        (slider, i) =>
          slider &&
          visible(slider) &&
          !slider.disabled &&
          slider.value === expected[i][0] &&
          slider.getAttribute("aria-valuetext") === expected[i][1],
      ) ||
      reset.tagName !== "BUTTON" ||
      reset.textContent !== "Reset to defaults" ||
      !visible(reset) ||
      reset.disabled
    )
      return null;
    return { group, sliders, reset };
  }
  function terrainRegion() {
    const heading = document.querySelector(".selected-activity-heading h2");
    const region = document.querySelector('[aria-label="Terrain sections"]');
    if (
      !terrainVariant ||
      heading?.textContent !== `T0293 synthetic ${terrainVariant}` ||
      !region ||
      !visible(region)
    )
      return null;
    if (
      region.querySelector('p[role="status"]')?.textContent ===
      "Updating terrain sections…"
    )
      return null;
    const text = region.querySelector("p")?.textContent;
    const suffix =
      terrainVariant === "partial" && !region.querySelector("table")
        ? terrainEmptyCopy
        : terrainSuffix[terrainVariant];
    if (
      text !== terrainCopy + suffix ||
      region.querySelector("details, ul") ||
      region.querySelectorAll("p").length !== 1
    )
      throw Error("Noncanonical Terrain copy refused");
    return region;
  }
  function terrainGridRows() {
    if (terrainVariant === "supported")
      return [
        [
          "1",
          "climb",
          "0–2 km",
          "2 km",
          "198.8 m",
          "0 m",
          "9.9%",
          "1h 6m 40s",
          "33m 20s/km",
          "125 bpm",
        ],
        [
          "2",
          "descent",
          "2–4.025 km",
          "2.025 km",
          "0 m",
          "198.8 m",
          "-9.8%",
          "1h 7m 30s",
          "33m 20s/km",
          "125 bpm",
        ],
        [
          "3",
          "flat",
          "4.025–6 km",
          "1.975 km",
          "0 m",
          "0 m",
          "0%",
          "1h 5m 50s",
          "33m 20s/km",
          "125 bpm",
        ],
      ];
    if (terrainVariant === "partial")
      return [
        [
          "1",
          "climb",
          "0–490 m",
          "490 m",
          "49 m",
          "0 m",
          "10%",
          "8m 10s",
          "16m 40s/km",
          "Unavailable",
          "Avg HR unavailable",
        ],
        [
          "2",
          "climb",
          "0.5–1 km",
          "500 m",
          "50 m",
          "0 m",
          "10%",
          "8m 20s",
          "16m 40s/km",
          "Unavailable",
          "Avg HR unavailable",
        ],
      ];
    const km = (value) =>
      value.toLocaleString(undefined, { maximumFractionDigits: 3 });
    return Array.from({ length: 100 }, (_, i) => [
      String(i + 1),
      "climb",
      i === 0 ? "0–400 m" : `${km(i * 0.6)}–${km(i * 0.6 + 0.4)} km`,
      "400 m",
      "40 m",
      "0 m",
      "10%",
      "40s",
      "1m 40s/km",
      "125 bpm",
    ]);
  }
  function terrainGridMatches(region) {
    const table = region?.querySelector("table");
    if (!table || table.caption?.textContent !== "Section details")
      return false;
    const headers = [
      "Section",
      "Type",
      "Range",
      "Distance",
      "Ascent",
      "Descent",
      "Grade",
      "Duration",
      "Pace",
      "Avg HR",
      ...(terrainVariant === "partial" ? ["Data notes"] : []),
    ];
    if (
      JSON.stringify(
        [...table.querySelectorAll("th")].map((el) => el.textContent),
      ) !== JSON.stringify(headers)
    )
      return false;
    const rows = [...table.tBodies[0].rows];
    return (
      JSON.stringify(
        rows.map((row) => [...row.cells].map((el) => el.textContent)),
      ) === JSON.stringify(terrainGridRows()) &&
      rows.every(
        (row, i) =>
          row.cells[0].querySelector("button")?.getAttribute("aria-label") ===
          `Select section ${i + 1}`,
      )
    );
  }
  function terrainObservation(action) {
    const region = terrainRegion();
    const paragraph = region?.querySelector("p");
    const rect = paragraph?.getBoundingClientRect();
    const wrapper = region?.querySelector(".lap-table-wrap");
    const bounds = wrapper?.getBoundingClientRect();
    const table = region?.querySelector("table");
    const gap = rect && bounds ? bounds.top - rect.bottom : 0;
    const tuningDefault = terrainControls(region, false);
    const tuned =
      terrainVariant === "partial" && !table && terrainControls(region, true);
    const controlsBounds = (
      tuned || tuningDefault
    )?.group.getBoundingClientRect();
    return {
      ok: true,
      action,
      trustedInput: false,
      gridValues: terrainGridMatches(region),
      tuningDefault: !!tuningDefault,
      tuned: !!tuned,
      tuningVisible:
        !!controlsBounds &&
        controlsBounds.top >= 0 &&
        controlsBounds.bottom <= innerHeight &&
        controlsBounds.left >= 0 &&
        controlsBounds.right <= innerWidth,
      singleLine:
        !!table &&
        [...table.querySelectorAll("th, td:not(.terrain-data-notes)")].every(
          (el) => lineCount(el) === 1,
        ),
      gapVisible: gap >= 8,
      edgeReached:
        !!wrapper &&
        (action !== "end" ||
          Math.abs(
            wrapper.scrollWidth - wrapper.clientWidth - wrapper.scrollLeft,
          ) <= 1) &&
        (action !== "start" || wrapper.scrollLeft === 0),
      viewportWidth: innerWidth,
      contentWidth: wrapper?.clientWidth ?? 0,
      tableWidth: Math.ceil(table?.getBoundingClientRect().width ?? 0),
      gapPixels: Math.max(0, Math.round(gap)),
      choicesReady: ["supported", "partial", "capped"].every((variant) =>
        [...document.querySelectorAll(".activity-list-item strong")].some(
          (el) =>
            visible(el) && el.textContent === `T0293 synthetic ${variant}`,
        ),
      ),
      ready: !!region,
      selected:
        region?.querySelector('button[aria-pressed="true"]') !== null &&
        !!region,
      highlighted: !!document.querySelector(
        'svg[aria-label="Elevation profile over elapsed time; selected terrain section highlighted"] .terrain-selection',
      ),
      compact:
        !!region &&
        region.querySelectorAll("p").length === 1 &&
        !region.querySelector("details, ul"),
      partial: !!paragraph?.textContent.includes("Partial coverage."),
      capped: !!paragraph?.textContent.includes("Showing 100 of 105 sections"),
      contained:
        !!bounds &&
        bounds.left >= 0 &&
        bounds.right <= innerWidth &&
        document.documentElement.scrollWidth <= innerWidth,
      paragraphVisible: !!rect && rect.top >= 0 && rect.bottom <= innerHeight,
      headerVisible: !!table && tableHeaderVisible(table),
    };
  }
  async function terrainAction(command) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      Object.keys(command).sort().join(",") !== "action,type" ||
      ![
        "observe",
        "supported",
        "partial",
        "capped",
        "toggle",
        "start",
        "end",
        "collapse",
        "expand",
        "tune",
        "reset",
      ].includes(command.action)
    )
      throw Error("Unsupported Terrain action/mode");
    restore();
    if (["supported", "partial", "capped"].includes(command.action)) {
      const choices = [
        ...document.querySelectorAll(".activity-list-item"),
      ].filter(
        (el) =>
          visible(el) &&
          el.querySelector("strong")?.textContent ===
            `T0293 synthetic ${command.action}`,
      );
      if (choices.length !== 1 || choices[0].disabled)
        throw Error("Authored activity unavailable");
      terrainVariant = command.action;
      choices[0].click();
    } else if (command.action !== "observe") {
      const region = terrainRegion();
      if (!region) throw Error("Authored Terrain required");
      if (["collapse", "expand"].includes(command.action)) {
        const name =
          command.action === "collapse"
            ? "Collapse activity selector"
            : "Expand activity selector";
        const button = document.querySelector(`button[aria-label="${name}"]`);
        if (!visible(button) || button.disabled)
          throw Error("Authored selector control unavailable");
        button.click();
      } else if (command.action === "toggle") {
        const button = region.querySelector(".terrain-section-select");
        if (!visible(button) || button.disabled)
          throw Error("Terrain selection unavailable");
        button.click();
      } else if (["tune", "reset"].includes(command.action)) {
        const reset = command.action === "reset";
        const controls = terrainControls(region, reset);
        if (
          terrainVariant !== "partial" ||
          !controls ||
          !!region.querySelector("table") === reset ||
          (!reset && !terrainGridMatches(region))
        )
          throw Error("Authored partial Terrain tuning state required");
        if (reset) controls.reset.click();
        else {
          demoInput(controls.sliders[0], HTMLInputElement.prototype, "650");
          await new Promise((resolve) => setTimeout(resolve, 0));
          demoInput(controls.sliders[1], HTMLInputElement.prototype, "2.5");
        }
      } else {
        for (let node = region.parentElement; node; node = node.parentElement) {
          if (
            ["auto", "scroll"].includes(getComputedStyle(node).overflowY) &&
            node.scrollHeight > node.clientHeight
          )
            node.scrollTop +=
              region.getBoundingClientRect().top -
              node.getBoundingClientRect().top -
              8;
        }
        const wrapper = region.querySelector(".lap-table-wrap");
        if (wrapper)
          wrapper.scrollLeft =
            command.action === "end" ? wrapper.scrollWidth : 0;
        else if (command.action === "end")
          throw Error("Terrain grid required for horizontal scroll");
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    return terrainObservation(command.action);
  }
  function revealTerrain() {
    const region = terrainRegion();
    const observation = terrainObservation("observe");
    if (
      !region ||
      !observation.paragraphVisible ||
      !observation.tuningVisible ||
      (!observation.tuned &&
        (!observation.tuningDefault ||
          !observation.headerVisible ||
          !observation.gridValues))
    )
      throw Error("Visible canonical Terrain state required");
    const safe = new Set([
      "Terrain sections",
      terrainCopy +
        (observation.tuned ? terrainEmptyCopy : terrainSuffix[terrainVariant]),
      "Minimum section length",
      "New section at grade change",
      "Reset to defaults",
      observation.tuned ? "650 m" : "300 m",
      observation.tuned ? "≥ 2.5 points" : "≥ 5.0 points",
      "Section details",
      "Section",
      "Type",
      "Range",
      "Distance",
      "Ascent",
      "Descent",
      "Grade",
      "Duration",
      "Pace",
      "Avg HR",
      ...terrainGridRows().flat(),
      "Data notes",
      "climb",
      "descent",
      "flat",
      "rolling",
      "Avg HR unavailable",
      "Timing incomplete",
      "Timing unavailable",
      "HR coverage incomplete",
      "Unavailable",
      "—",
    ]);
    for (const el of [region, ...region.querySelectorAll("*")]) {
      if (
        ![...el.childNodes].some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
        ) ||
        (!el.children.length && safe.has(el.textContent))
      )
        el.setAttribute("data-smoke-reveal", "");
    }
    try {
      globalThis.__trainerCaptureMask.revealPath([region], {
        mark: (node) => node.setAttribute("data-smoke-reveal", ""),
      });
    } catch {
      throw Error("Private direct Terrain ancestor refused");
    }
  }
  const authoredPresentationRows = [
    [
      "Weekly ascent credit",
      [
        "1 m climbed = 1 credit; 1 km recorded snowboard descent = 150 credits.",
      ],
    ],
    [
      "Ascent on longest outing",
      [
        "The same credit rule, on the longest outing only.",
        "600-credit threshold on the longest outing only.",
      ],
    ],
    [
      "Weekly distance credit",
      ["Blended distance for the week."],
      "Monitoring",
    ],
  ];
  function authoredPresentationLabels() {
    return authoredPresentationRows.map(([name, copies, suffix = ""]) => [
      name + suffix,
      ...copies.map((copy) => name + copy + suffix),
    ]);
  }
  function authoredPresentationGrid(labels) {
    const expected = [
      ...authoredPresentationLabels(),
      ["Z1+Z2Monitoring"],
      ["Real ascentMonitoring"],
    ];
    return (
      labels.length === expected.length &&
      expected.every((names, index) =>
        names.includes(labels[index].textContent),
      )
    );
  }
  function weeklyKpiRegion() {
    const region = document.querySelector(".weekly-kpis, .weekly-kpi-progress");
    if (!globalThis.__trainerOrdinaryIsolated || !region || !visible(region))
      return null;
    const labels = [...region.querySelectorAll("tbody th[scope='row']")];
    const progress = region.classList.contains("weekly-kpi-progress");
    const required = [
      "T0319 authored sessions · sessions",
      "T0319 authored sessions · minutes",
    ];
    const allowed = [
      ...required,
      "Authored additional work",
      "T0321 authored context · loadMonitoring",
      "T0321 authored context · recoveryMonitoring",
      "T0418 authored outing",
      "T0418 authored unmeasured",
      "T0321 authored context · load",
      "Authored sleep days",
    ];
    if (
      !progress &&
      !authoredPresentationGrid(labels) &&
      (required.some(
        (label) => labels.filter((el) => el.textContent === label).length !== 1,
      ) ||
        labels.some((el) => !allowed.includes(el.textContent)) ||
        [...region.querySelectorAll("tbody td, tbody td > div")].some((el) =>
          ["Yes", "No"].includes(el.textContent.trim()),
        ))
    )
      return null;
    if (progress && !region.textContent.includes("T0319 authored sessions"))
      return null;
    return region;
  }
  function weeklyPeriodSelect(region) {
    const selects = [...region.querySelectorAll("select")].filter(
      (element) => !element.closest(".weekly-comparison"),
    );
    const select = selects[0];
    const expected = [
      ["1m", "Last 1 month"],
      ["2m", "Last 2 months"],
      ["3m", "Last 3 months"],
      ["6m", "Last 6 months"],
      ["12m", "Last 12 months"],
    ];
    return selects.length === 1 &&
      select.closest("label")?.childNodes[0]?.textContent.trim() === "Period" &&
      JSON.stringify(
        [...select.options].map((option) => [option.value, option.textContent]),
      ) === JSON.stringify(expected) &&
      ["1m", "2m", "3m", "6m", "12m"].includes(select.value)
      ? select
      : null;
  }
  function weeklyStorageErrorAlert() {
    const alert = document.querySelector('.weekly-plan-panel [role="alert"]');
    const message = alert?.querySelector(":scope > p");
    return message &&
      !message.children.length &&
      message.textContent ===
        "Read weekly document: Saved weekly document is not valid JSON. (weekly_stored_json_invalid)"
      ? message
      : null;
  }
  function weeklyKpiObservation(action) {
    const region = weeklyKpiRegion();
    const text = region?.textContent ?? "";
    const progress = !!region?.classList.contains("weekly-kpi-progress");
    const panel = region?.closest(".weekly-plan-panel");
    const pane = panel?.querySelector(".training-plan-content");
    const charts = [...(region?.querySelectorAll(".weekly-chart-block") ?? [])];
    const notes = [
      ...(pane?.querySelectorAll("details.training-plan-report") ?? []),
    ];
    const history =
      panel?.querySelector('.weekly-tabs [aria-pressed="true"]')
        ?.textContent === "History";
    const last = charts.at(-1)?.getBoundingClientRect();
    const bounds = pane?.getBoundingClientRect();
    const period =
      region && progress ? weeklyPeriodSelect(region)?.value : null;
    const months = { "1m": 1, "2m": 2, "3m": 3, "6m": 6, "12m": 12 }[period];
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const civil = (date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    const from = new Date(
      monday.getFullYear(),
      monday.getMonth() - (months ?? 0),
      1,
    );
    const lastDay = new Date(
      from.getFullYear(),
      from.getMonth() + 1,
      0,
    ).getDate();
    from.setDate(Math.min(monday.getDate(), lastDay));
    from.setDate(from.getDate() - ((from.getDay() + 6) % 7));
    const weekCount =
      (Date.UTC(monday.getFullYear(), monday.getMonth(), monday.getDate()) -
        Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
        (7 * 86400000) +
      1;
    const rangeCorrect =
      !!months &&
      [5, 7].includes(charts.length) &&
      charts.every((chart) => {
        const values = [...chart.querySelectorAll("ul.visually-hidden > li")];
        return (
          values.length === weekCount &&
          values[0].textContent.startsWith(civil(from) + ":") &&
          values.at(-1).textContent.startsWith(civil(monday) + ":")
        );
      });
    const weekAt = (offset) => {
      const date = new Date(monday);
      date.setDate(date.getDate() - offset * 7);
      return date;
    };
    const earlier = weekAt(3);
    const achievement = charts.find(
      (chart) =>
        chart.querySelector("figcaption")?.textContent ===
        "Weekly goal achievement (%)",
    );
    const rows = [
      ...(achievement?.querySelectorAll("ul.visually-hidden > li") ?? []),
    ];
    const achievementIncludes = (offset, score) =>
      rows.some(
        (row) =>
          row.textContent.startsWith(`${civil(weekAt(offset))}:`) &&
          row.textContent.includes(score),
      );
    const legend = region?.querySelector(".weekly-comparison-legend");
    const comparisonVisible = !!legend && visible(legend);
    const comparisonDetails = region?.querySelector(
      ".weekly-comparison-details[open]",
    );
    const continuity =
      progress &&
      charts.some(
        (chart) =>
          chart.querySelector("figcaption")?.textContent ===
            "T0319 authored sessions · sessions" &&
          [...chart.querySelectorAll("ul.visually-hidden > li")].some((item) =>
            item.textContent.startsWith(
              `${civil(earlier)}: target ≥ 3 sessions; actual 1 sessions;`,
            ),
          ),
      );
    return {
      ok: true,
      action,
      trustedInput: false,
      ready: !!region,
      storageErrorVisible: !!weeklyStorageErrorAlert(),
      progress,
      rangeCorrect,
      continuity,
      comparisonVisible,
      comparisonOriginal:
        achievementIncludes(1, "0 / 100 points, 0%") &&
        achievementIncludes(3, "37.5 / 100 points, 37.5%"),
      comparisonExpected:
        comparisonVisible &&
        [...legend.children].map((item) => item.textContent).join("|") ===
          "Saved score|Today’s plan (comparison)" &&
        achievementIncludes(1, "30 / 100 points · 30% · Partial") &&
        achievementIncludes(
          2,
          "Not assessed; Today’s plan (comparison): 15 / 100 points · 15% · Partial",
        ) &&
        achievementIncludes(4, "0 / 100 points · 0% · Partial") &&
        achievementIncludes(5, "— / 100 points · Unknown") &&
        !!achievement.querySelector(
          '.recharts-line-curve[stroke-dasharray="5 4"]',
        ),
      comparisonDetails:
        !!comparisonDetails &&
        comparisonDetails.textContent.includes("Needs review") &&
        comparisonDetails.textContent.includes(
          "Insufficient recorded evidence",
        ),
      aboveHundred: text.includes("112.5") || text.includes("140.63%"),
      unknown: text.includes("Unknown"),
      gaps: text.includes("Gaps are not zero") && text.includes("Not assessed"),
      contained:
        !!region &&
        document.documentElement.scrollWidth <= innerWidth &&
        document.documentElement.scrollHeight <= innerHeight &&
        (document.scrollingElement?.scrollTop ?? 0) === 0 &&
        region.getBoundingClientRect().right <= innerWidth &&
        (!bounds ||
          (bounds.bottom <= innerHeight && bounds.bottom >= innerHeight - 20)),
      allCharts:
        progress &&
        [5, 7].includes(charts.length) &&
        charts
          .map((chart) => chart.querySelector("figcaption")?.textContent)
          .join("|") ===
          [
            "Weekly goal achievement (%)",
            "T0319 authored sessions · sessions",
            "T0319 authored sessions · minutes",
            ...(charts.length === 7
              ? [
                  "T0418 authored outing (minutes)",
                  "T0418 authored unmeasured (minutes)",
                ]
              : []),
            "T0321 authored context · load (index)",
            "T0321 authored context · recovery (index)",
          ].join("|"),
      chartsSized:
        progress &&
        [5, 7].includes(charts.length) &&
        charts.every((chart) => {
          const svg = chart.querySelector("svg");
          const box = svg?.getBoundingClientRect();
          return (
            !!box &&
            box.width >= 200 &&
            box.height >= 200 &&
            !!svg.querySelector(".recharts-cartesian-grid")
          );
        }),
      notesCorrect:
        !progress &&
        notes.length === 2 &&
        (history
          ? notes[0]
              .querySelector("summary")
              ?.textContent.startsWith("Review notes") &&
            notes.every((note) => !note.open)
          : notes[0]
              .querySelector("summary")
              ?.textContent.startsWith("Plan notes") && notes[0].open),
      bottomVisible:
        !!pane &&
        !!bounds &&
        !!last &&
        ["auto", "scroll"].includes(getComputedStyle(pane).overflowY) &&
        Math.abs(pane.scrollTop + pane.clientHeight - pane.scrollHeight) <= 2 &&
        last.bottom <= bounds.bottom &&
        last.top < bounds.bottom &&
        last.bottom > bounds.top &&
        bounds.bottom <= innerHeight,
      viewportHeight: innerHeight,
      paneHeight: pane?.clientHeight ?? 0,
      paneScrollHeight: pane?.scrollHeight ?? 0,
      paneScrollTop: pane?.scrollTop ?? 0,
      lastChartBottom: last?.bottom ?? 0,
      paneBottom: bounds?.bottom ?? 0,
    };
  }
  async function weeklyKpiAction(command) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      Object.keys(command).sort().join(",") !== "action,type" ||
      ![
        "observe",
        "current",
        "progress",
        "previous",
        "next",
        "notes",
        "middle",
        "bottom",
        "frame",
        "oneMonth",
        "threeMonths",
        "twelveMonths",
        "refresh",
        "compareOpen",
        "compareRun",
        "compareClear",
        "compareDetails",
        "compareChart",
      ].includes(command.action)
    )
      throw Error("Unsupported weekly KPI action/mode");
    restore();
    if (["current", "progress", "next"].includes(command.action)) {
      const label = {
        current: "Current week",
        progress: "Charts",
        next: "Next week",
      }[command.action];
      const buttons = [
        ...document.querySelectorAll(".weekly-plan-panel button"),
      ].filter((el) => visible(el) && name(el) === label);
      if (buttons.length !== 1 || buttons[0].disabled)
        throw Error("Weekly KPI control unavailable");
      buttons[0].click();
    } else if (command.action === "refresh") {
      const region = weeklyKpiRegion();
      const buttons = region?.classList.contains("weekly-kpi-progress")
        ? [...region.querySelectorAll("button")].filter(
            (el) =>
              visible(el) &&
              el.getAttribute("aria-label") === "Refresh this and last week" &&
              el.textContent === "Refresh",
          )
        : [];
      if (buttons.length !== 1 || buttons[0].disabled)
        throw Error("Two-week Refresh unavailable");
      buttons[0].click();
    } else if (
      ["compareOpen", "compareRun", "compareClear", "compareDetails"].includes(
        command.action,
      )
    ) {
      const region = weeklyKpiRegion();
      const comparison = region?.querySelector(
        command.action === "compareDetails"
          ? ".weekly-comparison-details"
          : ".weekly-comparison",
      );
      const label = {
        compareOpen: "Compare using today’s rules",
        compareRun: "Run comparison",
        compareClear: "Clear",
        compareDetails: "Comparison week details",
      }[command.action];
      const controls = [
        ...(comparison?.querySelectorAll("button,summary") ?? []),
      ].filter((control) => visible(control) && control.textContent === label);
      if (
        controls.length !== 1 ||
        controls[0].disabled ||
        controls[0].getAttribute("aria-expanded") === "true" ||
        controls[0].parentElement.open === true
      )
        throw Error("Authored comparison control unavailable");
      if (
        command.action === "compareRun" &&
        weeklyPeriodSelect(region)?.value !== "2m"
      )
        throw Error("Authored two-month comparison required");
      controls[0].click();
    } else if (
      ["oneMonth", "threeMonths", "twelveMonths"].includes(command.action)
    ) {
      const region = weeklyKpiRegion();
      const select = region && weeklyPeriodSelect(region);
      if (!select) throw Error("Canonical Progress period required");
      select.value = { oneMonth: "1m", threeMonths: "3m", twelveMonths: "12m" }[
        command.action
      ];
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (
      ["frame", "notes", "middle", "bottom", "compareChart"].includes(
        command.action,
      )
    ) {
      const root = weeklyKpiRegion();
      const pane = root
        ?.closest(".weekly-plan-panel")
        ?.querySelector(".training-plan-content");
      if (
        !root ||
        !pane ||
        !["auto", "scroll"].includes(getComputedStyle(pane).overflowY)
      )
        throw Error("User-scrollable weekly pane required");
      if (command.action === "bottom") {
        if (!root.classList.contains("weekly-kpi-progress"))
          throw Error("Progress required for bottom proof");
        pane.scrollTop = pane.scrollHeight;
      } else if (command.action === "compareChart") {
        const legend = root.querySelector(".weekly-comparison-legend");
        if (!legend || !weeklyKpiObservation("observe").comparisonExpected)
          throw Error("Authored comparison chart unavailable");
        pane.scrollTop +=
          legend.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          8;
      } else if (command.action === "middle") {
        const chart = root.querySelectorAll(".weekly-chart-block")[1];
        if (!chart) throw Error("Authored middle chart unavailable");
        chart.focus();
        pane.scrollTop +=
          chart.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          8;
      } else if (command.action === "notes") {
        const notes = pane.querySelector("details.training-plan-report");
        if (!notes) throw Error("Authored notes unavailable");
        pane.scrollTop +=
          notes.getBoundingClientRect().top -
          pane.getBoundingClientRect().top -
          8;
      } else {
        pane.scrollTop = 0;
      }
    } else if (command.action === "previous") {
      if (!weeklyKpiRegion()) throw Error("Authored weekly origin required");
      const history = [
        ...document.querySelectorAll(".weekly-tabs button"),
      ].find((button) => visible(button) && name(button) === "History");
      if (!history) throw Error("History control unavailable");
      history.click();
      const date = new Date();
      date.setDate(date.getDate() - ((date.getDay() + 6) % 7) - 7);
      const week = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      let previous;
      for (let attempt = 0; attempt < 40; attempt++) {
        previous = [
          ...document.querySelectorAll(".weekly-plan-panel li button"),
        ].find(
          (button) => visible(button) && name(button).startsWith(`${week} – `),
        );
        if (previous) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!previous) throw Error("Authored previous week unavailable");
      const labelOf = (offset) => {
        const monday = new Date(date);
        monday.setDate(monday.getDate() - offset);
        const key = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
        return [
          ...document.querySelectorAll(".weekly-plan-panel li button"),
        ].find(
          (button) => visible(button) && name(button).startsWith(`${key} – `),
        );
      };
      const kpiOnly = labelOf(7);
      if (
        !name(previous).endsWith("· Review") ||
        !kpiOnly ||
        !name(kpiOnly).endsWith("· No review")
      )
        throw Error("History Review label must mean written review notes");
      previous.click();
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
    return weeklyKpiObservation(command.action);
  }
  function revealWeeklyKpis() {
    const region = weeklyKpiRegion();
    if (!region) throw Error("Canonical synthetic weekly KPI state required");
    if (region.classList.contains("weekly-kpi-progress")) {
      if (
        !weeklyKpiObservation("observe").allCharts ||
        ![5, 7].includes(
          region.querySelectorAll(".weekly-progress-chart").length,
        ) ||
        !weeklyKpiObservation("observe").rangeCorrect ||
        !region.querySelector(".weekly-individual-kpis")?.open
      )
        throw Error("Authored weekly chart surface missing");
    }
    const dates = new Set();
    const ranges = new Set();
    const comparisonRanges = new Set();
    const completed = [];
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const civil = (date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    for (let offset = -1; offset < 54; offset++) {
      const date = new Date(monday);
      date.setDate(date.getDate() - offset * 7);
      const end = new Date(date);
      end.setDate(end.getDate() + 6);
      dates.add(civil(date));
      dates.add(civil(date).slice(5));
      ranges.add(`${civil(date)} – ${civil(end)}`);
      if (offset > 0) {
        completed.push(civil(date));
        for (let back = 0; back < 12 && offset + back < 54; back++) {
          const first = new Date(date);
          first.setDate(first.getDate() - back * 7);
          comparisonRanges.add(`${civil(first)} through ${civil(end)}`);
        }
      }
    }
    const upcoming = new Date(monday);
    upcoming.setDate(upcoming.getDate() + 7);
    const safe = new Set([
      `Latest established plan · ${civil(upcoming)}. Dashed: target. Solid: recorded actual.`,
      "Weekly goals",
      "Plan notes · T0321 authored plan",
      "Weekly achievement",
      "Goal",
      "Target",
      "Actual",
      "Points",
      "Total",
      "Week",
      "T0319 authored sessions",
      "Authored additional work",
      "T0319 authored sessions · sessions",
      "T0319 authored sessions · minutes",
      "T0321 authored context · loadMonitoring",
      "T0321 authored context · recoveryMonitoring",
      "7.5 index",
      "—",
      "Weekly goal achievement (%)",

      "T0321 authored context · load (index)",
      "T0321 authored context · recovery (index)",
      `Latest established plan · ${civil(monday)}. Dashed: target. Solid: recorded actual.`,
      "Independently authored coaching notes: keep sessions comfortable and take breaks when needed.",
      "Authored review notes: saved evidence remains provisional.",
      "≥ 3 sessions",
      "≥ 5 sessions",
      "≥ 1 h 30 min",
      "4 sessions",
      "0 sessions",
      "Unknown",
      "50 / 50",
      "30 / 30",
      "30 / 30Auto",
      "92.5 / 80 points · 115.63%",
      "92.5 / 100 points · 92.5% · Partial Unknown, counted as 0: T0418 authored unmeasured",
      "T0418 authored outing",
      "T0418 authored unmeasured",
      ...authoredPresentationLabels().flat(),
      "Z1+Z2Monitoring",
      "Real ascentMonitoring",
      "≥ 1,000 m",
      "685.38 m",
      "≥ 500 m",
      "400.05 m",
      "≥ 1,000 ascent credits",
      "685.38 ascent credits",
      "≥ 500 ascent credits",
      "400.05 ascent credits",
      "49 min 14 sIncomplete",
      "≥ 120 m",
      "100 m",
      "34.27 / 50",
      "20 / 50",
      "54.27 / 100 points · 54.27%",
      "≥ 2 h 30 min",
      "0 min",
      "— / 10",
      "0 / 10",
      "0 / 10Auto",
      "Points against each week’s latest plan · Auto is provisional. Gaps are not zero.",
      "Overall score unavailable",
      "0 / 60",
      "0 / 40",
      "— / 50",
      "— / 30",
      "+12.5",
      "112.5 / 80 points · 140.63%",
      "0 / 100 points · 0%",
      "Authored relevant partial credit without double counting",
      "Provisional",
      "Saved points against each week’s latest plan — not fitness improvement. Gaps are not zero.",
      "Period",
      "Individual goals",
      "Not assessed — not a zero.",
      "Not assessed",
      "No saved achievement scores in this range.",
      "Current week",
      "Next week",
      "General Plan",
      "Progress",
      "Charts",
      "History",
      "Back to chat",
      "Plan",
      "Refresh",
      "Compare using today’s rules",
      "Run comparison",
      "Clear",
      "Comparison week details",
      "Saved score",
      "Today’s plan (comparison)",
      "Choose up to 12 completed weeks.",
      `Weeks without a saved calendar use ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`,
      ...comparisonRanges,
      "2 sessions",
      "2 h 30 min",
      ...ranges,
    ]);
    const format = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const cutoffs = [];
    for (let minute = -60; minute <= 60; minute++) {
      const cutoff = format.format(new Date(Date.now() + minute * 60000));
      cutoffs.push(cutoff);
      safe.add(`Actuals measured ${cutoff} · Auto points · Provisional`);
      safe.add(`Actuals measured ${cutoff} · Points not assessed`);
      safe.add(`As of ${cutoff} · Provisional`);
      safe.add(`Review notes · ${cutoff}`);
      for (const count of [4, 5])
        safe.add(
          `Today’s plan: week of ${civil(monday)} · saved ${cutoff}. 4 partial · ${count} unknown.`,
        );
    }
    for (const measured of cutoffs)
      for (const points of cutoffs)
        safe.add(
          `Actuals measured ${measured} · Points as of ${points} · Provisional`,
        );
    const panel = region.closest(".weekly-plan-panel");
    const nodes = [
      ...panel.querySelectorAll(
        "h1,h2,h3,p,th,td,td > div,summary,button,figcaption,.weekly-comparison-legend > li",
      ),
    ].filter((el) => visible(el));
    const presentationGrid = authoredPresentationGrid([
      ...region.querySelectorAll("tbody th[scope='row']"),
    ]);
    const presentationValues = new Map([
      ["Ascent on longest outing", ["≥ 600 ascent credits"]],
      [
        "Weekly distance credit",
        ["≥ 30 credits", "23.5 credits", "≥ 30 km", "23.5 km"],
      ],
      ["Real ascent", ["≥ 120", "100"]],
    ]);
    for (const el of nodes) {
      const text = el.textContent;
      const row = el.closest("tbody tr");
      const heading =
        row?.querySelector("th[scope='row']")?.firstChild?.textContent;
      const authoredValue =
        presentationGrid &&
        region.contains(el) &&
        el.closest("td") &&
        presentationValues.get(heading)?.includes(text);
      if (!safe.has(text) && !authoredValue) continue;
      el.setAttribute("data-smoke-reveal", "");
      for (const child of el.querySelectorAll("*"))
        child.setAttribute("data-smoke-reveal", "");
      globalThis.__trainerCaptureMask.revealPath([el], {
        mark: (parent) => parent.setAttribute("data-smoke-reveal", ""),
        message: "Private direct weekly ancestor refused",
      });
    }
    const mark = (el) => {
      el.setAttribute("data-smoke-reveal", "");
      globalThis.__trainerCaptureMask.revealPath([el], {
        mark: (parent) => parent.setAttribute("data-smoke-reveal", ""),
        allowText: (parent) =>
          parent.namespaceURI === "http://www.w3.org/2000/svg" ||
          (parent.tagName === "LABEL" &&
            [...parent.childNodes]
              .filter((node) => node.nodeType === Node.TEXT_NODE)
              .map((node) => node.textContent)
              .join("")
              .trim() === "Period") ||
          (parent.tagName === "LABEL" &&
            parent.closest(".weekly-comparison-controls") &&
            ["First week of", "Last week of"].includes(
              [...parent.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent)
                .join("")
                .trim(),
            )),
        message: "Private direct weekly ancestor refused",
      });
    };
    for (const label of region.querySelectorAll("label")) {
      const own = [...label.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("")
        .trim();
      const select = weeklyPeriodSelect(region);
      if (select && own === "Period" && label.contains(select)) {
        mark(label);
        mark(select);
        for (const option of select.options) mark(option);
      }
      const comparisonSelect = label.querySelector("select");
      if (
        label.closest(".weekly-comparison-controls") &&
        visible(label) &&
        ["First week of", "Last week of"].includes(own)
      ) {
        const options = [...(comparisonSelect?.options ?? [])];
        if (
          !options.length ||
          options.length > 54 ||
          !options.every((option, index) =>
            index === 0
              ? option.value === "" && option.textContent === "Choose week"
              : option.value === option.textContent &&
                completed.includes(option.value),
          )
        )
          throw Error("Authored comparison dates unavailable");
        mark(label);
        mark(comparisonSelect);
        for (const option of options) mark(option);
      }
    }
    const numeric = new Set([
      0, 0.25, 0.5, 0.75, 1, 2, 4, 6, 8, 25, 40, 50, 75, 80, 100, 120, 140.63,
      160, 30, 60, 90, 115.63,
    ]);
    for (const chart of region.querySelectorAll(".weekly-progress-chart")) {
      if (
        !chart.querySelector("svg") ||
        ![...chart.querySelectorAll("text")].every(
          (el) =>
            dates.has(el.textContent) ||
            (/^\d+(?:\.\d+)?%?$/.test(el.textContent) &&
              numeric.has(Number(el.textContent.replace("%", "")))),
        )
      )
        throw Error("Authored weekly chart unavailable or noncanonical ticks");
      for (const el of [chart, ...chart.querySelectorAll("svg,svg *")])
        mark(el);
    }
  }
  let maskExpiry;
  let maskScroll = [];
  function restore() {
    clearTimeout(maskExpiry);
    for (const [node, left, top] of maskScroll) {
      node.scrollLeft = left;
      node.scrollTop = top;
    }
    maskScroll = [];
    document.getElementById("trainer-smoke-sanitizer")?.remove();
    for (const el of document.querySelectorAll("[data-smoke-reveal]"))
      el.removeAttribute("data-smoke-reveal");
    for (const el of document.querySelectorAll("[data-smoke-structure]"))
      el.removeAttribute("data-smoke-structure");
    for (const el of document.querySelectorAll("[data-smoke-supplement]"))
      el.removeAttribute("data-smoke-supplement");
  }
  function profileLayers() {
    const sheets = document.querySelectorAll("aside.settings-sheet");
    if (sheets.length !== 1)
      throw Error("Profile structural sheet unavailable");
    const sheet = sheets[0];
    const layer = sheet.parentElement;
    const backdrop = layer?.querySelector(":scope > button.settings-backdrop");
    const shapes = [
      [layer, "DIV", { class: "modal-layer", role: "presentation" }],
      [
        backdrop,
        "BUTTON",
        {
          type: "button",
          class: "settings-backdrop",
          "aria-label": "Close Profile & data",
        },
      ],
      [
        sheet,
        "ASIDE",
        {
          class: "settings-sheet",
          role: "dialog",
          "aria-modal": "true",
          "aria-labelledby": "settings-heading",
        },
      ],
    ];
    for (const [node, tag, attrs] of shapes) {
      if (
        !node ||
        node.tagName !== tag ||
        node.attributes.length !== Object.keys(attrs).length ||
        !Object.entries(attrs).every(
          ([key, value]) => node.getAttribute(key) === value,
        ) ||
        [...node.childNodes].some(
          (child) =>
            child.nodeType === Node.TEXT_NODE && child.textContent.trim(),
        )
      )
        throw Error("Unsafe Profile structural shape");
      const style = getComputedStyle(node);
      if (style.backgroundImage && style.backgroundImage !== "none")
        throw Error("Unsafe Profile structural background");
      for (const pseudo of ["::before", "::after"]) {
        const generated = getComputedStyle(node, pseudo);
        if (
          (generated.content &&
            !["none", "normal", '""'].includes(generated.content)) ||
          (generated.backgroundImage && generated.backgroundImage !== "none")
        )
          throw Error("Unsafe Profile generated content");
      }
    }
    if (
      layer.children.length !== 2 ||
      backdrop.children.length ||
      sheet.children.length !== 2 ||
      sheet.children[0].className !== "sheet-header" ||
      sheet.children[1].className !== "settings-groups"
    )
      throw Error("Unknown Profile structural children");
    for (const [node] of shapes) node.setAttribute("data-smoke-structure", "");
  }
  const viewport = (preset) => {
    const width = ["wide", "wide-short"].includes(preset)
      ? 1280
      : preset === "medium"
        ? 1024
        : ["narrow", "narrow-short"].includes(preset)
          ? 420
          : 0;
    return (
      width &&
      innerWidth === width &&
      innerHeight === (preset.endsWith("-short") ? 600 : 850)
    );
  };
  function revealGarminSourceLabels(root) {
    const labels = [...(root?.querySelectorAll(".garmin-source-label") ?? [])];
    for (const label of labels) {
      if (
        label.tagName !== "SPAN" ||
        label.attributes.length !== 1 ||
        label.className !== "garmin-source-label" ||
        label.childElementCount ||
        ![
          "Source: Garmin",
          "Measured actuals: Garmin",
          "Imported facts: Garmin",
        ].includes(label.textContent)
      )
        throw Error("Noncanonical Garmin source label refused");
    }
    globalThis.__trainerCaptureMask.revealPath(labels, {
      mark: (node) => node.setAttribute("data-smoke-reveal", ""),
      message: "Private direct source-label ancestor refused",
    });
    for (const label of labels) label.setAttribute("data-smoke-reveal", "");
  }
  function revealAutoSyncStatus() {
    const lines = [...document.querySelectorAll(".sync-auto-status")].filter(
      visible,
    );
    if (!lines.length) return false;
    const [line] = lines;
    const fixed = [
      "Auto-sync off — turn on in Settings",
      "Auto-sync on · due now",
      "Auto-sync on · retry due now",
      "Auto-sync waiting: Garmin key not configured",
      "Auto-sync waiting: history import not finished",
      "Auto-sync waiting: history needs recovery",
      "Auto-sync waiting: last sync did not finish — run Sync latest",
      "Auto-sync waiting: sync running",
    ];
    if (
      lines.length !== 1 ||
      !line.closest('[aria-labelledby="sync-action-heading"]')
    )
      throw Error("Unexpected Auto-sync status placement");
    if (!line.childElementCount && fixed.includes(line.textContent)) {
      line.setAttribute("data-smoke-reveal", "");
      return line.textContent === "Auto-sync on · retry due now";
    }
    const [label, time] = line.children;
    if (
      line.childElementCount !== 2 ||
      label.tagName !== "SPAN" ||
      label.childElementCount ||
      !["Auto-sync on · next after", "Auto-sync on · retry after"].includes(
        label.textContent,
      ) ||
      time.tagName !== "TIME" ||
      time.childElementCount ||
      !visible(time) ||
      !Number.isFinite(Date.parse(time.dateTime)) ||
      time.textContent !==
        new Intl.DateTimeFormat(undefined, {
          hour: "numeric",
          minute: "2-digit",
        }).format(new Date(time.dateTime))
    )
      throw Error("Unrecognized Auto-sync status");
    label.setAttribute("data-smoke-reveal", "");
    return label.textContent === "Auto-sync on · retry after";
  }

  function revealAutoSyncNotice() {
    const notice = document.querySelector(".auto-sync-stopped-notice");
    if (!notice || !visible(notice)) return;
    const [message, open, dismiss] = notice.children;
    const fixedText = (node) =>
      [...node.childNodes]
        .filter((child) => child.nodeType === Node.TEXT_NODE)
        .map((child) => child.textContent)
        .join("")
        .trim();
    const prefix = [
      "Auto-sync stopped.",
      "Auto-sync stopped: Garmin did not accept this key.",
    ];
    const time = message?.firstElementChild;
    if (
      notice.children.length !== 3 ||
      fixedText(notice) ||
      message.tagName !== "SPAN" ||
      !(time
        ? message.children.length === 1 &&
          time.tagName === "TIME" &&
          prefix.some(
            (text) =>
              fixedText(message) === `${text} No successful sync since .`,
          )
        : prefix.includes(fixedText(message))) ||
      open.tagName !== "BUTTON" ||
      open.childElementCount ||
      open.textContent !== "Open Sync" ||
      dismiss.tagName !== "BUTTON" ||
      dismiss.childElementCount ||
      dismiss.textContent !== "×"
    ) {
      restore();
      throw Error("Unrecognized auto-sync notice");
    }
    for (const node of [notice, message, open, dismiss])
      node.setAttribute("data-smoke-reveal", "");
  }
  async function maskedView(command) {
    if (
      !globalThis.__trainerOrdinaryIsolated ||
      !(
        viewport(command.preset) ||
        (command.view === "trainer" &&
          command.preset === "native" &&
          innerWidth >= 100 &&
          innerWidth <= 4096 &&
          innerHeight >= 100 &&
          innerHeight <= 4096)
      ) ||
      Object.keys(command).length !== 3 ||
      !Object.keys(command).every((key) =>
        ["type", "view", "preset"].includes(key),
      )
    )
      throw Error("Unsupported viewport/mode or capture fields");
    if (command.view === "ordinary-chat") ordinaryChatCaptureStage = "view";
    const expected = {
      trainer: "Trainer",
      composer: "Trainer",
      conversation: "Trainer",
      "ordinary-chat": "Trainer",
      "chat-header": "Trainer",
      memory: "Memory",
      sync: "Sync",
      profile: "Profile & data",
    }[command.view];
    if (command.view === "weeklyKpis") {
      if (!weeklyKpiRegion() && !weeklyStorageErrorAlert())
        throw Error("Unsafe weekly KPI capture");
    } else if (command.view === "activityLabels") {
      if (!labelElements().ready) throw Error("Unsafe Activity capture");
    } else if (command.view === "trimmedActivity") {
      if (!trimmedActivityRegion(trimScene))
        throw Error("Unsafe trimmed Activity capture");
    } else if (command.view === "snowRuns") {
      if (
        snowNavigation
          ? !snowNavigationLeaves() || !snowSelected()
          : !snowRegion() && !snowAbsentAnchor()
      )
        throw Error("Unsafe Snow runs capture");
    } else if (command.view === "terrain") {
      if (!terrainRegion()) throw Error("Unsafe Terrain capture");
    } else if (command.view === "tables") {
      if (!selectedTable || syntheticTable(selectedSurface) !== selectedTable)
        throw Error("Unsafe table capture");
    } else if (!expected || observe().view !== expected)
      throw Error("Unsafe capture view");
    if (command.view === "profile") {
      const goals = target("Goals", "textarea");
      if (!sentinel(goals.value) || !observe().profileSaved)
        throw Error("Capture requires saved synthetic Goals");
    }
    restore();
    if (command.view === "profile") profileLayers();
    const sourceRoot = {
      profile: ".settings-sheet",
      sync: ".sync-view-panel",
      activityLabels: ".activity-dashboard-panel",
      weeklyKpis: ".weekly-plan-panel",
      "ordinary-chat": ".chat-message.assistant",
    }[command.view];
    if (command.view === "ordinary-chat")
      ordinaryChatCaptureStage = "source-labels";
    if (sourceRoot)
      for (const root of document.querySelectorAll(sourceRoot))
        revealGarminSourceLabels(root);
    const labels = new Set([
      "Outbeat",
      "Activities",
      "Health",
      "Plan",
      "Sync",
      "Profile & data",
      "Back to chat",
      "Close Profile & data",
      "Save Profile",
      "Reload saved Profile",
      "Menu",
      "Run Garmin sync",
      "Sync now",
      "Sync / continue history",
      "Resume history",
      "Sync latest",
      "Import older data",
      "Continue historical import",
      "Discover older history",
      "Technical details",
      "Sync in progress",
      "Cancel sync",
      "Ready",
      "Syncing",
      "Complete",
      "Paused",
      "Failed",
      "Verify connector",
      "Refresh summary",
      "Activity detail maintenance",
    ]);
    for (const el of document.querySelectorAll(
      ".app-brand .app-title, .app-mobile-menu .app-menu-toggle, nav button, .sync-view-header h1, .sync-view-header button, .sync-view-panel h2, [aria-labelledby='sync-action-heading'] button, [aria-labelledby='sync-action-heading'] summary, [aria-labelledby='sync-action-heading'] .pill, .sheet-header h2, .sheet-header button, .profile-settings-card .button-row button",
    )) {
      if (visible(el) && labels.has(el.textContent.trim())) {
        el.setAttribute("data-smoke-reveal", "");
        for (const beat of el.querySelectorAll(".app-title-beat"))
          if (beat.textContent === "beat")
            beat.setAttribute("data-smoke-reveal", "");
      }
    }
    if (command.view === "profile") {
      const goals = target("Goals", "textarea");
      goals.setAttribute("data-smoke-reveal", "");
      goals.closest("label").setAttribute("data-smoke-reveal", "");
      const pill = document.querySelector(".profile-settings-card .pill");
      if (pill?.textContent.trim() === "Profile saved")
        pill.setAttribute("data-smoke-reveal", "");
    }
    if (command.view === "sync") {
      for (const details of document.querySelectorAll(
        ".sync-action-card details:not([open])",
      )) {
        if (
          [...details.children].some(
            (child) =>
              child.tagName !== "SUMMARY" && child.getClientRects().length,
          )
        ) {
          restore();
          throw Error("Collapsed Sync details leaked rendered content");
        }
      }
      const safeStates = new Set([
        "Ready to refresh recent data.",
        "Status unavailable. Refresh import summary before syncing.",
        "Saved sync state needs recovery. Preserve it; do not reset or replay.",
        "Older history needs attention.",
        "Syncing…",
        "Starting connector…",
        "Checking daily health…",
        "Checking activity summaries…",
        "Refreshing body metrics…",
        "Refreshing athlete baseline…",
        "Fetching activity details…",
        "Sync paused. Refresh import summary to confirm settlement.",
        "Selected older range checked; remote earliest history unknown.",
        "Older history complete.",
        "Saved progress is retained. Auto-sync will retry, or run Sync latest now.",
        "Recheck the last discovery window without losing imported data.",
        "Latest refresh in progress…",
        "Historical import in progress…",
        "Older history discovery in progress…",
        "Cancellation requested. Refresh import summary to confirm settlement.",
        ...[
          "Latest refresh",
          "Historical import",
          "Older history discovery",
          "Sync",
        ].flatMap((label) => [
          `${label} finished.`,
          `${label} failed. Refresh import summary for status.`,
          `${label} cancelled. Saved progress is retained.`,
          `${label} paused at its safety limit.`,
          `${label} interrupted. Refresh import summary before continuing.`,
          `${label} outcome unknown. Refresh import summary.`,
        ]),
        "A sync is active. Wait for settlement, then refresh summary.",
        "Summary truth is not confirmed. Refresh import summary before starting or continuing.",
        "Historical eligibility is unknown. Refresh import summary.",
        "Older work is available within the selected exploration scope.",
        "Previous historical import was interrupted; committed progress is retained.",
        "Selected exploration range checked. Remote earliest history remains unknown.",
      ]);
      for (const reason of [
        "Cancelled",
        "Cumulative attempt limit reached",
        "Operation time limit reached",
        "Internal batch time limit reached",
        "A read timed out",
        "An activity detail failed",
        "No safe progress",
        "Required work remains",
        "Authentication could not be verified",
        "Garmin rate-limited the request",
        "Connection unavailable",
        "Unrecognized connector response",
        "Connector or storage failure",
        "Previous sync interrupted",
        "Completion is unconfirmed",
      ]) {
        for (const next of [
          "Resolve the failure, refresh summary, then explicitly retry.",
          "Refresh summary, then explicitly sync or continue saved history.",
          "Auto-sync will retry, or run Sync latest now.",
        ])
          safeStates.add(`${reason}. Saved progress is retained. ${next}`);
      }
      for (const status of document.querySelectorAll(
        ".sync-history-status, .sync-current-status, .sync-work-status",
      )) {
        if (visible(status)) {
          const cue = status.firstElementChild;
          const busyCue =
            safeStates.has(status.textContent) &&
            status.childElementCount === 1 &&
            cue.tagName === "SPAN" &&
            cue.className === "sync-busy-cue" &&
            cue.getAttribute("aria-hidden") === "true" &&
            !cue.childNodes.length;
          if (
            !safeStates.has(status.textContent) ||
            (status.childElementCount && !busyCue)
          ) {
            restore();
            throw Error("Unrecognized Sync status");
          }
          status.setAttribute("data-smoke-reveal", "");
          if (busyCue) cue.setAttribute("data-smoke-reveal", "");
        }
      }
      let retry;
      try {
        retry = revealAutoSyncStatus();
      } catch (error) {
        restore();
        throw error;
      }
      const help = document.querySelector(
        '[aria-labelledby="sync-login-help-heading"]',
      );
      if (help && visible(help)) {
        const children = [...help.children];
        const guidance = [
          [
            "No Garmin Personal API key is configured.",
            "Open Settings → Connect Garmin. Enter your key, select Save, then quit and reopen Outbeat.",
          ],
          [
            "Garmin did not accept this key. It may have expired or been revoked.",
            "Check the key and its end date in Garmin Connect. If needed, create a new key and use Settings → Replace Garmin key → Save, then quit and reopen Outbeat. If a new key gets the same response, the problem may be on Garmin’s side.",
          ],
          ["Garmin rate-limited the request. Retry later."],
          [
            "Could not reach Garmin or get a reply. Check your connection and retry later.",
          ],
          [
            "Garmin sent an unexpected reply. Try again later; if it persists, see Technical details.",
          ],
          ["The Garmin request failed. Refresh the summary before retrying."],
        ];
        if (
          children.some((el) => el.childElementCount) ||
          children[0]?.tagName !== "H3" ||
          children[0].textContent !== "Garmin connection help" ||
          !guidance.some(
            (lines) =>
              children.length === lines.length + 1 &&
              lines.every(
                (line, index) =>
                  children[index + 1].tagName === "P" &&
                  children[index + 1].textContent === line,
              ),
          )
        ) {
          restore();
          throw Error("Unrecognized connection guidance");
        }
        if (!retry) {
          for (let node = help.parentElement; node; node = node.parentElement)
            maskScroll.push([node, node.scrollLeft, node.scrollTop]);
          help.scrollIntoView({
            block: "center",
            inline: "nearest",
            behavior: "instant",
          });
          const rect = help.getBoundingClientRect();
          if (
            rect.width <= 0 ||
            rect.height <= 0 ||
            rect.left < 0 ||
            rect.top < 0 ||
            rect.right > innerWidth ||
            rect.bottom > innerHeight
          ) {
            restore();
            throw Error("Connection guidance outside viewport");
          }
          help.setAttribute("data-smoke-reveal", "");
          for (const el of children) el.setAttribute("data-smoke-reveal", "");
        }
      }
      try {
        globalThis.__trainerCaptureMask.revealPath(
          document.querySelectorAll("[data-smoke-reveal]"),
          {
            mark: (node) => node.setAttribute("data-smoke-reveal", ""),
            allowText: (node) =>
              node.matches(".sync-current-status[data-smoke-reveal]") &&
              safeStates.has(node.textContent),
          },
        );
      } catch {
        restore();
        throw Error("Sync capture refuses private direct ancestor text");
      }
    }
    if (command.view === "trainer") revealAutoSyncNotice();
    if (command.view === "memory") revealMemory();
    if (command.view === "composer") revealComposer();
    if (command.view === "conversation") revealConversations();
    if (command.view === "tables") revealTables();
    if (command.view === "ordinary-chat") revealOrdinaryChat();
    if (command.view === "chat-header") revealTitleMemory();
    if (command.view === "terrain") revealTerrain();
    if (command.view === "snowRuns") {
      if (snowNavigation) revealSnowNavigation();
      else revealSnowRuns();
    }
    if (command.view === "activityLabels") revealActivityLabels();
    if (command.view === "trimmedActivity") revealTrimmedActivity();
    if (command.view === "weeklyKpis") {
      if (weeklyKpiRegion()) revealWeeklyKpis();
      else {
        const message = weeklyStorageErrorAlert();
        if (!message) throw Error("Unsafe weekly storage error capture");
        message.setAttribute("data-smoke-reveal", "");
      }
    }
    const style = document.createElement("style");
    style.id = "trainer-smoke-sanitizer";
    style.textContent =
      "body * {visibility:hidden !important} [data-smoke-reveal], [data-smoke-structure] {visibility:visible !important} body *::before, body *::after {visibility:hidden !important}";
    document.head.append(style);
    maskExpiry = setTimeout(restore, 10000);
    if (navigator.userAgent.includes("Windows"))
      await pause(["memory", "weeklyKpis"].includes(command.view) ? 350 : 120);
    return {
      ok: true,
      view: command.view,
      preset: command.preset,
      boundary: "geometry-preserving redacted own-WebView",
    };
  }
  globalThis.__trainerSmokeRestore = restore;
  const demoAdmitted = globalThis.__trainerOrdinaryIsolated?.demo === true;
  const demoPaint = () =>
    new Promise((resolve) => {
      const fallback = setTimeout(() => {
        cancelAnimationFrame(frame);
        resolve();
      }, 120);
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          clearTimeout(fallback);
          resolve();
        });
      });
    });
  let demoActivityQuery;
  let demoSearch;
  let demoChatBefore;
  let demoHighlights = [];
  let demoLabel = null;
  let demoLabelObserver = null;
  const demoPlanTabs = {
    current: "Current week",
    next: "Next week",
    general: "General Plan",
    history: "History",
    progress: "Charts",
  };
  const demoRegions = {
    chat: ".transcript",
    activity: ".selected-activity-detail",
    plan: ".training-plan-content",
    health: ".health-dashboard-content",
  };
  const demoRouteMetricLabels = {
    grade: "Grade",
    "hr-zone": "HR zone",
    speed: "Speed",
    plain: "Plain",
  };
  function demoRouteMetricButton(metric) {
    const dialogs = [
      ...document.querySelectorAll("dialog.activity-widget-dialog[open]"),
    ];
    if (
      dialogs.length !== 1 ||
      dialogs[0].getAttribute("aria-label") !== "Route map"
    )
      throw Error("Missing or ambiguous demo target");
    const buttons = [
      ...dialogs[0].querySelectorAll(
        '[role="group"][aria-label="Route colour"] > button',
      ),
    ].filter(
      (button) =>
        visible(button) &&
        button.textContent.trim() === demoRouteMetricLabels[metric],
    );
    if (buttons.length !== 1) throw Error("Missing or ambiguous demo target");
    return buttons[0];
  }
  function demoRouteDialog() {
    const dialogs = [
      ...document.querySelectorAll("dialog.activity-widget-dialog[open]"),
    ];
    if (
      dialogs.length !== 1 ||
      dialogs[0].getAttribute("aria-label") !== "Route map"
    )
      throw Error("Missing or ambiguous demo target");
    return dialogs[0];
  }
  const demoBearingBeforeDrag = new WeakMap();
  const bearingDifference = (a, b) =>
    Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);
  async function demoMapOrientation(dialog, control) {
    const map = demoUnique(".route-map-mapbox.is-ready", dialog);
    const compass = demoUnique('button[aria-label="Reset map north"]', map);
    const icon = demoUnique(".mapboxgl-ctrl-icon", compass);
    const bearing = () => {
      const angle = parseFloat(icon.style.transform.slice(7));
      if (!Number.isFinite(angle)) throw Error("Missing demo compass bearing");
      return angle;
    };
    const startingBearing = bearing();
    if (control === "rotate") {
      const canvas = demoUnique(".mapboxgl-canvas", map);
      const box = canvas.getBoundingClientRect();
      const send = (type, dx, dy, buttons) => {
        canvas.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 2,
            buttons,
            clientX: box.left + box.width / 2 + dx,
            clientY: box.top + box.height / 2 + dy,
          }),
        );
      };
      send("mousedown", 0, 0, 2);
      try {
        send("mousemove", 64, 24, 2);
        await waitFor(
          () => bearingDifference(bearing(), startingBearing) > 5,
          "Rotated demo map",
        );
        demoBearingBeforeDrag.set(map, startingBearing);
      } finally {
        send("mouseup", 64, 24, 0);
      }
    } else {
      const target = control === "north" ? 0 : demoBearingBeforeDrag.get(map);
      if (
        target === undefined ||
        bearingDifference(startingBearing, target) <= 5
      )
        throw Error("Rotate the demo map before resetting it");
      if (control === "north") {
        compass.focus({ preventScroll: true });
        if (document.activeElement !== compass)
          throw Error("Compass could not receive focus");
        demoClick(compass);
      } else {
        demoClick(
          demoUnique('button[aria-label="Reset route map view"]', dialog),
        );
      }
      await waitFor(
        () => bearingDifference(bearing(), target) < 0.1,
        control === "north" ? "North-up demo map" : "Fitted demo map",
      );
    }
  }
  function demoMapState(expect) {
    const dialog = demoRouteDialog();
    const mapbox = dialog.querySelector(".route-map-mapbox");
    const fallback = !!dialog.querySelector('[data-mapbox-status="fallback"]');
    const svg = !!dialog.querySelector(".route-map-svg");
    if (expect === "mapbox")
      return (
        !!mapbox?.classList.contains("is-ready") &&
        !fallback &&
        !!dialog.querySelector('[aria-label="Map view"] > button:enabled')
      );
    if (expect === "fallback") return !mapbox && fallback && svg;
    return !mapbox && !fallback && svg;
  }
  const demoWidgetTitles = {
    "heart-rate": "Heart rate",
    elevation: "Elevation profile",
    speed: "Speed",
    route: "Route map",
    zones: "Time in HR zones",
  };
  function demoUnique(selector, root = document) {
    const nodes = [...root.querySelectorAll(selector)].filter(visible);
    if (nodes.length !== 1) throw Error("Missing or ambiguous demo target");
    return nodes[0];
  }
  function demoClick(el) {
    if (
      !visible(el) ||
      el.matches(":disabled") ||
      el.closest('[aria-disabled="true"]')
    )
      throw Error("Demo target is unavailable");
    el.click();
  }
  function demoInput(el, prototype, value) {
    if (el.disabled || el.readOnly) throw Error("Demo input is unavailable");
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function demoAlign(el, pane) {
    if (!pane.contains(el)) throw Error("Demo target is outside its region");
    pane.scrollTop +=
      el.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
  }
  function demoActivityRow() {
    if (!demoActivityQuery) return null;
    const input = document.querySelector(
      '.activity-search-field input[type="search"]',
    );
    const rows = [...document.querySelectorAll(".activity-list-item")].filter(
      visible,
    );
    return input?.value === demoActivityQuery.value &&
      rows.length === 1 &&
      !demoActivityQuery.previous.includes(rows[0])
      ? rows[0]
      : null;
  }
  function demoMarkCells(slots, region) {
    if (!slots.length) throw Error("No matching demo table cell");
    if (!document.getElementById("trainer-demo-highlights")) {
      const style = document.createElement("style");
      style.id = "trainer-demo-highlights";
      style.textContent =
        "[data-trainer-demo-highlight] { background: rgba(235, 169, 102, .23) !important; box-shadow: inset 0 -2px #eba966; }";
      document.head.append(style);
    }
    for (const cell of demoHighlights)
      cell.removeAttribute("data-trainer-demo-highlight");
    for (const cell of slots)
      cell.setAttribute("data-trainer-demo-highlight", "");
    demoHighlights = slots;
    demoAlign(slots[0].parentElement, demoUnique(region));
  }
  function demoPointsMark(step) {
    const table = demoUnique(".weekly-kpi-table");
    const slots =
      step.action === "total-mark"
        ? [...(table.tFoot?.rows[0]?.cells ?? [])]
        : [table.tBodies[0]?.rows[step.row - 1]?.cells[step.column - 1]].filter(
            Boolean,
          );
    demoMarkCells(slots, demoRegions.plan);
  }
  function demoHighlight(step) {
    const assistant = [
      ...document.querySelectorAll(
        ".transcript .chat-message.assistant:not(.pending)",
      ),
    ].at(-1);
    if (step.table === "chat-answer" && !assistant)
      throw Error("No demo chat answer");
    const table =
      step.table === "weekly-points"
        ? demoUnique(".weekly-kpi-table")
        : demoUnique(".assistant-table", assistant);
    const slots =
      step.axis === "column"
        ? [...table.rows]
            .map((row) => row.cells[step.index - 1])
            .filter(Boolean)
        : [...(table.tBodies[0]?.rows[step.index - 1]?.cells ?? [])];
    if (!slots.length) throw Error("No matching demo table row or column");
    if (!document.getElementById("trainer-demo-highlights")) {
      const style = document.createElement("style");
      style.id = "trainer-demo-highlights";
      style.textContent =
        "[data-trainer-demo-highlight] { background: rgba(235, 169, 102, .23) !important; box-shadow: inset 0 -2px #eba966; }";
      document.head.append(style);
    }
    for (const cell of demoHighlights)
      cell.removeAttribute("data-trainer-demo-highlight");
    for (const cell of slots)
      cell.setAttribute("data-trainer-demo-highlight", "");
    demoHighlights = slots;
    demoAlign(
      step.axis === "row" ? slots[0].parentElement : table,
      demoUnique(
        step.table === "weekly-points" ? demoRegions.plan : demoRegions.chat,
      ),
    );
  }
  function demoChartPresentation() {
    if (document.getElementById("trainer-demo-chart-presentation")) return;
    const style = document.createElement("style");
    style.id = "trainer-demo-chart-presentation";
    style.textContent = `
      html:not([data-trainer-demo-readout])
        :is(.health-sleep-chart, .weekly-kpi-progress)
        :is(.recharts-tooltip-wrapper, .recharts-tooltip-cursor) {
        visibility: hidden !important;
      }`;
    document.head.append(style);
  }
  const demoLoading = () =>
    [...document.querySelectorAll('.weekly-plan-panel [role="status"]')].some(
      (el) => /^Loading/.test(el.textContent.trim()),
    );
  function demoChartSvg() {
    return [
      ...document.querySelectorAll(
        ".weekly-kpi-progress .weekly-progress-chart svg",
      ),
    ].find((svg) => svg.getClientRects().length > 0);
  }
  function demoAchievement() {
    const figure = [
      ...document.querySelectorAll(".weekly-kpi-progress .weekly-chart-block"),
    ].filter(
      (el) =>
        visible(el) &&
        el.getAttribute("aria-label") === "Weekly goal achievement (%)",
    );
    if (figure.length !== 1) throw Error("Missing or ambiguous demo chart");
    return figure[0];
  }
  function demoReadoutPoint(step) {
    const figure = demoAchievement();
    const wrapper = figure.querySelector(".recharts-wrapper");
    const dots = [...figure.querySelectorAll(".recharts-line-dot")];
    const dot = dots[step.point - 1];
    if (!wrapper || !dot)
      throw Error(
        `Chart has ${dots.length} point${dots.length === 1 ? "" : "s"}, fewer than ${step.point}`,
      );
    const at = dot.getBoundingClientRect();
    return {
      wrapper,
      init: {
        bubbles: true,
        cancelable: true,
        clientX: at.left + at.width / 2,
        clientY: at.top + at.height / 2,
      },
    };
  }
  function demoApplyLabel() {
    if (demoLabel === null) return;
    for (const option of document.querySelectorAll("#trainer-model option"))
      if (option.value && option.textContent !== demoLabel)
        option.textContent = demoLabel;
  }
  function demoPresentation(step) {
    demoLabel = step.label;
    const resolved = Intl.DateTimeFormat.prototype.resolvedOptions;
    if (!resolved.demoZone)
      Intl.DateTimeFormat.prototype.resolvedOptions = Object.assign(
        function resolvedOptions() {
          const value = resolved.call(this);
          return resolvedOptions.demoZone
            ? { ...value, timeZone: resolvedOptions.demoZone }
            : value;
        },
        { demoZone: null },
      );
    Intl.DateTimeFormat.prototype.resolvedOptions.demoZone = step.zone;
    if (!demoLabelObserver) {
      demoLabelObserver = new MutationObserver(demoApplyLabel);
      demoLabelObserver.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    }
    demoApplyLabel();
  }
  function demoWatchSearch(value, input) {
    const status = () =>
      document.querySelector(".activity-dashboard-status")?.textContent ?? "";
    const loading = () =>
      status().startsWith("Loading synced activities") ||
      !!document
        .querySelector(".activity-list .empty-chat")
        ?.textContent?.startsWith("Loading synced");
    demoSearch?.observer.disconnect();
    demoSearch = { value, seenLoading: input.value === value, observer: null };
    const search = demoSearch;
    search.observer = new MutationObserver(() => {
      if (loading()) search.seenLoading = true;
    });
    search.observer.observe(
      document.querySelector(".activity-selector-body") ?? document.body,
      { childList: true, characterData: true, subtree: true },
    );
    return () =>
      input.value === value &&
      search.seenLoading &&
      !loading() &&
      status() !== "";
  }
  let demoSearchReady = null;
  function parallelChatReply(ready) {
    return { ok: true, ready };
  }
  async function demoAction(step) {
    if (!demoAdmitted) throw Error("Native demo admission required");
    switch (step.action) {
      case "snapshot":
        if (document.getElementById("trainer-smoke-sanitizer"))
          throw Error("Mask-free demo renderer required");
        break;
      case "viewport": {
        const deadline = performance.now() + 2000;
        do {
          if (innerWidth === step.width && innerHeight === step.height)
            return { ok: true };
          await demoPaint();
        } while (performance.now() < deadline);
        throw Error("Demo viewport did not settle");
      }
      case "panel":
        demoChartPresentation();
        if (step.view === "sleep") {
          demoAlign(
            demoUnique(".health-daily-comparison .health-sleep-chart"),
            demoUnique(demoRegions.health),
          );
        } else {
          demoClick(target("Charts", ".weekly-tabs button"));
        }
        break;
      case "panel-state": {
        const selector =
          step.view === "sleep"
            ? ".health-daily-comparison .health-sleep-chart:not(.empty-state) svg"
            : ".weekly-kpi-progress .weekly-progress-chart svg";
        return {
          ok: true,
          ready: [...document.querySelectorAll(selector)].some(
            (svg) => svg.getClientRects().length > 0,
          ),
        };
      }
      case "activity-find": {
        const input = demoUnique('.activity-search-field input[type="search"]');
        const value = step.id;
        demoActivityQuery = {
          value,
          previous:
            input.value === value
              ? []
              : [...document.querySelectorAll(".activity-list-item")],
        };
        demoInput(input, HTMLInputElement.prototype, value);
        break;
      }
      case "activity-listed":
        return { ok: true, ready: !!demoActivityRow() };
      case "activity-select":
        demoClick(demoActivityRow());
        break;
      case "activity-state":
        return {
          ok: true,
          ready: (
            document.querySelector(".selected-activity-heading p")
              ?.textContent ?? ""
          )
            .trim()
            .endsWith(` ID ${step.id}`),
        };
      case "activity-tidy": {
        const input = demoUnique('.activity-search-field input[type="search"]');
        if (input.value !== "")
          demoInput(input, HTMLInputElement.prototype, "");
        break;
      }
      case "plan-tab": {
        demoChartPresentation();
        demoClick(target(demoPlanTabs[step.tab], ".weekly-tabs button"));
        break;
      }
      case "plan-state": {
        const button = [
          ...document.querySelectorAll(".weekly-tabs button"),
        ].find((el) => el.textContent.trim() === demoPlanTabs[step.tab]);
        const content = document.querySelector(".training-plan-content");
        return {
          ok: true,
          ready:
            button?.getAttribute("aria-pressed") === "true" &&
            !!content &&
            visible(content) &&
            !demoLoading() &&
            (step.tab !== "progress" || !!demoChartSvg()),
        };
      }
      case "history-week": {
        const buttons = [
          ...document.querySelectorAll(".training-plan-content li button"),
        ].filter(visible);
        const button = buttons[step.index - 1];
        if (!button)
          throw Error(
            `History has ${buttons.length} week${buttons.length === 1 ? "" : "s"}, fewer than ${step.index}`,
          );
        demoClick(button);
        break;
      }
      case "history-week-state": {
        const heading = document.querySelector(".training-plan-content h2");
        return {
          ok: true,
          ready:
            !!heading &&
            visible(heading) &&
            /^\d{4}-\d{2}-\d{2} – /.test(heading.textContent.trim()) &&
            !demoLoading() &&
            !!document.querySelector(".weekly-kpi-table"),
        };
      }
      case "health-period": {
        demoChartPresentation();
        const label = step.period[0].toUpperCase() + step.period.slice(1);
        demoClick(target(label, '.health-mode-controls [role="tab"]'));
        break;
      }
      case "health-period-state": {
        const label = step.period[0].toUpperCase() + step.period.slice(1);
        const tab = [
          ...document.querySelectorAll('.health-mode-controls [role="tab"]'),
        ].find((el) => el.textContent.trim() === label);
        return {
          ok: true,
          ready:
            tab?.getAttribute("aria-selected") === "true" &&
            [
              ...document.querySelectorAll(
                step.period === "daily"
                  ? ".health-daily-comparison"
                  : ".health-rollup-view",
              ),
            ].some(visible),
        };
      }
      case "progress-period": {
        demoChartPresentation();
        const select = demoUnique(".weekly-progress-controls select");
        if (![...select.options].some((o) => o.value === step.period))
          throw Error("Unknown Progress period");
        if (select.value !== step.period) {
          Object.getOwnPropertyDescriptor(
            HTMLSelectElement.prototype,
            "value",
          ).set.call(select, step.period);
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
        break;
      }
      case "progress-period-state": {
        const select = document.querySelector(
          ".weekly-progress-controls select",
        );
        return {
          ok: true,
          ready:
            select?.value === step.period && !demoLoading() && !!demoChartSvg(),
        };
      }
      case "activity-search": {
        const input = demoUnique('.activity-search-field input[type="search"]');
        demoSearchReady = demoWatchSearch(step.text, input);
        if (input.value !== step.text)
          demoInput(input, HTMLInputElement.prototype, step.text);
        break;
      }
      case "activity-search-state":
        return { ok: true, ready: !!demoSearchReady?.() };
      case "cell-mark":
      case "total-mark":
        demoPointsMark(step);
        break;
      case "readout": {
        const { wrapper, init } = demoReadoutPoint(step);
        document.documentElement.setAttribute("data-trainer-demo-readout", "");
        wrapper.dispatchEvent(new MouseEvent("mousemove", init));
        break;
      }
      case "readout-state": {
        const figure = demoAchievement();
        const tooltip = figure.querySelector(".recharts-tooltip-wrapper");
        return {
          ok: true,
          ready:
            document.documentElement.hasAttribute(
              "data-trainer-demo-readout",
            ) &&
            !!tooltip &&
            tooltip.style.visibility !== "hidden" &&
            tooltip.textContent.trim() !== "",
        };
      }
      case "readout-clear": {
        const wrapper = demoAchievement().querySelector(".recharts-wrapper");
        wrapper?.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
        document.documentElement.removeAttribute("data-trainer-demo-readout");
        break;
      }
      case "presentation":
        demoPresentation(step);
        break;
      case "terrain": {
        const button = target(
          `Select section ${step.section}`,
          ".terrain-section-select",
        );
        if (button.getAttribute("aria-pressed") !== "true") demoClick(button);
        await demoPaint();
        if (button.getAttribute("aria-pressed") !== "true")
          throw Error("Terrain selection did not settle");
        const chart = demoUnique('[aria-label="Elevation profile chart"]');
        if (!chart.querySelector('.terrain-selection[width]:not([width="0"])'))
          throw Error("Terrain selection has no elevation highlight");
        demoAlign(chart, demoUnique(demoRegions.activity));
        break;
      }
      case "enlarge": {
        const button = target(
          `Enlarge ${demoWidgetTitles[step.widget]}`,
          ".activity-widget-enlarge",
        );
        demoClick(button);
        await demoPaint();
        break;
      }
      case "enlarge-state": {
        const dialog = [
          ...document.querySelectorAll("dialog.activity-widget-dialog[open]"),
        ];
        return {
          ok: true,
          ready:
            dialog.length === 1 &&
            dialog[0].getAttribute("aria-label") ===
              demoWidgetTitles[step.widget] &&
            !!dialog[0].querySelector(
              ".activity-chart svg, .route-map-svg, .hr-zone-bars",
            ),
        };
      }
      case "route-metric": {
        const button = demoRouteMetricButton(step.metric);
        if (button.getAttribute("aria-disabled") === "true")
          throw Error("Route metric unavailable for this activity");
        demoClick(button);
        await demoPaint();
        break;
      }
      case "route-metric-state": {
        const ready = (() => {
          try {
            return (
              demoRouteMetricButton(step.metric).getAttribute(
                "aria-pressed",
              ) === "true"
            );
          } catch {
            return false;
          }
        })();
        return { ok: true, ready };
      }
      case "map-control": {
        const dialog = demoRouteDialog();
        if (["rotate", "north", "fit"].includes(step.control)) {
          await demoMapOrientation(dialog, step.control);
        } else if (step.control === "two-d" || step.control === "three-d") {
          const label = step.control === "two-d" ? "2D" : "3D";
          const buttons = [
            ...dialog.querySelectorAll(
              '[role="group"][aria-label="Map view"] > button',
            ),
          ].filter(
            (button) => visible(button) && button.textContent.trim() === label,
          );
          if (buttons.length !== 1 || buttons[0].disabled)
            throw Error("Missing or ambiguous demo target");
          demoClick(buttons[0]);
        } else {
          throw Error("Unknown demo map control");
        }
        await demoPaint();
        break;
      }
      case "map-state": {
        const ready = (() => {
          try {
            return demoMapState(step.expect);
          } catch {
            return false;
          }
        })();
        return { ok: true, ready };
      }
      case "enlarge-close": {
        const close = [
          ...document.querySelectorAll(
            "dialog.activity-widget-dialog[open] .activity-widget-header button",
          ),
        ].filter(visible);
        if (close.length !== 1) throw Error("Missing or ambiguous demo target");
        demoClick(close[0]);
        await demoPaint();
        break;
      }
      case "table":
        demoHighlight(step);
        break;
      case "scroll": {
        const pane = demoUnique(demoRegions[step.region]);
        pane.scrollTop = Math.round(
          (pane.scrollHeight - pane.clientHeight) * step.position,
        );
        break;
      }
      case "parallel-chat": {
        const { operation, slot } = step;
        const selector = ".conversation-sidebar .conversation-selector-toggle";
        if (
          observe().view !== "Trainer" ||
          Object.keys(step).sort().join(",") !==
            (operation === "select"
              ? "action,operation,slot"
              : "action,operation")
        )
          throw Error("Parallel chat requires the isolated Trainer");
        const toggle = demoUnique(selector);
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        const history = ".conversation-sidebar .conversation-list";
        const working = [
          ...document.querySelectorAll(
            `${history} .conversation-marker-working`,
          ),
        ].filter(visible).length;
        const unread = [
          ...document.querySelectorAll(
            `${history} .conversation-marker-unread`,
          ),
        ].filter(visible).length;
        switch (operation) {
          case "select": {
            if (!expanded || !Number.isInteger(slot) || slot < 1 || slot > 7)
              throw Error(
                "Select a bounded parallel-chat fixture with history open",
              );
            const title = `Parallel chat ${slot}`;
            const rows = [
              ...document.querySelectorAll(`${history} .conversation-select`),
            ].filter((row) => row.querySelector("span")?.textContent === title);
            if (rows.length !== 1 || !visible(rows[0]) || rows[0].disabled)
              throw Error("Parallel-chat fixture selection unavailable");
            demoClick(rows[0]);
            await waitFor(
              () => rows[0].getAttribute("aria-current") === "true",
              "Selected parallel-chat fixture",
            );
            return parallelChatReply(true);
          }
          case "new":
            if (!expanded) throw Error("History must be open");
            demoClick(target("New chat", ".conversation-sidebar button"));
            await waitFor(
              () =>
                [
                  ...document.querySelectorAll(
                    `${history} .conversation-select[aria-current=true] > span`,
                  ),
                ].some((node) => node.textContent === "New chat"),
              "Selected new chat",
            );
            return parallelChatReply(true);
          case "cancel":
            demoClick(target("Cancel", ".composer-dock button"));
            return parallelChatReply(true);
          case "expand":
          case "collapse":
            if (expanded !== (operation === "expand")) demoClick(toggle);
            return parallelChatReply(true);
          case "held":
            return parallelChatReply(working >= 7 && unread === 0);
          case "mixed":
            return parallelChatReply(working >= 5 && unread === 1);
          case "collapsed-unread":
            return parallelChatReply(
              !expanded &&
                toggle.getAttribute("aria-description") === "Unread replies" &&
                visible(toggle.querySelector(".conversation-toggle-unread")),
            );
          case "cancelled":
            return parallelChatReply(
              !demoUnique(".composer-dock textarea").disabled &&
                [...document.querySelectorAll(".composer-dock button")].some(
                  (button) => name(button) === "Retry" && visible(button),
                ),
            );
          default:
            throw Error("Unknown parallel-chat fixture action");
        }
      }
      case "chat-text":
        demoInput(
          target("Message", ".composer-dock textarea"),
          HTMLTextAreaElement.prototype,
          step.text,
        );
        break;
      case "chat-submit":
        demoChatBefore = new Set(
          document.querySelectorAll(".transcript .chat-message.assistant"),
        );
        demoClick(
          target(
            "Send",
            ".composer-dock .composer-submit-group button.primary-action",
          ),
        );
        break;
      case "chat-pending-state": {
        const pending = [
          ...document.querySelectorAll(
            ".transcript .chat-message.assistant.pending",
          ),
        ].filter(visible);
        const counters = pending[0]?.querySelector(
          '[data-testid="pending-counters"]',
        )?.textContent;
        const succeeded = Number(
          /Tools: (\d+) succeeded/.exec(counters ?? "")?.[1],
        );
        return {
          ok: true,
          ready: pending.length === 1 && succeeded >= 1,
        };
      }
      case "chat-state": {
        const input = demoUnique(".composer-dock textarea");
        const last = [
          ...document.querySelectorAll(
            ".transcript .chat-message.assistant:not(.pending)",
          ),
        ].at(-1);
        return {
          ok: true,
          ready:
            !input.disabled &&
            !!last &&
            !!demoChatBefore &&
            !demoChatBefore.has(last),
        };
      }
      default:
        throw Error("Unsupported demo action");
    }
    await demoPaint();
    return { ok: true };
  }
  async function execute(command) {
    if (!command || typeof command !== "object") throw Error("Invalid command");
    if (
      globalThis.__trainerOrdinaryIsolated &&
      ([
        "debugKey",
        "captureDebug",
        "health",
        "supplement",
        "settings",
      ].includes(command.type) ||
        (command.type === "click" &&
          ["LLM debug traces", "First LLM trace"].includes(command.target)))
    )
      throw Error("Debug disclosure controls unavailable to ordinary mode");
    if (command.type !== "observe" && !observe().hydrated)
      throw Error("Renderer not hydrated");
    switch (command.type) {
      case "observe":
        return observe();
      case "sync": {
        if (Object.keys(command).sort().join(",") !== "action,type")
          throw Error("Unknown Sync fields");
        const panel = document.querySelector(
          '[aria-labelledby="sync-action-heading"]',
        );
        if (
          !visible(panel) ||
          ![
            "observe",
            "start",
            "continue",
            "cancel",
            "refresh",
            "details",
          ].includes(command.action)
        )
          throw Error("Sync unavailable");
        if (command.action === "details") {
          const summaries = [...panel.querySelectorAll("summary")].filter(
            (el) => visible(el) && name(el) === "Technical details",
          );
          if (
            summaries.length !== 1 ||
            summaries[0].parentElement?.tagName !== "DETAILS"
          )
            throw Error("Technical disclosure unavailable");
          summaries[0].click();
        } else if (command.action !== "observe") {
          const labels = {
            start: "Sync now — import latest Garmin data",
            continue: [
              "Continue historical import",
              "Discover older history",
              "Import older data",
            ].find((label) =>
              [...panel.querySelectorAll("button")].some(
                (el) => name(el) === label,
              ),
            ),
            cancel: "Cancel sync",
            refresh: "Refresh import summary",
          };
          const el = target(labels[command.action]);
          if (!el.closest(".sync-view-content"))
            throw Error("Sync-only target required");
          el.click();
        }
        const start = panel.querySelector(
          '[aria-label="Sync now — import latest Garmin data"]',
        );
        const cancel = [...panel.querySelectorAll("button")].find(
          (el) => name(el) === "Cancel sync",
        );
        return {
          ok: true,
          running: panel.dataset.syncRunning === "true",
          paused: panel.dataset.syncKind === "paused",
          completed: panel.dataset.syncKind === "completed",
          failed: panel.dataset.syncKind === "failed",
          startEnabled: !!start && visible(start) && !start.disabled,
          cancelEnabled: !!cancel && visible(cancel) && !cancel.disabled,
          progressStarted: panel.querySelectorAll(".sync-log-entry").length > 0,
        };
      }
      case "demo":
        return demoAction(command.step);
      case "composer":
        return composerAction(command);
      case "conversation":
        return conversationAction(command);
      case "memory":
        return memoryAction(command);
      case "tables":
        return tablesAction(command);
      case "snowRuns":
        return snowAction(command);
      case "terrain":
        return terrainAction(command);
      case "activityLabels":
        return labelsAction(command);
      case "titleMemory":
        return titleMemoryAction(command);
      case "weeklyKpis":
        return weeklyKpiAction(command);
      case "click": {
        if (["LLM debug traces", "First LLM trace"].includes(command.target)) {
          debugSummary(command.target === "First LLM trace").click();
          return { ok: true, action: command.target, trustedInput: false };
        }
        if (!allowedClicks.has(command.target))
          throw Error("Private/unsupported control");
        if (command.target === "Close Profile & data") {
          const buttons = [
            ...document.querySelectorAll(
              ".settings-sheet .sheet-header button",
            ),
          ].filter(visible);
          if (buttons.length !== 1 || buttons[0].disabled)
            throw Error("Profile & data close unavailable");
          buttons[0].click();
        } else {
          target(command.target).click();
        }
        return { ok: true, action: command.target, trustedInput: false };
      }
      case "input":
      case "assert": {
        if (command.target !== "Goals" || !sentinel(command.value))
          throw Error("Private/unsupported input");
        const el = target("Goals", "textarea");
        if (command.type === "assert")
          return {
            ok: el.value === command.value,
            matches: el.value === command.value,
          };
        const setter = Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        ).set;
        setter.call(el, command.value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, action: "Goals input", trustedInput: false };
      }
      case "setViewport": {
        if (!globalThis.__trainerOrdinaryIsolated)
          throw Error("Ordinary isolated mode only");
        await new Promise((resolve) => setTimeout(resolve, 120));
        if (!viewport(command.preset)) throw Error("Viewport not settled");
        return { ok: true, preset: command.preset };
      }
      case "captureView":
      case "inspectView":
        return maskedView(command);
      case "supplement": {
        if (
          Object.keys(command).sort().join(",") !== "action,type" ||
          ![
            ...Object.keys(SUPPLEMENT_HEALTH),
            "health-sleep",
            "activity-summary",
            "activity-laps",
            "activity-laps-end",
            "activity-snow",
            "capture-wide",
            "capture-narrow",
          ].includes(command.action)
        )
          throw Error("Unsupported additional-evidence action");
        if (command.action.startsWith("capture-")) return supplementCapture();
        return command.action.startsWith("health-")
          ? supplementHealth(command.action)
          : supplementActivity(command.action);
      }
      case "health": {
        if (Object.keys(command).sort().join(",") !== "action,type")
          throw Error("Unknown Health fields");
        const labels = {
          daily: "Daily",
          weekly: "Weekly",
          monthly: "Monthly",
          previous: "← Previous 7 days",
          next: "Next 7 days →",
          latest: "Latest 7 days",
        };
        if (Object.hasOwn(labels, command.action)) {
          const panel = document.querySelector(".health-dashboard-panel");
          const el = target(labels[command.action]);
          if (!panel || !panel.contains(el))
            throw Error("Health-only target required");
          el.click();
          return { ok: true, action: command.action, trustedInput: false };
        }
        if (command.action === "sleep") {
          syntheticSleep = false;
          syntheticCalories = false;
          const { card, buttons, expected } = canonicalSleep();
          for (const [index, button] of buttons.entries()) {
            button.dispatchEvent(new Event("pointerover", { bubbles: true }));
            button.focus({ preventScroll: true });
            button.click();
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (
              card.querySelector(".health-rollup-readout")?.textContent !==
              expected[index].readout
            )
              throw Error("Synthetic shared Sleep readout failed");
          }
          const last = expected.findLastIndex((item) => !item.blank);
          buttons[last].click();
          await new Promise((resolve) => setTimeout(resolve, 0));
          syntheticSleep = true;
          return { ok: true, action: command.action, trustedInput: false };
        }
        const authoredRollup =
          syntheticSleep &&
          ["capture-wide", "capture-narrow"].includes(command.action) &&
          healthMode() !== "daily";
        const comparison = authoredRollup ? null : healthComparison();
        if (command.action === "calories") {
          syntheticCalories = false;
          syntheticSleep = false;
          const { card, buttons, expected } = canonicalCalories(comparison);
          for (const [index, button] of buttons.entries()) {
            button.dispatchEvent(new Event("pointerover", { bubbles: true }));
            button.focus({ preventScroll: true });
            button.click();
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (
              card.querySelector(".health-rollup-readout")?.textContent !==
              expected[index].readout
            )
              throw Error("Synthetic shared Calories readout failed");
          }
          syntheticCalories = true;
          return { ok: true, action: command.action, trustedInput: false };
        }
        if (
          command.action === "remember-range" ||
          command.action === "assert-range"
        ) {
          const dates = [
            ...comparison.querySelectorAll(".health-daily-coverage time"),
          ]
            .map((el) => el.dateTime)
            .join(",");
          if (command.action === "remember-range") {
            rememberedHealthRange = dates;
            return { ok: true, remembered: true };
          }
          const matches =
            rememberedHealthRange !== null && rememberedHealthRange === dates;
          return { ok: matches, matches };
        }
        if (!["capture-wide", "capture-narrow"].includes(command.action))
          throw Error("Unsupported Health action");
        restore();
        const style = document.createElement("style");
        style.id = "trainer-smoke-sanitizer";
        revealGarminSourceLabels(
          document.querySelector(".health-dashboard-panel"),
        );
        style.textContent = `body * {visibility:hidden !important}
          [data-smoke-reveal] {visibility:visible !important}
          .health-dashboard-panel, .health-dashboard-header, .health-dashboard-header h1,
          .health-dashboard-header button, .health-mode-controls, .health-mode-controls button,
          .health-daily-actions, .health-daily-actions button, .health-rollup-chart,
          .health-rollup-heading, .health-rollup-heading > strong, .health-rollup-heading > span,
          .health-rollup-plot .recharts-cartesian-grid line,
          .health-rollup-values button, .health-daily-coverage,
          .health-daily-coverage > summary {visibility:visible !important}
          .health-dashboard-panel [role="status"], .health-dashboard-panel #health-daily-help
          {visibility:visible !important; color:transparent !important; text-shadow:none !important; position:relative}
          .health-dashboard-panel #health-daily-range, .health-dashboard-panel [role="status"],
          .health-daily-comparison .health-rollup-readout, .health-daily-comparison .health-rollup-value {position:relative}
          .health-dashboard-panel #health-daily-range::after, .health-dashboard-panel [role="status"]::after,
          .health-daily-comparison .health-rollup-readout::after, .health-daily-comparison .health-rollup-value::after
          {content:"Masked"; visibility:visible !important; position:absolute; inset:0; color:var(--muted)}
          .health-dashboard-panel [role="status"]::after, .health-dashboard-panel #health-daily-help::after
          {content:"Masked"; visibility:visible !important; position:absolute; inset:12px; color:var(--muted)}`;
        if (authoredRollup)
          style.textContent += `
          .health-rollup-browser, .health-rollup-browser button {visibility:visible !important}
          .health-rollup-view .health-rollup-readout, .health-rollup-view .health-rollup-value {position:relative}
          .health-rollup-view .health-rollup-readout::after, .health-rollup-view .health-rollup-value::after
          {content:"Masked"; visibility:visible !important; position:absolute; inset:0; color:var(--muted)}`;
        if (syntheticSleep) {
          const { card, buttons, expected } = canonicalSleep();
          const selected = buttons.findIndex(
            (button) => button.getAttribute("aria-pressed") === "true",
          );
          if (
            selected < 0 ||
            card.querySelector(".health-rollup-readout")?.textContent !==
              expected[selected].readout
          )
            throw Error("Canonical Sleep selection changed");
          style.textContent += `
            .health-sleep-chart .health-sleep-legend,
            .health-sleep-chart .health-sleep-legend > span,
            .health-sleep-chart .health-sleep-legend > span > i,
            .health-sleep-chart .health-rollup-plot svg,
            .health-sleep-chart .recharts-bar-rectangle path,
            .health-sleep-chart .health-rollup-readout,
            .health-sleep-chart .health-rollup-readout > span,
            .health-sleep-chart .health-sleep-breakdown dt,
            .health-sleep-chart .health-sleep-breakdown dd,
            .health-sleep-chart .health-sleep-context,
            .health-sleep-chart button > span {visibility:visible !important}
            .health-sleep-chart .health-rollup-readout::after,
            .health-sleep-chart .health-rollup-value::after {content:none !important}`;
          for (let node = card.parentElement; node; node = node.parentElement) {
            if (
              ["auto", "scroll"].includes(getComputedStyle(node).overflowY) &&
              node.scrollHeight > node.clientHeight
            )
              node.scrollTop +=
                card.getBoundingClientRect().top -
                node.getBoundingClientRect().top -
                8;
          }
        }
        if (syntheticCalories) {
          const { card, buttons, expected } = canonicalCalories(comparison);
          const selected = buttons.findIndex(
            (button) => button.getAttribute("aria-pressed") === "true",
          );
          if (
            selected !== 6 ||
            card.querySelector(".health-rollup-readout")?.textContent !==
              expected[6].readout
          )
            throw Error("Canonical Calories selection changed");
          style.textContent += `
            .health-calories-chart .health-calories-legend,
            .health-calories-chart .health-calories-legend > span,
            .health-calories-chart .health-calories-legend > span > i,
            .health-calories-chart .health-rollup-plot svg,
            .health-calories-chart .recharts-bar-rectangle path,
            .health-calories-chart .health-rollup-readout,
            .health-calories-chart .health-rollup-readout > span,
            .health-calories-chart .health-calories-breakdown dt,
            .health-calories-chart .health-calories-breakdown dd,
            .health-calories-chart button > span {visibility:visible !important}
            .health-calories-chart .health-rollup-readout::after,
            .health-calories-chart .health-rollup-value::after {content:none !important}`;
          for (let node = card.parentElement; node; node = node.parentElement) {
            if (
              ["auto", "scroll"].includes(getComputedStyle(node).overflowY) &&
              node.scrollHeight > node.clientHeight
            )
              node.scrollTop +=
                card.getBoundingClientRect().top -
                node.getBoundingClientRect().top -
                8;
          }
        }
        document.head.append(style);
        const result = {
          ok: true,
          boundary: "geometry-preserving masked actual Daily Health comparison",
        };
        if (authoredRollup) return result;
        const panel = comparison.closest(".health-dashboard-panel");
        const maskedText = [
          ["status", '[role="status"]'],
          ["help", "#health-daily-help"],
        ].flatMap(([box, selector]) => {
          const nodes = panel.querySelectorAll(selector);
          if (nodes.length !== 1) return [];
          const { color, textShadow } = getComputedStyle(nodes[0]);
          return [{ box, color, textShadow }];
        });
        return { ...result, maskedText };
      }
      case "debugKey": {
        if (!["Enter", "Space"].includes(command.key))
          throw Error("Unsupported disclosure key");
        const summary = debugSummary();
        nativeKeyReceived = false;
        summary.addEventListener(
          "keydown",
          (event) => {
            nativeKeyReceived = event.isTrusted && event.target === summary;
          },
          { once: true },
        );
        summary.focus({ preventScroll: true });
        if (document.activeElement !== summary)
          throw Error("Disclosure focus failed");
        return { ok: true, readyForNativeKey: true };
      }
      case "captureDebug": {
        requireSyntheticDebug();
        restore();
        const style = document.createElement("style");
        style.id = "trainer-smoke-sanitizer";
        style.textContent = `body * {visibility:hidden !important} .llm-debug-card {position:fixed !important; top:24px !important; left:24px !important; width:800px !important; z-index:2147483647 !important; background:#1f1a28 !important} .llm-debug-card, .llm-debug-card * {visibility:visible !important}`;
        document.head.append(style);
        return {
          ok: true,
          boundary: "sanitized actual synthetic LLM disclosure subtree",
        };
      }
      case "capture": {
        if (globalThis.__trainerOrdinaryIsolated)
          throw Error("Legacy capture unavailable");
        const el = target("Goals", "textarea");
        if (!sentinel(el.value) || !observe().profileSaved)
          throw Error("Capture requires saved synthetic Goals");
        restore();
        const style = document.createElement("style");
        style.id = "trainer-smoke-sanitizer";
        style.textContent = `body * {visibility:hidden !important} .profile-settings-card {display:block !important; position:fixed !important; top:24px !important; left:24px !important; width:800px !important; z-index:2147483647 !important; background:white !important} .profile-settings-card>summary, .profile-settings-card>summary *, .profile-settings-card label:has([aria-label="Goals"]), .profile-settings-card [aria-label="Goals"], .profile-settings-card .button-row, .profile-settings-card .button-row * {visibility:visible !important}`;
        document.head.append(style);
        return { ok: true, boundary: "sanitized actual Profile Goals subtree" };
      }
      default:
        throw Error("Unsupported command");
    }
  }
  globalThis.__trainerSmoke = async (request) => {
    const ordinaryChatCapture =
      (request.command?.type === "captureView" ||
        request.command?.type === "inspectView") &&
      request.command.view === "ordinary-chat";
    if (ordinaryChatCapture) ordinaryChatCaptureStage = "admission";
    let result;
    try {
      result = await execute(request.command);
    } catch {
      restore();
      result = {
        ok: false,
        error:
          request.command?.type === "conversation"
            ? `Conversation action failed at ${conversationStage}`
            : request.command?.type === "memory" ||
                request.command?.view === "memory"
              ? `Memory action failed at ${memoryStage}`
              : ordinaryChatCapture
                ? `Ordinary chat capture failed at ${ordinaryChatCaptureStage}`
                : "Rendered command refused or failed",
      };
    }
    try {
      await globalThis.__TAURI_INTERNALS__.invoke("smoke_result", {
        runId: request.expectedRunId,
        requestId: request.requestId,
        boot: request.expectedBoot ?? null,
        result,
      });
      globalThis.__trainerSmokeResultStatus = "completed";
    } catch (error) {
      const message = String(error);
      globalThis.__trainerSmokeResultStatus = message.includes("not allowed")
        ? "permission-refused"
        : message.includes("not found")
          ? "command-not-found"
          : message.includes("Wrong renderer")
            ? "renderer-identity-refused"
            : "result-refused";
      restore();
    }
  };
})();

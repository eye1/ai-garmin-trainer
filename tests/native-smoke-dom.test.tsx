// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, createRef } from "react";
import { stubJsdomChartSize } from "./jsdom-chart-size";
import { SyncView } from "../src/app/dashboard/sync-view";
import { SettingsView } from "../src/app/dashboard/settings-view";
import { TerrainTable } from "../src/app/dashboard/terrain-table";
import { useTerrainTuning } from "../src/app/dashboard/use-terrain-tuning";
import { TERRAIN_TUNING_DEFAULTS } from "../src/lib/analytics/terrain-tuning";
import { analyzeTerrainSections } from "../src/lib/analytics/terrain-sections";
import { emptySyncRun } from "../src/app/dashboard/contracts";
import { AssistantContent } from "../src/app/dashboard/markdown";
import { simpleTableFixture, tableFixture } from "../scripts/ci/table-fixture";
import { HealthDashboardView } from "../src/app/dashboard/health-metrics";
import { ModelSettingsCard } from "../src/app/dashboard/model-settings-card";
import { useModelSettings } from "../src/app/dashboard/use-model-settings";
import { useChatChannel } from "../src/app/dashboard/use-chat-channel";
import { modelSettingsSnapshot } from "../src/lib/model-settings/policy";
import type { HealthDashboardDay } from "../src/app/dashboard/contracts";
import { WeeklyKpiScorecard } from "../src/app/dashboard/weekly-kpi-scorecard";
import { authoredAssessedLatestKpis } from "./kpi-fixture";
import type { HealthSupplements } from "../src/lib/local-data/supplement-contracts";
const tableProse =
  "Synthetic evidence describes duration and partial credit with explicit limitations; descriptive prose should wrap at word boundaries.";
import { projectKpis } from "../src/lib/weekly/kpis";
import { WeeklyPlanView } from "../src/app/dashboard/weekly-plan-view";
import { useWeeklyFeature } from "../src/app/dashboard/use-weekly";
import {
  addDays,
  progressPeriodRange,
  weeklyCalendar,
} from "../src/lib/weekly/calendar";

declare global {
  interface Window {
    __trainerSmoke: (request: unknown) => Promise<void>;
    __trainerSmokeRestore: () => void;
    __trainerOrdinaryIsolated?: { runId: string };
  }
}
const smoke = window;
const invoke = vi.fn(async (_command: string, _args: unknown) => {});
const source = readFileSync("src-tauri/debug/smoke.js", "utf8");
const sentinel = "T0231-smoke-unit";
async function command(command: unknown) {
  if (
    command &&
    typeof command === "object" &&
    "type" in command &&
    [
      "tables",
      "titleMemory",
      "weeklyKpis",
      "setViewport",
      "captureView",
    ].includes(String(command.type))
  )
    return commandWithoutSleeping(command);
  await act(async () => {
    await smoke.__trainerSmoke({
      requestId: "request",
      expectedRunId: "run",
      command,
    });
  });
  return invoke.mock.calls.at(-1)?.[1] as {
    result: { ok: boolean; [key: string]: unknown };
  };
}
beforeEach(() => {
  invoke.mockReset();
  delete smoke.__trainerOrdinaryIsolated;
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: { invoke },
    configurable: true,
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    function (this: HTMLElement) {
      const closed = this.closest("details:not([open])");
      return (closed &&
      this !== closed &&
      this.closest("summary")?.parentElement !== closed
        ? []
        : [{ width: 10 }]) as unknown as DOMRectList;
    },
  );
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((node, pseudo) =>
    pseudo
      ? ({ content: "none", backgroundImage: "none" } as CSSStyleDeclaration)
      : computed(node),
  );
  const marker = document.createElement("section");
  marker.setAttribute("aria-label", "AI trainer dashboard");
  marker.setAttribute("data-renderer-ready", "true");
  document.body.append(marker);
  window.eval(readFileSync("src-tauri/debug/capture-mask.js", "utf8"));
  window.eval(source);
});
afterEach(() => {
  cleanup();
  smoke.__trainerSmokeRestore();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function ProfileMaskFixture() {
  return (
    <SettingsView
      closeSettingsSheet={() => {}}
      settingsCloseRef={createRef()}
      isProfileDirty={false}
      profileSaveState="saved"
      profileSummary="Profile saved"
      profileMessage="private profile message"
      profileFields={{
        goals: sentinel,
        sports: "private sports",
        constraints: "private constraints",
      }}
      updateProfileField={() => {}}
      profileControlsDisabled={false}
      runInBackground={() => {}}
      saveProfile={async () => {}}
      loadProfile={async () => {}}
      deleteData={async () => {}}
      athleteBaselineMessage="private imported facts"
      athleteBaseline={null}
      bodyMetricsMessage="private body metrics"
      bodyMetrics={null}
      llmDebugTracesEnabled={true}
      debugTraceMessages={[]}
      diagnosticsOpen={false}
      setDiagnosticsOpen={() => {}}
      status={{ kind: "idle", message: "" }}
    />
  );
}

function DebugFixture() {
  return (
    <aside className="settings-sheet">
      <details className="settings-card llm-debug-card">
        <summary>
          LLM debug traces <span>2 assistant turns</span>
        </summary>
        <p>
          Local developer diagnostics are enabled by application policy. Traces
          may include private normalized Garmin/chat/tool context; keep them
          local and out of screenshots or support artifacts.
        </p>
        <div className="debug-trace-list">
          <details className="debug-trace-item">
            <summary>
              {new Date(1000).toLocaleString()} — T0243 synthetic trace
            </summary>
            <pre>
              {JSON.stringify(
                {
                  schemaVersion: 1,
                  finalAnswer: "T0243 synthetic diagnostic only",
                },
                null,
                2,
              )}
            </pre>
          </details>
          <details className="debug-trace-item">
            <summary>
              {new Date(0).toLocaleString()} — T0243 synthetic missing trace
            </summary>
            <p>No debug trace captured for this assistant message.</p>
          </details>
        </div>
      </details>
    </aside>
  );
}

const footerOptions = [
  {
    id: "entry_footer_long",
    provider: "ollama" as const,
    modelId: "T0246/Long-local-model-name:exact-tag",
    displayName:
      "T0246 long descriptive local model selection for narrow composer footer",
    label: "ollama / T0246/Long-local-model-name:exact-tag",
    available: true,
  },
  {
    id: "entry_footer_other",
    provider: "ollama" as const,
    modelId: "T0246/Alternate:Tag",
    displayName: "T0246 alternate",
    label: "ollama / T0246/Alternate:Tag",
    available: true,
  },
];
function composerFixture(eligibility?: "mixed" | "empty", preview = false) {
  const posts = vi.fn();
  let preference: string | null = eligibility ? "entry_hidden_0" : null;
  const cloud = ["openai", "openai", "deepseek", "openrouter"].map(
    (provider, index) => ({
      id: `entry_hidden_${index}`,
      provider: provider as "openai" | "deepseek" | "openrouter",
      modelId: `T0253/Absent:${index}`,
      label: `${provider} / T0253/Absent:${index}`,
      available: false,
    }),
  );
  const options = eligibility
    ? [...(eligibility === "empty" ? [] : footerOptions), ...cloud]
    : footerOptions;
  const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== "PATCH") posts();
    if (init?.method === "PATCH")
      preference = JSON.parse(String(init.body)).modelId;
    const body = modelSettingsSnapshot(
      preference
        ? { version: 1, status: "selected", entryId: preference }
        : { version: 1, status: "unselected" },
      {
        catalog: { version: 1, entries: options, defaultEntryId: null },
        configured: {
          openai: false,
          deepseek: false,
          anthropic: false,
          openrouter: false,
          ollama: true,
        },
      },
    );
    return Promise.resolve(new Response(JSON.stringify(body)));
  });
  vi.stubGlobal("fetch", fetcher);
  function Fixture() {
    const model = useModelSettings(true);
    const [draft, setDraft] = useState("");
    const [streaming, setStreaming] = useState(false);
    const chatChannel = useChatChannel();
    async function send() {
      if (!preview) return posts();
      setStreaming(true);
      setDraft("");
      const turn = chatChannel.start(crypto.randomUUID(), draft, {
        conversationId: "preview",
        disconnected: () => setStreaming(false),
        event: (event) => {
          if (event.type === "done" || event.type === "error")
            setStreaming(false);
        },
      });
      await turn.started;
    }
    return (
      <>
        <div className="transcript">private copied transcript</div>
        <div className="composer-dock">
          <textarea
            aria-label="Message"
            value={draft}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onChange={(event) => setDraft(event.currentTarget.value)}
          />
          <div className="composer-actions">
            {streaming ? <button>Cancel</button> : null}
            <div className="composer-submit-group">
              <ModelSettingsCard modelSettings={model} />
              <button
                disabled={!draft || streaming}
                onClick={() => {
                  send().catch(posts);
                }}
              >
                {streaming ? "Streaming…" : "Send"}
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }
  render(<Fixture />);
  return { fetcher, posts };
}

describe("native-installed rendered smoke boundary", () => {
  it("drives only visible Sync semantics, rejects duplicate/private inputs and returns booleans", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    function Fixture() {
      const [running, setRunning] = useState(false);
      const [paused, setPaused] = useState(false);
      return (
        <div className="sync-view-content">
          <section
            aria-labelledby="sync-action-heading"
            data-sync-running={running}
            data-sync-kind={paused ? "paused" : "idle"}
          >
            <button
              aria-label="Sync now — import latest Garmin data"
              disabled={running}
              onClick={() => {
                setRunning(true);
                setPaused(false);
              }}
            >
              Sync latest
            </button>
            <button disabled={running} onClick={() => setRunning(true)}>
              Continue historical import
            </button>
            <details>
              <summary>Technical details</summary>
              <pre>Private diagnostic canary</pre>
            </details>
            {running && (
              <button
                onClick={() => {
                  setRunning(false);
                  setPaused(true);
                }}
              >
                Cancel sync
              </button>
            )}
            <pre className="sync-log">
              <span className="sync-log-entry">Synthetic progress only</span>
            </pre>
          </section>
          <button>Refresh import summary</button>
        </div>
      );
    }
    render(<Fixture />);
    expect((await command({ type: "sync", action: "details" })).result.ok).toBe(
      true,
    );
    expect(document.querySelector("details")?.open).toBe(true);
    expect(
      (await command({ type: "sync", action: "details", value: "private" }))
        .result.ok,
    ).toBe(false);
    expect((await command({ type: "sync", action: "start" })).result.ok).toBe(
      true,
    );
    expect(
      (await command({ type: "sync", action: "observe" })).result,
    ).toMatchObject({
      running: true,
      cancelEnabled: true,
      startEnabled: false,
      progressStarted: true,
    });
    expect((await command({ type: "sync", action: "start" })).result.ok).toBe(
      false,
    );
    expect((await command({ type: "sync", action: "cancel" })).result.ok).toBe(
      true,
    );
    expect(
      (await command({ type: "sync", action: "observe" })).result,
    ).toMatchObject({ paused: true, running: false, startEnabled: true });
    expect(
      (await command({ type: "sync", action: "continue", value: "secret" }))
        .result.ok,
    ).toBe(false);
    expect((await command({ type: "sync", action: "auth" })).result.ok).toBe(
      false,
    );
    expect(
      (await command({ type: "sync", action: "continue" })).result.ok,
    ).toBe(true);
    for (const value of Object.values(
      (await command({ type: "sync", action: "observe" })).result,
    ))
      expect(typeof value).toBe("boolean");
  });
  it("targets the single visible Discover older history control and masks its scope dates", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    const discover = vi.fn();
    render(
      <div className="sync-view-active">
        <section className="sync-view-panel">
          <div className="sync-view-content">
            <section aria-labelledby="sync-action-heading">
              <h2 id="sync-action-heading">Run Garmin sync</h2>
              <button aria-label="Sync now — import latest Garmin data">
                Sync latest
              </button>
              <button onClick={discover}>Discover older history</button>
              <p className="helper-text sync-history-scope">
                Saved progress stopped at 2024-06-01-canary.
              </p>
              <p className="sync-current-status">Latest refresh finished.</p>
              <details>
                <summary>Technical details</summary>
                <p>Saved scope: private-scope-canary</p>
              </details>
            </section>
          </div>
        </section>
      </div>,
    );
    expect(
      (await command({ type: "sync", action: "continue" })).result.ok,
    ).toBe(true);
    expect(discover).toHaveBeenCalledOnce();
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(true);
    expect(
      getComputedStyle(screen.getByText("Discover older history")).visibility,
    ).toBe("visible");
    expect(
      getComputedStyle(screen.getByText(/2024-06-01-canary/)).visibility,
    ).toBe("hidden");
    expect(
      getComputedStyle(screen.getByText(/private-scope-canary/)).visibility,
    ).toBe("hidden");
  });
  it("reveals only closed Auto-sync copy and keeps the due time private", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    const dateTime = "2026-11-20T13:00:00Z";
    const time = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(dateTime));
    const view = (status: React.ReactNode, work?: string) => (
      <div className="sync-view-active">
        <section className="sync-view-panel">
          <div className="sync-view-content">
            <section aria-labelledby="sync-action-heading">
              <h2 id="sync-action-heading">Run Garmin sync</h2>
              <p className="helper-text sync-auto-status">{status}</p>
              {work && <p className="sync-work-status">{work}</p>}
            </section>
          </div>
        </section>
      </div>
    );
    const waiting = "Auto-sync waiting: history import not finished";
    const { rerender } = render(view(waiting));
    const capture = () =>
      command({ type: "captureView", view: "sync", preset: "wide" });
    expect((await capture()).result.ok).toBe(true);
    expect(getComputedStyle(screen.getByText(waiting)).visibility).toBe(
      "visible",
    );
    rerender(
      view(
        <>
          <span>Auto-sync on · next after</span>{" "}
          <time dateTime={dateTime}>{time}</time>
        </>,
      ),
    );
    expect((await capture()).result.ok).toBe(true);
    expect(
      getComputedStyle(screen.getByText("Auto-sync on · next after"))
        .visibility,
    ).toBe("visible");
    expect(getComputedStyle(screen.getByText(time)).visibility).toBe("hidden");
    const retryNote =
      "Saved progress is retained. Auto-sync will retry, or run Sync latest now.";
    rerender(
      view(
        <>
          <span>Auto-sync on · retry after</span>{" "}
          <time dateTime={dateTime}>{time}</time>
        </>,
        retryNote,
      ),
    );
    expect((await capture()).result.ok).toBe(true);
    expect(
      getComputedStyle(screen.getByText("Auto-sync on · retry after"))
        .visibility,
    ).toBe("visible");
    expect(getComputedStyle(screen.getByText(time)).visibility).toBe("hidden");
    expect(getComputedStyle(screen.getByText(retryNote)).visibility).toBe(
      "visible",
    );
    rerender(view("Auto-sync on · retry due now", retryNote));
    expect((await capture()).result.ok).toBe(true);
    expect(
      getComputedStyle(screen.getByText("Auto-sync on · retry due now"))
        .visibility,
    ).toBe("visible");
    rerender(
      view("Auto-sync on · retry due now", `${retryNote} private-canary`),
    );
    expect((await capture()).result.ok).toBe(false);
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    rerender(view("Auto-sync waiting: private-canary"));
    expect((await capture()).result.ok).toBe(false);
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
  });
  it("bounds the streaming preview to the synthetic draft/catalog, restores fetch and never posts to the backend", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    const { fetcher, posts } = composerFixture(undefined, true);
    await screen.findByRole("option", { name: footerOptions[0].label });
    expect(
      (await command({ type: "composer", action: "preview-stream" })).result.ok,
    ).toBe(false);
    await command({ type: "composer", action: "draft" });
    await command({ type: "composer", action: "choose" });
    await waitFor(() =>
      expect(screen.queryByText("Saving model setting…")).toBeNull(),
    );
    await command({ type: "composer", action: "preview-stream" });
    await screen.findByRole("button", { name: "Streaming…" });
    expect(
      (await command({ type: "composer", action: "observe" })).result
        .streamingPreview,
    ).toBe(true);
    expect(
      (await command({ type: "composer", action: "preview-stream" })).result.ok,
    ).toBe(false);
    expect(posts).not.toHaveBeenCalled();
    await expect(fetch("/api/profile", { method: "POST" })).rejects.toThrow(
      "Preview cannot mutate backend",
    );
    await expect(
      fetch("/api/chat", {
        method: "POST",
        body: JSON.stringify({ message: "private", stream: true }),
      }),
    ).rejects.toThrow("Synthetic preview only");
    await command({ type: "composer", action: "preview-reset" });
    await screen.findByRole("button", { name: "Send" });
    expect(globalThis.fetch).toBe(fetcher);
    expect(
      (await command({ type: "composer", action: "preview-reset" })).result.ok,
    ).toBe(false);
  });
  it("drives fixed actual model owner explicit selection and synthetic draft/keys, returning only booleans and masking all copied content", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const isText = this.tagName === "TEXTAREA";
        const left = isText ? 100 : this.tagName === "SELECT" ? 500 : 730;
        const width = isText ? 800 : this.tagName === "SELECT" ? 220 : 80;
        const top = isText ? 500 : 610;
        return {
          left,
          right: left + width,
          top,
          bottom: top + 40,
          width,
          height: 40,
        } as DOMRect;
      },
    );
    const { fetcher, posts } = composerFixture();
    await waitFor(() =>
      expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(
        false,
      ),
    );
    expect(
      (await command({ type: "composer", action: "draft" })).result
        .draftMatches,
    ).toBe(true);
    expect(
      (await command({ type: "composer", action: "keys" })).result.keysNoSend,
    ).toBe(true);
    await command({ type: "composer", action: "choose" });
    await screen.findByText(
      /ollama \/ T0246\/Long-local-model-name:exact-tag/,
      { selector: "span" },
    );
    const observed = (await command({ type: "composer", action: "observe" }))
      .result;
    for (const key of [
      "modelReady",
      "singleControl",
      "footerOrder",
      "fitsViewport",
      "draftMatches",
      "textareaStable",
      "savedChoice",
      "keysNoSend",
    ])
      expect(observed[key]).toBe(true);
    expect(JSON.stringify(observed)).not.toMatch(
      /private|exact-tag|T0246-composer-unit/,
    );
    expect(
      (await command({ type: "captureView", view: "composer", preset: "wide" }))
        .result.ok,
    ).toBe(true);
    expect(
      getComputedStyle(screen.getByText("private copied transcript"))
        .visibility,
    ).toBe("hidden");
    expect(getComputedStyle(screen.getByRole("combobox")).visibility).toBe(
      "visible",
    );
    expect(
      getComputedStyle(screen.getByRole("textbox", { name: "Message" }))
        .visibility,
    ).toBe("visible");
    expect(
      document.getElementById("trainer-smoke-sanitizer")?.textContent,
    ).not.toMatch(/position|display|width|height/);
    smoke.__trainerSmokeRestore();
    expect(
      (await command({ type: "composer", action: "reset" })).result.ok,
    ).toBe(false);
    expect(
      (await command({ type: "composer", action: "observe" })).result
        .savedChoice,
    ).toBe(true);
    expect(
      fetcher.mock.calls
        .filter(([, init]) => init?.method === "PATCH")
        .map(([, init]) => init?.body),
    ).toEqual(['{"modelId":"entry_footer_long"}']);
    expect(posts).not.toHaveBeenCalled();
  });
  it.each(["mixed", "empty"] as const)(
    "proves %s eligible choices with unavailable explicit selection, finite actions and exact sanitized warnings",
    async (eligibility) => {
      smoke.__trainerOrdinaryIsolated = { runId: "unit" };
      vi.stubGlobal("innerWidth", 1280);
      vi.stubGlobal("innerHeight", 850);
      const { fetcher, posts } = composerFixture(eligibility);
      await screen.findByText(
        "Provider key is not configured. Save in native Settings and confirm live application; retry availability.",
      );
      let observed = (await command({ type: "composer", action: "observe" }))
        .result;
      expect(observed).toMatchObject({
        ok: true,
        catalogKnown: true,
        unavailableChoice: true,
        noEligibleChoices: eligibility === "empty",
        modelReady: eligibility !== "empty",
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(
        (await command({ type: "composer", action: "draft" })).result
          .draftMatches,
      ).toBe(true);
      if (eligibility === "empty") {
        for (const action of ["choose", "keys"])
          expect((await command({ type: "composer", action })).result.ok).toBe(
            false,
          );
      } else {
        expect(
          (await command({ type: "composer", action: "keys" })).result
            .keysNoSend,
        ).toBe(true);
      }
      expect(
        (
          await command({
            type: "captureView",
            view: "composer",
            preset: "wide",
          })
        ).result.ok,
      ).toBe(true);
      expect(getComputedStyle(screen.getByRole("alert")).visibility).toBe(
        "visible",
      );
      expect(
        getComputedStyle(screen.getByText("private copied transcript"))
          .visibility,
      ).toBe("hidden");
      if (eligibility === "empty")
        expect(
          getComputedStyle(screen.getByText(/No available entries/)).visibility,
        ).toBe("visible");
      smoke.__trainerSmokeRestore();
      if (eligibility === "mixed") {
        await command({ type: "composer", action: "choose" });
        await screen.findByText(
          /ollama \/ T0246\/Long-local-model-name:exact-tag/,
          { selector: "span" },
        );
      }
      expect(
        (await command({ type: "composer", action: "reset" })).result.ok,
      ).toBe(false);
      observed = (await command({ type: "composer", action: "observe" }))
        .result;
      expect(observed.unavailableChoice).toBe(eligibility === "empty");
      expect(observed.noEligibleChoices).toBe(eligibility === "empty");
      expect(JSON.stringify(observed)).not.toMatch(
        /Absent|private|entry_hidden/,
      );
      expect(posts).not.toHaveBeenCalled();
      expect(
        fetcher.mock.calls
          .filter(([, init]) => init?.method === "PATCH")
          .map(([, init]) => init?.body),
      ).toEqual(
        eligibility === "empty" ? [] : ['{"modelId":"entry_footer_long"}'],
      );
      const select = screen.getByRole("combobox") as HTMLSelectElement;
      select.options[0].textContent = "private unknown placeholder";
      expect(
        (
          await command({
            type: "captureView",
            view: "composer",
            preset: "wide",
          })
        ).result.ok,
      ).toBe(false);
      expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
      expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    },
  );
  it("refuses composer privileges, unknown/extra/private values, copied drafts/catalog captures and non-Trainer surfaces", async () => {
    expect(
      (await command({ type: "composer", action: "draft" })).result.ok,
    ).toBe(false);
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    const { posts, fetcher } = composerFixture();
    await waitFor(() =>
      expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(
        false,
      ),
    );
    for (const action of [
      "send",
      "cancel",
      "login",
      "select",
      "capture",
      "eval",
    ])
      expect((await command({ type: "composer", action })).result.ok).toBe(
        false,
      );
    for (const extra of [
      { value: "private" },
      { selector: "textarea" },
      { modelId: "entry_private" },
      { key: "Enter" },
    ])
      expect(
        (await command({ type: "composer", action: "choose", ...extra })).result
          .ok,
      ).toBe(false);
    const textarea = screen.getByRole("textbox", {
      name: "Message",
    }) as HTMLTextAreaElement;
    textarea.value = "private preexisting draft";
    expect(
      (await command({ type: "composer", action: "draft" })).result.ok,
    ).toBe(false);
    expect(
      (await command({ type: "captureView", view: "composer", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    textarea.value = "";
    await command({ type: "composer", action: "draft" });
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    select.options[1].textContent = "private unexpected model label";
    expect(
      (await command({ type: "composer", action: "choose" })).result.ok,
    ).toBe(false);
    expect(
      (await command({ type: "captureView", view: "composer", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    const aside = document.createElement("aside");
    aside.className = "settings-sheet";
    document.body.append(aside);
    expect(
      (await command({ type: "composer", action: "observe" })).result.ok,
    ).toBe(false);
    expect(posts).not.toHaveBeenCalled();
    expect(
      fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH"),
    ).toHaveLength(0);
  });
  it("ordinary mode rejects debug disclosure, Health and Settings controls and observations", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    const click = vi.fn();
    render(
      <>
        <DebugFixture />
        <section className="health-dashboard-panel">
          <button onClick={click}>Daily</button>
          <table className="health-daily-matrix">
            <thead>
              <tr>
                {Array.from({ length: 7 }, (_, i) => (
                  <th key={i}>
                    <time dateTime="2026-01-01">private date</time>
                  </th>
                ))}
              </tr>
            </thead>
          </table>
        </section>
      </>,
    );
    const observed = (await command({ type: "observe" })).result;
    for (const key of [
      "llmDebug",
      "healthMode",
      "healthReady",
      "healthMissingRecord",
      "healthPartialRecord",
      "healthPreviousEnabled",
      "healthNextEnabled",
      "healthLatestEnabled",
    ])
      expect(observed[key]).toBeUndefined();
    for (const request of [
      { type: "click", target: "LLM debug traces" },
      { type: "click", target: "First LLM trace" },
      { type: "debugKey", key: "Enter" },
      { type: "captureDebug" },
      { type: "health", action: "daily" },
      { type: "health", action: "calories" },
      { type: "health", action: "remember-range" },
      { type: "health", action: "capture-wide" },
      { type: "settings", action: "open" },
    ])
      expect((await command(request)).result.ok).toBe(false);
    expect(click).not.toHaveBeenCalled();
    expect((document.querySelector("details") as HTMLDetailsElement).open).toBe(
      false,
    );
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
  });
  it("denies ordinary viewport/capture controls in legacy mode or wrong view/preset", async () => {
    expect(
      (await command({ type: "setViewport", preset: "wide" })).result.ok,
    ).toBe(false);
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    expect(
      (await command({ type: "captureView", view: "setup", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(
      (
        await command({
          type: "captureView",
          view: "trainer",
          preset: "arbitrary",
        })
      ).result.ok,
    ).toBe(false);
    expect((await command({ type: "capture" })).result.ok).toBe(false);
  });
  it("shows only fixed auto-sync notice copy and masks the recorded date", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    render(
      <div className="auto-sync-stopped-notice">
        <span>
          Auto-sync stopped: Garmin did not accept this key. No successful sync
          since <time>private date</time>.
        </span>
        <button>Open Sync</button>
        <button>×</button>
      </div>,
    );
    const capture = () =>
      command({ type: "captureView", view: "trainer", preset: "wide" });
    expect((await capture()).result.ok).toBe(true);
    expect(getComputedStyle(screen.getByText("private date")).visibility).toBe(
      "hidden",
    );
    expect(
      getComputedStyle(screen.getByRole("button", { name: "Open Sync" }))
        .visibility,
    ).toBe("visible");
    smoke.__trainerSmokeRestore();
    screen.getByRole("button", { name: "Open Sync" }).textContent =
      "private button text";
    expect((await capture()).result.ok).toBe(false);
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
  });
  it.each(["auth", "network", "rate-limit", "connector"] as const)(
    "reveals only actual closed %s connection guidance and refuses private substitutions",
    async (recovery) => {
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(24, 300, 300, 150),
      );
      smoke.__trainerOrdinaryIsolated = { runId: "unit" };
      vi.stubGlobal("innerWidth", 1280);
      vi.stubGlobal("innerHeight", 850);
      render(
        <div className="sync-view-active">
          <SyncView
            closeSyncView={vi.fn()}
            syncCloseRef={createRef()}
            runInBackground={vi.fn()}
            syncNow={vi.fn(async () => {})}
            isSyncing={false}
            syncRun={{
              ...emptySyncRun,
              kind: "failed",
              recovery,
              failureSummary: "private failure hidden",
            }}
            syncLogRef={createRef()}
            importSummary={null}
            verifyConnection={vi.fn(async () => {})}
            refreshSummary={vi.fn(async () => {})}
            detailGarminId=""
            setDetailGarminId={vi.fn()}
            backfillDetail={vi.fn(async () => {})}
            refreshDetailCoverage={vi.fn(async () => {})}
            status={{ kind: "idle", message: "" }}
          />
        </div>,
      );
      const help = screen.getByRole("region", {
        name: "Garmin connection help",
      });
      help.parentElement!.scrollTop = 30;
      help.scrollIntoView = vi.fn(() => {
        help.parentElement!.scrollTop = 80;
      });
      expect(help).toBeTruthy();
      expect(
        (await command({ type: "captureView", view: "sync", preset: "wide" }))
          .result.ok,
      ).toBe(true);
      expect(getComputedStyle(help.querySelector("p")!).visibility).toBe(
        "visible",
      );
      expect(
        getComputedStyle(screen.getByText("private failure hidden")).visibility,
      ).toBe("hidden");
      smoke.__trainerSmokeRestore();
      expect(help.parentElement!.scrollTop).toBe(30);
      if (recovery === "network") {
        const status = document.createElement("p");
        status.className = "sync-auto-status";
        status.textContent = "Auto-sync on · retry due now";
        document
          .querySelector('[aria-labelledby="sync-action-heading"]')!
          .append(status);
        expect(
          (await command({ type: "captureView", view: "sync", preset: "wide" }))
            .result.ok,
        ).toBe(true);
        expect(help.scrollIntoView).toHaveBeenCalledTimes(1);
        expect(help.parentElement!.scrollTop).toBe(30);
        expect(getComputedStyle(help.querySelector("p")!).visibility).toBe(
          "hidden",
        );
        expect(getComputedStyle(status).visibility).toBe("visible");
        smoke.__trainerSmokeRestore();
      }
      help.querySelector("p")!.textContent = "private-path-canary key rejected";
      expect(
        (await command({ type: "captureView", view: "sync", preset: "wide" }))
          .result.ok,
      ).toBe(false);
      expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    },
  );
  it("reveals only closed static Sync action state, never cursor values or substituted diagnostics", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    render(
      <div className="sync-view-active">
        <section className="sync-view-panel">
          <div className="sync-view-header">
            <h1>Sync</h1>
          </div>
          <div className="sync-view-content">
            <section aria-labelledby="sync-action-heading">
              <p>
                <span className="sync-history-status">
                  Older history needs attention.
                </span>
                <span className="sync-next-target">Private cursor canary</span>
                <span className="sync-history-boundary">
                  Private date canary
                </span>
              </p>
              <p className="sync-current-status">Latest refresh finished.</p>
              <p className="sync-counts">
                6 activity records processed · 14 health dates refreshed
              </p>
              <details>
                <summary>Technical details</summary>
                <pre>Private log canary</pre>
              </details>
            </section>
          </div>
        </section>
      </div>,
    );
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(true);
    const status = document.querySelector(".sync-history-status")!;
    expect(getComputedStyle(status).visibility).toBe("visible");
    const current = document.querySelector(".sync-current-status")!;
    expect(getComputedStyle(current).visibility).toBe("visible");
    expect(
      getComputedStyle(document.querySelector(".sync-counts")!).visibility,
    ).toBe("hidden");
    expect(
      getComputedStyle(screen.getByText("Private cursor canary")).visibility,
    ).toBe("hidden");
    expect(
      getComputedStyle(screen.getByText("Private log canary")).visibility,
    ).toBe("hidden");
    smoke.__trainerSmokeRestore();
    status.textContent =
      "Recheck the last discovery window without losing imported data.";
    current.textContent = "Syncing…";
    const cue = document.createElement("span");
    cue.className = "sync-busy-cue";
    cue.setAttribute("aria-hidden", "true");
    current.prepend(cue);
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(true);
    expect(getComputedStyle(cue).visibility).toBe("visible");
    expect(getComputedStyle(status).visibility).toBe("visible");
    expect(
      getComputedStyle(screen.getByText("Private date canary")).visibility,
    ).toBe("hidden");
    smoke.__trainerSmokeRestore();
    current.lastChild!.textContent = "Fetching activity details…";
    const warning = document.createElement("p");
    warning.className = "sync-work-status";
    warning.textContent =
      "Cancelled. Saved progress is retained. Refresh summary, then explicitly sync or continue saved history.";
    current.parentElement!.append(warning);
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(true);
    expect(getComputedStyle(warning).visibility).toBe("visible");
    smoke.__trainerSmokeRestore();
    warning.textContent = "private-reason-canary";
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    warning.remove();
    cue.textContent = "private-cue-canary";
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    current.textContent = "private-path-canary";
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    current.textContent = "Latest refresh finished.";
    status.textContent = "Private substituted diagnostic";
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  });
  it("refuses a rendered child leaking from collapsed Sync details and restores masks", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    render(
      <div className="sync-view-active">
        <section className="sync-view-panel">
          <div className="sync-view-header">
            <h1>Sync</h1>
          </div>
          <section className="sync-action-card">
            <details>
              <summary>Technical details</summary>
              <p>Private diagnostic</p>
            </details>
          </section>
        </section>
      </div>,
    );
    const child = screen.getByText("Private diagnostic");
    vi.spyOn(child, "getClientRects").mockReturnValue([
      {},
    ] as unknown as DOMRectList);
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  });
  it("keeps Sync scroll containers visible without exposing private descendants or direct ancestor text", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    render(
      <div className="sync-view-active">
        <section className="sync-view-panel">
          <div className="sync-view-header">
            <h1>Sync</h1>
          </div>
          <div className="sync-view-content" data-testid="scroller">
            <section aria-labelledby="sync-action-heading">
              <h2 id="sync-action-heading">Run Garmin sync</h2>
              <span className="pill">Syncing</span>
              <button>Cancel sync</button>
              <button>Resume history</button>
              <p data-testid="private-sync">private copied progress</p>
            </section>
          </div>
        </section>
      </div>,
    );
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(true);
    expect(
      screen.getByTestId("scroller").hasAttribute("data-smoke-reveal"),
    ).toBe(true);
    expect(
      getComputedStyle(screen.getByRole("button", { name: "Cancel sync" }))
        .visibility,
    ).toBe("visible");
    expect(
      getComputedStyle(screen.getByRole("button", { name: "Resume history" }))
        .visibility,
    ).toBe("visible");
    expect(
      getComputedStyle(screen.getByTestId("private-sync")).visibility,
    ).toBe("hidden");
    smoke.__trainerSmokeRestore();
    screen
      .getByTestId("scroller")
      .append(document.createTextNode("private direct ancestor text"));
    expect(
      (await command({ type: "captureView", view: "sync", preset: "wide" }))
        .result.ok,
    ).toBe(false);
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  });
  it.each(["captureView", "inspectView"])(
    "%s masks private content without reflow and restores on callback rejection",
    async (type) => {
      smoke.__trainerOrdinaryIsolated = { runId: "unit" };
      vi.stubGlobal("innerWidth", 1280);
      vi.stubGlobal("innerHeight", 850);
      render(
        <>
          <nav>
            <button>Sync</button>
          </nav>
          <p data-testid="private">private transcript</p>
        </>,
      );
      const result = await command({
        type,
        view: "trainer",
        preset: "wide",
      });
      expect(result.result.ok).toBe(true);
      const style = document.getElementById("trainer-smoke-sanitizer");
      expect(style?.textContent).not.toMatch(
        /position|width|height|display|top:|left:/,
      );
      expect(getComputedStyle(screen.getByTestId("private")).visibility).toBe(
        "hidden",
      );
      expect(
        getComputedStyle(screen.getByRole("button", { name: "Sync" }))
          .visibility,
      ).toBe("visible");
      expect(JSON.stringify(result)).not.toContain("private transcript");
      smoke.__trainerSmokeRestore();
      expect(style?.isConnected).toBe(false);
      invoke.mockRejectedValueOnce(new Error("permission refused"));
      await command({ type, view: "trainer", preset: "wide" });
      expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
      expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    },
  );
  it("captures bounded native Trainer geometry with the same privacy mask only in ordinary mode", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 900);
    vi.stubGlobal("innerHeight", 622);
    render(
      <>
        <nav>
          <button>Sync</button>
        </nav>
        <p data-testid="private-native">private transcript</p>
      </>,
    );
    expect(
      (
        await command({
          type: "captureView",
          view: "trainer",
          preset: "native",
        })
      ).result.ok,
    ).toBe(true);
    expect(
      getComputedStyle(screen.getByTestId("private-native")).visibility,
    ).toBe("hidden");
    smoke.__trainerSmokeRestore();
    expect(
      (
        await command({
          type: "captureView",
          view: "profile",
          preset: "native",
        })
      ).result.ok,
    ).toBe(false);
    vi.stubGlobal("innerHeight", 5000);
    expect(
      (
        await command({
          type: "captureView",
          view: "trainer",
          preset: "native",
        })
      ).result.ok,
    ).toBe(false);
    vi.stubGlobal("innerHeight", 622);
    delete smoke.__trainerOrdinaryIsolated;
    expect(
      (
        await command({
          type: "captureView",
          view: "trainer",
          preset: "native",
        })
      ).result.ok,
    ).toBe(false);
  });
  it("keeps reviewed native-mobile chrome visible without revealing copied content", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 420);
    vi.stubGlobal("innerHeight", 850);
    render(
      <header>
        <div className="app-brand">
          <h1 className="app-title">Outbeat</h1>
        </div>
        <div className="app-mobile-menu">
          <button className="app-menu-toggle">Menu</button>
        </div>
        <p data-testid="private-mobile">private transcript</p>
      </header>,
    );
    expect(
      (
        await command({
          type: "captureView",
          view: "trainer",
          preset: "narrow",
        })
      ).result.ok,
    ).toBe(true);
    expect(
      getComputedStyle(screen.getByRole("heading", { name: "Outbeat" }))
        .visibility,
    ).toBe("visible");
    expect(
      getComputedStyle(screen.getByRole("button", { name: "Menu" })).visibility,
    ).toBe("visible");
    expect(
      getComputedStyle(screen.getByTestId("private-mobile")).visibility,
    ).toBe("hidden");
  });
  it("refuses copied Profile Goals and expires successful masks without native cleanup", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 420);
    vi.stubGlobal("innerHeight", 850);
    const { unmount } = render(
      <aside className="settings-sheet">
        <div className="profile-settings-card">
          <span className="pill">Profile saved</span>
          <label>
            Goals
            <textarea aria-label="Goals" defaultValue="private original" />
          </label>
        </div>
      </aside>,
    );
    expect(
      (
        await command({
          type: "captureView",
          view: "profile",
          preset: "narrow",
        })
      ).result.ok,
    ).toBe(false);
    unmount();
    render(<ProfileMaskFixture />);
    vi.useFakeTimers();
    let pending: Promise<void>;
    await act(async () => {
      pending = smoke.__trainerSmoke({
        requestId: "capture",
        expectedRunId: "run",
        expectedBoot: "boot",
        command: { type: "captureView", view: "profile", preset: "narrow" },
      });
      await vi.advanceTimersByTimeAsync(120);
      await pending;
    });
    expect(document.getElementById("trainer-smoke-sanitizer")).not.toBeNull();
    expect((invoke.mock.calls.at(-1)?.[1] as { boot: string }).boot).toBe(
      "boot",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
  });
  it("preserves actual Profile layer painting while private descendants remain hidden", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 420);
    vi.stubGlobal("innerHeight", 850);
    render(<ProfileMaskFixture />);
    const sheet = document.querySelector(".settings-sheet")!;
    sheet.parentElement!.scrollTop = 17;
    expect(
      (
        await command({
          type: "captureView",
          view: "profile",
          preset: "narrow",
        })
      ).result.ok,
    ).toBe(true);
    for (const selector of [
      ".modal-layer",
      ".settings-backdrop",
      ".settings-sheet",
    ])
      expect(
        getComputedStyle(document.querySelector(selector)!).visibility,
      ).toBe("visible");
    for (const label of ["Favourite activities", "Constraints"])
      expect(getComputedStyle(screen.getByLabelText(label)).visibility).toBe(
        "hidden",
      );
    expect(
      getComputedStyle(screen.getByText("private profile message")).visibility,
    ).toBe("hidden");
    expect(
      getComputedStyle(screen.getByText("private imported facts")).visibility,
    ).toBe("hidden");
    expect(getComputedStyle(screen.getByLabelText("Goals")).visibility).toBe(
      "visible",
    );
    expect(sheet.getAttribute("style")).toBeNull();
    expect(sheet.parentElement!.scrollTop).toBe(17);
    smoke.__trainerSmokeRestore();
    expect(document.querySelector("[data-smoke-structure]")).toBeNull();
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  });
  it("refuses unknown structural text, attributes, image painting, pseudo content and children before capture", async () => {
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 420);
    vi.stubGlobal("innerHeight", 850);
    for (const mutate of [
      (sheet: Element) => sheet.append("private direct text"),
      (sheet: Element) =>
        sheet.setAttribute("data-private", "private attribute"),
      (sheet: Element) => sheet.append(document.createElement("img")),
      (sheet: Element) => sheet.parentElement!.append("private layer text"),
      (sheet: Element) =>
        sheet.querySelector(".settings-groups")!.classList.add("unknown"),
    ]) {
      const view = render(<ProfileMaskFixture />);
      mutate(document.querySelector(".settings-sheet")!);
      expect(
        (
          await command({
            type: "captureView",
            view: "profile",
            preset: "narrow",
          })
        ).result.ok,
      ).toBe(false);
      expect(document.querySelector("[data-smoke-structure]")).toBeNull();
      expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
      view.unmount();
    }
    const computed = vi
      .mocked(window.getComputedStyle)
      .getMockImplementation()!;
    for (const unsafe of ["pseudo", "image"]) {
      const view = render(<ProfileMaskFixture />);
      vi.mocked(window.getComputedStyle).mockImplementation((node, pseudo) => {
        if (node.classList.contains("settings-sheet")) {
          if (unsafe === "pseudo" && pseudo)
            return {
              content: '"private generated"',
              backgroundImage: "none",
            } as CSSStyleDeclaration;
          if (unsafe === "image" && !pseudo)
            return {
              backgroundImage: 'url("private.png")',
            } as CSSStyleDeclaration;
        }
        return pseudo
          ? ({
              content: "none",
              backgroundImage: "none",
            } as CSSStyleDeclaration)
          : computed(node);
      });
      expect(
        (
          await command({
            type: "captureView",
            view: "profile",
            preset: "narrow",
          })
        ).result.ok,
      ).toBe(false);
      expect(document.querySelector("[data-smoke-structure]")).toBeNull();
      view.unmount();
    }
  });
  it("requests current own-WebView screen updates rather than a cached pre-mask snapshot", () => {
    const capture = readFileSync("src-tauri/src/dev_capture.rs", "utf8");
    expect(capture).toContain("class!(WKSnapshotConfiguration)");
    expect(capture).toContain("setAfterScreenUpdates: true");
    expect(capture).toContain("takeSnapshotWithConfiguration: configuration");
    expect(capture).not.toContain(
      "takeSnapshotWithConfiguration:std::ptr::null",
    );
    expect(capture).not.toMatch(
      /makeKeyAndOrderFront|activateIgnoringOtherApps|CGWindowListCreateImage/,
    );
  });

  describe("finite rendered additional-Garmin evidence boundary", () => {
    const ANCHOR = "2026-11-01";
    const shift = (index: number) =>
      new Date(Date.parse(`${ANCHOR}T00:00:00Z`) - index * 86_400_000)
        .toISOString()
        .slice(0, 10);
    const record = (date: string) =>
      ({
        date,
        sleepMinutes: 444,
        sleepScore: 86,
        sleepDeepMinutes: 74,
        sleepLightMinutes: 244,
        sleepRemMinutes: 96,
        sleepAwakeMinutes: 30,
        sleepNapMinutes: 0,
        restingHeartRate: 52,
        hrvStatus: "BALANCED",
        hrvMs: 41.2,
        stressAvg: 38,
        steps: 8412,
        calories: 2310,
        activeCalories: 710,
        restingCalories: 1600,
        totalCalories: 2310,
        intensityMinutes: 38,
        bodyBatteryAvg: null,
        bodyBatteryMorning: null,
        bodyBatteryEvening: null,
        availability: "complete",
      }) as HealthDashboardDay;
    const unknown = { status: "not_imported" as const, reason: null };
    const coverage = (over: Partial<Record<string, unknown>> = {}) => ({
      sleep: unknown,
      hrv: unknown,
      stress: unknown,
      body_battery: unknown,
      vo2_max: unknown,
      ...over,
    });
    function authoredSupplements(tamper = false): HealthSupplements {
      const hrv = (
        index: number,
        low: number | null,
        high: number | null,
      ): HealthSupplements["days"][number] => ({
        date: shift(index),
        hrv: {
          weeklyAvgMs: 40 + index,
          balancedLowMs: low,
          balancedUpperMs: high,
          feedbackCode: "BALANCED",
        },
        sleep: null,
        stress: null,
        bodyBattery: null,
        coverage: coverage(),
      });
      const days = [
        hrv(0, 40, 55),
        hrv(1, 40, 55),
        hrv(2, 39, 54),
        hrv(3, null, null),
        hrv(5, 38, 52),
      ];
      days[0].stress = {
        totalSeconds: 86400,
        restSeconds: 36000,
        lowSeconds: 18000,
        mediumSeconds: 0,
        highSeconds: tamper ? 1 : 3600,
        activitySeconds: 7200,
        uncategorizedSeconds: 21600,
      };
      return { from: shift(6), to: shift(0), days, vo2: [] };
    }
    function Authored({ tamper = false }: { tamper?: boolean }) {
      const [end, setEnd] = useState<string | null>(null);
      return (
        <section className="health-dashboard-panel">
          <HealthDashboardView
            days={Array.from({ length: 7 }, (_, index) =>
              record(shift(6 - index)),
            )}
            supplements={authoredSupplements(tamper)}
            rangeEnd={end}
            onSelectRange={setEnd}
            notice=""
          />
        </section>
      );
    }
    it("refuses every supplement action outside its closed list, with extra fields, or without prior validation", async () => {
      render(<Authored />);
      for (const unknown of [
        { type: "supplement", action: "eval" },
        { type: "supplement", action: "health-hrv", date: "2026-01-01" },
        { type: "supplement", action: "capture-wide", selector: "body" },
        { type: "supplement" },
      ])
        expect((await command(unknown)).result.ok).toBe(false);
      expect(
        (await command({ type: "supplement", action: "capture-wide" })).result
          .ok,
      ).toBe(false);
      expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    });

    it("refuses authored evidence whose rendered text does not match exactly and never masks", async () => {
      render(<Authored tamper />);
      const before = document.body.innerHTML;
      for (const action of ["health-stress", "health-hrv", "health-battery"])
        expect((await command({ type: "supplement", action })).result.ok).toBe(
          false,
        );
      expect(
        (await command({ type: "supplement", action: "capture-narrow" })).result
          .ok,
      ).toBe(false);
      expect(document.body.innerHTML).toBe(before);
      expect(document.querySelector("[data-smoke-supplement]")).toBeNull();
    });

    it("is unavailable to ordinary isolated runs", async () => {
      smoke.__trainerOrdinaryIsolated = { runId: "run" };
      render(<Authored />);
      for (const action of ["health-hrv", "capture-wide", "activity-laps"])
        expect((await command({ type: "supplement", action })).result.ok).toBe(
          false,
        );
      expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    });

    it("never returns dates, values or text from an evidence action", async () => {
      render(<Authored />);
      const results = [
        await command({ type: "supplement", action: "health-stress" }),
        await command({ type: "supplement", action: "health-hrv" }),
      ];
      const text = JSON.stringify(results);
      expect(text).not.toMatch(/2026-|min|ms|points|Garmin baseline/);
    });
  });

  describe("finite rendered Health boundary", () => {
    const record = (date: string) =>
      ({
        date,
        sleepMinutes: 444,
        sleepScore: 86,
        sleepDeepMinutes: 74,
        sleepLightMinutes: 244,
        sleepRemMinutes: 96,
        sleepAwakeMinutes: 30,
        sleepNapMinutes: 0,
        restingHeartRate: 52,
        hrvStatus: "synthetic-status",
        hrvMs: 41.2,
        stressAvg: 38,
        steps: 8412,
        calories: 2310,
        activeCalories: 710,
        restingCalories: 1600,
        totalCalories: 2310,
        intensityMinutes: 38,
        bodyBatteryAvg: null,
        bodyBatteryMorning: null,
        bodyBatteryEvening: null,
        availability: "complete",
      }) as HealthDashboardDay;
    const authoredSleep = (date: string, light: number | null) =>
      ({
        ...record(date),
        sleepRemMinutes: light === null ? null : 85,
        sleepDeepMinutes: light === null ? null : 65,
        sleepLightMinutes: light,
        sleepMinutes: light === null ? null : light + 165,
      }) as HealthDashboardDay;
    function Health({
      calories = false,
      sleep,
    }: {
      calories?: boolean;
      sleep?: HealthDashboardDay[];
    }) {
      const [end, setEnd] = useState<string | null>(null);
      return (
        <>
          <p data-testid="outside">private outside transcript</p>
          <section className="health-dashboard-panel">
            <HealthDashboardView
              days={
                sleep
                  ? sleep
                  : calories
                    ? [
                        [1700, 400, 2100],
                        [1700, 400, null],
                        [null, null, 1800],
                        [null, null, null],
                        [1700, null, 1900],
                        [0, 0, 0],
                        [1700, 400, 2150],
                      ].map(([resting, active, total], index) => ({
                        ...record(`2026-07-${15 + index}`),
                        restingCalories: resting,
                        activeCalories: active,
                        totalCalories: total,
                        calories: null,
                      }))
                    : [
                        { ...record("2026-07-21"), availability: "partial" },
                        record("2026-06-01"),
                      ]
              }
              rangeEnd={end}
              onSelectRange={setEnd}
              notice=""
            />
          </section>
        </>
      );
    }
    const authoredDays = () => [
      ...[255, 256, null, 258, 259, 260, 261].map((light, index) =>
        authoredSleep(`2026-07-${15 + index}`, light),
      ),
      authoredSleep("2026-06-20", 250),
    ];
    it("drives finite range navigation and detects a changed remembered range", async () => {
      render(<Health />);
      expect(
        (await command({ type: "health", action: "assert-range" })).result.ok,
      ).toBe(false);
      expect(
        (await command({ type: "health", action: "next" })).result.ok,
      ).toBe(false);
      expect(
        (await command({ type: "health", action: "previous" })).result.ok,
      ).toBe(true);
      expect(
        (await command({ type: "health", action: "remember-range" })).result.ok,
      ).toBe(true);
      expect(
        (await command({ type: "health", action: "assert-range" })).result.ok,
      ).toBe(true);
      expect(
        (await command({ type: "health", action: "latest" })).result.ok,
      ).toBe(true);
      expect(
        (await command({ type: "health", action: "assert-range" })).result.ok,
      ).toBe(false);
    });

    it.each(["weekly", "monthly"])(
      "preserves the remembered daily range across %s navigation",
      async (mode) => {
        render(<Health />);
        expect(
          (await command({ type: "health", action: "previous" })).result.ok,
        ).toBe(true);
        expect(
          (await command({ type: "health", action: "remember-range" })).result
            .ok,
        ).toBe(true);
        for (const action of [mode, "daily"]) {
          expect((await command({ type: "health", action })).result.ok).toBe(
            true,
          );
          expect((await command({ type: "observe" })).result.healthMode).toBe(
            action,
          );
        }
        expect(
          (await command({ type: "health", action: "assert-range" })).result.ok,
        ).toBe(true);
      },
    );

    it("never returns private dates or values and refuses unknown actions or fields", async () => {
      render(<Health />);
      const observed = JSON.stringify(await command({ type: "observe" }));
      expect(observed).not.toMatch(
        /2026-|8,412|synthetic-status|private outside transcript/,
      );
      for (const unknown of [
        { type: "health", action: "eval" },
        { type: "health", action: "capture-wide", selector: "body" },
        { type: "health", action: "remember-range", date: "2026-01-01" },
      ])
        expect((await command(unknown)).result.ok).toBe(false);
    });

    it("reveals only canonical authored Calories after exact shared readout assertions", async () => {
      render(<Health calories />);
      const card = document.querySelector(".health-calories-chart")!;
      const unexpected = document.createElement("b");
      unexpected.textContent = "unexpected private descendant";
      card.append(unexpected);
      expect(
        (await command({ type: "health", action: "calories" })).result.ok,
      ).toBe(true);
      expect(
        (await command({ type: "health", action: "capture-wide" })).result.ok,
      ).toBe(true);
      expect(
        getComputedStyle(card.querySelector(".health-calories-breakdown dd")!)
          .visibility,
      ).toBe("visible");
      expect(
        getComputedStyle(card.querySelector(".recharts-bar-rectangle path")!)
          .visibility,
      ).toBe("visible");
      expect(getComputedStyle(card.querySelector("svg")!).visibility).toBe(
        "visible",
      );
      expect(getComputedStyle(card.querySelector("svg text")!).visibility).toBe(
        "hidden",
      );
      expect(getComputedStyle(unexpected).visibility).toBe("hidden");
      expect(getComputedStyle(screen.getByTestId("outside")).visibility).toBe(
        "hidden",
      );
      smoke.__trainerSmokeRestore();
      card
        .querySelector("button")!
        .setAttribute("aria-label", "noncanonical private value");
      expect(
        (await command({ type: "health", action: "capture-narrow" })).result.ok,
      ).toBe(false);
      expect(
        (await command({ type: "health", action: "calories" })).result.ok,
      ).toBe(false);
    });

    it.each(["daily", "weekly", "monthly"])(
      "reveals only canonical authored Sleep stages in %s after exact shared readout assertions",
      async (mode) => {
        render(<Health sleep={authoredDays()} />);
        await command({ type: "health", action: mode });
        const card = document.querySelector(".health-sleep-chart")!;
        const unexpected = document.createElement("b");
        unexpected.textContent = "unexpected private descendant";
        card.append(unexpected);
        expect(
          (await command({ type: "health", action: "sleep" })).result.ok,
        ).toBe(true);
        expect(
          (await command({ type: "health", action: "capture-wide" })).result.ok,
        ).toBe(true);
        for (const selector of [
          ".health-sleep-legend span",
          ".health-sleep-breakdown dd",
          ".recharts-bar-rectangle path",
          "svg",
        ])
          expect(
            getComputedStyle(card.querySelector(selector)!).visibility,
          ).toBe("visible");
        expect(
          getComputedStyle(card.querySelector("svg text")!).visibility,
        ).toBe("hidden");
        expect(getComputedStyle(unexpected).visibility).toBe("hidden");
        expect(getComputedStyle(screen.getByTestId("outside")).visibility).toBe(
          "hidden",
        );
        smoke.__trainerSmokeRestore();
        card
          .querySelector("button")!
          .setAttribute("aria-label", "noncanonical private value");
        expect(
          (await command({ type: "health", action: "capture-narrow" })).result
            .ok,
        ).toBe(false);
        expect(
          (await command({ type: "health", action: "sleep" })).result.ok,
        ).toBe(false);
      },
    );

    it("refuses private-looking Sleep stages that break the authored relation", async () => {
      const days = authoredDays();
      days[6] = { ...days[6], sleepMinutes: 999 };
      render(<Health sleep={days} />);
      expect(
        (await command({ type: "health", action: "sleep" })).result.ok,
      ).toBe(false);
    });

    it.each(["capture-narrow", "capture-wide"])(
      "%s masks private content without replacing layout",
      async (action) => {
        render(<Health />);
        const comparison = document.querySelector(".health-daily-comparison")!;
        const status = screen.getByRole("status");
        const help = document.getElementById("health-daily-help")!;
        const unexpected = document.createElement("span");
        unexpected.textContent = "unexpected private notice";
        status.append(unexpected);
        const statusBefore = status.textContent;
        const helpBefore = help.textContent;
        const before = comparison.textContent;
        const { result } = await command({ type: "health", action });
        expect(result.ok).toBe(true);
        expect(result.maskedText).toEqual([
          expect.objectContaining({ box: "status", color: "rgba(0, 0, 0, 0)" }),
          expect.objectContaining({ box: "help", color: "rgba(0, 0, 0, 0)" }),
        ]);
        expect(comparison.textContent).toBe(before);
        expect(status.textContent).toBe(statusBefore);
        expect(help.textContent).toBe(helpBefore);
        for (const box of [status, help]) {
          expect(getComputedStyle(box).visibility).toBe("visible");
          expect(getComputedStyle(box).color).toBe("rgba(0, 0, 0, 0)");
        }
        expect(getComputedStyle(unexpected).visibility).toBe("hidden");
        expect(
          getComputedStyle(document.getElementById("health-daily-range")!)
            .visibility,
        ).toBe("hidden");
        for (const privateNode of comparison.querySelectorAll(
          "time, .health-rollup-value span, .health-rollup-value strong, .health-rollup-readout, .health-calories-breakdown dt, .health-calories-breakdown dd, .health-calories-legend span, svg text, .recharts-line-curve, .recharts-dot, .recharts-bar-rectangle, .health-daily-coverage li span",
        )) {
          expect(getComputedStyle(privateNode).visibility).toBe("hidden");
        }
        expect(
          getComputedStyle(
            comparison.querySelector(".health-rollup-heading strong")!,
          ).visibility,
        ).toBe("visible");
        expect(getComputedStyle(screen.getByTestId("outside")).visibility).toBe(
          "hidden",
        );
        smoke.__trainerSmokeRestore();
        expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
        expect(status.textContent).toBe(statusBefore);
        expect(help.textContent).toBe(helpBefore);
        expect(getComputedStyle(status).color).not.toBe("rgba(0, 0, 0, 0)");
      },
    );
  });

  it("refuses Health actions outside the visible Health owner", async () => {
    const click = vi.fn();
    render(
      <>
        <button onClick={click}>Daily</button>
        <div hidden>
          <table className="health-daily-matrix">
            <thead>
              <tr>
                {Array.from({ length: 7 }, (_, i) => (
                  <th key={i}>
                    <time dateTime="2026-01-01">private</time>
                  </th>
                ))}
              </tr>
            </thead>
          </table>
        </div>
      </>,
    );
    for (const action of [
      "daily",
      "capture-wide",
      "remember-range",
      "assert-range",
    ])
      expect((await command({ type: "health", action })).result.ok).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });

  it("observes native hidden ancestors correctly and refuses hidden inner-summary activation", async () => {
    render(<DebugFixture />);
    let result = (await command({ type: "observe" })).result;
    expect(result.llmDebug).toMatchObject({
      open: false,
      warningVisible: false,
      innerOpen: [false, false],
      previewsVisible: [false, false],
      bodiesVisible: [false, false],
    });
    expect(
      (await command({ type: "click", target: "First LLM trace" })).result.ok,
    ).toBe(false);
    expect(
      (await command({ type: "click", target: "LLM debug traces" })).result.ok,
    ).toBe(true);
    expect(
      (await command({ type: "click", target: "First LLM trace" })).result.ok,
    ).toBe(true);
    result = (await command({ type: "observe" })).result;
    expect(result.llmDebug).toMatchObject({
      open: true,
      warningVisible: true,
      innerOpen: [true, false],
      previewsVisible: [true, true],
      bodiesVisible: [true, false],
    });
    await command({ type: "click", target: "LLM debug traces" });
    result = (await command({ type: "observe" })).result;
    expect(result.llmDebug).toMatchObject({
      open: false,
      innerOpen: [true, false],
      previewsVisible: [false, false],
      bodiesVisible: [false, false],
    });
    expect(JSON.stringify(result)).not.toContain("synthetic diagnostic");
    expect(JSON.stringify(result)).not.toContain("synthetic trace");
  });

  it("permits only fixed synthetic debug capture, restores styling and refuses any private or additional content", async () => {
    render(<DebugFixture />);
    const before = document.querySelector(".llm-debug-card")!.textContent;
    expect((await command({ type: "captureDebug" })).result.ok).toBe(true);
    expect(document.getElementById("trainer-smoke-sanitizer")).not.toBeNull();
    smoke.__trainerSmokeRestore();
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    expect(document.querySelector(".llm-debug-card")!.textContent).toBe(before);
    const pre = document.querySelector("pre")!;
    pre.textContent = "private diagnostic";
    expect((await command({ type: "captureDebug" })).result.ok).toBe(false);
    expect(document.getElementById("trainer-smoke-sanitizer")).toBeNull();
    pre.textContent = JSON.stringify(
      { schemaVersion: 1, finalAnswer: "T0243 synthetic diagnostic only" },
      null,
      2,
    );
    const extra = document.createElement("p");
    extra.textContent = "private extra node";
    document.querySelector(".llm-debug-card")!.append(extra);
    expect((await command({ type: "captureDebug" })).result.ok).toBe(false);
  });

  it("prepares only the fixed disclosure summary for native-local Enter/Space without synthetic key activation", async () => {
    render(<DebugFixture />);
    expect((await command({ type: "debugKey", key: "Enter" })).result).toEqual({
      ok: true,
      readyForNativeKey: true,
    });
    expect(document.activeElement).toBe(
      document.querySelector(".llm-debug-card > summary"),
    );
    expect((document.querySelector("details") as HTMLDetailsElement).open).toBe(
      false,
    );
    for (const key of ["Tab", "Escape", "a", "Meta+Q"]) {
      expect((await command({ type: "debugKey", key })).result.ok).toBe(false);
    }
  });
  it("refuses mutation against server HTML before React hydration", async () => {
    document
      .querySelector("[data-renderer-ready]")
      ?.removeAttribute("data-renderer-ready");
    const click = vi.fn();
    render(<button onClick={click}>Activities</button>);
    expect((await command({ type: "observe" })).result.hydrated).toBe(false);
    expect(
      (await command({ type: "click", target: "Activities" })).result.ok,
    ).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });
  it("updates an actual React-controlled textarea rather than merely its DOM value", async () => {
    function Controlled() {
      const [goals, setGoals] = useState("original-private-value");
      return (
        <>
          <textarea
            aria-label="Goals"
            value={goals}
            onChange={(event) => setGoals(event.target.value)}
          />
          <p data-testid="state">{goals}</p>
        </>
      );
    }
    render(<Controlled />);
    expect(
      (await command({ type: "input", target: "Goals", value: sentinel }))
        .result.ok,
    ).toBe(true);
    expect(screen.getByTestId("state").textContent).toBe(sentinel);
    expect(
      (await command({ type: "assert", target: "Goals", value: sentinel }))
        .result.ok,
    ).toBe(true);
    expect(
      (
        await command({
          type: "assert",
          target: "Goals",
          value: "T0231-smoke-other",
        })
      ).result.ok,
    ).toBe(false);
  });
  it("refuses private, hidden, disabled, readonly and ambiguous controls before dispatch", async () => {
    const click = vi.fn();
    render(
      <>
        <button onClick={click}>Garmin sign-in</button>
        <textarea aria-label="Password" />
        <button disabled onClick={click}>
          Save Profile
        </button>
        <div hidden>
          <button onClick={click}>Activities</button>
        </div>
        <button onClick={click}>Sync</button>
        <button onClick={click}>Sync</button>
        <textarea readOnly aria-label="Goals" />
      </>,
    );
    for (const target of [
      "Garmin sign-in",
      "Save Profile",
      "Activities",
      "Sync",
    ]) {
      expect((await command({ type: "click", target })).result.ok).toBe(false);
    }
    expect(
      (await command({ type: "input", target: "Password", value: sentinel }))
        .result.ok,
    ).toBe(false);
    expect(
      (await command({ type: "input", target: "Goals", value: sentinel }))
        .result.ok,
    ).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });
  it("does not observe copied values/transcripts or accept credential text", async () => {
    render(
      <>
        <section aria-label="AI trainer dashboard" />
        <textarea aria-label="Goals" defaultValue="private goal" />
        <p>secret transcript</p>
        <input type="password" defaultValue="private password" />
      </>,
    );
    const observation = await command({ type: "observe" });
    expect(observation.result.ok).toBe(true);
    expect(JSON.stringify(observation)).not.toMatch(
      /private goal|secret transcript|private password/,
    );
    expect(
      (
        await command({
          type: "input",
          target: "Goals",
          value: "private email@example.org",
        })
      ).result.ok,
    ).toBe(false);
    expect((await command({ type: "capture" })).result.ok).toBe(false);
  });
});

function tableSmokeFixture(surface: string) {
  smoke.__trainerOrdinaryIsolated = { runId: "unit" };
  vi.stubGlobal("innerWidth", 420);
  vi.stubGlobal("innerHeight", 850);
  const inChat = surface.startsWith("chat");
  render(
    <>
      <p>private outside content</p>
      <section
        className={
          inChat ? "transcript" : "training-plan-active weekly-plan-panel"
        }
      >
        <details className="training-plan-report" open={surface !== "review"}>
          <summary>
            {surface === "review"
              ? "Review notes · 00:00"
              : "Plan notes · T0249 synthetic plan"}
          </summary>
          <AssistantContent
            content={
              surface === "chat-simple"
                ? simpleTableFixture
                : tableFixture(surface !== "plan")
            }
          />
        </details>
      </section>
    </>,
  );
  const table = document.querySelector("table")!;
  const wrapper = table.parentElement!;
  table.scrollIntoView = vi.fn(() => {
    throw Error("Must not scroll hidden ancestors");
  });
  vi.spyOn(table.tHead!, "getBoundingClientRect").mockReturnValue({
    width: 520,
    top: 10,
    bottom: 50,
  } as DOMRect);
  Object.defineProperty(wrapper, "scrollWidth", { value: 520 });
  Object.defineProperty(wrapper, "clientWidth", { value: 350 });
  wrapper.style.overflowX = "auto";
  vi.spyOn(table, "getBoundingClientRect").mockReturnValue({
    width: 520,
  } as DOMRect);
  vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue({
    left: 0,
    right: 350,
  } as DOMRect);
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: function (this: Range) {
      const rect = { width: 10, top: 0 };
      return this.toString() === tableProse
        ? [rect, { width: 10, top: 20 }]
        : [rect];
    },
  });
  return { table, wrapper };
}

describe("finite ordinary synthetic table smoke", () => {
  it.each(["plan", "review", "chat", "chat-simple"])(
    "verifies only seeded %s, returns booleans and masks canonical tables without geometry changes",
    async (surface) => {
      const { table } = tableSmokeFixture(surface);
      const result = (await command({ type: "tables", surface, edge: "start" }))
        .result;
      expect(result).toMatchObject({
        ok: true,
        compact: true,
        proseWrapped: true,
        contained: true,
        allCells: true,
        scrollable: true,
        headerVisible: true,
      });
      expect(
        Object.values(result).filter((value) => typeof value === "string"),
      ).toEqual([surface, "start"]);
      expect(
        (
          await command({
            type: "captureView",
            view: "tables",
            preset: "narrow",
          })
        ).result.ok,
      ).toBe(true);
      expect(table.getAttribute("data-smoke-reveal")).toBe("");
      expect(
        screen
          .getByText("private outside content")
          .hasAttribute("data-smoke-reveal"),
      ).toBe(false);
      if (surface === "review")
        expect(table.closest("details")?.open).toBe(true);
      expect(table.getAttribute("style")).toBeNull();
      expect(
        document.querySelector("#trainer-smoke-sanitizer")?.textContent,
      ).not.toMatch(/position|width|height|display/);
      smoke.__trainerSmokeRestore();
      expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
      expect(table.hasAttribute("data-smoke-reveal")).toBe(false);
    },
  );

  it("refuses private direct ancestor text rather than revealing a scroller indiscriminately", async () => {
    const { table } = tableSmokeFixture("plan");
    table.parentElement!.parentElement!.append(
      document.createTextNode("private direct content"),
    );
    await command({ type: "tables", surface: "plan", edge: "start" });
    expect(
      (await command({ type: "captureView", view: "tables", preset: "narrow" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  });

  it("refuses captures when a canonical table header is clipped/offscreen", async () => {
    const { table } = tableSmokeFixture("plan");
    vi.mocked(table.tHead!.getBoundingClientRect).mockReturnValue({
      width: 520,
      top: -100,
      bottom: -60,
    } as DOMRect);
    expect(
      (await command({ type: "tables", surface: "plan", edge: "start" })).result
        .headerVisible,
    ).toBe(false);
    expect(
      (await command({ type: "captureView", view: "tables", preset: "narrow" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
  });

  it("refuses private/mutated or ambiguous content and restores masks on failure", async () => {
    const { table } = tableSmokeFixture("plan");
    await command({ type: "tables", surface: "plan", edge: "start" });
    await command({ type: "captureView", view: "tables", preset: "narrow" });
    table.querySelector("td")!.textContent = "private document";
    expect(
      (await command({ type: "captureView", view: "tables", preset: "narrow" }))
        .result.ok,
    ).toBe(false);
    expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
    expect(
      (await command({ type: "tables", surface: "plan", edge: "start" })).result
        .ok,
    ).toBe(false);
    expect(
      (
        await command({
          type: "tables",
          surface: "plan",
          edge: "start",
          selector: "body",
        })
      ).result.ok,
    ).toBe(false);
  });

  it("rejects debug/default mode, unknown surfaces/edges and preselection captures", async () => {
    tableSmokeFixture("plan");
    expect(
      (await command({ type: "captureView", view: "tables", preset: "narrow" }))
        .result.ok,
    ).toBe(false);
    for (const value of [
      { surface: "settings", edge: "start" },
      { surface: "plan", edge: "arbitrary" },
    ])
      expect((await command({ type: "tables", ...value })).result.ok).toBe(
        false,
      );
    delete smoke.__trainerOrdinaryIsolated;
    expect(
      (await command({ type: "tables", surface: "plan", edge: "start" })).result
        .ok,
    ).toBe(false);
  });
});

it("limits Activity label selection and masks to exact authored data", async () => {
  smoke.__trainerOrdinaryIsolated = { runId: "unit" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const sports = ["strength_training", "gravel_cycling", "hiking"];
  function Fixture() {
    const [selected, select] = useState("");
    const [expanded, setExpanded] = useState(true);
    const sport = sports.find((item) => item === selected);
    const index = sports.indexOf(selected);
    return (
      <>
        <div className="activity-dashboard-header">
          <div>
            <h1>Activity dashboard</h1>
          </div>
        </div>
        <button
          type="button"
          className="activity-selector-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          Toggle
        </button>
        <div className="activity-list" hidden={!expanded}>
          {sports.map((item, i) => (
            <button
              key={item}
              className={`activity-list-item ${selected === item ? "selected" : ""}`}
              onClick={() => select(item)}
            >
              <strong>{`T0295 synthetic ${item}`}</strong>
              <small>{`2026-01-0${3 - i} · ${item.replaceAll("_", " ")}`}</small>
            </button>
          ))}
        </div>
        {sport && (
          <div className="selected-activity-heading">
            <h2>{`T0295 synthetic ${sport}`}</h2>
            <p>{`2026-01-0${3 - index} · ${sport.replaceAll("_", " ")} · Garmin ID T0295-${sport}`}</p>
          </div>
        )}
        <p>Private unrelated facts</p>
      </>
    );
  }
  render(<Fixture />);
  expect(
    (
      await commandWithoutSleeping({
        type: "captureView",
        view: "activityLabels",
        preset: "wide",
      })
    ).result.ok,
  ).toBe(false);
  expect(
    (
      await commandWithoutSleeping({
        type: "activityLabels",
        action: "strength",
      })
    ).result.ready,
  ).toBe(true);
  expect(
    (await commandWithoutSleeping({ type: "activityLabels", action: "list" }))
      .result.ready,
  ).toBe(true);
  expect(
    (
      await commandWithoutSleeping({
        type: "activityLabels",
        action: "collapse",
      })
    ).result.ok,
  ).toBe(true);
  expect(
    document
      .querySelector(".activity-selector-toggle")
      ?.getAttribute("aria-expanded"),
  ).toBe("false");
  expect(
    (
      await commandWithoutSleeping({
        type: "activityLabels",
        action: "collapse",
      })
    ).result.ok,
  ).toBe(true);
  expect(
    (
      await commandWithoutSleeping({
        type: "activityLabels",
        action: "collapse",
      })
    ).result.ok,
  ).toBe(true);
  expect(
    (
      await commandWithoutSleeping({
        type: "activityLabels",
        action: "observe",
      })
    ).result.ready,
  ).toBe(false);
  expect(
    (await commandWithoutSleeping({ type: "activityLabels", action: "expand" }))
      .result.ok,
  ).toBe(true);
  expect(
    document
      .querySelector(".activity-selector-toggle")
      ?.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    (
      await commandWithoutSleeping({
        type: "captureView",
        view: "activityLabels",
        preset: "wide",
      })
    ).result.ok,
  ).toBe(true);
  expect(
    screen
      .getByText("Private unrelated facts")
      .hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  smoke.__trainerSmokeRestore();
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  expect(
    (await commandWithoutSleeping({ type: "activityLabels", action: "gravel" }))
      .result.ready,
  ).toBe(true);
  const heading = screen.getByRole("heading", { level: 1 });
  heading.textContent = "Private Activity heading";
  expect(
    (
      await commandWithoutSleeping({
        type: "captureView",
        view: "activityLabels",
        preset: "wide",
      })
    ).result.ok,
  ).toBe(false);
  heading.textContent = "Activity dashboard";
  const small = document.querySelector(".activity-list-item small")!;
  small.textContent = "private activity text";
  expect(
    (
      await commandWithoutSleeping({
        type: "captureView",
        view: "activityLabels",
        preset: "wide",
      })
    ).result.ok,
  ).toBe(false);
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  for (const invalid of [
    { type: "activityLabels", action: "hiking", selector: "body" },
    { type: "activityLabels", action: "settings" },
  ])
    expect((await commandWithoutSleeping(invalid)).result.ok).toBe(false);
  delete smoke.__trainerOrdinaryIsolated;
  expect(
    (
      await commandWithoutSleeping({
        type: "activityLabels",
        action: "observe",
      })
    ).result.ok,
  ).toBe(false);
});

it.each(["supported", "partial", "capped"])(
  "reveals only the exact authored Terrain %s grid, masks unrelated values and restores after capture/failure",
  async (variant) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      top: 0,
      left: 0,
      bottom: 10,
      right: 10,
      width: 10,
      height: 10,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    smoke.__trainerOrdinaryIsolated = { runId: "unit" };
    vi.stubGlobal("innerWidth", 1280);
    vi.stubGlobal("innerHeight", 850);
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [{ width: 10, top: 0 }],
    });
    const analysis = analyzeTerrainSections(
      `T0293-${variant}`,
      "hiking",
      Array.from(
        {
          length:
            variant === "capped" ? 525 : variant === "supported" ? 601 : 101,
        },
        (_, i) => ({
          elapsedSec: i * (variant === "supported" ? 20 : 10),
          timestamp: new Date(
            Date.UTC(2026, 0, 1) +
              (i * (variant === "supported" ? 20 : 10) +
                (variant === "partial" && i >= 50 ? 60 : 0)) *
                1000,
          ).toISOString(),
          distanceMeters:
            variant === "capped"
              ? Math.floor(i / 5) * 600 + (i % 5) * 100
              : i * 10,
          altitudeMeters:
            variant === "capped"
              ? (i % 5) * 10
              : variant === "supported"
                ? i <= 200
                  ? i
                  : i <= 400
                    ? 400 - i
                    : 0
                : i,
          heartRate: variant === "partial" ? null : 125,
        }),
      ),
    );
    function Fixture() {
      const [selected, select] = useState<string | null>(null);
      const terrain = useTerrainTuning(analysis);
      return (
        <>
          <div className="selected-activity-heading">
            <h2>{`T0293 synthetic ${variant}`}</h2>
          </div>
          <button className="activity-list-item">
            <strong>{`T0293 synthetic ${variant}`}</strong>
          </button>
          <p>Private unrelated facts</p>
          <TerrainTable
            analysis={terrain.analysis}
            controls={terrain.controls}
            selectedId={selected}
            onSelect={(id) => select(selected ? null : id)}
          />
          {selected ? (
            <svg aria-label="Elevation profile over elapsed time; selected terrain section highlighted">
              <rect className="terrain-selection" />
            </svg>
          ) : null}
        </>
      );
    }
    render(<Fixture />);
    expect(
      (
        await commandWithoutSleeping({
          type: "captureView",
          view: "terrain",
          preset: "wide",
        })
      ).result.ok,
    ).toBe(false);
    expect(
      (await commandWithoutSleeping({ type: "terrain", action: variant }))
        .result.ready,
    ).toBe(true);
    await commandWithoutSleeping({ type: "terrain", action: "toggle" });
    expect(
      (await commandWithoutSleeping({ type: "terrain", action: "observe" }))
        .result,
    ).toMatchObject({ selected: true, highlighted: true, compact: true });
    await commandWithoutSleeping({ type: "terrain", action: "toggle" });
    expect(
      (await commandWithoutSleeping({ type: "terrain", action: "observe" }))
        .result.selected,
    ).toBe(false);
    await commandWithoutSleeping({ type: "terrain", action: "start" });
    expect(
      (
        await commandWithoutSleeping({
          type: "captureView",
          view: "terrain",
          preset: "wide",
        })
      ).result.ok,
    ).toBe(true);
    const region = screen.getByRole("region", { name: "Terrain sections" });
    expect(region.querySelector("p")!.hasAttribute("data-smoke-reveal")).toBe(
      true,
    );
    expect(
      screen
        .getByText("Private unrelated facts")
        .hasAttribute("data-smoke-reveal"),
    ).toBe(false);
    const measured = within(region).getAllByText(
      variant === "partial" ? "Unavailable" : "125 bpm",
      { selector: "td" },
    );
    expect(
      measured.every((cell) => cell.hasAttribute("data-smoke-reveal")),
    ).toBe(true);
    expect(
      (await commandWithoutSleeping({ type: "terrain", action: "observe" }))
        .result,
    ).toMatchObject({ gridValues: true, singleLine: true });
    vi.stubGlobal("innerWidth", 1024);
    expect(
      (
        await commandWithoutSleeping({
          type: "captureView",
          view: "terrain",
          preset: "medium",
        })
      ).result.ok,
    ).toBe(true);
    vi.stubGlobal("innerWidth", 1280);
    smoke.__trainerSmokeRestore();
    const distanceCell = region.querySelector("tbody tr td:nth-child(4)")!;
    const originalDistance = distanceCell.textContent;
    distanceCell.textContent = "991.41 km";
    expect(
      (
        await commandWithoutSleeping({
          type: "captureView",
          view: "terrain",
          preset: "wide",
        })
      ).result.ok,
    ).toBe(false);
    expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
    distanceCell.textContent = originalDistance;
    smoke.__trainerSmokeRestore();
    expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
    await commandWithoutSleeping({
      type: "captureView",
      view: "terrain",
      preset: "wide",
    });
    const tuning = { minimumSectionMeters: 650, gradeChangeSplitPct: 2.5 };
    if (variant === "partial") {
      const tuned = {
        ...analysis,
        parameters: { ...analysis.parameters, ...tuning },
        status: "unavailable",
        reason: "insufficient_supported_elevation_distance",
        sections: [],
        sectionCount: 0,
        returnedSections: 0,
      };
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(Response.json(tuning))
        .mockResolvedValueOnce(Response.json(tuned))
        .mockResolvedValueOnce(Response.json(TERRAIN_TUNING_DEFAULTS))
        .mockResolvedValueOnce(Response.json(analysis));
      vi.stubGlobal("fetch", fetcher);
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "tune" }))
          .result.ok,
      ).toBe(true);
      await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(tuning);
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "observe" }))
          .result,
      ).toMatchObject({ tuned: true, tuningDefault: false, gridValues: false });
      expect(
        (
          await commandWithoutSleeping({
            type: "captureView",
            view: "terrain",
            preset: "wide",
          })
        ).result.ok,
      ).toBe(true);
      expect(
        screen.getByText("≥ 2.5 points").hasAttribute("data-smoke-reveal"),
      ).toBe(true);
      expect(
        screen
          .getByText("Private unrelated facts")
          .hasAttribute("data-smoke-reveal"),
      ).toBe(false);
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "tune" }))
          .result.ok,
      ).toBe(false);
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "reset" }))
          .result.ok,
      ).toBe(true);
      expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({
        reset: true,
      });
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "observe" }))
          .result,
      ).toMatchObject({ tuned: false, tuningDefault: true, gridValues: true });
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "reset" }))
          .result.ok,
      ).toBe(false);
    } else {
      expect(
        (await commandWithoutSleeping({ type: "terrain", action: "tune" }))
          .result.ok,
      ).toBe(false);
    }
    region.querySelector("p")!.textContent = "Private replaced copy";
    expect(
      (
        await commandWithoutSleeping({
          type: "captureView",
          view: "terrain",
          preset: "wide",
        })
      ).result.ok,
    ).toBe(false);
    expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
    for (const value of [
      { type: "terrain", action: "settings" },
      { type: "terrain", action: "observe", selector: "body" },
      { type: "terrain", action: "supported", id: "private" },
      { type: "terrain", action: "tune", value: 650 },
    ])
      expect((await commandWithoutSleeping(value)).result.ok).toBe(false);
    delete smoke.__trainerOrdinaryIsolated;
    expect(
      (await commandWithoutSleeping({ type: "terrain", action: "observe" }))
        .result.ok,
    ).toBe(false);
  },
);

function WeeklySmokeView() {
  const weekly = useWeeklyFeature();
  return (
    <WeeklyPlanView
      weekly={weekly}
      close={() => {}}
      closeRef={createRef()}
      openGeneral={async () => {}}
      run={(work) => {
        work.catch(() => {
          throw new Error("Unexpected weekly test read failure");
        });
      }}
    >
      {null}
    </WeeklyPlanView>
  );
}

async function commandWithoutSleeping(request: unknown) {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    let pending!: Promise<void>;
    await act(async () => {
      pending = smoke.__trainerSmoke({
        requestId: "request",
        expectedRunId: "run",
        command: request,
      });
      await vi.advanceTimersByTimeAsync(400);
      await pending;
    });
  } finally {
    vi.useRealTimers();
  }
  return invoke.mock.calls.at(-1)?.[1] as {
    result: { ok: boolean; [key: string]: unknown };
  };
}

function setupWeeklyMeasurementView() {
  const sizeCharts = stubJsdomChartSize();
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const week = weeklyCalendar(
    new Date(),
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  ).weekStart;
  const previous = addDays(week, -7);
  const earlierWeek = addDays(week, -21);
  const current = projectKpis(week, authoredAssessedLatestKpis());
  const earlierState = authoredAssessedLatestKpis();
  earlierState.latestId = earlierState.originalId;
  earlierState.assessments = [];
  earlierState.sets[0].items[0].tracks[0].meaning =
    "Selected session count, gated by authored qualification";
  let earlier = {
    ...projectKpis(earlierWeek, earlierState),
    measured: {
      weekStart: earlierWeek,
      timeZone: earlierState.timeZone,
      revision: "m",
      concepts: {
        "authored-sessions": {
          success: {
            recipeVersion: 1,
            status: "measured" as const,
            values: { count: 1 },
            signatures: {
              count: JSON.stringify([
                "numeric",
                "sessions",
                "Selected session count, gated by authored qualification",
              ]),
            },
            measuredAt: new Date().toISOString(),
            asOf: new Date().toISOString(),
            basis: "b",
          },
        },
      },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const query = new URL(url, "http://localhost").searchParams;
      return Response.json(
        query.has("before")
          ? {
              items: [
                { weekStart: previous, hasPlan: true, hasReview: true },
                {
                  weekStart: addDays(previous, -7),
                  hasPlan: true,
                  hasReview: false,
                },
              ],
              next: null,
            }
          : query.get("view") === "progress"
            ? {
                from: query.get("from"),
                through: week,
                weeks: Array.from(
                  {
                    length:
                      Math.round(
                        (Date.parse(week) - Date.parse(query.get("from")!)) /
                          604800000,
                      ) + 1,
                  },
                  (_, index) => {
                    const weekStart = addDays(query.get("from")!, index * 7);
                    return {
                      weekStart,
                      kpis:
                        weekStart === earlierWeek
                          ? earlier
                          : weekStart === week
                            ? current
                            : null,
                    };
                  },
                ),
                latestPlan: current,
              }
            : { record: null, kpis: current },
      );
    }),
  );
  render(<WeeklySmokeView />);
  return {
    week,
    previous,
    sizeCharts,
    changeEarlierUnit: () => {
      earlier = structuredClone(earlier);
      earlier.sets[0].items[0].tracks[0].unit = "outings";
    },
  };
}

it("exercises current and previous weekly measurement actions and capture privacy", async () => {
  const { previous } = setupWeeklyMeasurementView();
  expect(
    (await commandWithoutSleeping({ type: "weeklyKpis", action: "current" }))
      .result.ok,
  ).toBe(true);
  const table = await screen.findByRole("table");
  const numericHeaders = [...table.querySelectorAll("tbody th")];
  expect(numericHeaders.map((node) => node.textContent)).toEqual([
    "T0319 authored sessions · sessions",
    "T0319 authored sessions · minutes",
    "Authored additional work",
    "T0321 authored context · loadMonitoring",
    "T0321 authored context · recoveryMonitoring",
  ]);
  expect(table.querySelector("[rowspan]")).toBeNull();
  const allocations = [...table.querySelectorAll("tbody tr")]
    .slice(0, 2)
    .map((row) => row.querySelector("td:last-child")!);
  expect(allocations.map((cell) => cell.textContent)).toEqual([
    "50 / 50",
    "30 / 30",
  ]);
  const currentCapture = (
    await commandWithoutSleeping({
      type: "captureView",
      view: "weeklyKpis",
      preset: "wide",
    })
  ).result;
  expect(currentCapture.ok, JSON.stringify(currentCapture)).toBe(true);
  expect(
    numericHeaders.every((node) => node.hasAttribute("data-smoke-reveal")),
  ).toBe(true);
  expect(
    allocations.every((cell) => cell.hasAttribute("data-smoke-reveal")),
  ).toBe(true);
  smoke.__trainerSmokeRestore();
  const extraBoolean = document.createElement("div");
  extraBoolean.textContent = "Yes";
  table.querySelector("tbody td")!.append(extraBoolean);
  expect(
    (
      await commandWithoutSleeping({
        type: "captureView",
        view: "weeklyKpis",
        preset: "wide",
      })
    ).result.ok,
  ).toBe(false);
  extraBoolean.remove();
  const firstLabel = numericHeaders[0].textContent;
  numericHeaders[0].textContent = "Missing canonical numeric row";
  expect(
    (
      await commandWithoutSleeping({
        type: "captureView",
        view: "weeklyKpis",
        preset: "wide",
      })
    ).result.ok,
  ).toBe(false);
  numericHeaders[0].textContent = firstLabel;
  smoke.__trainerSmokeRestore();
  let previousAction!: Promise<void>;
  act(() => {
    previousAction = smoke.__trainerSmoke({
      requestId: "request",
      expectedRunId: "run",
      command: { type: "weeklyKpis", action: "previous" },
    });
  });
  await waitFor(() =>
    expect(
      screen.getByText(`${previous} – ${addDays(previous, 6)}`),
    ).toBeTruthy(),
  );
  await act(async () => {
    await previousAction;
  });
  expect(
    (invoke.mock.calls.at(-1)?.[1] as { result: { ok: boolean } }).result.ok,
  ).toBe(true);
  expect(
    screen.getByText(`${previous} – ${addDays(previous, 6)}`),
  ).toBeTruthy();
});

it("exercises weekly progress ranges and continuity on the real view", async () => {
  const { week, changeEarlierUnit } = setupWeeklyMeasurementView();
  expect(
    (await commandWithoutSleeping({ type: "weeklyKpis", action: "progress" }))
      .result.ok,
  ).toBe(true);
  const progress = await screen.findByRole("region", {
    name: "Saved goal progress",
  });
  const periodSelect = within(progress).getByRole("combobox", {
    name: "Period",
  });
  expect(
    (
      await commandWithoutSleeping({
        type: "weeklyKpis",
        action: "measurement",
      })
    ).result.ok,
  ).toBe(false);
  expect(periodSelect).toHaveProperty("value", "2m");
  expect(
    (await commandWithoutSleeping({ type: "weeklyKpis", action: "sixWeeks" }))
      .result.ok,
  ).toBe(false);
  for (const [action, period] of [
    ["oneMonth", "1m"],
    ["twelveMonths", "12m"],
    ["threeMonths", "3m"],
  ] as const) {
    const count =
      (Date.parse(week) - Date.parse(progressPeriodRange(period, week).from)) /
        604800000 +
      1;
    const observation = (
      await commandWithoutSleeping({ type: "weeklyKpis", action })
    ).result;
    expect(observation.ok).toBe(true);
    const { result } = await commandWithoutSleeping({
      type: "weeklyKpis",
      action: "observe",
    });
    expect(result.rangeCorrect).toBe(true);
    expect(result.continuity).toBe(period !== "3m");
    expect(periodSelect).toHaveProperty("value", period);
    expect(
      [...progress.querySelectorAll(".weekly-chart-block ul")].map(
        (list) => list.children.length,
      ),
    ).toEqual([count, count, count, count, count]);
    if (period === "12m") changeEarlierUnit();
  }
});

it("captures weekly progress charts without exposing arbitrary data", async () => {
  const { sizeCharts } = setupWeeklyMeasurementView();
  expect(
    (await commandWithoutSleeping({ type: "weeklyKpis", action: "progress" }))
      .result.ok,
  ).toBe(true);
  act(sizeCharts);
  const progress = screen.getByRole("region", { name: "Saved goal progress" });
  const charts = [...progress.querySelectorAll(".weekly-progress-chart")];
  expect(charts).toHaveLength(5);
  const chartTicks = charts.map((chart) => [
    ...chart.querySelectorAll("svg text.recharts-cartesian-axis-tick-value"),
  ]);
  for (const ticks of chartTicks) {
    expect(ticks).not.toHaveLength(0);
    expect(ticks.map((tick) => tick.textContent)).not.toContain("");
  }
  const capture = { type: "captureView", view: "weeklyKpis", preset: "wide" };
  expect((await commandWithoutSleeping(capture)).result.ok).toBe(true);
  expect(
    within(progress)
      .getByRole("combobox", { name: "Period" })
      .hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  expect(
    [...progress.querySelectorAll("figcaption")].every((caption) =>
      caption.hasAttribute("data-smoke-reveal"),
    ),
  ).toBe(true);
  const drawnTicks = chartTicks.flat();
  for (const tick of drawnTicks) {
    expect(tick.hasAttribute("data-smoke-reveal"), tick.textContent ?? "").toBe(
      true,
    );
  }
  smoke.__trainerSmokeRestore();
  for (const tick of drawnTicks) {
    expect(tick.hasAttribute("data-smoke-reveal"), tick.textContent ?? "").toBe(
      false,
    );
  }
  const selectedChart = charts.at(-1)!;
  const svg = selectedChart.querySelector("svg")!;
  const svgParent = svg.parentNode!;
  const svgNext = svg.nextSibling;
  svg.remove();
  expect(selectedChart.querySelector("svg")).toBeNull();
  expect((await commandWithoutSleeping(capture)).result.ok).toBe(false);
  svgParent.insertBefore(svg, svgNext);
  const chartParent = selectedChart.parentNode!;
  const chartNext = selectedChart.nextSibling;
  selectedChart.remove();
  expect((await commandWithoutSleeping(capture)).result.ok).toBe(false);
  chartParent.insertBefore(selectedChart, chartNext);
  const unknownTick = chartTicks.at(-1)![0];
  const authoredTick = unknownTick.firstChild!;
  unknownTick.replaceChildren("7.75");
  expect((await commandWithoutSleeping(capture)).result.ok).toBe(false);
  expect(unknownTick.hasAttribute("data-smoke-reveal")).toBe(false);
  expect(svg.hasAttribute("data-smoke-reveal")).toBe(false);
  smoke.__trainerSmokeRestore();
  unknownTick.replaceChildren(authoredTick);
  const select = document.createElement("select");
  const privateOption = document.createElement("option");
  privateOption.textContent = "Private measurement";
  privateOption.value = "private";
  select.append(privateOption);
  progress.append(select);
  expect((await commandWithoutSleeping(capture)).result.ok).toBe(false);
  expect(privateOption.hasAttribute("data-smoke-reveal")).toBe(false);
  expect(select.hasAttribute("data-smoke-reveal")).toBe(false);
  smoke.__trainerSmokeRestore();
  delete smoke.__trainerOrdinaryIsolated;
});

it("clicks only the existing two-week Refresh through the finite refresh action and reveals only authored measured text", async () => {
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const week = weeklyCalendar(
    new Date(),
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  ).weekStart;
  const current = projectKpis(week, authoredAssessedLatestKpis());
  let withRecipes = false;
  const posts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return Response.json({
          weekStart: week,
          status: "refreshed",
          previous: { status: "refreshed" },
          failed: 0,
        });
      }
      const query = new URL(url, "http://localhost").searchParams;
      return Response.json(
        query.get("view") === "progress"
          ? {
              from: query.get("from"),
              through: week,
              weeks: [{ weekStart: week, kpis: current }],
              latestPlan: current,
              recipes: withRecipes
                ? [
                    {
                      conceptId: "authored-sessions",
                      version: 1,
                      sql: "select 1",
                      tracks: [],
                      savedAt: "2026-11-01T12:00:00.000Z",
                    },
                  ]
                : [],
            }
          : { record: null, kpis: current },
      );
    }),
  );
  render(<WeeklySmokeView />);
  expect(
    (await command({ type: "weeklyKpis", action: "progress" })).result.ok,
  ).toBe(true);
  await screen.findByRole("heading", { name: "Weekly achievement" });
  expect(
    (await command({ type: "weeklyKpis", action: "refresh" })).result.ok,
  ).toBe(false);
  expect(posts).toEqual([]);
  withRecipes = true;
  expect(
    (await command({ type: "weeklyKpis", action: "oneMonth" })).result.ok,
  ).toBe(true);
  await screen.findByRole("button", { name: "Refresh this and last week" });
  const button = screen.getByRole("button", {
    name: "Refresh this and last week",
  });
  for (const label of ["Refresh current week", "Refresh history"]) {
    button.setAttribute("aria-label", label);
    expect(
      (await command({ type: "weeklyKpis", action: "refresh" })).result.ok,
    ).toBe(false);
  }
  button.setAttribute("aria-label", "Refresh this and last week");
  expect(posts).toEqual([]);
  const refreshed = (await command({ type: "weeklyKpis", action: "refresh" }))
    .result;
  expect(refreshed).toMatchObject({
    ok: true,
    action: "refresh",
    trustedInput: false,
  });
  await waitFor(() =>
    expect(posts).toEqual([
      {
        action: "refresh-current-week",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    ]),
  );
  expect(
    (await command({ type: "captureView", view: "weeklyKpis", preset: "wide" }))
      .result.ok,
  ).toBe(false);
  smoke.__trainerSmokeRestore();
  expect(
    screen
      .getByRole("button", { name: "Refresh this and last week" })
      .hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  for (const invalid of [
    { type: "weeklyKpis", action: "refresh", week: "2026-01-05" },
    { type: "weeklyKpis", action: "recompute" },
    { type: "weeklyKpis", action: "saveRecipe" },
  ])
    expect((await command(invalid)).result.ok).toBe(false);
  expect(posts).toHaveLength(1);
  delete smoke.__trainerOrdinaryIsolated;
  expect(
    (await command({ type: "weeklyKpis", action: "refresh" })).result.ok,
  ).toBe(false);
  expect(posts).toHaveLength(1);
});

it("drives only the finite ordinary comparison controls and masks unrecognized comparison text", async () => {
  const sizeCharts = stubJsdomChartSize();
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const now = new Date();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const current = weeklyCalendar(now, timeZone).weekStart;
  const posts: RequestInit[] = [];
  const weekAt = (offset: number) => addDays(current, -7 * offset);
  const saved = (week: string) => {
    if (![current, weekAt(1), weekAt(3)].includes(week))
      return projectKpis(week, null);
    const state = authoredAssessedLatestKpis();
    if (week !== current) {
      state.latestId = state.originalId;
      state.assessments[0].totalPoints = week === weekAt(1) ? 0 : 37.5;
    } else {
      state.sets[1].items[1].tracks[0].availablePoints = 5;
      state.sets[1].items.push({
        id: "sleep-days",
        conceptId: "authored-sleep",
        label: "Authored sleep days",
        tracks: [
          {
            key: "days",
            kind: "numeric",
            unit: "days",
            meaning: "Days with recorded sleep detail",
            target: null,
            availablePoints: 20,
          },
        ],
      });
    }
    return projectKpis(week, state);
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        expect(url).toBe("/api/weekly/comparison");
        posts.push(init);
        const { from } = JSON.parse(String(init.body));
        const count = (Date.parse(current) - Date.parse(from)) / 604800000;
        return Response.json({
          status: "compared",
          baseline: {
            weekStart: current,
            savedAt: now.toISOString(),
            setId: "authored-latest",
            revision: "authored",
          },
          available: 100,
          weeks: Array.from({ length: count }, (_, i) => {
            const offset = count - i;
            const total = [30, 15, 15, 0][offset - 1] ?? null;
            return {
              weekStart: weekAt(offset),
              total,
              percentage: total,
              timeZoneFallback: offset > 3,
              status: total === null ? "unknown" : "partial",
              gaps: [
                {
                  label: "Authored goal",
                  track: null,
                  reason: total === null ? "no_evidence" : "review_only",
                },
              ],
            };
          }),
        });
      }
      const query = new URL(url, "http://localhost").searchParams;
      const from = query.get("from") ?? current;
      return Response.json(
        query.get("view") === "progress"
          ? {
              from,
              through: current,
              latestPlan: projectKpis(
                addDays(current, 7),
                authoredAssessedLatestKpis(),
              ),
              weeks: Array.from(
                {
                  length:
                    (Date.parse(current) - Date.parse(from)) / 604800000 + 1,
                },
                (_, index) => {
                  const weekStart = addDays(from, index * 7);
                  return { weekStart, kpis: saved(weekStart) };
                },
              ),
            }
          : { record: null, kpis: saved(current) },
      );
    }),
  );
  try {
    render(<WeeklySmokeView />);
    const weekly = async (action: string) =>
      (await commandWithoutSleeping({ type: "weeklyKpis", action })).result;
    expect((await weekly("current")).ok).toBe(true);
    await screen.findByRole("table");
    expect((await weekly("observe")).ready).toBe(true);
    expect((await weekly("progress")).ok).toBe(true);
    expect((await weekly("compareRun")).ok).toBe(false);
    expect((await weekly("compareOpen")).ok).toBe(true);
    expect(posts).toHaveLength(0);
    expect((await weekly("compareRun")).ok).toBe(true);
    expect(posts).toHaveLength(1);
    act(sizeCharts);
    expect(await weekly("observe")).toMatchObject({
      comparisonVisible: true,
      comparisonOriginal: true,
      trustedInput: false,
    });
    const legend = screen.getByRole("list", { name: "Achievement series" });
    const panel = screen.getByRole("status");
    panel.append(" private result");
    const capture = { type: "captureView", view: "weeklyKpis", preset: "wide" };
    expect((await commandWithoutSleeping(capture)).result.ok).toBe(true);
    expect(legend.firstElementChild?.hasAttribute("data-smoke-reveal")).toBe(
      true,
    );
    expect(panel.hasAttribute("data-smoke-reveal")).toBe(false);
    smoke.__trainerSmokeRestore();
    expect(legend.firstElementChild?.hasAttribute("data-smoke-reveal")).toBe(
      false,
    );
    expect(await weekly("compareDetails")).toMatchObject({
      comparisonDetails: true,
    });
    expect(await weekly("compareClear")).toMatchObject({
      comparisonVisible: false,
      comparisonOriginal: true,
    });
    expect(
      (
        await commandWithoutSleeping({
          type: "weeklyKpis",
          action: "compareRun",
          week: weekAt(1),
        })
      ).result.ok,
    ).toBe(false);
    delete smoke.__trainerOrdinaryIsolated;
    expect((await weekly("compareOpen")).ok).toBe(false);
    expect(posts).toHaveLength(1);
  } finally {
    smoke.__trainerSmokeRestore();
  }
});

it("reveals only the finite authored automatic points and restores all masks", async () => {
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const read = projectKpis("2026-11-09", authoredAssessedLatestKpis());
  read.sets[1].items[0].tracks[1].pointsRule = { kind: "proportional" };
  read.assessments[1].items[0].actuals[1].awardedPoints = null;
  read.measured = {
    weekStart: read.weekStart,
    timeZone: "UTC",
    revision: "m",
    concepts: {
      "authored-sessions": {
        success: {
          recipeVersion: 1,
          status: "measured",
          values: { duration: 150 },
          signatures: {
            duration: JSON.stringify([
              "numeric",
              "minutes",
              "Selected session duration",
            ]),
          },
          measuredAt: new Date().toISOString(),
          asOf: new Date().toISOString(),
          basis: "authored",
        },
      },
    },
  };
  render(
    <section className="weekly-plan-panel">
      <WeeklyKpiScorecard kpis={read} loadSet={() => {}} />
      <p>999.123 private points</p>
    </section>,
  );
  expect(
    (await command({ type: "captureView", view: "weeklyKpis", preset: "wide" }))
      .result.ok,
  ).toBe(true);
  expect(screen.getByText("30 / 30").hasAttribute("data-smoke-reveal")).toBe(
    true,
  );
  expect(
    screen
      .getByText("92.5 / 80 points · 115.63%")
      .hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  expect(
    screen
      .getByText("999.123 private points")
      .hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  smoke.__trainerSmokeRestore();
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  delete smoke.__trainerOrdinaryIsolated;
});

it("admits only the exact authored suffix scorecard and restores the mask", async () => {
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const copy =
    "1 m climbed = 1 credit; 1 km recorded snowboard descent = 150 credits.";
  const adaptedLongest = "600-credit threshold on the longest outing only.";
  const cutoff = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date());
  const fixture = (explanation: string, longestCopy?: string | null) => (
    <section className="weekly-plan-panel">
      <section className="weekly-kpis">
        <p className="training-plan-meta">
          {`Actuals measured ${cutoff} · Points not assessed`}
        </p>
        <table>
          <tbody>
            <tr>
              <th scope="row">
                Weekly ascent credit<small>{explanation}</small>
              </th>
              <td>685.38 ascent credits</td>
            </tr>
            <tr>
              <th scope="row">
                Ascent on longest outing
                {longestCopy ? <small>{longestCopy}</small> : null}
              </th>
              <td>
                {longestCopy === undefined
                  ? "400.05 m"
                  : "≥ 600 ascent credits"}
              </td>
            </tr>
            <tr>
              <th scope="row">
                Weekly distance credit
                <small>Blended distance for the week.</small>
                <small>Monitoring</small>
              </th>
              <td>30 private credits</td>
              <td>23.5 credits</td>
            </tr>
            <tr>
              <th scope="row">
                Z1+Z2<small>Monitoring</small>
              </th>
              <td>Unknown</td>
              <td>100</td>
            </tr>
            <tr>
              <th scope="row">
                Real ascent<small>Monitoring</small>
              </th>
              <td>≥ 120</td>
              <td>
                <div>100</div>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
    </section>
  );
  const { rerender } = render(fixture(copy));
  const capture = { type: "captureView", view: "weeklyKpis", preset: "wide" };
  expect((await command(capture)).result.ok).toBe(true);
  for (const text of [
    `Actuals measured ${cutoff} · Points not assessed`,
    copy,
    "685.38 ascent credits",
    "400.05 m",
    "23.5 credits",
    "≥ 120",
  ])
    expect(screen.getByText(text).hasAttribute("data-smoke-reveal")).toBe(true);
  expect(
    screen.getByText("30 private credits").hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  const [unrelatedValue, hiddenSuffixValue] = screen.getAllByText("100");
  expect(unrelatedValue.hasAttribute("data-smoke-reveal")).toBe(false);
  expect(hiddenSuffixValue.hasAttribute("data-smoke-reveal")).toBe(true);
  smoke.__trainerSmokeRestore();
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  rerender(fixture(copy, adaptedLongest));
  expect((await command(capture)).result.ok).toBe(true);
  expect(
    screen.getByText(adaptedLongest).hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  expect(
    screen.getByText("≥ 600 ascent credits").hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  smoke.__trainerSmokeRestore();
  rerender(fixture(copy, null));
  expect((await command(capture)).result.ok).toBe(true);
  expect(
    screen.getByText("≥ 600 ascent credits").hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  smoke.__trainerSmokeRestore();
  rerender(fixture(copy, "Private longest subtitle."));
  expect((await command(capture)).result.ok).toBe(false);
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  rerender(fixture(copy + " Private suffix."));
  expect((await command(capture)).result.ok).toBe(false);
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
});

it("reveals only the exact safe Weekly storage failure during ordinary capture", async () => {
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const message =
    "Read weekly document: Saved weekly document is not valid JSON. (weekly_stored_json_invalid)";
  const { rerender } = render(
    <section className="weekly-plan-panel">
      <div role="alert">
        <p>{message}</p>
        <p>Private nearby content</p>
      </div>
    </section>,
  );
  expect(
    (await command({ type: "weeklyKpis", action: "observe" })).result
      .storageErrorVisible,
  ).toBe(true);
  expect(
    (await command({ type: "captureView", view: "weeklyKpis", preset: "wide" }))
      .result.ok,
  ).toBe(true);
  expect(screen.getByText(message).hasAttribute("data-smoke-reveal")).toBe(
    true,
  );
  expect(
    screen
      .getByText("Private nearby content")
      .hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  smoke.__trainerSmokeRestore();
  rerender(
    <section className="weekly-plan-panel">
      <div role="alert">
        <p>{message} private suffix</p>
      </div>
    </section>,
  );
  expect(
    (await command({ type: "captureView", view: "weeklyKpis", preset: "wide" }))
      .result.ok,
  ).toBe(false);
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  delete smoke.__trainerOrdinaryIsolated;
});

it("admits only finite ordinary KPI actions and masks every noncanonical/private value", async () => {
  smoke.__trainerOrdinaryIsolated = { runId: "run" };
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  const view = render(
    <section className="weekly-plan-panel">
      <WeeklyKpiScorecard
        kpis={projectKpis("2026-11-09", authoredAssessedLatestKpis())}
        loadSet={() => {}}
      />
      <p>Private adjacent history must remain hidden</p>
    </section>,
  );
  const observed = (await command({ type: "weeklyKpis", action: "observe" }))
    .result;
  expect(observed).toMatchObject({
    ok: true,
    ready: true,
    aboveHundred: true,
    unknown: true,
    progress: false,
    trustedInput: false,
  });
  const documentHeight = vi
    .spyOn(document.documentElement, "scrollHeight", "get")
    .mockReturnValue(1700);
  expect(
    (await command({ type: "weeklyKpis", action: "observe" })).result.contained,
  ).toBe(false);
  documentHeight.mockRestore();
  expect(
    (await command({ type: "captureView", view: "weeklyKpis", preset: "wide" }))
      .result.ok,
  ).toBe(true);
  expect(
    screen
      .getByText("Private adjacent history must remain hidden")
      .hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  expect(
    screen
      .getByRole("rowheader", { name: "T0319 authored sessions · sessions" })
      .hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  smoke.__trainerSmokeRestore();
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
  for (const invalid of [
    { type: "weeklyKpis", action: "save" },
    { type: "weeklyKpis", action: "observe", selector: "body" },
    { type: "weeklyKpis", action: "settings" },
    { type: "weeklyKpis", action: "original" },
    { type: "weeklyKpis", action: "latest" },
  ])
    expect((await command(invalid)).result.ok).toBe(false);
  view.container.querySelector("tbody th[scope='row']")!.textContent =
    "Private replacement";
  expect(
    (await command({ type: "captureView", view: "weeklyKpis", preset: "wide" }))
      .result.ok,
  ).toBe(false);
  expect(document.querySelector("#trainer-smoke-sanitizer")).toBeNull();
  delete smoke.__trainerOrdinaryIsolated;
  expect(
    (await command({ type: "weeklyKpis", action: "observe" })).result.ok,
  ).toBe(false);
});

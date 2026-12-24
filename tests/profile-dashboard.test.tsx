/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sparseStrength } from "./activity-fixtures";
import { stubNativeDialog } from "./native-dialog-stub";

beforeEach(stubNativeDialog);
import { metadata } from "../src/app/layout";
import { TrainerDashboard } from "../src/app/trainer-dashboard";
import { ActivityView } from "../src/app/dashboard/activity-view";
import { analyzeTerrainSections } from "../src/lib/analytics/terrain-sections";
import { buildActivityDashboardRoute } from "../src/lib/analytics/activity-dashboard-calculations";
import type { ActivityDashboardPayload } from "../src/app/dashboard/contracts";
import {
  emptyAthleteBaseline,
  emptyBodyMetrics,
} from "../src/app/dashboard/contracts";

const emptyChat = {
  conversationId: "default",
  messages: [],
  contextWindow: 0,
  historyLimit: 12,
};

function chatControls() {
  const chat = document.querySelector<HTMLElement>(
    'section.trainer-card[aria-label="Trainer chat"]',
  );
  if (!chat) throw new Error("Trainer chat region not found");
  return within(chat);
}

function jsonResponse(body: unknown, init?: ResponseInit) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: init?.status ?? 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

function selectionResponse(init?: RequestInit) {
  return jsonResponse(
    init?.method === "PUT"
      ? JSON.parse(String(init.body))
      : { conversationId: "default" },
  );
}

function syncStreamResponse(events: unknown[]) {
  const encoder = new TextEncoder();
  return Promise.resolve(
    new Response(
      new ReadableStream({
        start(controller) {
          for (const event of events) {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          }
          controller.close();
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } },
    ),
  );
}

function controlledSyncStream() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const response = Promise.resolve(
    new Response(
      new ReadableStream<Uint8Array>({
        start(nextController) {
          controller = nextController;
        },
      }),
      { headers: { "content-type": "application/x-ndjson" } },
    ),
  );
  return {
    response,
    push(event: unknown) {
      controller?.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    },
    pushRaw(chunk: string) {
      controller?.enqueue(encoder.encode(chunk));
    },
    close() {
      controller?.close();
      controller = null;
    },
  };
}

function withChatChannel(
  fetchFixture: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>,
) {
  const channelId = "authored-channel";
  let stream = controlledSyncStream();
  const active = new Map<string, (event: Record<string, unknown>) => void>();
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== "/api/chat") return fetchFixture(input, init);
    if (init?.method === "DELETE") {
      const { turnId } = JSON.parse(String(init.body));
      active.get(turnId)?.({
        type: "error",
        code: "aborted",
        message: "Cancelled",
        retryable: true,
      });
      return new Response(null, { status: 204 });
    }
    if (init?.method !== "POST") {
      stream = controlledSyncStream();
      const ownedStream = stream;
      init?.signal?.addEventListener("abort", () => ownedStream.close(), {
        once: true,
      });
      stream.push({ type: "ready", channelId });
      return stream.response;
    }
    const { conversationId, turnId } = JSON.parse(String(init.body));
    const ownedStream = stream;
    let terminal = false;
    const emit = (event: Record<string, unknown>) => {
      if (init.signal?.aborted || terminal) return;
      terminal = event.type === "done" || event.type === "error";
      if (terminal) active.delete(turnId);
      ownedStream.push({
        type: "turn",
        conversationId,
        turnId,
        event: { conversationId, ...event },
      });
    };
    active.set(turnId, emit);
    const response = await fetchFixture(input, init);
    if (!response.ok) return response;
    if (response.headers.get("content-type")?.includes("application/json")) {
      const { messages } = await response.json();
      for (const message of messages ?? []) {
        if (message.role === "assistant")
          emit({ type: "done", assistantMessage: message });
        else emit({ type: "start", userMessage: message });
      }
      if (!terminal)
        emit({
          type: "error",
          code: "fixture_ended",
          message: "End of test turn",
          retryable: true,
        });
    } else if (response.body) {
      const decoder = new TextDecoder();
      let buffer = "";
      response.body
        .pipeTo(
          new WritableStream<Uint8Array>({
            write(value) {
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";
              for (const line of lines) if (line) emit(JSON.parse(line));
            },
            close() {
              if (!terminal && !init.signal?.aborted) {
                ownedStream.close();
              }
            },
          }),
        )
        .catch((error: unknown) =>
          emit({
            type: "error",
            code: "fixture_failed",
            message: String(error),
          }),
        );
    }
    return new Response(null, { status: 202 });
  };
}

function profile(
  goals: string[] = ["Build hiking endurance"],
  preferences: Record<string, unknown> = { coachingStyle: "direct" },
) {
  return {
    goals,
    sports: ["hiking", "mountaineering"],
    constraints: ["no running this week"],
    preferences,
  };
}

function importSummary(overrides: Record<string, unknown> = {}) {
  return {
    activities: 247,
    healthDays: 933,
    healthCoverage: {
      totalRows: 933,
      completeDays: 900,
      partialDays: 20,
      missingDays: 13,
      metrics: {
        sleepDays: 870,
        restingHeartRateDays: 920,
        hrvDays: 812,
        stressDays: 880,
        stepsDays: 933,
        calorieDays: 910,
        bodyBatteryDays: 777,
      },
    },
    detailedActivities: 245,
    detailCoverage: {
      total: 247,
      pending: 1,
      available: 230,
      partial: 15,
      unsupported: 1,
      retryableFailures: 0,
      preservedFailures: 0,
      inProgress: 0,
      terminal: 246,
    },
    athleteBaseline: {
      availability: "available",
      fetchedAt: "2026-07-22T08:00:00.000Z",
      lastAttemptAt: "2026-07-22T08:00:00.000Z",
      values: {
        cyclingFtpWatts: 250,
        cyclingFtpMeasuredOn: "2026-07-01",
        cyclingFtpSourceStale: false,
        availableTrainingDays: ["Tuesday", "Thursday"],
        preferredLongTrainingDays: ["Saturday"],
        configuredMaxHeartRateBpm: 190,
        heartRateZones: { status: "garmin_configured", boundaries: [] },
      },
    },
    bodyMetrics: {
      availability: "available",
      source: "garmin_mcp",
      fetchedAt: "2026-07-22T08:00:00.000Z",
      lastAttemptAt: "2026-07-22T08:00:00.000Z",
      preservedPrevious: false,
      currentWeightSource: "weigh_in",
      weighInAvailability: "available",
      values: { weightKg: 75, heightCm: 182 },
      history: {
        availability: "available",
        source: "weigh_in",
        rangeStart: "2026-01-01",
        rangeEnd: "2026-07-22",
        count: 42,
      },
    },
    ...overrides,
  };
}

type ActivityListTestItem = {
  garminId: string;
  name: string;
  label: string;
  sport: string;
  date: string;
  startedAt: string;
  durationSec: number;
  distanceMeters: number;
  elevationGainMeters: number;
  avgHeartRate: number;
  detailStatus: string;
  snowRunDistanceMeters?: number | null;
};

function activityListItem(
  index: number,
  overrides: Partial<ActivityListTestItem> = {},
): ActivityListTestItem {
  const id = (111111 + index).toString();
  return {
    garminId: id,
    name: `Activity ${index}`,
    label: `Activity ${index}`,
    sport: index % 2 ? "cycling" : "running",
    date: "2026-08-01",
    startedAt: "2026-08-01T07:00:00.000Z",
    durationSec: 3600,
    distanceMeters: 10000 + index,
    elevationGainMeters: 260,
    avgHeartRate: 145,
    detailStatus: "available",
    ...overrides,
  };
}

function openSettings() {
  fireEvent.click(screen.getByRole("button", { name: "Profile & data" }));
}

function stubViewport(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

async function expandConversationSelector() {
  const toggle = await screen.findByRole("button", {
    name: /conversation selector$/,
  });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}

async function openConversationMenu(title: string) {
  await expandConversationSelector();
  fireEvent.click(
    await screen.findByRole("button", {
      name: `Conversation options for "${title}"`,
    }),
  );
}

async function clickConversationMenuItem(title: string, name: string) {
  await openConversationMenu(title);
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

function setTranscriptMetrics(
  transcript: HTMLElement,
  values: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperties(transcript, {
    scrollHeight: { value: values.scrollHeight, configurable: true },
    clientHeight: { value: values.clientHeight, configurable: true },
    scrollTop: {
      value: values.scrollTop,
      configurable: true,
      writable: true,
    },
  });
}

function captureAnimationFrames() {
  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callbacks.push(callback);
    return callbacks.length;
  });
  return {
    flush() {
      for (const callback of callbacks.splice(0)) callback(performance.now());
    },
  };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("app metadata", () => {
  it("uses the Outbeat tab title with the Garmin descriptor and favicon", () => {
    expect(metadata.title).toBe("Outbeat — AI trainer for Garmin Connect");
    expect(metadata.icons).toEqual({
      icon: [{ url: "/icon.png", type: "image/png" }],
    });
  });
});

describe("TrainerDashboard Profile hydration", () => {
  it("keeps domain errors and retry behavior through handled async UI adapters", async () => {
    let failing = false;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile")
        return failing
          ? Promise.reject(new Error("Profile temporarily unavailable"))
          : jsonResponse(profile());
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(React.createElement(TrainerDashboard));
    openSettings();
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Goals") as HTMLTextAreaElement).value,
      ).toBe("Build hiking endurance"),
    );
    failing = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved Profile" }),
    );
    await waitFor(() =>
      expect(
        screen.getAllByText(/Profile temporarily unavailable/).length,
      ).toBeGreaterThan(0),
    );
    expect(
      screen.queryByText(/Unexpected background action failure/),
    ).toBeNull();
    failing = false;
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved Profile" }),
    );
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Goals") as HTMLTextAreaElement).value,
      ).toBe("Build hiking endurance"),
    );
  });

  it("shows newline-separated sports examples without populating or saving an empty Profile", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile")
        return jsonResponse({ ...profile([]), sports: [] });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    openSettings();

    await waitFor(() =>
      expect(
        (screen.getByLabelText("Constraints") as HTMLTextAreaElement).value,
      ).toBe("no running this week"),
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Save Profile",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    const sports = screen.getByLabelText(
      "Favourite activities",
    ) as HTMLTextAreaElement;
    expect(sports.placeholder).toBe("hiking\nmountaineering");
    expect(sports.placeholder).not.toContain("\\n");
    expect(sports.value).toBe("");
    expect(screen.queryByText("Source: Garmin")).toBeNull();
    expect(screen.queryByText("Imported facts: Garmin")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/profile",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("loads a saved Profile on no-auth startup but keeps it hidden until Profile & data opens", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile());
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(screen.queryByLabelText("Goals")).toBeNull();
    expect(screen.queryByText(/Sign in/i)).toBeNull();

    openSettings();

    await waitFor(() => {
      expect(
        (screen.getByLabelText("Goals") as HTMLTextAreaElement).value,
      ).toBe("Build hiking endurance");
    });
    expect(
      (screen.getByLabelText("Favourite activities") as HTMLTextAreaElement)
        .value,
    ).toBe("hiking\nmountaineering");
    expect(screen.queryByLabelText("Preferences JSON")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/dev-login",
      expect.anything(),
    );
  });

  it("defaults the entire LLM debug disclosure closed and preserves independent trace details", async () => {
    const debugPayload = {
      conversationId: "default",
      messages: [
        {
          id: "assistant-debug-1",
          role: "assistant",
          content: "User-facing answer only.",
          createdAt: "2026-07-24T12:00:00.000Z",
          grounding: {
            debugTrace: {
              schemaVersion: 1,
              capturedAt: "2026-07-24T12:00:00.000Z",
              provider: "deepseek",
              model: "deepseek-chat",
              providerCalls: [{ index: 1, purpose: "planner" }],
              toolSteps: [{ index: 1, tool: "runReadOnlySql" }],
              finalAnswer: "Synthetic diagnostic context. ".repeat(100),
              caps: { string: 1200 },
            },
          },
        },
        {
          id: "assistant-no-debug-1",
          role: "assistant",
          content: "Older synthetic assistant answer. ".repeat(10),
          createdAt: "2026-07-24T11:00:00.000Z",
          grounding: null,
        },
      ],
      contextWindow: 2,
      historyLimit: 40,
      llmDebugTracesEnabled: true,
    };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(debugPayload);
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("User-facing answer only.")).toBeTruthy();
    expect(screen.queryByText("runReadOnlySql")).toBeNull();

    openSettings();

    const dialog = screen.getByRole("dialog", { name: "Profile & data" });
    const summary = within(dialog).getByText("LLM debug traces", {
      exact: false,
    });
    const disclosure = summary.closest("details") as HTMLDetailsElement;
    const traces = Array.from(
      disclosure.querySelectorAll<HTMLDetailsElement>(".debug-trace-item"),
    );
    const traceSummaries = traces.map((trace) =>
      trace.querySelector("summary")!,
    );
    const warning = within(disclosure).getByText(
      /Local developer diagnostics are enabled/,
    );
    const diagnostic = within(disclosure).getByText(/runReadOnlySql/);
    const missing = within(disclosure).getByText(
      "No debug trace captured for this assistant message.",
    );

    expect(disclosure.open).toBe(false);
    expect(disclosure.hasAttribute("open")).toBe(false);
    expect(within(summary).getByText("2 assistant turns")).toBeTruthy();
    expect(warning.parentElement).toBe(disclosure);
    expect(traceSummaries[0].textContent).toContain(
      "Older synthetic assistant answer.",
    );
    expect(traceSummaries[1].textContent).toContain("User-facing answer only.");
    expect(traces.every((trace) => !trace.open)).toBe(true);
    expect(missing.closest("details")).toBe(traces[0]);
    expect(diagnostic.closest("details")).toBe(traces[1]);

    const requestsBeforeToggle = fetchMock.mock.calls.length;
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    expect(traces.every((trace) => !trace.open)).toBe(true);
    fireEvent.click(traceSummaries[1]);
    expect(traces[1].open).toBe(true);
    expect(traces[0].open).toBe(false);
    fireEvent.click(traceSummaries[0]);
    expect(traces[0].open).toBe(true);
    fireEvent.click(traceSummaries[0]);
    expect(traces[0].open).toBe(false);

    fireEvent.click(summary);
    expect(disclosure.open).toBe(false);
    expect(traces[1].open).toBe(true);
    expect(disclosure.contains(diagnostic)).toBe(true);
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    expect(traces[1].open).toBe(true);
    fireEvent.click(traceSummaries[1]);
    expect(traces[1].open).toBe(false);
    expect(fetchMock.mock.calls.length).toBe(requestsBeforeToggle);

    fireEvent.change(screen.getByLabelText("Goals"), {
      target: { value: "Synthetic unsaved goal" },
    });
    expect(disclosure.open).toBe(true);
    fireEvent.click(summary);
    fireEvent.change(screen.getByLabelText("Goals"), {
      target: { value: "Another synthetic unsaved goal" },
    });
    expect(disclosure.open).toBe(false);

    fireEvent.click(summary);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close Profile & data" }),
    );
    expect(screen.queryByRole("dialog", { name: "Profile & data" })).toBeNull();
    openSettings();
    const reopened = screen
      .getByText("LLM debug traces", { exact: false })
      .closest("details") as HTMLDetailsElement;
    expect(reopened).not.toBe(disclosure);
    expect(reopened.open).toBe(false);
    expect(reopened.hasAttribute("open")).toBe(false);
    expect(
      Array.from(reopened.querySelectorAll("details")).every(
        (trace) => !trace.open,
      ),
    ).toBe(true);
  });

  it("keeps the enabled empty LLM disclosure closed until deliberately opened", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (
          url.startsWith("/api/chat") ||
          (url.startsWith("/api/conversations/") && init?.method === "GET")
        ) {
          return jsonResponse({ ...emptyChat, llmDebugTracesEnabled: true });
        }
        if (url === "/api/profile") return jsonResponse(profile([]));
        return jsonResponse({ ok: true });
      }),
    );
    render(React.createElement(TrainerDashboard));
    openSettings();
    const summary = await screen.findByText("LLM debug traces", {
      exact: false,
    });
    const disclosure = summary.closest("details") as HTMLDetailsElement;
    const empty = within(disclosure).getByText(
      "No assistant messages in the active conversation yet.",
    );
    expect(within(summary).getByText("0 assistant turns")).toBeTruthy();
    expect(disclosure.open).toBe(false);
    expect(disclosure.hasAttribute("open")).toBe(false);
    expect(empty.closest("details")).toBe(disclosure);
    expect(disclosure.querySelector(".debug-trace-item")).toBeNull();
    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    fireEvent.click(summary);
    expect(disclosure.open).toBe(false);
  });

  it("keeps the LLM debug section absent for a disabled payload", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({ ...emptyChat, llmDebugTracesEnabled: false });
      }
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    openSettings();

    await waitFor(() =>
      expect(
        screen.queryByText("LLM debug traces", { exact: false }),
      ).toBeNull(),
    );
  });

  it("keeps Diagnostics collapsed until opened", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(
      screen.queryByText(
        "Ready. Local trainer is available; verify the connector when needed.",
      ),
    ).toBeNull();

    openSettings();
    fireEvent.click(screen.getByText(/Current operation/));

    expect(
      await screen.findByText(
        "Ready. Local trainer is available; verify the connector when needed.",
      ),
    ).toBeTruthy();
  });

  it("omits the header context chip while preserving per-message local evidence", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              content: "Synthesized trainer answer from local evidence.",
              createdAt: "2026-07-21T12:00:00.000Z",
              grounding: {
                tool: "runMathAnalysis",
                summary: "Detailed ranking rows should stay hidden.",
                privacy: "Computed from local normalized SQLite only.",
              },
            },
          ],
          contextWindow: 6,
          historyLimit: 40,
        });
      }
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(
      await screen.findByText(
        "Synthesized trainer answer from local evidence.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Active chat context/i)).toBeNull();
    expect(
      screen.queryByText("Active chat context · local evidence"),
    ).toBeNull();
    expect(screen.getAllByText("Source: Garmin")).toHaveLength(1);
    const answer = screen.getByText(
      "Synthesized trainer answer from local evidence.",
    );
    expect(
      answer
        .closest(".chat-message")
        ?.querySelector(".garmin-source-label")
        ?.nextElementSibling?.contains(answer),
    ).toBe(true);
    expect(screen.queryByText(/local messages/i)).toBeNull();
    expect(screen.queryByText(/recent local turns/i)).toBeNull();
    expect(screen.queryByText(/ · grounded/i)).toBeNull();
    expect(
      screen.queryByText("Detailed ranking rows should stay hidden."),
    ).toBeNull();
    expect(
      screen.queryByText("Computed from local normalized SQLite only."),
    ).toBeNull();
  });

  it("renders streamed trainer progress status before the response starts", async () => {
    const stream = controlledSyncStream();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/chat") && init?.method === "POST") {
        return stream.response;
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "What should I do tomorrow?" },
    });
    await waitFor(() =>
      expect(
        (
          chatControls().getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(chatControls().getByRole("button", { name: "Send" }));

    stream.push({
      type: "start",
      conversationId: "default",
      userMessage: {
        id: "user-1",
        role: "user",
        content: "What should I do tomorrow?",
        createdAt: "2026-07-21T12:00:00.000Z",
      },
    });
    stream.push({ type: "status", message: "Preparing local context…" });

    expect(screen.queryByText("Trainer is thinking…")).toBeNull();
    const thinkingIndicator = screen.getByTestId("pending-thinking-indicator");
    expect(thinkingIndicator.getAttribute("aria-hidden")).toBe("true");
    expect(thinkingIndicator.querySelectorAll("span")).toHaveLength(3);
    const stepStatus = await screen.findByTestId("pending-step-status");
    expect(stepStatus.closest('[aria-hidden="true"]')).toBeNull();
    expect(stepStatus.closest('[aria-live="polite"]')).not.toBeNull();
    expect(stepStatus.closest('[aria-atomic="true"]')).not.toBeNull();
    expect(screen.queryByTestId("pending-counters")).toBeNull();
    expect(stepStatus.textContent).toBe("Preparing local context…");

    stream.push({
      type: "status",
      message: "Asking the model to choose how to answer…",
      counters: { modelCalls: 1, toolsSucceeded: 0, toolsUnsuccessful: 0 },
    });
    await waitFor(() => {
      expect(screen.getByTestId("pending-step-status").textContent).toBe(
        "Asking the model to choose how to answer…",
      );
    });
    const counters = await screen.findByTestId("pending-counters");
    expect(counters.textContent).toBe(
      "Model calls: 1 · Tools: 0 succeeded · 0 unsuccessful",
    );
    expect(counters.className).toBe("pending-counters");
    expect(counters.closest('[aria-live="polite"]')).toBe(
      stepStatus.closest('[aria-live="polite"]'),
    );
    expect(
      stepStatus.compareDocumentPosition(counters) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    stream.push({ type: "status", message: "Legacy status without counters" });
    await waitFor(() =>
      expect(screen.queryByTestId("pending-counters")).toBeNull(),
    );
    expect(screen.queryByText("Analyzing context")).toBeNull();
    expect(screen.queryByText("Weighing options")).toBeNull();
    expect(screen.queryByText("Preparing response")).toBeNull();
    expect(
      screen.queryByText("Trainer is thinking with bounded local history…"),
    ).toBeNull();

    stream.pushRaw(
      JSON.stringify({
        type: "status",
        message: "Checking local sync status…",
      }) +
        "\n" +
        '{"type":"status","message":"Reviewing the',
    );
    stream.pushRaw(
      ' local query result…","counters":{"modelCalls":2,"toolsSucceeded":1,"toolsUnsuccessful":0}}\n',
    );
    await waitFor(() => {
      expect(screen.getByTestId("pending-step-status").textContent).toContain(
        "Reviewing the local query result…",
      );
    });
    expect(screen.getByTestId("pending-counters").textContent).toContain(
      "Model calls: 2",
    );
    stream.push({ type: "delta", textDelta: "Keep tomorrow easy." });
    stream.push({ type: "status", message: "Stale progress after answer" });
    expect(await screen.findByText("Keep tomorrow easy.")).toBeTruthy();
    expect(screen.queryByTestId("pending-counters")).toBeNull();
    expect(screen.queryByTestId("pending-step-status")).toBeNull();
    stream.push({
      type: "done",
      assistantMessage: {
        id: "assistant-1",
        role: "assistant",
        content: "Keep tomorrow easy.",
        createdAt: "2026-07-21T12:00:01.000Z",
      },
      conversationId: "default",
      contextWindow: 5,
      historyLimit: 40,
    });
    await waitFor(() => {
      expect(screen.queryByTestId("pending-thinking-indicator")).toBeNull();
      expect(screen.queryByTestId("pending-step-status")).toBeNull();
    });
    stream.close();
  });

  it.each(["done", "error", "cancel"])(
    "clears startup progress on %s without waiting for stream close and ignores late statuses",
    async (terminal) => {
      let stream = controlledSyncStream();
      vi.stubGlobal(
        "fetch",
        withChatChannel(
          vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url === "/api/conversations/selection")
              return selectionResponse(init);
            if (url === "/api/profile") return jsonResponse(profile([]));
            if (url.startsWith("/api/chat") && init?.method === "POST")
              return stream.response;
            if (
              url.startsWith("/api/chat") ||
              (url.startsWith("/api/conversations/") && init?.method === "GET")
            )
              return jsonResponse(emptyChat);
            return jsonResponse({ ok: true });
          }),
        ),
      );
      render(React.createElement(TrainerDashboard));
      fireEvent.change(screen.getByLabelText("Message"), {
        target: { value: "Status please" },
      });
      await waitFor(() =>
        expect(
          (
            chatControls().getByRole("button", {
              name: "Send",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(chatControls().getByRole("button", { name: "Send" }));
      expect(await screen.findByTestId("pending-step-status")).toHaveProperty(
        "textContent",
        "Starting your request…",
      );
      stream.push({
        type: "status",
        message: "Reviewing local results…",
        counters: { modelCalls: 2, toolsSucceeded: 1, toolsUnsuccessful: 1 },
      });
      expect(await screen.findByTestId("pending-counters")).toBeTruthy();
      const streaming = screen.getByRole("button", { name: "Streaming…" });
      const modelGroup = screen
        .getByRole("combobox", { name: "Trainer model" })
        .closest(".chat-model-control");
      expect(modelGroup?.nextElementSibling).toBe(streaming);
      expect(
        screen.getByRole("button", { name: "Cancel" }).nextElementSibling,
      ).toBe(streaming.parentElement);
      if (terminal === "cancel") {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      }
      stream.push(
        terminal === "done"
          ? {
              type: "done",
              conversationId: "default",
              assistantMessage: {
                id: "done-1",
                role: "assistant",
                content: "Finished",
                createdAt: "2026-09-12T10:00:00Z",
              },
            }
          : {
              type: "error",
              code: "chat_failed",
              message: "Unavailable",
              retryable: true,
            },
      );
      stream.push({ type: "status", message: "Obsolete progress" });
      await waitFor(() =>
        expect(screen.queryByTestId("pending-step-status")).toBeNull(),
      );
      expect(screen.queryByText("Obsolete progress")).toBeNull();
      expect(screen.queryByTestId("pending-counters")).toBeNull();
      stream.close();
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Streaming…" })).toBeNull(),
      );
      stream = controlledSyncStream();
      fireEvent.change(screen.getByLabelText("Message"), {
        target: { value: "Try a new request" },
      });
      await waitFor(() =>
        expect(
          (
            chatControls().getByRole("button", {
              name: "Send",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(chatControls().getByRole("button", { name: "Send" }));
      expect(await screen.findByTestId("pending-step-status")).toHaveProperty(
        "textContent",
        "Starting your request…",
      );
      expect(screen.queryByTestId("pending-counters")).toBeNull();
      stream.push({
        type: "status",
        message: "New request progress",
        counters: { modelCalls: -1, toolsSucceeded: 0, toolsUnsuccessful: 0 },
      });
      await waitFor(() =>
        expect(screen.getByTestId("pending-step-status").textContent).toBe(
          "New request progress",
        ),
      );
      expect(screen.queryByTestId("pending-counters")).toBeNull();
      stream.close();
      await waitFor(() =>
        expect(screen.queryByTestId("pending-step-status")).toBeNull(),
      );
    },
  );

  it("refreshes the summary after a completed reply", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/chat") && init?.method === "POST") {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-1",
              role: "assistant",
              content: "Use an easy aerobic effort tomorrow.",
              createdAt: "2026-07-21T12:00:00.000Z",
            },
          ],
          contextWindow: 5,
          historyLimit: 40,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));
    openSettings();
    fireEvent.click(screen.getByText(/Current operation/));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "What should I do tomorrow?" },
    });
    await waitFor(() =>
      expect(
        (
          chatControls().getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fetchMock.mockClear();
    fireEvent.click(chatControls().getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("Use an easy aerobic effort tomorrow."),
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/cross-chat-summary\?view=content(?:&|$)/),
      { cache: "no-store" },
    );
    expect(screen.queryByText(/Active chat context/i)).toBeNull();
    expect(screen.queryByText(/session lines/i)).toBeNull();
    expect(screen.queryByText(/recent local turns/i)).toBeNull();
  });

  it("renders one copy of the completed answer after partial delivery", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/chat") && init?.method === "POST") {
        return syncStreamResponse([
          {
            type: "start",
            userMessage: {
              id: "user-1",
              role: "user",
              content: "What should I do tomorrow?",
              createdAt: "2026-07-21T12:00:00.000Z",
            },
          },
          { type: "delta", textDelta: "Keep tomorrow easy." },
          {
            type: "done",
            assistantMessage: {
              id: "assistant-1",
              role: "assistant",
              content: "Keep tomorrow easy.",
              createdAt: "2026-07-21T12:00:01.000Z",
            },
            contextWindow: 7,
            historyLimit: 40,
          },
        ]);
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));
    openSettings();
    fireEvent.click(screen.getByText(/Current operation/));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "What should I do tomorrow?" },
    });
    await waitFor(() =>
      expect(
        (
          chatControls().getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(chatControls().getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Keep tomorrow easy.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    expect(screen.getAllByText("Keep tomorrow easy.")).toHaveLength(1);
    expect(screen.queryByText(/Active chat context/i)).toBeNull();
    expect(screen.queryByText(/session lines/i)).toBeNull();
    expect(screen.queryByText(/recent local turns/i)).toBeNull();
  });

  it("submits a non-empty composer message with Enter without inserting a newline", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/conversations/default?") &&
        init?.method === "GET"
      )
        return jsonResponse({
          ...emptyChat,
          messages: [
            {
              id: "earlier-turn",
              role: "assistant",
              content: "Earlier training advice.",
              createdAt: "2026-07-24T12:00:00.000Z",
            },
          ],
        });
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/model-settings")
        return jsonResponse({
          version: 3,
          options: [
            {
              id: "entry_enter",
              provider: "ollama",
              modelId: "synthetic/enter",
              label: "ollama / synthetic/enter",
              available: true,
            },
          ],
          selected: "entry_enter",
          status: "selected",
          available: true,
        });
      if (url === "/api/chat" && init?.method === "POST") {
        return jsonResponse({
          ...emptyChat,
          messages: [
            {
              id: "assistant-enter",
              role: "assistant",
              content: "Enter submitted this composer message.",
              createdAt: "2026-07-25T12:00:00.000Z",
            },
          ],
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));

    await screen.findByText("Earlier training advice.");
    const message = screen.getByLabelText("Message") as HTMLTextAreaElement;
    fireEvent.change(message, {
      target: { value: "  What should I do tomorrow?  " },
    });
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );

    await act(async () => {
      expect(fireEvent.keyDown(message, { key: "Enter", code: "Enter" })).toBe(
        false,
      );
    });

    expect(
      await screen.findByText("Enter submitted this composer message."),
    ).toBeTruthy();
    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url) === "/api/chat" && init?.method === "POST",
    );
    expect(postCalls).toHaveLength(1);
    expect(JSON.parse(String(postCalls[0]?.[1]?.body))).toMatchObject({
      conversationId: "default",
      message: "What should I do tomorrow?",
      channelId: expect.any(String),
      turnId: expect.any(String),
    });
    expect(message.value).toBe("");
  });

  it("preserves Shift+Enter as multiline input and keeps blank Enter guarded", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/chat" && init?.method === "POST") {
        return jsonResponse({
          ...emptyChat,
          messages: [
            {
              id: "assistant-unexpected",
              role: "assistant",
              content: "Unexpected submit",
              createdAt: "2026-07-25T12:00:00.000Z",
            },
          ],
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    const message = screen.getByLabelText("Message") as HTMLTextAreaElement;
    message.focus();
    fireEvent.change(message, { target: { value: "Line one" } });

    expect(
      fireEvent.keyDown(message, {
        key: "Enter",
        code: "Enter",
        shiftKey: true,
      }),
    ).toBe(true);
    expect(document.activeElement).toBe(message);

    fireEvent.change(message, { target: { value: "   " } });
    expect(fireEvent.keyDown(message, { key: "Enter", code: "Enter" })).toBe(
      false,
    );

    const postCalls = fetchMock.mock.calls.filter(
      ([url, init]) => String(url) === "/api/chat" && init?.method === "POST",
    );
    expect(postCalls).toHaveLength(0);
    expect(screen.queryByText("Unexpected submit")).toBeNull();
  });

  it("keeps composer actions in normal flow with scoped textarea typography and padding", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    const composerTextareaBlock =
      css.match(/\.message-composer textarea\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const actionsBlock =
      css.match(/\.composer-actions\s*\{([\s\S]*?)\}/)?.[1] ?? "";

    expect(composerTextareaBlock).toContain("padding: 16px;");
    expect(composerTextareaBlock).toContain("font-weight: 400;");
    expect(actionsBlock).toContain("position: static;");
    expect(actionsBlock).toContain("flex-wrap: nowrap;");
    expect(actionsBlock).toContain("--composer-control-height: 44px;");
    expect(actionsBlock).toContain("--composer-control-gap: 10px;");
    expect(actionsBlock).toContain("gap: var(--composer-control-gap);");
    expect(actionsBlock).toContain("margin-top: 10px;");
    expect(actionsBlock).toContain("padding: 0 8px 18px;");
    expect(css).toMatch(
      /\.composer-actions > button,\s*\.composer-submit-group > button\s*\{[^}]*--navigation-button-padding: 0 18px;[^}]*height: var\(--composer-control-height\);/,
    );
    const submitGroup =
      css.match(/\.composer-submit-group\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    expect(submitGroup).toContain("display: flex;");
    expect(submitGroup).toContain("align-items: center;");
    expect(submitGroup).toContain("gap: var(--composer-control-gap);");
    expect(submitGroup).toContain("max-width: 100%;");
    expect(submitGroup).toContain("min-width: 0;");
    expect(submitGroup).toContain("justify-content: flex-end;");
    expect(css).toMatch(
      /\.composer-submit-group > button\s*\{\s*flex-shrink: 0;/,
    );
    expect(css).not.toContain(".composer-actions button:last-child");
  });

  it("keeps the desktop app topbar visible outside the transcript scroll contract", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({
          ...emptyChat,
          messages: [
            {
              id: "assistant-long-chat",
              role: "assistant",
              content: "Long desktop transcript answer",
              createdAt: "2026-07-25T12:00:00Z",
            },
          ],
          contextWindow: 1,
        });
      }
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    stubViewport(false);

    const { container } = render(React.createElement(TrainerDashboard));

    expect(
      await screen.findByText("Long desktop transcript answer"),
    ).toBeTruthy();
    const topbars = Array.from(container.querySelectorAll(".app-topbar"));
    expect(topbars).toHaveLength(1);
    const topbar = topbars[0] as HTMLElement;
    expect(
      topbar.nextElementSibling?.classList.contains("chat-workspace"),
    ).toBe(true);

    const chat = screen.getByRole("region", { name: "Trainer chat" });
    expect(within(chat).queryByText("Daily trainer")).toBeNull();
    expect(within(chat).queryByText("Chat with your private coach")).toBeNull();
    expect(chat.getAttribute("aria-labelledby")).toBeNull();
    const transcript = within(chat).getByRole("log", {
      name: "Chat transcript",
    });
    setTranscriptMetrics(transcript, {
      scrollHeight: 1600,
      clientHeight: 360,
      scrollTop: 840,
    });
    fireEvent.scroll(transcript);

    const mainNavigation = within(topbar).getByRole("navigation", {
      name: "Main navigation",
    });
    const expectedTopbarButtons = [
      "Plan",
      "Activities",
      "Health",
      "Sync",
      "Memory",
      "Profile & data",
    ];
    for (const name of expectedTopbarButtons) {
      expect(
        mainNavigation.contains(
          within(mainNavigation).getByRole("button", { name }),
        ),
      ).toBe(true);
    }
    expect(
      Array.from(mainNavigation.querySelectorAll("button")).map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual([
      "Plan",
      "Activities",
      "Health",
      "Sync",
      "Memory",
      "Profile & data",
    ]);
    expect(
      within(topbar)
        .getByRole("button", { name: "Menu" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    const title = topbar.querySelector(".app-title");
    expect(title?.textContent?.trim()).toBe("Outbeat");
    expect(title?.getAttribute("title")).toBe("Outbeat");
    expect(title?.querySelector(".app-title-beat")?.textContent).toBe("beat");
    expect(topbar.textContent).toContain("Outbeat");
    expect(topbar.textContent).not.toContain("AI Trainer for Garmin Connect");
    expect(topbar.textContent).not.toContain("⌁");
    expect(topbar.textContent).not.toContain("Trainer chat");

    const css = readFileSync("src/app/style.css", "utf8");
    expect(css).toMatch(/@media \(min-width: 961px\)[\s\S]*\.app-topbar/);
    expect(css).toMatch(
      /\.app-topbar \{\s*display: flex;[\s\S]*justify-content: space-between;/,
    );
    expect(css).toMatch(/\.app-nav \{[\s\S]*display: flex;/);
    expect(css).toMatch(/\.app-title \{[\s\S]*text-overflow: ellipsis;/);
    expect(css).toMatch(
      /@media \(max-width: 640px\) \{[\s\S]*\.app-nav \{\s*display: none;/,
    );
    expect(css).toMatch(
      /@media \(max-width: 640px\) \{[\s\S]*\.app-mobile-menu \{\s*display: block;/,
    );
    expect(css).toMatch(/\.app-topbar \{[\s\S]*position: sticky;/);
    expect(css).toMatch(/\.dashboard-shell \{[\s\S]*overflow: hidden;/);
  });

  it("exposes primary actions through a dismissible mobile main menu", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    stubViewport(true);

    render(React.createElement(TrainerDashboard));

    const menuToggle = screen.getByRole("button", { name: "Menu" });
    expect(menuToggle.getAttribute("aria-haspopup")).toBe("dialog");
    expect(menuToggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(menuToggle);

    expect(menuToggle.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("dialog", { name: "Main menu" });
    const menuItems = [
      "Plan",
      "Activities",
      "Health",
      "Sync",
      "Memory",
      "Profile & data",
    ];
    for (const name of menuItems) {
      expect(menu.contains(within(menu).getByRole("button", { name }))).toBe(
        true,
      );
    }
    expect(
      Array.from(menu.querySelectorAll("nav button")).map((button) =>
        button.textContent?.trim(),
      ),
    ).toEqual([
      "Plan",
      "Activities",
      "Health",
      "Sync",
      "Memory",
      "Profile & data",
    ]);

    fireEvent.keyDown(within(menu).getByRole("button", { name: "Close" }), {
      key: "Escape",
    });

    expect(menuToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog", { name: "Main menu" })).toBeNull();

    fireEvent.click(menuToggle);
    expect(screen.getByRole("dialog", { name: "Main menu" })).toBeTruthy();

    const backdrop = screen.getByRole("dialog", { name: "Main menu" });
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);

    expect(screen.queryByRole("dialog", { name: "Main menu" })).toBeNull();
  });

  it("activates mobile menu items and dismisses the menu", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [activityListItem(0)],
          nextOffset: null,
          totalApprox: 1,
          limit: 100,
          offset: 0,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    stubViewport(true);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Main menu" })).getByRole(
        "button",
        { name: "Memory" },
      ),
    );

    expect(screen.queryByRole("dialog", { name: "Main menu" })).toBeNull();
    const memoryDialog = screen.getByRole("dialog", { name: "Memory" });
    expect(memoryDialog).toBeTruthy();
    expect(document.activeElement).toBe(
      within(memoryDialog).getByRole("button", { name: "Close" }),
    );
    expect(document.body.style.overflow).toBe("");
    expect(
      within(memoryDialog).getByRole("button", { name: "Close" }),
    ).toBeTruthy();
    expect(screen.getByRole("log", { name: "Chat transcript" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Memory" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Main menu" })).getByRole(
        "button",
        { name: "Profile & data" },
      ),
    );

    expect(screen.queryByRole("dialog", { name: "Main menu" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Profile & data" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Profile & data" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Main menu" })).getByRole(
        "button",
        { name: "Activities" },
      ),
    );

    expect(screen.queryByRole("dialog", { name: "Main menu" })).toBeNull();
    expect(await screen.findByText("Activity 0")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Back to chat" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Menu" }),
    );
  });

  it("renders the minimal chat shell and reachable grouped settings disclosure", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    stubViewport(false);

    const { container } = render(React.createElement(TrainerDashboard));

    const conversationToggle = screen.getByRole("button", {
      name: "Expand conversation selector",
    });
    const workspace = container.querySelector(".chat-workspace");
    expect(conversationToggle.getAttribute("aria-expanded")).toBe("false");
    expect(
      workspace?.classList.contains("conversation-selector-collapsed"),
    ).toBe(true);

    fireEvent.click(conversationToggle);

    expect(
      screen
        .getByRole("button", { name: "Collapse conversation selector" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      workspace?.classList.contains("conversation-selector-collapsed"),
    ).toBe(false);
    expect(screen.getByRole("heading", { name: "Outbeat" })).toBeTruthy();
    expect(screen.queryByText("AI Garmin Connect Trainer")).toBeNull();

    openSettings();

    const dialog = screen.getByRole("dialog", { name: "Profile & data" });
    expect(dialog).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Memory" })).toBeNull();
    const profileSummary = screen.getByText(/Profile \/ trainer grounding/);
    expect(
      profileSummary
        .closest("details")
        ?.classList.contains("profile-settings-card"),
    ).toBe(true);
    expect(screen.getByLabelText("Goals")).toBeTruthy();
    expect(within(dialog).queryByText("Learned memory")).toBeNull();
    expect(within(dialog).queryByLabelText("Search memory text")).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Clear all memory" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("combobox", { name: "Trainer model" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Verify connection" }),
    ).toBeNull();
    expect(within(dialog).queryByLabelText("Garmin activity ID")).toBeNull();
    expect(screen.getByText(/Current operation/)).toBeTruthy();
    const safetySummary = within(dialog).getByText(
      "Safety, privacy, and deletion",
    );
    expect(safetySummary.closest("details")?.open).toBe(false);
    fireEvent.click(safetySummary);
    expect(safetySummary.closest("details")?.open).toBe(true);
    expect(within(dialog).getByText(/Private AI trainer/)).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Clear chat/profile" }),
    ).toBeTruthy();
  });

  it("renders safe assistant Markdown while keeping unsafe links inert", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-markdown",
              role: "assistant",
              content:
                "## Plan\nUse **easy aerobic** work with [safe ref](https://example.test) and [bad ref](javascript:alert(1)).\n- Keep it light\n```txt\nraw <b>html</b> stays text\n```\n<img src=x onerror=alert(1)>",
              createdAt: "2026-07-21T12:00:00.000Z",
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByRole("heading", { name: "Plan" })).toBeTruthy();
    expect(screen.getByText("easy aerobic").tagName).toBe("STRONG");
    expect(screen.getByRole("link", { name: "safe ref" })).toHaveProperty(
      "href",
      "https://example.test/",
    );
    expect(screen.getByText("bad ref").closest("a")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText(/raw <b>html<\/b> stays text/)).toBeTruthy();
  });

  it("renders assistant Markdown tables without weakening inline safety", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-table",
              role: "assistant",
              content:
                "## Weekly summary\n| Metric | Average | Range (Min–Max) |\n| --- | ---: | :---: |\n| **Duration** | `42 min` | [bad](javascript:alert(1)) |\n| Distance | [safe route](https://example.test/run) | <img src=x onerror=alert(1)> |\n\nAfter the table, keep *easy effort*.\nPipes but no separator: Metric | Average | Range",
              createdAt: "2026-07-21T12:00:00.000Z",
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (url === "/api/profile") return jsonResponse(profile([]));
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    const table = await screen.findByRole("table");
    expect(table).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Metric" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Average" })).toBeTruthy();
    expect(
      screen.getByRole("columnheader", { name: "Range (Min–Max)" }),
    ).toBeTruthy();
    expect(screen.getByText("Duration").tagName).toBe("STRONG");
    expect(screen.getByText("42 min").tagName).toBe("CODE");
    expect(screen.getByRole("link", { name: "safe route" })).toHaveProperty(
      "href",
      "https://example.test/run",
    );
    expect(screen.getByText("bad").closest("a")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("easy effort").tagName).toBe("EM");
    expect(
      screen.getByText(/Pipes but no separator: Metric \| Average \| Range/),
    ).toBeTruthy();
  });

  it("preserves dirty edits when a manual Profile reload returns late", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") {
        const profileGetCount = fetchMock.mock.calls.filter(
          ([calledUrl]) => String(calledUrl) === "/api/profile",
        ).length;
        if (profileGetCount === 1) return jsonResponse(profile([]));
        return jsonResponse(profile(["Persisted server value"]));
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    openSettings();
    const goals = (await screen.findByLabelText(
      "Goals",
    )) as HTMLTextAreaElement;

    await waitFor(() => expect(goals.disabled).toBe(false));
    fireEvent.change(goals, { target: { value: "New local edit" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved Profile" }),
    );

    await waitFor(() => {
      expect(screen.getByText(/current edits were preserved/i)).toBeTruthy();
    });
    expect(goals.value).toBe("New local edit");
  });

  it("saves line-based Profile fields and keeps the saved response in the form", async () => {
    let savedBody: unknown;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile" && init?.method === "GET")
        return jsonResponse(profile([]));
      if (url === "/api/profile" && init?.method === "POST") {
        savedBody = JSON.parse(String(init.body));
        return jsonResponse({ ok: true, profile: savedBody });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    openSettings();
    const goals = (await screen.findByLabelText(
      "Goals",
    )) as HTMLTextAreaElement;
    const sports = screen.getByLabelText(
      "Favourite activities",
    ) as HTMLTextAreaElement;

    fireEvent.change(goals, {
      target: { value: "Summit endurance\nEasy recovery" },
    });
    fireEvent.change(sports, { target: { value: "hiking\ncycling" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Profile" }));

    fireEvent.click(screen.getByText(/Current operation/));

    await waitFor(() => {
      expect(screen.getByText("Profile: saved to local SQLite.")).toBeTruthy();
    });
    expect(savedBody).toMatchObject({
      goals: ["Summit endurance", "Easy recovery"],
      sports: ["hiking", "cycling"],
      constraints: ["no running this week"],
      preferences: { coachingStyle: "direct" },
    });
    expect(goals.value).toBe("Summit endurance\nEasy recovery");
  });
});

describe("Profile & data concise feedback", () => {
  function setup(
    summary: () => Promise<Response>,
    getProfile = () => jsonResponse(profile()),
  ) {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return getProfile();
      if (url === "/api/summary") return summary();
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(React.createElement(TrainerDashboard));
    openSettings();
    return fetchMock;
  }

  function expectNoRoutineProse(dialog: HTMLElement) {
    expect(dialog.textContent).not.toMatch(
      /Set one item per line|Saved Profile loaded from local SQLite|Read-only athlete and body facts|Your baseline \w+;|Body metrics \w+;/,
    );
    const cards = dialog.querySelectorAll(
      ".profile-settings-card, .settings-card:has(.compact-facts)",
    );
    for (const card of cards)
      expect(card.querySelector('[role="status"]')).toBeNull();
  }

  it.each(["complete", "partial", "unavailable", "missing"])(
    "removes routine prose with %s summaries while retaining facts and controls",
    async (availability) => {
      const base = importSummary();
      const summary =
        availability === "missing"
          ? { activities: 0, healthDays: 0, detailedActivities: 0 }
          : importSummary({
              athleteBaseline: { ...base.athleteBaseline, availability },
              bodyMetrics: { ...base.bodyMetrics, availability },
            });
      const fetchMock = setup(() => jsonResponse(summary));
      const dialog = screen.getByRole("dialog", { name: "Profile & data" });
      await within(dialog).findByText("Cycling FTP");
      await waitFor(() =>
        expect(
          (within(dialog).getByLabelText("Goals") as HTMLTextAreaElement).value,
        ).toBe("Build hiking endurance"),
      );
      expectNoRoutineProse(dialog);
      for (const label of [
        "Configured max HR",
        "HR-zone boundaries",
        "Current weight",
        "Height",
        "Weight history",
        "Weigh-in status",
      ])
        expect(within(dialog).getByText(label)).toBeTruthy();
      expect(within(dialog).getByLabelText("Garmin body metrics")).toBeTruthy();
      if (availability !== "missing") {
        expect(
          within(dialog).getByText("75 kg (source: latest weigh-in)"),
        ).toBeTruthy();
        expect(within(dialog).getByText("182 cm")).toBeTruthy();
        expect(within(dialog).getAllByText(availability)).toHaveLength(2);
      } else {
        expect(within(dialog).getByText("not attempted")).toBeTruthy();
      }
      expect(
        within(dialog).getByLabelText("Favourite activities"),
      ).toBeTruthy();
      expect(within(dialog).getByLabelText("Constraints")).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Save Profile" }),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Reload saved Profile" }),
      ).toBeTruthy();
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/summary"),
      ).toHaveLength(1);
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/profile"),
      ).toHaveLength(1);
    },
  );

  it("retains accessible pending feedback and clears it after hydration", async () => {
    let resolveSummary!: (response: Response) => void;
    let resolveProfile!: (response: Response) => void;
    setup(
      () =>
        new Promise((resolve) => {
          resolveSummary = resolve;
        }),
      () =>
        new Promise((resolve) => {
          resolveProfile = resolve;
        }),
    );
    await screen.findByText("Loading saved local Profile…");
    expect(
      screen.getByText("Loading saved local Profile…").getAttribute("role"),
    ).toBe("status");
    expect(
      screen.getByText("Loading your baseline…").getAttribute("aria-live"),
    ).toBe("polite");
    expect(screen.getByText("Loading body metrics…").getAttribute("role")).toBe(
      "status",
    );
    expect(
      (screen.getByLabelText("Goals") as HTMLTextAreaElement).disabled,
    ).toBe(true);
    resolveProfile(await jsonResponse(profile()));
    resolveSummary(await jsonResponse(importSummary()));
    await screen.findByText("Cycling FTP");
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Goals") as HTMLTextAreaElement).disabled,
      ).toBe(false),
    );
    expectNoRoutineProse(
      screen.getByRole("dialog", { name: "Profile & data" }),
    );
  });

  it("keeps initial summary failure actionable without claiming facts loaded", async () => {
    setup(() => Promise.reject(new Error("Summary unavailable")));
    const error = await screen.findByText(
      "Your baseline summary failed: Summary unavailable",
    );
    expect(error.getAttribute("role")).toBe("status");
    expect(
      screen
        .getByText("Body metrics summary failed: Summary unavailable")
        .getAttribute("aria-live"),
    ).toBe("polite");
    expect(
      screen.getByText("Not available until the local summary loads."),
    ).toBeTruthy();
    expect(screen.queryByText("Cycling FTP")).toBeNull();
  });

  it("shows summary refresh failure with retained facts, then clears failure on recovery", async () => {
    let failing = false;
    setup(() =>
      failing
        ? Promise.reject(new Error("Summary unavailable"))
        : jsonResponse(importSummary()),
    );
    await screen.findByText("75 kg (source: latest weigh-in)");
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Profile & data" })).getByRole(
        "button",
        { name: "Close Profile & data" },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    failing = true;
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh import summary" }),
    );
    await screen.findByText(/Import summary failed: Summary unavailable/);
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    openSettings();
    expect(
      screen
        .getByText("Your baseline summary failed: Summary unavailable")
        .getAttribute("role"),
    ).toBe("status");
    expect(
      screen.getByText("Body metrics summary failed: Summary unavailable"),
    ).toBeTruthy();
    expect(screen.getByText("75 kg (source: latest weigh-in)")).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Profile & data" })).getByRole(
        "button",
        { name: "Close Profile & data" },
      ),
    );
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh import summary" }),
    );
    await screen.findByText(/Import summary: 247 stored activities/);
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    openSettings();
    expectNoRoutineProse(
      screen.getByRole("dialog", { name: "Profile & data" }),
    );
  });

  it("preserves weigh-in refresh failure independently of normal body narrative", async () => {
    const summary = importSummary();
    setup(() =>
      jsonResponse({
        ...summary,
        bodyMetrics: { ...summary.bodyMetrics, weighInAvailability: "failed" },
      }),
    );
    const failure = await screen.findByText(
      "Weigh-in refresh failed. Open Sync to retry the import refresh.",
    );
    expect(failure.getAttribute("role")).toBe("status");
    expect(
      screen.getByText("failed").closest("dl")?.getAttribute("aria-label"),
    ).toBe("Garmin body metrics");
    expect(screen.getByText("75 kg (source: latest weigh-in)")).toBeTruthy();
    expect(screen.queryByText(/Body metrics available;/)).toBeNull();
  });
});

describe("TrainerDashboard your baseline summary", () => {
  it("renders read-only Garmin your baselines separately from Profile", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary")
        return jsonResponse({
          activities: 1,
          healthDays: 2,
          detailedActivities: 0,
          athleteBaseline: {
            availability: "partial",
            source: "garmin_mcp",
            fetchedAt: "2026-07-20T08:00:00.000Z",
            lastAttemptAt: "2026-07-20T08:00:00.000Z",
            preservedPrevious: false,
            values: {
              configuredMaxHeartRateBpm: null,
              heartRateZones: {
                status: "unavailable",
                source: null,
                formula: null,
                boundaries: [],
              },
              cyclingFtpWatts: 250,
              cyclingFtpMeasuredOn: "2026-07-19",
              cyclingFtpSourceStale: false,
              availableTrainingDays: ["monday", "wednesday"],
              preferredLongTrainingDays: ["sunday"],
            },
            unsupported: {
              configuredMaxHeartRate: true,
              completeHeartRateZoneBoundaries: true,
              reason: "not_exposed_by_pinned_connector",
            },
          },
        });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    openSettings();

    expect(await screen.findByText("Cycling FTP")).toBeTruthy();
    expect(screen.queryByText("Running threshold HR")).toBeNull();
    expect(screen.queryByText("Running VO2 max")).toBeNull();
    expect(screen.getByText("250 W (2026-07-19)")).toBeTruthy();
    expect(screen.getAllByText("Imported facts: Garmin")).toHaveLength(1);
    expect(
      document.querySelector(".profile-settings-card .garmin-source-label"),
    ).toBeNull();
    expect(
      screen.getAllByText("Unavailable from current Garmin source").length,
    ).toBeGreaterThan(0);
  });

  async function checkBaselineZonePresentation(zoneStatus: string) {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary")
        return jsonResponse({
          activities: 258,
          healthDays: 953,
          healthCoverage: {
            totalRows: 953,
            completeDays: 751,
            partialDays: 1,
            missingDays: 201,
            metrics: {
              sleepDays: 740,
              restingHeartRateDays: 751,
              hrvDays: 163,
              stressDays: 751,
              stepsDays: 751,
              calorieDays: 751,
              bodyBatteryDays: 751,
            },
          },
          detailedActivities: 256,
          detailCoverage: {
            total: 258,
            pending: 0,
            available: 256,
            partial: 0,
            unsupported: 2,
            retryableFailures: 0,
            preservedFailures: 0,
            inProgress: 0,
            terminal: 258,
          },
          athleteBaseline: {
            availability: "complete",
            source: "garmin_mcp",
            fetchedAt: "2026-08-10T08:00:00.000Z",
            lastAttemptAt: "2026-08-10T08:00:00.000Z",
            preservedPrevious: false,
            values: {
              configuredMaxHeartRateBpm: 190,
              heartRateZones: {
                status: zoneStatus,
                source: "garmin_fit_zones_target",
                formula: "50/60/70/80/90% of max HR",
                boundaries:
                  zoneStatus === "unavailable"
                    ? []
                    : [
                        { zone: 1, lowerBpm: 95, upperBpm: 113 },
                        { zone: 2, lowerBpm: 114, upperBpm: 132 },
                      ],
              },
              cyclingFtpWatts: null,
              cyclingFtpMeasuredOn: null,
              cyclingFtpSourceStale: null,
              availableTrainingDays: [],
              preferredLongTrainingDays: [],
            },
            unsupported: {
              configuredMaxHeartRate: false,
              completeHeartRateZoneBoundaries: true,
              reason: "derived_from_garmin_max_hr",
            },
          },
        });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    openSettings();

    expect(
      await screen.findByText("190 bpm (Garmin FIT zones target)"),
    ).toBeTruthy();
    expect(screen.queryByText(/Your baseline complete;/)).toBeNull();
    expect(
      screen.getByText("HR-zone boundaries").nextElementSibling?.textContent,
    ).toBe(
      zoneStatus === "unavailable"
        ? "HR-zone boundaries unavailable"
        : "Z1 95-113, Z2 114-132",
    );
    expect(
      screen.queryByText(
        /official boundaries unavailable|HR zones derived|Garmin.configured HR.zone/,
      ),
    ).toBeNull();

    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Profile & data" })).getByRole(
        "button",
        { name: "Close Profile & data" },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    fireEvent.click(screen.getByText("Refresh import summary"));

    await waitFor(() => {
      const statusText = screen.getByText(/Import summary:/).textContent ?? "";
      expect(statusText).toContain("258 stored activities");
      expect(statusText).toContain(
        "953 health calendar rows (751 complete, 1 partial, 201 source-unavailable",
      );
      expect(statusText).toContain("often pre-watch/pre-device");
      expect(statusText).toContain("not estimated");
      expect(statusText).toContain("256 available, 0 partial, 2 unsupported");
    });
  }

  it.each(["derived_from_garmin_max_hr", "garmin_configured", "unavailable"])(
    "labels health coverage and presents %s HR zones neutrally",
    checkBaselineZonePresentation,
  );
});

describe("strength activity detail visibility", () => {
  it("scopes single-child reflow and narrow HR-zone tracks to strength details", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    expect(css).toMatch(
      /\.route-zone-grid\.strength-detail-grid > :only-child,[\s\S]*?grid-column: 1 \/ -1;/,
    );
    expect(css).toMatch(
      /@media \(max-width: 640px\) \{\s*\.strength-detail-grid \.hr-zone-row \{\s*grid-template-columns: minmax\(0, 0.9fr\) minmax\(0, 1fr\) minmax\(0, 1fr\);/,
    );
    expect(css).toMatch(
      /\.strength-detail-grid \.hr-zone-row > p \{\s*min-width: 0;\s*overflow-wrap: anywhere;/,
    );
  });

  function detailView(dashboard: ActivityDashboardPayload) {
    return (
      <ActivityView
        activitySelectorCollapsed={false}
        closeActivityDashboard={() => {}}
        activityDashboardCloseRef={{ current: null }}
        setActivitySelectorCollapsed={() => {}}
        activitySearchQuery=""
        setActivitySearchQuery={() => {}}
        activityListMessage=""
        handleActivityListScroll={() => {}}
        activityListState="loaded"
        activities={[dashboard.activity]}
        selectedActivityId={dashboard.activity.garminId}
        runInBackground={() => {}}
        selectActivityDashboard={() => Promise.resolve()}
        isActivityListLoadingMore={false}
        activityListNextOffset={null}
        activityListTotalApprox={1}
        activityDashboardState="loaded"
        activityDashboard={dashboard}
      />
    );
  }

  it("places one credit in the view footer only when data is visible", () => {
    const data = sparseStrength();
    const view = detailView(data);
    const { rerender } = render(view);
    expect(screen.getByText("Source: Garmin").closest("footer")).toBeTruthy();
    expect(screen.queryByText("Activity charts")).toBeNull();
    rerender(React.cloneElement(view, { activitySelectorCollapsed: true }));
    expect(screen.getAllByText("Source: Garmin")).toHaveLength(1);
    rerender(
      React.cloneElement(view, {
        activityDashboard: null,
        activityDashboardState: "idle",
      }),
    );
    expect(screen.getByText("Source: Garmin").closest("footer")).toBeTruthy();
    rerender(
      React.cloneElement(view, {
        activityDashboard: null,
        activityDashboardState: "idle",
        activitySelectorCollapsed: true,
      }),
    );
    expect(screen.queryByText("Source: Garmin")).toBeNull();
    rerender(
      React.cloneElement(view, {
        activityDashboard: null,
        activityDashboardState: "idle",
        activityListState: "loading",
      }),
    );
    expect(screen.queryByText("Source: Garmin")).toBeNull();
  });

  it.each([
    ["strength_training", 312, 3480, "312 kcal · 58m"],
    ["strength_training", null, 3480, "58m"],
    ["strength_training", Infinity, 3480, "58m"],
    ["strength_training", 0, null, "0 kcal · Unavailable"],
    ["hiking", 312, 3480, "0.00 km · 58m"],
  ])(
    "summarizes %s with calories %s and duration %s as %s",
    (sport, calories, durationSec, expected) => {
      const data = sparseStrength();
      Object.assign(data.activity, {
        sport,
        calories,
        durationSec,
        distanceMeters: 0,
      });
      render(
        React.cloneElement(detailView(data), {
          activityDashboard: null,
          activityDashboardState: "idle",
        }),
      );
      const list = screen.getByRole("list", { name: "Synced activities" });
      const row = within(list).getByRole("listitem");
      expect(row.lastElementChild?.textContent).toBe(expected);
    },
  );

  it.each([
    ["strength_training", "strength training"],
    ["gravel_cycling", "gravel cycling"],
    ["hiking", "hiking"],
    ["future_sport", "future sport"],
    ["  MiXeD_case Sport  ", "  MiXeD case Sport  "],
    ["a__b", "a  b"],
    ["<b>raw_sport</b>", "<b>raw sport</b>"],
    ["", ""],
  ])("formats only displayed type %j", (sport, expected) => {
    const data = sparseStrength();
    data.activity.sport = sport;
    data.activity.label = "Title_with_underscores";
    const original = structuredClone(data);
    const { container } = render(detailView(data));
    expect(screen.getAllByText("Source: Garmin")).toHaveLength(1);
    expect(
      container.querySelector(".activity-list-item small")?.textContent,
    ).toBe(`2026-10-13 · ${expected}`);
    expect(
      container.querySelector(".selected-activity-heading p")?.textContent,
    ).toBe(`2026-10-13 · ${expected} · Garmin ID strength-205`);
    expect(
      container.querySelector(".selected-activity-heading h2")?.textContent,
    ).toBe("Title_with_underscores");
    expect(container.querySelector(".activity-list-item small b")).toBeNull();
    expect(
      container.querySelector(".selected-activity-heading p b"),
    ).toBeNull();
    expect(data).toEqual(original);
  });

  it("links all charts with payload-scoped ownership and ignores stale chart clears", () => {
    const data = sparseStrength();
    data.activity.sport = "hiking";
    data.detail.hasHeartRate = true;
    data.detail.hasElevation = true;
    data.charts.timeScaleStatus = "timestamp_derived";
    data.charts.domainEndSec = 360;
    data.charts.points = [40, 41, 42].map((sourceElapsedSec, i) => ({
      elapsedSec: i * 180,
      sourceElapsedSec,
      heartRate: i === 1 ? null : 120 + i,
      altitudeMeters: i * 10,
      speedKmh: i * 2,
      gradePct: null,
    }));
    data.charts.speed = {
      status: "available",
      sourcePointCount: 3,
      pointCount: 3,
      message: "",
    };
    data.route = buildActivityDashboardRoute(
      [40, 42].map((elapsedSec) => ({
        elapsedSec,
        lat: 40 + elapsedSec / 10000,
        lon: 10 + elapsedSec / 10000,
        altitudeMeters: null,
        gradePct: null,
      })),
    );
    const view = render(detailView(data));
    const dot = () => document.querySelector(".route-map-chart-position");
    const charts = ["Heart rate", "Elevation profile", "Speed"].map((name) =>
      screen.getByRole("img", { name: `${name} over elapsed time` }),
    );
    expect(dot()).toBeNull();
    const routeSegment = () =>
      document.querySelector(".route-map-route-line line")!;
    for (const chart of charts) {
      fireEvent.focus(chart);
      expect(dot()!.getAttribute("cx")).toBe(routeSegment().getAttribute("x1"));
      fireEvent.keyDown(chart, { key: "ArrowRight" });
      expect(dot()!.getAttribute("cx")).toBe(
        routeSegment().getAttribute(chart === charts[0] ? "x2" : "x1"),
      );
      fireEvent.blur(chart);
      expect(dot()).toBeNull();
    }
    fireEvent.focus(charts[0]);
    fireEvent.keyDown(charts[0], { key: "ArrowRight" });
    fireEvent.focus(charts[1]);
    fireEvent.pointerLeave(charts[0]);
    fireEvent.blur(charts[0]);
    expect(dot()!.getAttribute("cx")).toBe(routeSegment().getAttribute("x1"));
    fireEvent.focus(charts[2]);
    fireEvent.blur(charts[1]);
    expect(dot()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in route map" }));
    const map = document.querySelector(".route-map-svg")!;
    fireEvent.focus(charts[0]);
    expect(map.getAttribute("data-zoom-offset")).toBe("1");
    const polyline = charts[1]
      .querySelector("polyline")!
      .getAttribute("points");
    fireEvent.keyDown(charts[0], { key: "ArrowRight" });
    expect(charts[1].querySelector("polyline")!.getAttribute("points")).toBe(
      polyline,
    );
    view.rerender(detailView({ ...data }));
    expect(dot()).toBeNull();
    fireEvent.focus(charts[2]);
    view.rerender(
      detailView({
        ...data,
        activity: { ...data.activity, garminId: "replacement" },
      }),
    );
    expect(dot()).toBeNull();
    fireEvent.focus(charts[0]);
    view.rerender(
      detailView({ ...data, detail: { ...data.detail, hasHeartRate: false } }),
    );
    expect(dot()).toBeNull();
    const legacy = {
      ...data,
      charts: {
        ...data.charts,
        points: data.charts.points.map(
          ({ sourceElapsedSec: _key, ...point }) => point,
        ),
      },
    };
    view.rerender(detailView(legacy));
    fireEvent.focus(
      screen.getByRole("img", { name: "Speed over elapsed time" }),
    );
    expect(dot()).toBeNull();
    expect(document.querySelector(".activity-chart-cursor")).toBeTruthy();
    view.unmount();
  });

  const terrainHighlight = /selected terrain section highlighted/;
  const selectFirstSection = () =>
    screen.getByRole("button", { name: "Select section 1" });

  function terrainActivity() {
    const data = sparseStrength();
    data.activity.sport = "hiking";
    data.detail.hasElevation = true;
    data.detail.hasHeartRate = true;
    const points = Array.from({ length: 61 }, (_, i) => ({
      elapsedSec: 1200 + i * 10,
      timestamp: new Date(Date.UTC(2026, 0, 1) + i * 10000).toISOString(),
      distanceMeters: i * 10,
      altitudeMeters: i,
      heartRate: 120 + i,
    }));
    const analysis = analyzeTerrainSections(
      data.activity.garminId,
      "hiking",
      points,
    );
    data.terrainSections = analysis;
    data.charts.points = points.map((p) => ({
      ...p,
      elapsedSec: p.elapsedSec - 1200,
      sourceElapsedSec: p.elapsedSec,
      gradePct: null,
      speedKmh: 3.6,
    }));
    data.charts.timeScaleStatus = "timestamp_derived";
    data.charts.sourcePointCount = points.length;
    data.charts.domainEndSec = 600;
    data.charts.speed = {
      status: "available",
      sourcePointCount: points.length,
      pointCount: points.length,
      message: "",
    };
    const { startStoredElapsedSec: start, endStoredElapsedSec: end } =
      analysis.sections[0]!;
    data.route = buildActivityDashboardRoute(
      [start - 10, start, end, end + 10].map((elapsedSec, index) => ({
        elapsedSec,
        lat: 40 + index / 1000,
        lon: 10 + index / 1000,
        altitudeMeters: null,
        gradePct: null,
      })),
    );
    return { data, analysis, start, end };
  }

  it("marks all line charts and only the stored-time route edge, including in enlarged views", () => {
    const { data } = terrainActivity();
    render(detailView(data));
    const chart = screen.getByRole("img", {
      name: "Heart rate over elapsed time",
    });
    const map = screen.getByRole("img", { name: /^GPS route map/ });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in route map" }));
    fireEvent.focus(chart);
    const dot = map.querySelector(".route-map-chart-position");
    expect(dot).not.toBeNull();
    const edge = map.querySelectorAll(".route-map-route-line line")[1]!;
    const button = selectFirstSection();
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    const images = screen.getAllByRole("img", { name: terrainHighlight });
    expect(images).toHaveLength(4);
    const bands = images.flatMap((image) => [
      ...image.querySelectorAll(".terrain-selection"),
    ]);
    expect(bands).toHaveLength(3);
    const bandBounds = bands.map((band) => [
      band.getAttribute("x"),
      band.getAttribute("width"),
    ]);
    expect(bandBounds).toEqual(Array(3).fill(bandBounds[0]));
    expect(Number(bandBounds[0]?.[1])).toBeGreaterThan(0);
    const coords = (axis: string, index: number) =>
      edge.getAttribute(`${axis}${index}`);
    const path = map.querySelector(".route-map-terrain-selection")!;
    expect(path.getAttribute("d")).toBe(
      `M ${coords("x", 1)} ${coords("y", 1)} L ${coords("x", 2)} ${coords("y", 2)}`,
    );
    expect(map.getAttribute("data-zoom-offset")).toBe("1");
    expect(
      path.compareDocumentPosition(dot!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.blur(chart);
    expect(map.querySelector(".route-map-chart-position")).toBeNull();
    expect(map.querySelector(".route-map-terrain-selection")).toBe(path);

    for (const title of [
      "Heart rate",
      "Elevation profile",
      "Speed",
      "Route map",
    ]) {
      fireEvent.click(screen.getByRole("button", { name: `Enlarge ${title}` }));
      const modal = screen.getByRole("dialog", { name: title });
      expect(
        within(modal).getByRole("img", { name: terrainHighlight }),
      ).toBeTruthy();
      fireEvent.click(within(modal).getByRole("button", { name: "Close" }));
    }
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.queryAllByRole("img", { name: terrainHighlight }),
    ).toHaveLength(0);
    expect(map.getAttribute("data-zoom-offset")).toBe("1");
  });

  it("uses stored route keys when chart clocks cannot align, but requires two supported points inside the section", () => {
    const { data, start, end } = terrainActivity();
    data.charts.sourcePointCount -= 1;
    const view = render(detailView(data));
    fireEvent.click(selectFirstSection());
    expect(screen.getByText(/chart highlights unavailable/)).toBeTruthy();
    expect(screen.getAllByRole("img", { name: terrainHighlight })).toEqual([
      screen.getByRole("img", { name: /^GPS route map/ }),
    ]);
    const sparseRoute = {
      ...data.route,
      points: data.route.points.filter(
        (point) => point.elapsedSec <= start || point.elapsedSec > end,
      ),
    };
    view.rerender(detailView({ ...data, route: sparseRoute }));
    expect(screen.queryByRole("img", { name: terrainHighlight })).toBeNull();
    expect(screen.getByRole("img", { name: /^GPS route map/ })).toBeTruthy();
  });

  it("clears all marks when retuning drops a section or the activity changes", () => {
    const { data, analysis } = terrainActivity();
    const view = render(detailView(data));
    fireEvent.click(selectFirstSection());
    expect(screen.getAllByRole("img", { name: terrainHighlight })).toHaveLength(
      4,
    );
    view.rerender(
      React.cloneElement(detailView(data), {
        terrain: { analysis: { ...analysis, sections: [] } },
      }),
    );
    expect(screen.queryByRole("img", { name: terrainHighlight })).toBeNull();
    view.rerender(detailView(data));
    expect(selectFirstSection().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(selectFirstSection());
    view.rerender(
      detailView({
        ...data,
        activity: { ...data.activity, garminId: "other-hike" },
      }),
    );
    expect(selectFirstSection().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("img", { name: terrainHighlight })).toBeNull();
  });

  it("marks only elevation when HR, speed and GPS are unavailable, and tolerates missing terrain", () => {
    const { data } = terrainActivity();
    data.detail.hasHeartRate = false;
    data.charts.speed!.status = "missing_speed";
    data.route = sparseStrength().route;
    data.laps = [
      lap({ durationSec: 300 }),
      lap({ lapNumber: 2, durationSec: 300 }),
    ];
    const view = render(detailView(data));
    fireEvent.click(selectFirstSection());
    expect(
      screen
        .getByRole("img", { name: terrainHighlight })
        .getAttribute("aria-label"),
    ).toMatch(/^Elevation profile/);
    expect(
      screen.queryByLabelText("Selected activity effort widgets"),
    ).toBeNull();
    for (const terrainSections of [
      analyzeTerrainSections("empty-walk", "walking", []),
      undefined,
    ]) {
      view.rerender(detailView({ ...data, terrainSections }));
      expect(
        screen.queryByRole("region", { name: "Terrain sections" }),
      ).toBeNull();
      expect(screen.queryByRole("img", { name: terrainHighlight })).toBeNull();
      expect(
        screen.getByRole("figure", { name: "Elevation profile chart" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("region", { name: "Local GPS route map" }),
      ).toBeTruthy();
      expect(screen.getByRole("table", { name: "Lap details" })).toBeTruthy();
      view.rerender(detailView(data));
      expect(selectFirstSection().getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(selectFirstSection());
      expect(screen.getByRole("img", { name: terrainHighlight })).toBeTruthy();
    }
  });

  function lap(
    overrides: Partial<ActivityDashboardPayload["laps"][number]> = {},
  ): ActivityDashboardPayload["laps"][number] {
    return {
      lapNumber: 1,
      durationSec: null,
      distanceMeters: null,
      avgSpeedMps: null,
      avgHeartRate: null,
      maxHeartRate: null,
      elevationGainMeters: null,
      elevationLossMeters: null,
      avgPowerWatts: null,
      normalizedPowerWatts: null,
      ...overrides,
    };
  }

  it("mounts lap details for multiple source rows and unmounts them on single-lap selection", () => {
    const data = sparseStrength();
    data.activity.sport = "running";
    data.activity.durationSec = 600;
    data.detail.hasLaps = true;
    data.detail.lapCount = 99;
    const { container, rerender } = render(detailView(data));
    const expectNoLaps = () => {
      expect(screen.queryByRole("table", { name: "Lap details" })).toBeNull();
      expect(container.querySelector(".lap-table-wrap")).toBeNull();
      expect(screen.queryByText(/No lap rows/)).toBeNull();
      expect(
        screen.getByLabelText("Selected activity summary stats"),
      ).toBeTruthy();
    };
    expectNoLaps();
    const first = lap({ durationSec: 60, distanceMeters: 100, avgSpeedMps: 2 });
    const multi = {
      ...data,
      activity: { ...data.activity, garminId: "multi-lap-selection" },
      detail: { ...data.detail, hasLaps: false, lapCount: 0 },
      laps: [first, lap({ lapNumber: 2, durationSec: 120 })],
    };
    rerender(detailView(multi));
    const table = screen.getByRole("table", { name: "Lap details" });
    expect(table.closest(".lap-table-wrap")).toBeTruthy();
    expect(table.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(within(table).getByText("7.2 km/h")).toBeTruthy();
    rerender(detailView({ ...data, laps: [first] }));
    expectNoLaps();
  });

  it("unmounts every empty strength group, including unavailable effort and laps", () => {
    const data = sparseStrength();
    data.activity.calories = NaN;
    data.activity.steps = Infinity;
    data.activity.trainingEffectLabel = " ___ \t ";
    Object.assign(data.detail, { hasHeartRate: true, hasElevation: true });
    data.charts.speed!.status = "available";
    data.charts.points = [
      {
        elapsedSec: 0,
        heartRate: 130,
        altitudeMeters: 0,
        speedKmh: 2,
        gradePct: null,
      },
      {
        elapsedSec: 60,
        heartRate: NaN,
        altitudeMeters: Infinity,
        speedKmh: null,
        gradePct: null,
      },
    ];
    data.route.status = "available";
    data.heartRateZones.status = "available";
    data.laps = [
      lap({ distanceMeters: 0, avgSpeedMps: 0, maxHeartRate: 150 }),
      lap({ lapNumber: 2 }),
    ];
    render(detailView(data));
    const detail = screen
      .getByRole("region", { name: "Selected activity dashboard" })
      .querySelector(".selected-activity-detail")!;
    expect(
      detail.querySelectorAll(
        ".activity-stat-grid, .activity-chart-grid, .route-zone-grid, .activity-effort-widget-grid, .lap-table-wrap",
      ).length,
    ).toBe(0);
    expect(detail.textContent).not.toMatch(
      /Unavailable|No lap|Not enough|Infinity|NaN/,
    );
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
    expect(screen.getByRole("searchbox")).toBeTruthy();
    expect(detail.textContent).toContain("Detail: available");
  });

  it("keeps useful screenshot-like strength stats, heart rate, and zero HR-zone buckets", () => {
    const data = sparseStrength();
    Object.assign(data.activity, {
      durationSec: 3720,
      calories: 688,
      avgHeartRate: 131,
      maxHeartRate: 162,
      steps: 218,
    });
    data.detail.hasHeartRate = true;
    data.charts.speed!.status = "available";
    data.charts.points = [0, 60].map((elapsedSec) => ({
      elapsedSec,
      heartRate: 131,
      altitudeMeters: null,
      speedKmh: 0,
      gradePct: null,
    }));
    Object.assign(data.heartRateZones, {
      status: "available",
      classifiedSeconds: 60,
      sourceTotalSeconds: 60,
      activityDurationSec: 3720,
      buckets: [
        {
          zone: 5,
          label: null,
          lowerBpm: 160,
          upperBpm: null,
          seconds: 0,
          percent: 0,
        },
        {
          zone: 2,
          label: null,
          lowerBpm: 100,
          upperBpm: 130,
          seconds: 60,
          percent: 100,
        },
      ],
    });
    render(detailView(data));
    const summary = screen.getByLabelText("Selected activity summary stats");
    expect(summary.textContent).toContain("688");
    expect(within(summary).queryByText("Distance")).toBeNull();
    expect(within(summary).queryByText("Elevation gain")).toBeNull();
    expect(
      screen.getByRole("img", { name: "Heart rate over elapsed time" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("img", { name: "Speed over elapsed time" }),
    ).toBeNull();
    expect(screen.queryByText("Route map unavailable")).toBeNull();
    expect(screen.getByText("Zone 5")).toBeTruthy();
    expect(screen.getByText("0s · 0%")).toBeTruthy();
    expect(screen.getByText(/Recorded HR time differs/)).toBeTruthy();
    expect(
      screen.getByLabelText("Time in HR zones").parentElement?.children.length,
    ).toBe(1);
  });

  it("retains real movement, stopped samples, flat zero elevation and usable route", () => {
    const data = sparseStrength();
    data.activity.distanceMeters = 500;
    data.detail.hasElevation = true;
    data.charts.speed!.status = "available";
    data.charts.points = [0, 60, 120].map((elapsedSec, index) => ({
      elapsedSec,
      heartRate: null,
      altitudeMeters: 0,
      speedKmh: index === 0 ? 0 : index === 1 ? null : 2,
      gradePct: null,
    }));
    Object.assign(data.route, {
      status: "available",
      bounds: {
        minLat: 1,
        maxLat: 1.01,
        minLon: 1,
        maxLon: 1.01,
        minAltitudeMeters: null,
        maxAltitudeMeters: null,
      },
      points: [
        { elapsedSec: 0, lat: 1, lon: 1, altitudeMeters: null, gradePct: null },
        {
          elapsedSec: 60,
          lat: 1.01,
          lon: 1.01,
          altitudeMeters: null,
          gradePct: null,
        },
      ],
    });
    render(detailView(data));
    expect(
      within(
        screen.getByLabelText("Selected activity summary stats"),
      ).getByText("Distance"),
    ).toBeTruthy();
    const speed = screen.getByRole("img", { name: "Speed over elapsed time" });
    expect(screen.getByText("0m elapsed · 0 km/h · Avg 1 km/h")).toBeTruthy();
    fireEvent.keyDown(speed, { key: "ArrowRight" });
    expect(screen.getByText("2m elapsed · 2 km/h · Avg 1 km/h")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Elevation profile over elapsed time" }),
    ).toBeTruthy();
    expect(screen.queryByText("Route map unavailable")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Zoom in route map" }),
    ).toBeTruthy();
  });

  it("uses aligned lap columns, partial elevation and neutral missing cells", () => {
    const data = sparseStrength();
    data.laps = [
      lap({
        lapNumber: 1,
        durationSec: 60,
        distanceMeters: 0,
        avgSpeedMps: 0,
        elevationGainMeters: 0,
      }),
      lap({
        lapNumber: 2,
        durationSec: 120,
        distanceMeters: 100,
        avgSpeedMps: 2,
        avgHeartRate: 120,
        elevationLossMeters: 5,
      }),
      lap({ lapNumber: 3 }),
      lap({ lapNumber: 4, avgHeartRate: 0 }),
    ];
    render(detailView(data));
    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual([
      "Lap",
      "Duration",
      "Distance",
      "Pace",
      "Avg Speed",
      "Avg HR",
      "Elev +/−",
    ]);
    const rows = Array.from(table.querySelectorAll("tbody tr"));
    expect(
      rows.map((row) =>
        Array.from(row.children).map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["1", "1m", "", "", "0 km/h", "", "0 m / —"],
      ["2", "2m", "0.10 km", "20:00/km", "7.2 km/h", "120 bpm", "— / 5 m"],
      ["4", "", "", "", "", "0 bpm", ""],
    ]);
    expect(
      rows.every(
        (row) => row.children.length === table.querySelectorAll("th").length,
      ),
    ).toBe(true);
  });

  it("omits all-zero lap speed/distance columns and resets visibility on sport selection", () => {
    const data = sparseStrength();
    data.laps = [
      lap({ durationSec: 60, distanceMeters: 0, avgSpeedMps: 0 }),
      lap({ lapNumber: 2, avgSpeedMps: 0 }),
    ];
    const view = render(detailView(data));
    expect(
      screen.getAllByRole("columnheader").map((cell) => cell.textContent),
    ).toEqual(["Lap", "Duration"]);
    expect(screen.getByRole("table").querySelectorAll("tbody tr").length).toBe(
      1,
    );
    const running = structuredClone(data);
    running.activity.sport = "running";
    view.rerender(detailView(running));
    expect(
      screen.getByText("No heart-rate stream data available."),
    ).toBeTruthy();
    expect(screen.getByText("Route map unavailable")).toBeTruthy();
    expect(
      within(
        screen.getByLabelText("Selected activity summary stats"),
      ).getByText("Distance"),
    ).toBeTruthy();
    expect(screen.getAllByRole("columnheader").length).toBe(7);
    expect(screen.getByRole("table").querySelectorAll("tbody tr").length).toBe(
      2,
    );
    view.rerender(detailView(data));
    expect(screen.queryByText("Route map unavailable")).toBeNull();
    expect(screen.getAllByRole("columnheader").length).toBe(2);
  });
  it("renders the resort run distance in the card without replacing its session duration", () => {
    const data = sparseStrength();
    Object.assign(data.activity, {
      sport: "resort_skiing",
      label: "Ski",
      distanceMeters: 10000,
      durationSec: 3600,
      snowRunDistanceMeters: 4500,
    });
    render(detailView(data));
    expect(
      within(screen.getByRole("list", { name: "Synced activities" })).getByRole(
        "listitem",
      ).textContent,
    ).toContain("4.50 km · 1h 00m");
  });
});

describe("TrainerDashboard activity charts", () => {
  it("renders humanized sport text without icons, tooltips or Garmin IDs", async () => {
    const sports = [
      "hiking",
      "other",
      "gravel_cycling",
      "future_sport",
      "  MiXeD_case Sport  ",
      "very_long_unrecognized_activity_sport_for_narrow_selector_layout",
      "<b>raw_sport</b>",
      "",
    ];
    const labels = [
      "hiking",
      "other",
      "gravel cycling",
      "future sport",
      "  MiXeD case Sport  ",
      "very long unrecognized activity sport for narrow selector layout",
      "<b>raw sport</b>",
      "",
    ];
    const activities = sports.map((sport, index) =>
      activityListItem(index, {
        garminId: `2395309085${index}`,
        label: `Sport result ${index}`,
        name: `Sport result ${index}`,
        sport,
        date: "2026-08-12",
        distanceMeters: 5000,
        durationSec: 3600,
      }),
    );
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities,
          nextOffset: null,
          totalApprox: activities.length,
          limit: 100,
          offset: 0,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));

    await screen.findByText("Sport result 0");
    for (const [index, label] of labels.entries()) {
      const row = screen
        .getByText(`Sport result ${index}`)
        .closest(".activity-list-item") as HTMLElement;
      const metadata = row.querySelector("small");
      expect(metadata?.textContent).toBe(`2026-08-12 · ${label}`);
      expect(metadata?.children.length).toBe(0);
      expect(
        row.querySelector('[role="img"], [data-sport-icon], [title]'),
      ).toBeNull();
      expect(row.textContent).not.toContain("Garmin ID");
      expect(row.textContent).not.toContain(activities[index].garminId);
      expect(row.textContent).not.toMatch(/[◆⛰🚶🏂🏐🚴]/u);
      expect(row.textContent).toContain("5.00 km · 1h 00m");
    }
  });

  it("wraps long sport metadata without truncating it", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    const metadataBlock =
      css.match(/\.activity-list-item small\s*\{([\s\S]*?)\}/)?.[1] ?? "";

    expect(metadataBlock).toContain("overflow-wrap: anywhere;");
    expect(metadataBlock).toContain("white-space: pre-wrap;");
    expect(metadataBlock).not.toContain("text-overflow: ellipsis;");
    expect(css).toContain(
      "grid-template-rows: auto minmax(240px, 42vh) minmax(0, 1fr) auto;",
    );
    expect(css).not.toContain(".activity-sport-icon");
  });

  it("keeps Activity dashboard chart cards compact while preserving responsive scroll contracts", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    const chartGridBlock =
      css.match(/\.activity-chart-grid\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const chartCardBlock =
      css.match(/\.activity-chart\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const chartCaptionBlock =
      css.match(/\.activity-chart figcaption\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const chartSvgBlock =
      css.match(/\.activity-chart svg\s*\{([\s\S]*?)\}/)?.[1] ?? "";

    expect(chartGridBlock).toContain("minmax(140px, 1fr)");
    expect(chartGridBlock).toContain("gap: 6px;");
    expect(chartCardBlock).toContain("margin: 0;");
    expect(chartCardBlock).toContain("padding: 8px;");
    expect(chartCaptionBlock).toContain("gap: 8px;");
    expect(chartCaptionBlock).toContain("margin-bottom: 8px;");
    expect(chartSvgBlock).toContain("display: block;");
    expect(chartSvgBlock).toContain("width: 100%;");
    expect(chartSvgBlock).toContain("touch-action: none;");
  });

  it("keeps the full-screen activity dashboard scroll contract reachable at narrow breakpoints", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    const panelBlock =
      css.match(/\.activity-dashboard-panel\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const detailScrollBlock =
      css.match(
        /\.selected-activity-detail\s*\{\s*overflow-x: hidden;([\s\S]*?)\}/,
      )?.[0] ?? "";
    const lapWrapBlock =
      css.match(/\.lap-table-wrap\s*\{\s*max-width: 100%;([\s\S]*?)\}/)?.[0] ??
      "";
    const routeZoneGridBlock =
      css.match(/\.route-zone-grid\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    const tabletMediaBlock =
      css.match(
        /@media \(max-width: 960px\) \{([\s\S]*?)@media \(max-width: 640px\)/,
      )?.[1] ?? "";
    const mobileMediaBlock =
      css.match(/@media \(max-width: 640px\) \{([\s\S]*)$/)?.[1] ?? "";

    expect(panelBlock).toContain("height: 100dvh;");
    expect(panelBlock).toContain("min-height: 0;");
    expect(panelBlock).toContain("overflow: hidden;");
    expect(detailScrollBlock).toContain("overflow-y: auto;");
    expect(detailScrollBlock).toContain("overflow-x: hidden;");
    expect(lapWrapBlock).toContain("max-width: 100%;");
    expect(lapWrapBlock).toContain("overflow-x: auto;");
    expect(routeZoneGridBlock).toContain(
      "grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);",
    );
    expect(routeZoneGridBlock).toContain("align-items: stretch;");
    expect(css).toMatch(
      /\.selected-activity-heading,[\s\S]*\.route-zone-grid,[\s\S]*\.lap-table-wrap \{[\s\S]*flex: 0 0 auto;/,
    );
    expect(tabletMediaBlock).toMatch(
      /\.activity-dashboard-panel\s*\{[\s\S]*grid-template-columns: 1fr;[\s\S]*grid-template-rows: auto minmax\(170px, 32vh\) minmax\(0, 1fr\) auto;/,
    );
    expect(tabletMediaBlock).toMatch(
      /\.route-zone-grid\s*\{[\s\S]*grid-template-columns: 1fr;/,
    );
    expect(mobileMediaBlock).toMatch(
      /\.activity-dashboard-panel\s*\{[\s\S]*grid-template-rows: auto minmax\(240px, 42vh\) minmax\(0, 1fr\) auto;/,
    );
  });

  it("opens full-screen activity mode, requests 100 rows, resets search, and closes back to chat", async () => {
    const activityUrls: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities?")) {
        activityUrls.push(url);
        if (url.includes("q=zzz")) {
          return jsonResponse({
            activities: [],
            nextOffset: null,
            totalApprox: 0,
            limit: 100,
            offset: 0,
          });
        }
        return jsonResponse({
          activities: [activityListItem(0)],
          nextOffset: null,
          totalApprox: 1,
          limit: 100,
          offset: 0,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(screen.getByRole("button", { name: "Activities" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));

    expect(await screen.findByText("Activity 0")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sync" })).toBeNull();
    expect(screen.queryByLabelText("Conversation history")).toBeNull();
    expect(screen.queryByText(/Refine search for more/)).toBeNull();
    expect(activityUrls[0]).toContain("limit=100");
    expect(activityUrls[0]).toContain("offset=0");

    fireEvent.change(
      screen.getByLabelText("Search activity name, sport, date, or Garmin ID"),
      { target: { value: "zzz" } },
    );

    await waitFor(() => {
      expect(
        screen.getAllByText("No synced activities match that search.").length,
      ).toBeGreaterThan(0);
    });
    expect(activityUrls.some((url) => url.includes("q=zzz"))).toBe(true);
    expect(activityUrls[activityUrls.length - 1]).toContain("offset=0");
    expect(screen.queryByText(/Showing first/)).toBeNull();
    expect(screen.queryByText(/Refine search for more/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    expect(screen.getByRole("button", { name: "Sync" })).toBeTruthy();
    expect(screen.getByLabelText("Conversation history")).toBeTruthy();
  });

  it("loads the next 100 activities on bottom scroll and restarts pagination for search", async () => {
    const activityUrls: string[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities?")) {
        activityUrls.push(url);
        const parsed = new URL(url, "http://local.test");
        const offset = Number(parsed.searchParams.get("offset") ?? 0);
        const query = parsed.searchParams.get("q") ?? "";
        if (query === "ride") {
          return jsonResponse({
            activities: [activityListItem(200)],
            nextOffset: null,
            totalApprox: 1,
            limit: 100,
            offset: 0,
          });
        }
        return jsonResponse({
          activities: Array.from(
            { length: offset === 0 ? 100 : 2 },
            (_, index) => activityListItem(offset + index),
          ),
          nextOffset: offset === 0 ? 100 : null,
          totalApprox: 102,
          limit: 100,
          offset,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));

    expect(await screen.findByText("Activity 0")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Synced activities" });
    Object.defineProperties(list, {
      scrollHeight: { value: 1200, configurable: true },
      clientHeight: { value: 400, configurable: true },
      scrollTop: { value: 760, configurable: true, writable: true },
    });
    fireEvent.scroll(list);

    expect(await screen.findByText("Activity 100")).toBeTruthy();
    expect(screen.getByText("Activity 101")).toBeTruthy();
    expect(activityUrls.some((url) => url.includes("offset=100"))).toBe(true);

    fireEvent.change(
      screen.getByLabelText("Search activity name, sport, date, or Garmin ID"),
      { target: { value: "ride" } },
    );

    expect(await screen.findByText("Activity 200")).toBeTruthy();
    expect(screen.queryByText("Activity 100")).toBeNull();
    expect(
      activityUrls.some(
        (url) => url.includes("q=ride") && url.includes("offset=0"),
      ),
    ).toBe(true);
  });

  async function checkActivityZonePresentation(
    timeSource: string,
    zoneStatus: string,
    unclassifiedSeconds: number,
    noHeartRateSeconds: number,
    activityDurationSec: number | null,
  ) {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities/111111/dashboard")) {
        return jsonResponse({
          activity: {
            garminId: "111111",
            name: "Morning Trail Run",
            label: "Morning Trail Run",
            sport: "running",
            date: "2026-08-01",
            startedAt: "2026-08-01T07:00:00.000Z",
            durationSec: 3600,
            distanceMeters: 10000,
            elevationGainMeters: 260,
            elevationLossMeters: 250,
            calories: 640,
            avgHeartRate: 145,
            maxHeartRate: 174,
            steps: 9200,
            trainingEffect: 3.2,
            anaerobicTrainingEffect: 0,
            trainingEffectLabel: "AEROBIC_BASE",
            trainingLoad: 98,
            moderateIntensityMinutes: 3,
            vigorousIntensityMinutes: 37,
            totalIntensityMinutes: 10,
          },
          detail: {
            status: "available",
            hasHeartRate: true,
            hasElevation: true,
            hasLaps: true,
            recordCount: 3,
            lapCount: 1,
            unavailableReason:
              "Detail payload omits optional developer-only diagnostics.",
          },
          charts: {
            downsampled: false,
            sourcePointCount: 3,
            pointCount: 3,
            maxPoints: 3,
            domainStartSec: 0,
            domainEndSec: 3600,
            timeScaleStatus: "elapsed",
            timeScaleMessage: null,
            speed: {
              status: "available",
              sourcePointCount: 3,
              pointCount: 3,
              message:
                "Speed uses a 60-second moving average derived from normalized cumulative distance and elapsed time.",
            },
            points: [
              {
                elapsedSec: 0,
                heartRate: 130,
                altitudeMeters: 1000,
                speedKmh: 9,
                gradePct: null,
              },
              {
                elapsedSec: 1800,
                heartRate: 150,
                altitudeMeters: 1050,
                speedKmh: 0,
                gradePct: 3,
              },
              {
                elapsedSec: 3600,
                heartRate: 136,
                altitudeMeters: 1012,
                speedKmh: 12.6,
                gradePct: -3,
              },
            ],
          },
          route: {
            status: "available",
            sourcePointCount: 2,
            pointCount: 2,
            maxPoints: 400,
            simplified: false,
            bounds: {
              minLat: 46.1,
              maxLat: 46.3,
              minLon: 13.8,
              maxLon: 14.1,
              minAltitudeMeters: 1000,
              maxAltitudeMeters: 1012,
            },
            points: [
              {
                elapsedSec: 0,
                lat: 46.1,
                lon: 13.8,
                altitudeMeters: 1000,
                gradePct: 4,
              },
              {
                elapsedSec: 60,
                lat: 46.3,
                lon: 14.1,
                altitudeMeters: 1012,
                gradePct: -4,
              },
            ],
            message: "Showing 2 normalized GPS stream points.",
          },
          heartRateZones: {
            status: "available",
            timeSource,
            zoneSource: zoneStatus === "unavailable" ? null : "garmin_mcp",
            zoneStatus,
            formula:
              zoneStatus === "derived_from_garmin_max_hr"
                ? "50/60/70/80/90% of max HR"
                : null,
            classifiedSeconds: 60,
            unclassifiedSeconds,
            noHeartRateSeconds,
            activityDurationSec,
            sourceTotalSeconds: 60 + unclassifiedSeconds + noHeartRateSeconds,
            message:
              timeSource === "garmin_activity"
                ? "Using Garmin activity HR-zone time totals; BPM boundaries are shown from the current Garmin baseline when available."
                : "Garmin activity HR-zone totals are unavailable; using local stream-derived timing with zones estimated from Garmin max HR.",
            buckets: [
              {
                zone: 1,
                label: "Zone 1",
                lowerBpm: 90,
                upperBpm: 119,
                seconds: 0,
                percent: 0,
              },
              {
                zone: 2,
                label: "Zone 2",
                lowerBpm: 120,
                upperBpm: 139,
                seconds: 60,
                percent: 100,
              },
              {
                zone: 3,
                label: "Zone 3",
                lowerBpm: 140,
                upperBpm: 159,
                seconds: 0,
                percent: 0,
              },
              {
                zone: 4,
                label: "Zone 4",
                lowerBpm: 160,
                upperBpm: 179,
                seconds: 0,
                percent: 0,
              },
              {
                zone: 5,
                label: "Zone 5",
                lowerBpm: 180,
                upperBpm: null,
                seconds: 0,
                percent: 0,
              },
            ],
          },
          laps: [
            {
              lapNumber: 1,
              durationSec: 1800,
              distanceMeters: 5000,
              avgSpeedMps: 3,
              avgHeartRate: 143,
              maxHeartRate: null,
              elevationGainMeters: 120,
              elevationLossMeters: 115,
              avgPowerWatts: 218,
              normalizedPowerWatts: 222,
            },
            {
              lapNumber: 2,
              durationSec: 600,
              distanceMeters: 0,
              avgSpeedMps: 0,
              avgHeartRate: null,
              maxHeartRate: null,
              elevationGainMeters: null,
              elevationLossMeters: null,
              avgPowerWatts: null,
              normalizedPowerWatts: null,
            },
            {
              lapNumber: 3,
              durationSec: 300,
              distanceMeters: 1000,
              avgSpeedMps: null,
              avgHeartRate: 130,
              maxHeartRate: null,
              elevationGainMeters: 5,
              elevationLossMeters: null,
              avgPowerWatts: 180,
              normalizedPowerWatts: null,
            },
          ],
        });
      }
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [
            {
              garminId: "111111",
              name: "Morning Trail Run",
              label: "Morning Trail Run",
              sport: "running",
              date: "2026-08-01",
              startedAt: "2026-08-01T07:00:00.000Z",
              durationSec: 3600,
              distanceMeters: 10000,
              elevationGainMeters: 260,
              avgHeartRate: 145,
              detailStatus: "available",
            },
          ],
          totalApprox: 1,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    fireEvent.click(await screen.findByText("Morning Trail Run"));

    expect(await screen.findByText("Detail: available")).toBeTruthy();
    const summaryStats = screen.getByLabelText(
      "Selected activity summary stats",
    );
    expect(summaryStats.textContent).toContain("Duration");
    expect(summaryStats.textContent).toContain("Distance");
    expect(summaryStats.textContent).toContain("Elevation gain");
    expect(summaryStats.textContent).toContain("Elevation loss");
    expect(summaryStats.textContent).toContain("Calories");
    expect(summaryStats.textContent).toContain("Avg HR");
    expect(summaryStats.textContent).toContain("Max HR");
    expect(summaryStats.textContent).toContain("Steps");
    expect(summaryStats.textContent).not.toContain("Moderate intensity");
    expect(summaryStats.textContent).not.toContain("Vigorous intensity");
    expect(summaryStats.textContent).not.toContain("Total intensity");
    expect(summaryStats.textContent).not.toContain("Training effect");
    expect(summaryStats.textContent).not.toContain("Anaerobic TE");
    expect(summaryStats.textContent).not.toContain("Training load");
    expect(summaryStats.textContent).not.toContain("Benefit");
    const effortWidgets = screen.getByLabelText(
      "Selected activity effort widgets",
    );
    expect(effortWidgets.previousElementSibling).toBe(summaryStats);
    expect(
      effortWidgets.nextElementSibling?.classList.contains(
        "activity-chart-grid",
      ),
    ).toBe(true);
    expect(effortWidgets.textContent).toContain("Intensity Minutes");
    expect(effortWidgets.textContent).toContain("Moderate");
    expect(effortWidgets.textContent).toContain("3 min");
    expect(effortWidgets.textContent).toContain("Vigorous x2");
    expect(effortWidgets.textContent).toContain("37 min");
    expect(effortWidgets.textContent).toContain("77 min");
    expect(effortWidgets.textContent).not.toContain("10 min");
    const intensityWidget = effortWidgets.querySelector(
      ".activity-effort-widget",
    );
    expect(intensityWidget).toBeTruthy();
    expect(intensityWidget?.querySelector(".activity-effort-total")).toBeNull();
    const intensityRows = Array.from(
      intensityWidget?.querySelectorAll(".activity-effort-list > div") ?? [],
    );
    expect(intensityRows).toHaveLength(3);
    expect(intensityRows[0]?.textContent).toContain("Total");
    expect(intensityRows[0]?.textContent).toContain("77 min");
    expect(intensityRows[1]?.textContent).toContain("Moderate");
    expect(intensityRows[2]?.textContent).toContain("Vigorous x2");
    expect(effortWidgets.textContent).toContain("Training Effect");
    expect(effortWidgets.textContent).toContain("Aerobic");
    expect(effortWidgets.textContent).toContain("3.2");
    expect(effortWidgets.textContent).toContain("Anaerobic");
    expect(effortWidgets.textContent).toContain("0.0");
    expect(effortWidgets.textContent).toContain("Primary Benefit");
    const primaryBenefit =
      screen.getByText("Primary Benefit").nextElementSibling;
    expect(primaryBenefit?.tagName).toBe("DD");
    expect(primaryBenefit?.textContent).toBe("Aerobic Base");
    expect(primaryBenefit?.textContent).not.toContain("AEROBIC_BASE");
    expect(effortWidgets.textContent).toContain("Exercise Load");
    expect(effortWidgets.textContent).toContain("98");
    expect(summaryStats.textContent).not.toContain("Detail records");
    expect(screen.queryByText("Detail records")).toBeNull();
    expect(screen.getByText("Heart rate")).toBeTruthy();
    expect(screen.getByText("Elevation profile")).toBeTruthy();
    expect(screen.getByText("Speed")).toBeTruthy();
    expect(screen.queryByText("Heart rate over time")).toBeNull();
    expect(document.querySelector(".activity-chart-average-label")).toBeNull();
    expect(screen.getByText("0m elapsed · 130 bpm · Avg 145 bpm")).toBeTruthy();
    expect(screen.getByText("0m elapsed · 9 km/h · Avg 7.2 km/h")).toBeTruthy();
    expect(
      document.querySelectorAll(".activity-chart-average-line"),
    ).toHaveLength(2);
    expect(
      screen.queryByText(
        "60-second moving average from normalized cumulative distance and elapsed time.",
      ),
    ).toBeNull();
    expect(
      screen.queryByRole("img", { name: "Pace over elapsed time" }),
    ).toBeNull();
    const speedChart = screen.getByRole("img", {
      name: "Speed over elapsed time",
    });
    Object.defineProperty(speedChart, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 100,
        width: 640,
        top: 0,
        height: 130,
        right: 740,
        bottom: 130,
      }),
    });
    expect(speedChart.getAttribute("preserveAspectRatio")).toBe("none");
    const speedPolyline = speedChart
      .querySelector("polyline")
      ?.getAttribute("points");
    fireEvent.pointerMove(speedChart, { clientX: 420 });
    expect(
      screen.getByText("30m elapsed · 0 km/h · Avg 7.2 km/h"),
    ).toBeTruthy();
    expect(
      speedChart
        .querySelector(".activity-chart-cursor ellipse")
        ?.getAttribute("cx"),
    ).toBe("161");
    expect(
      speedChart
        .querySelector(".activity-chart-cursor ellipse")
        ?.getAttribute("cy"),
    ).toBe("104");
    fireEvent.pointerMove(speedChart, { clientX: 100 });
    expect(screen.getByText("0m elapsed · 9 km/h · Avg 7.2 km/h")).toBeTruthy();
    fireEvent.pointerMove(speedChart, { clientX: 739 });
    expect(
      screen.getByText("1h 00m elapsed · 12.6 km/h · Avg 7.2 km/h"),
    ).toBeTruthy();
    expect(
      speedChart
        .querySelector(".activity-chart-cursor ellipse")
        ?.getAttribute("cx"),
    ).toBe("314");
    expect(speedChart.querySelector("polyline")?.getAttribute("points")).toBe(
      speedPolyline,
    );
    const hrChart = screen.getByRole("img", {
      name: "Heart rate over elapsed time",
    });
    Object.defineProperty(hrChart, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 100,
        width: 640,
        top: 0,
        height: 130,
        right: 740,
        bottom: 130,
      }),
    });
    expect(hrChart.getAttribute("preserveAspectRatio")).toBe("none");
    fireEvent.pointerMove(hrChart, { clientX: 420 });
    expect(
      screen.getByText("30m elapsed · 150 bpm · Avg 145 bpm"),
    ).toBeTruthy();
    expect(
      hrChart
        .querySelector(".activity-chart-cursor ellipse")
        ?.getAttribute("cy"),
    ).toBe("8");
    fireEvent.pointerMove(hrChart, { clientX: 99 });
    expect(screen.getByText("0m elapsed · 130 bpm · Avg 145 bpm")).toBeTruthy();
    fireEvent.pointerMove(hrChart, { clientX: 741 });
    expect(
      screen.getByText("1h 00m elapsed · 136 bpm · Avg 145 bpm"),
    ).toBeTruthy();
    fireEvent.pointerMove(hrChart, { clientX: 420 });
    fireEvent.keyDown(hrChart, { key: "ArrowRight" });
    expect(
      screen.getByText("1h 00m elapsed · 136 bpm · Avg 145 bpm"),
    ).toBeTruthy();
    const elevationChart = screen.getByRole("img", {
      name: "Elevation profile over elapsed time",
    });
    Object.defineProperty(elevationChart, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 100,
        width: 640,
        top: 0,
        height: 130,
        right: 740,
        bottom: 130,
      }),
    });
    expect(elevationChart.getAttribute("preserveAspectRatio")).toBe("none");
    expect(
      screen.getByText("0m elapsed · 1,000 m · Grade unavailable"),
    ).toBeTruthy();
    fireEvent.pointerMove(elevationChart, { clientX: 420 });
    expect(
      screen.getByText("30m elapsed · 1,050 m · Grade +3.0%"),
    ).toBeTruthy();
    expect(
      elevationChart
        .querySelector(".activity-chart-cursor ellipse")
        ?.getAttribute("cx"),
    ).toBe("161");
    expect(
      elevationChart
        .querySelector(".activity-chart-cursor ellipse")
        ?.getAttribute("cy"),
    ).toBe("8");
    fireEvent.keyDown(elevationChart, { key: "ArrowRight" });
    expect(
      screen.getByText("1h 00m elapsed · 1,012 m · Grade -3.0%"),
    ).toBeTruthy();
    expect(screen.queryByText(/Accessible chart summary:/)).toBeNull();
    expect(screen.queryByText("Selected activity")).toBeNull();
    expect(screen.queryByText(/Charts downsampled to/)).toBeNull();
    expect(screen.getByText("Route map")).toBeTruthy();
    expect(
      screen.queryByText(
        "Compact local route · optional OpenTopoMap/OpenStreetMap tiles",
      ),
    ).toBeNull();
    const routeMap = screen.getByRole("img", {
      name: "GPS route map with OpenTopoMap background, coloured by grade, with start and finish markers",
    });
    expect(routeMap).toBeTruthy();
    expect(routeMap.getAttribute("viewBox")).toBe("0 0 420 220");
    expect(routeMap.getAttribute("data-zoom-offset")).toBe("0");
    expect(routeMap.getAttribute("data-pan-x")).toBe("0");
    expect(routeMap.getAttribute("data-pan-y")).toBe("0");
    expect(routeMap.getAttribute("data-dragging")).toBe("false");
    expect(routeMap.getAttribute("class")).toContain("is-pannable");
    const routeHalos = document.querySelectorAll(".route-map-segment-halo");
    const routeSegments = document.querySelectorAll(".route-map-segment");
    expect(routeHalos.length).toBe(routeSegments.length);
    expect(routeHalos.length).toBeGreaterThan(0);
    const initialSegmentX1 = routeSegments[0]?.getAttribute("x1");
    const initialOpenTopoMapTile = document.querySelector(
      ".route-map-tiles image",
    );
    const initialTileX = initialOpenTopoMapTile?.getAttribute("x");
    const zoomOut = screen.getByRole("button", {
      name: "Zoom out route map",
    });
    const resetView = screen.getByRole("button", {
      name: "Reset route map view",
    });
    const zoomIn = screen.getByRole("button", { name: "Zoom in route map" });
    expect(zoomOut).toBeTruthy();
    expect(resetView).toBeTruthy();
    expect((resetView as HTMLButtonElement).disabled).toBe(true);
    expect(zoomIn).toBeTruthy();
    fireEvent.pointerDown(routeMap, {
      pointerId: 7,
      button: 0,
      clientX: 200,
      clientY: 100,
    });
    expect(routeMap.getAttribute("data-dragging")).toBe("true");
    expect(routeMap.getAttribute("class")).toContain("is-dragging");
    fireEvent.pointerMove(routeMap, {
      pointerId: 7,
      buttons: 1,
      clientX: 232,
      clientY: 84,
    });
    expect(routeMap.getAttribute("data-pan-x")).toBe("32");
    expect(routeMap.getAttribute("data-pan-y")).toBe("-16");
    expect((resetView as HTMLButtonElement).disabled).toBe(false);
    expect(
      document.querySelector(".route-map-segment")?.getAttribute("x1"),
    ).not.toBe(initialSegmentX1);
    expect(
      document.querySelector(".route-map-tiles image")?.getAttribute("x"),
    ).not.toBe(initialTileX);
    fireEvent.pointerUp(routeMap, {
      pointerId: 7,
      clientX: 232,
      clientY: 84,
    });
    expect(routeMap.getAttribute("data-dragging")).toBe("false");
    fireEvent.click(zoomIn);
    expect(routeMap.getAttribute("data-zoom-offset")).toBe("1");
    expect(routeMap.getAttribute("data-pan-x")).toBe("32");
    expect((resetView as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(zoomOut);
    fireEvent.click(zoomOut);
    expect(routeMap.getAttribute("data-zoom-offset")).toBe("-1");
    expect((zoomOut as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(resetView);
    expect(routeMap.getAttribute("data-zoom-offset")).toBe("0");
    expect(routeMap.getAttribute("data-pan-x")).toBe("0");
    expect(routeMap.getAttribute("data-pan-y")).toBe("0");
    expect((resetView as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /OpenTopoMap/ })).toBeNull();
    expect(screen.queryByText("Direction: start → finish")).toBeNull();
    expect(screen.queryByText("Full route shown")).toBeNull();
    expect(screen.queryByText(/representative route points/)).toBeNull();
    expect(
      screen.getByText(/Map data © OpenStreetMap contributors/),
    ).toBeTruthy();
    expect(
      screen.getByText(/map style © OpenTopoMap \(CC-BY-SA\)/),
    ).toBeTruthy();
    expect(screen.getByText(/client IP to OpenTopoMap/)).toBeTruthy();
    const openTopoMapTile = document.querySelector(".route-map-tiles image");
    expect(openTopoMapTile?.getAttribute("href")).toMatch(
      /^https:\/\/[abc]\.tile\.opentopomap\.org\/\d+\/\d+\/\d+\.png$/,
    );
    expect(openTopoMapTile?.getAttribute("href")).not.toContain(
      "basemaps.cartocdn.com",
    );
    fireEvent.error(openTopoMapTile as Element);
    await waitFor(() => {
      expect(
        screen.getByText("OpenTopoMap tiles failed; offline route shown."),
      ).toBeTruthy();
    });
    expect(screen.getByText("Time in HR zones")).toBeTruthy();
    const zoneChart = screen.getByRole("region", {
      name: "Time in HR zones",
    });
    expect(zoneChart.textContent).not.toMatch(
      /Garmin|derived|fallback|estimated|50\/60|baseline/,
    );
    expect(within(zoneChart).getByText("120–139 bpm")).toBeTruthy();
    expect(
      within(zoneChart).queryByText(
        /Recorded HR time differs from activity duration/,
      ) !== null,
    ).toBe(
      activityDurationSec !== null &&
        activityDurationSec !== 60 + unclassifiedSeconds + noHeartRateSeconds,
    );
    expect(
      within(zoneChart).queryByText("Outside zone ranges: 15s.") !== null,
    ).toBe(Number(unclassifiedSeconds) > 0);
    expect(
      within(zoneChart).queryByText("Missing heart-rate data: 30s.") !== null,
    ).toBe(Number(noHeartRateSeconds) > 0);
    expect(screen.queryByText(/Source total:/)).toBeNull();
    expect(
      screen.queryByText(/Garmin-configured HR-zone boundaries/),
    ).toBeNull();
    expect(screen.getByText("1m 00s · 100%")).toBeTruthy();
    const routeZoneGrid = document.querySelector(".route-zone-grid")!;
    expect(
      effortWidgets.compareDocumentPosition(routeZoneGrid) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getAllByText(/Zone [1-5]/).map((item) => item.textContent),
    ).toEqual(["Zone 5", "Zone 4", "Zone 3", "Zone 2", "Zone 1"]);
    const zoneFiveBar = screen
      .getByText("Zone 5")
      .closest(".hr-zone-row")
      ?.querySelector(".hr-zone-bar");
    const zoneOneBar = screen
      .getByText("Zone 1")
      .closest(".hr-zone-row")
      ?.querySelector(".hr-zone-bar");
    expect(zoneFiveBar?.className).toContain("hr-zone-bar-zone-5");
    expect(zoneOneBar?.className).toContain("hr-zone-bar-zone-1");
    const lapCaption = screen.getByText("Lap details");
    expect(lapCaption).toBeTruthy();
    expect(lapCaption.closest(".selected-activity-detail")).toBeTruthy();
    expect(lapCaption.closest(".lap-table-wrap")).toBeTruthy();
    const lapWrap = lapCaption.closest(".lap-table-wrap");
    expect(
      Boolean(
        effortWidgets.compareDocumentPosition(lapWrap as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    const lapTable = lapCaption.closest("table");
    expect(lapTable).toBeTruthy();
    expect(
      Array.from(lapTable?.querySelectorAll("thead th") ?? []).map(
        (header) => header.textContent,
      ),
    ).toEqual([
      "Lap",
      "Duration",
      "Distance",
      "Pace",
      "Avg Speed",
      "Avg HR",
      "Elev +/−",
    ]);
    const lapRows = Array.from(
      lapTable?.querySelectorAll("tbody tr") ?? [],
    ).map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) =>
        cell.textContent?.replace(/\s+/g, " ").trim(),
      ),
    );
    expect(lapRows).toEqual([
      [
        "1",
        "30m",
        "5.00 km",
        "6:00/km",
        "10.8 km/h",
        "143 bpm",
        "120 m / 115 m",
      ],
      [
        "2",
        "10m",
        "0.00 km",
        "Unavailable",
        "0 km/h",
        "Unavailable bpm",
        "Unavailable / Unavailable",
      ],
      [
        "3",
        "5m",
        "1.00 km",
        "5:00/km",
        "Unavailable",
        "130 bpm",
        "5 m / Unavailable",
      ],
    ]);
    expect(
      Array.from(lapTable?.querySelectorAll("th, td") ?? []).map((cell) =>
        cell.textContent?.replace(/\s+/g, " ").trim(),
      ),
    ).not.toContain("Power");
    expect(screen.queryByText("218 W")).toBeNull();
    expect(screen.getByText("10.00 km")).toBeTruthy();
    expect(screen.getByText("174 bpm")).toBeTruthy();
    expect(screen.getByText("143 bpm")).toBeTruthy();
    expect(screen.getByText("Training Effect")).toBeTruthy();
    expect(
      screen.queryByText(/Effort fields come from Garmin activity detail/),
    ).toBeNull();
    expect(screen.queryByText(/Detail limitation:/)).toBeNull();
    expect(screen.queryByText("Avg/Max HR")).toBeNull();
    expect(screen.queryByText(/143\s*\/\s*Unavailable/)).toBeNull();
  }

  it.each([
    ["garmin_activity", "garmin_configured", 0, 0, 3600],
    ["garmin_activity", "derived_from_garmin_max_hr", 0, 0, 60],
    ["garmin_activity", "unavailable", 0, 0, null],
    ["local_stream", "garmin_configured", 0, 0, 60],
    ["local_stream", "derived_from_garmin_max_hr", 15, 30, 3600],
  ] as const)(
    "renders factual charts with neutral %s / %s zone copy and coverage %s / %s",
    checkActivityZonePresentation,
  );

  async function checkUnavailableZonePresentation(
    zoneStatus: string,
    zoneMessage: string,
  ) {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities/111111/dashboard")) {
        return jsonResponse({
          activity: {
            garminId: "111111",
            name: "Morning Trail Run",
            label: "Morning Trail Run",
            sport: "running",
            date: "2026-08-01",
            startedAt: "2026-08-01T07:00:00.000Z",
            durationSec: 3600,
            distanceMeters: 10000,
            elevationGainMeters: 260,
            elevationLossMeters: 250,
            calories: 640,
            avgHeartRate: null,
            maxHeartRate: 174,
            steps: 9200,
            trainingEffect: 3.2,
            anaerobicTrainingEffect: null,
            trainingEffectLabel: null,
            trainingLoad: null,
            moderateIntensityMinutes: 3,
            vigorousIntensityMinutes: 0,
            totalIntensityMinutes: 99,
          },
          detail: {
            status: "available",
            hasHeartRate: true,
            hasElevation: false,
            hasLaps: true,
            recordCount: 2,
            lapCount: 1,
            unavailableReason: null,
          },
          charts: {
            downsampled: false,
            sourcePointCount: 2,
            pointCount: 2,
            maxPoints: 2,
            domainStartSec: 0,
            domainEndSec: 60,
            timeScaleStatus: "sample_index_limited",
            timeScaleMessage:
              "Chart timing is limited to the available sample-index stream because no safe elapsed or timestamp evidence is available.",
            speed: {
              status: "missing_speed",
              sourcePointCount: 0,
              pointCount: 0,
              message:
                "Speed unavailable because this activity has no normalized cumulative-distance stream samples.",
            },
            points: [
              {
                elapsedSec: 0,
                heartRate: 130,
                altitudeMeters: null,
                speedKmh: null,
                gradePct: null,
              },
              {
                elapsedSec: 60,
                heartRate: 136,
                altitudeMeters: null,
                speedKmh: null,
                gradePct: null,
              },
            ],
          },
          route: {
            status: "missing_gps",
            sourcePointCount: 0,
            pointCount: 0,
            maxPoints: 400,
            simplified: false,
            bounds: null,
            points: [],
            message:
              "Route unavailable because this activity has no normalized GPS stream points.",
          },
          heartRateZones: {
            status: zoneStatus,
            timeSource: null,
            zoneSource: null,
            zoneStatus: "unavailable",
            formula: null,
            classifiedSeconds: 0,
            unclassifiedSeconds: 0,
            noHeartRateSeconds: 0,
            activityDurationSec: 3600,
            sourceTotalSeconds: null,
            message:
              "Time in HR zones is unavailable because Garmin activity HR-zone totals and complete HR-zone boundaries are not available.",
            buckets: [],
          },
          laps: [],
        });
      }
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [
            {
              garminId: "111111",
              name: "Morning Trail Run",
              label: "Morning Trail Run",
              sport: "running",
              date: "2026-08-01",
              startedAt: "2026-08-01T07:00:00.000Z",
              durationSec: 3600,
              distanceMeters: 10000,
              elevationGainMeters: 260,
              avgHeartRate: 145,
              detailStatus: "available",
            },
          ],
          totalApprox: 1,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    fireEvent.click(await screen.findByText("Morning Trail Run"));

    expect(await screen.findByText("Heart rate")).toBeTruthy();
    expect(
      screen.queryByText(
        /Chart timing is limited to the available sample-index stream/,
      ),
    ).toBeNull();
    expect(
      screen.getByText("No per-point altitude stream data available."),
    ).toBeTruthy();
    expect(screen.queryByText("Elevation profile")).toBeNull();
    expect(screen.getByText("Speed")).toBeTruthy();
    expect(screen.queryByText(/^Avg \d+ bpm$/)).toBeNull();
    expect(screen.queryByText(/^Avg .*km\/h$/)).toBeNull();
    expect(screen.queryByText(/elapsed · .* · Avg/)).toBeNull();
    expect(document.querySelector(".activity-chart-average-line")).toBeNull();
    expect(document.querySelector(".activity-chart-average-label")).toBeNull();
    expect(
      screen.getByText(
        "Speed unavailable because this activity has no normalized cumulative-distance stream samples.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        /no measured speed, GPS, summary, lap, or pace fallback is used/,
      ),
    ).toBeNull();
    expect(
      screen.queryByRole("img", { name: "Pace over elapsed time" }),
    ).toBeNull();
    expect(screen.getByText("Route map unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /OpenTopoMap/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Zoom in route map" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reset route map view" }),
    ).toBeNull();
    expect(document.querySelector(".route-map-svg")).toBeNull();
    expect(screen.queryByText(/OpenTopoMap/)).toBeNull();
    expect(
      screen.getByText(
        "Route unavailable because this activity has no normalized GPS stream points.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Time in HR zones unavailable")).toBeTruthy();
    const zoneChart = screen.getByRole("region", {
      name: "Time in HR zones",
    });
    expect(within(zoneChart).getAllByText(zoneMessage)).toHaveLength(1);
    expect(zoneChart.textContent).not.toMatch(/Garmin|fallback|stream|derived/);
    expect(zoneChart.querySelector(".hr-zone-bars")).toBeNull();
    const effortWidgets = screen.getByLabelText(
      "Selected activity effort widgets",
    );
    expect(effortWidgets.textContent).toContain("Intensity Minutes");
    expect(effortWidgets.textContent).toContain("Vigorous x2");
    expect(effortWidgets.textContent).toContain("0 min");
    expect(effortWidgets.textContent).toContain("3 min");
    expect(effortWidgets.textContent).not.toContain("99 min");
    const unavailableIntensityWidget = effortWidgets.querySelector(
      ".activity-effort-widget",
    );
    expect(
      unavailableIntensityWidget?.querySelector(".activity-effort-total"),
    ).toBeNull();
    expect(
      unavailableIntensityWidget?.querySelectorAll(
        ".activity-effort-list > div",
      ),
    ).toHaveLength(3);
    expect(effortWidgets.textContent).toContain("Training Effect");
    expect(effortWidgets.textContent).toContain("3.2");
    expect(effortWidgets.textContent).toContain("Unavailable");
    expect(
      screen.getByText("Primary Benefit").nextElementSibling?.textContent,
    ).toBe("Unavailable");
    const routeZoneGrid = document.querySelector(".route-zone-grid")!;
    expect(
      effortWidgets.compareDocumentPosition(routeZoneGrid) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(/No lap rows/)).toBeNull();
    expect(screen.queryByRole("table", { name: "Lap details" })).toBeNull();
    expect(document.querySelector(".lap-table-wrap")).toBeNull();
    expect(effortWidgets.parentElement?.className).toContain(
      "selected-activity-detail",
    );
  }

  it.each([
    ["missing_zones", "HR-zone boundaries unavailable."],
    ["missing_heart_rate", "No heart-rate data for this activity."],
    [
      "insufficient_stream",
      "Not enough heart-rate samples to show zone durations.",
    ],
    ["missing_activity_zone_times", "HR-zone durations unavailable."],
  ])(
    "renders useful %s zone copy and missing-elevation copy",
    checkUnavailableZonePresentation,
  );

  it("opens with the activity selector expanded by default and a truthful collapse control", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [activityListItem(0)],
          nextOffset: null,
          totalApprox: 1,
          limit: 100,
          offset: 0,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));

    const collapseButton = screen.getByRole("button", {
      name: "Collapse activity selector",
    });
    expect(collapseButton.getAttribute("aria-expanded")).toBe("true");
    expect(collapseButton.getAttribute("aria-controls")).toBe(
      "activity-selector-body",
    );
    expect(
      collapseButton.querySelector(".activity-selector-toggle-label"),
    ).toBeNull();
    expect(collapseButton.textContent?.trim()).toBe("");
    expect(collapseButton.querySelector("svg")).toBeTruthy();
    expect(screen.getByText("Activity selector")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Search synced activities" }),
    ).toBeTruthy();
    expect(screen.queryByText("Activities")).toBeNull();
    expect(
      screen.getByLabelText("Search activity name, sport, date, or Garmin ID"),
    ).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "Synced activities" }),
    ).toBeTruthy();
    expect(
      document
        .querySelector(".activity-dashboard-panel")
        ?.classList.contains("activity-selector-collapsed"),
    ).toBe(false);
  });

  it("collapses the selector to a slim rail that hides the title/search/list and keeps the expand control", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [activityListItem(0)],
          nextOffset: null,
          totalApprox: 1,
          limit: 100,
          offset: 0,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    expect(await screen.findByText("Activity 0")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Collapse activity selector" }),
    );

    const expandButton = screen.getByRole("button", {
      name: "Expand activity selector",
    });
    expect(expandButton.getAttribute("aria-expanded")).toBe("false");
    expect(expandButton.getAttribute("aria-controls")).toBe(
      "activity-selector-body",
    );
    expect(
      expandButton.querySelector(".activity-selector-toggle-label"),
    ).toBeNull();
    expect(expandButton.textContent?.trim()).toBe("");
    expect(expandButton.querySelector("svg")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Search synced activities" }),
    ).toBeNull();
    expect(
      document
        .querySelector(".activity-selector-heading")
        ?.getAttribute("hidden"),
    ).not.toBeNull();
    expect(screen.getByText("Activities")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(
      screen.queryByRole("list", { name: "Synced activities" }),
    ).toBeNull();
    expect(
      document
        .querySelector(".activity-dashboard-panel")
        ?.classList.contains("activity-selector-collapsed"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
  });

  it("keeps selected activity detail visible when collapsed and restores query/selection on expand", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/activities/111111/dashboard")) {
        return jsonResponse({
          activity: {
            garminId: "111111",
            name: "Morning Trail Run",
            label: "Morning Trail Run",
            sport: "running",
            date: "2026-08-01",
            startedAt: "2026-08-01T07:00:00.000Z",
            durationSec: 3600,
            distanceMeters: 10000,
            elevationGainMeters: 260,
            elevationLossMeters: 250,
            calories: 640,
            avgHeartRate: 145,
            maxHeartRate: 174,
            steps: 9200,
            trainingEffect: null,
          },
          detail: {
            status: "available",
            hasHeartRate: false,
            hasElevation: false,
            hasLaps: false,
            recordCount: 0,
            lapCount: 0,
            unavailableReason: null,
          },
          charts: {
            downsampled: false,
            sourcePointCount: 0,
            pointCount: 0,
            maxPoints: 3,
            domainStartSec: 0,
            domainEndSec: 3600,
            timeScaleStatus: "elapsed",
            timeScaleMessage: null,
            speed: {
              status: "unavailable",
              sourcePointCount: 0,
              pointCount: 0,
              message: "no stream",
            },
            points: [],
          },
          route: {
            status: "unavailable",
            sourcePointCount: 0,
            pointCount: 0,
            maxPoints: 400,
            simplified: false,
            bounds: null,
            points: [],
            message: "Route unavailable.",
          },
          heartRateZones: {
            status: "unavailable",
            timeSource: null,
            zoneSource: null,
            zoneStatus: "unavailable",
            formula: null,
            classifiedSeconds: 0,
            unclassifiedSeconds: 0,
            noHeartRateSeconds: 0,
            activityDurationSec: 3600,
            sourceTotalSeconds: 0,
            message: "Unavailable.",
            buckets: [],
          },
          laps: [],
        });
      }
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [
            {
              garminId: "111111",
              name: "Morning Trail Run",
              label: "Morning Trail Run",
              sport: "running",
              date: "2026-08-01",
              startedAt: "2026-08-01T07:00:00.000Z",
              durationSec: 3600,
              distanceMeters: 10000,
              elevationGainMeters: 260,
              avgHeartRate: 145,
              detailStatus: "available",
            },
          ],
          totalApprox: 1,
        });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    fireEvent.click(await screen.findByText("Morning Trail Run"));

    expect(await screen.findByText("Detail: available")).toBeTruthy();
    expect(screen.getByText("Duration")).toBeTruthy();

    fireEvent.change(
      screen.getByLabelText("Search activity name, sport, date, or Garmin ID"),
      { target: { value: "trail" } },
    );
    expect(screen.getByDisplayValue("trail")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Collapse activity selector" }),
    );
    expect(
      screen.getByRole("button", { name: "Expand activity selector" }),
    ).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByText("Detail: available")).toBeTruthy();
    expect(screen.getByText("Duration")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Expand activity selector" }),
    );
    expect(screen.getByDisplayValue("trail")).toBeTruthy();
    expect(
      screen.getByRole("list", { name: "Synced activities" }),
    ).toBeTruthy();
    expect(screen.getByText("Morning Trail Run")).toBeTruthy();
    expect(screen.getByText("Detail: available")).toBeTruthy();
    expect(screen.getByText("Duration")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Collapse activity selector" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
  });

  it("keeps the collapsed selector layout contract with detail space gains at desktop and narrow breakpoints", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    const desktopCollapsed =
      css.match(
        /\.activity-dashboard-panel\.activity-selector-collapsed\s*\{([\s\S]*?)\}/,
      )?.[1] ?? "";
    expect(desktopCollapsed).toContain(
      "grid-template-columns: 48px minmax(0, 1fr);",
    );
    expect(css).toMatch(
      /\.activity-selector-collapsed \.activity-selector-body\s*\{\s*display: none;\s*}/,
    );
    expect(css).not.toContain(".activity-selector-toggle-label");
    expect(css).toMatch(
      /\.activity-selector-toggle(?:,\s*\.conversation-selector-toggle)?\s*\{[\s\S]*?width: 36px;[\s\S]*?height: 36px;/,
    );
    expect(css).toMatch(
      /\.activity-selector-collapsed \.activity-selector-heading\s*\{\s*display: none;\s*}/,
    );
    const tabletMediaBlock =
      css.match(
        /@media \(max-width: 960px\) \{([\s\S]*?)@media \(max-width: 640px\)/,
      )?.[1] ?? "";
    expect(tabletMediaBlock).toMatch(
      /\.activity-dashboard-panel\.activity-selector-collapsed\s*\{[\s\S]*?grid-template-rows: auto auto minmax\(0, 1fr\) auto;\s*}/,
    );
    expect(tabletMediaBlock).toMatch(
      /\.activity-dashboard-panel\.activity-selector-collapsed\s*\{[\s\S]*?grid-template-columns: 1fr;/,
    );
    const mobileMediaBlock =
      css.match(/@media \(max-width: 640px\) \{([\s\S]*)$/)?.[1] ?? "";
    expect(mobileMediaBlock).toMatch(
      /\.activity-dashboard-panel\.activity-selector-collapsed\s*\{[\s\S]*?grid-template-rows: auto auto minmax\(0, 1fr\) auto;\s*}/,
    );
    expect(mobileMediaBlock).toMatch(
      /\.activity-dashboard-panel\.activity-selector-collapsed\s*\{[\s\S]*?grid-template-columns: 1fr;/,
    );
  });
});

describe("TrainerDashboard dedicated Sync view", () => {
  it("offers verified interrupted historical work separately from latest without passive POST", async () => {
    const { historyState } = await import("../src/lib/garmin/history-policy");
    const saved = historyState(null, null, "2026-09-21");
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary")
        return jsonResponse({
          ...importSummary(),
          history: saved,
          syncActive: false,
          sync: {
            latest: null,
            historical: {
              state: "available",
              action: "continue",
              next: { family: "health", date: saved.health.nextDate },
              limit: null,
              remoteLowerBound: null,
              interrupted: true,
              reason:
                "Previous historical import was interrupted; committed progress is retained.",
            },
          },
        });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(React.createElement(TrainerDashboard));
    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    await screen.findByText(
      /Older import interrupted; saved progress retained/,
    );
    expect(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }).textContent,
    ).toBe("Sync latest");
    const resume = screen.getByRole("button", {
      name: "Continue historical import",
    });
    expect(resume.textContent).toBe("Continue historical import");
    expect(resume.hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    expect(
      fetchMock.mock.calls.filter(
        ([input, init]) =>
          String(input) === "/api/sync" && init?.method === "POST",
      ),
    ).toEqual([]);
  });
  it("labels only failed entries, retains recovery across navigation, and resets it on the next run", async () => {
    const detail =
      "Refresh latest Garmin data: Garmin did not accept the Personal API key exchange. (HTTP 400) token: request did not succeed. Committed data and unresolved history are retained.";
    let stream = controlledSyncStream();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/sync") return stream.response;
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary") return jsonResponse(importSummary());
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return (this.textContent ?? "").length;
      },
    );
    render(React.createElement(TrainerDashboard));
    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );
    for (let i = 0; i < 25; i++)
      stream.push({ stage: "starting", message: `Normal progress ${i}` });
    stream.push({ stage: "failed", message: detail, activitiesProcessed: 0 });
    await screen.findByRole("heading", { name: "Sync needs attention" });
    const log = screen.getByLabelText("Current sync progress log");
    expect(log.querySelectorAll(".sync-log-entry")).toHaveLength(20);
    expect(log.querySelectorAll(".error")).toHaveLength(1);
    expect(log.querySelector(".error")?.textContent).toContain(
      "ERROR: failed:",
    );
    expect(log.querySelector(".info")?.textContent).not.toContain("ERROR");
    expect(log.scrollTop).toBe(log.scrollHeight);
    stream.push({
      type: "result",
      status: "failed",
      stopReason: "auth",
      detail,
      activitiesProcessed: 0,
      storedActivities: 247,
    });
    stream.close();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Sync now — import latest Garmin data" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(log.querySelectorAll(".error")).toHaveLength(2);
    expect(log.textContent).toContain("processed activity records 0");
    expect(log.textContent).toContain("stored totals 247 activities");
    const help = screen.getByRole("region", { name: "Garmin connection help" });
    expect(within(help).getByRole("alert").textContent).toContain(
      "Garmin did not accept this key",
    );
    expect(help.textContent).toContain("Check the key and its end date");
    expect(help.textContent).toContain(
      "Settings → Replace Garmin key → Save, then quit and reopen",
    );
    expect(help.textContent).not.toMatch(/HTTP 400|request did not succeed/);
    expect(screen.getAllByText(/Garmin did not accept this key/)).toHaveLength(
      1,
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    expect(
      screen.getByRole("region", { name: "Garmin connection help" }),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Current sync progress log").textContent,
    ).toContain(detail);
    stream = controlledSyncStream();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );
    expect(
      screen.queryByRole("region", { name: "Garmin connection help" }),
    ).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sync needs attention" }),
    ).toBeNull();
    expect(screen.queryByText("Login command copied.")).toBeNull();
    stream.push({
      type: "result",
      status: "completed",
      storedActivities: 247,
      healthCoverage: importSummary().healthCoverage,
    });
    stream.close();
    await screen.findByText("Latest refresh finished.");
    expect(
      screen.queryByRole("region", { name: "Garmin connection help" }),
    ).toBeNull();
    expect(
      screen
        .getByLabelText("Current sync progress log")
        .querySelector(".error"),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/sync"),
    ).toHaveLength(2);
  });

  it("gives missing keys their own recovery rather than saying Garmin refused them", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (url === "/api/sync")
          return jsonResponse(
            {
              status: "blocked",
              stopReason: "missing-key",
              detail: "Garmin authentication is not configured.",
            },
            { status: 409 },
          );
        if (
          url.startsWith("/api/chat") ||
          (url.startsWith("/api/conversations/") && init?.method === "GET")
        )
          return jsonResponse(emptyChat);
        if (url === "/api/profile") return jsonResponse(profile([]));
        if (url === "/api/summary") return jsonResponse(importSummary());
        return jsonResponse({ ok: true });
      }),
    );
    render(React.createElement(TrainerDashboard));
    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );
    const help = await screen.findByRole("region", {
      name: "Garmin connection help",
    });
    expect(help.textContent).toContain(
      "No Garmin Personal API key is configured.",
    );
    expect(help.textContent).toContain("Settings → Connect Garmin");
    expect(
      screen.getByLabelText("Current sync progress log").textContent,
    ).toContain("ERROR: Sync now: failed (409)");
  });

  it("shows a plain verification result without rendering the endpoint response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/sync")
          return jsonResponse(
            {
              ok: false,
              state: "key-refused",
              detail:
                "Verify Garmin profile access: Garmin did not accept the Personal API key exchange. (HTTP 400) token: request did not succeed.",
            },
            { status: 409 },
          );
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (url === "/api/summary") return jsonResponse(importSummary());
        if (
          url.startsWith("/api/chat") ||
          url.startsWith("/api/conversations/")
        )
          return jsonResponse(emptyChat);
        return jsonResponse({ ok: true });
      }),
    );
    render(<TrainerDashboard />);
    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    const maintenance = within(
      screen.getByRole("region", { name: "Garmin maintenance" }),
    );
    fireEvent.click(
      maintenance.getByRole("button", { name: "Verify connection" }),
    );
    const feedback = await maintenance.findByRole("alert", {
      name: "Garmin maintenance feedback",
    });
    expect(feedback.textContent).toContain("Garmin did not accept this key");
    expect(feedback.textContent).toContain(
      "Settings → Replace Garmin key → Save",
    );
    expect(feedback.textContent).not.toMatch(
      /HTTP|stopReason|key-refused|profile access/,
    );
  });

  it("dismisses the stopped auto-sync notice until recovery and opens Sync from chat", async () => {
    vi.useFakeTimers();
    try {
      const lastSuccessfulSyncAt = "2026-12-20T00:40:00.000Z";
      const value = importSummary({
        autoSync: { state: "waiting", reason: "last-sync-unfinished" },
        lastSuccessfulSyncAt,
      });
      const operation = {
        outcome: "failed",
        stopReason: "auth",
        updatedAt: "2026-12-20T01:40:00.000Z",
      };
      const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/summary")
          return jsonResponse({
            ...value,
            sync: { operation, historical: { state: "complete" } },
          });
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (
          url.startsWith("/api/chat") ||
          url.startsWith("/api/conversations/")
        )
          return jsonResponse(emptyChat);
        return jsonResponse({ ok: true });
      });
      vi.stubGlobal("fetch", fetch);
      await act(async () => {
        render(<TrainerDashboard />);
      });
      const notice = () =>
        screen.queryByRole("status", { name: "Automatic Garmin sync stopped" });
      expect(notice()?.textContent).toContain(
        "Garmin did not accept this key. No successful sync since",
      );
      expect(notice()?.querySelector("time")?.dateTime).toBe(
        lastSuccessfulSyncAt,
      );
      fireEvent.click(
        within(notice()!).getByRole("button", {
          name: "Dismiss auto-sync notice",
        }),
      );
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(notice()).toBeNull();
      operation.outcome = "settled";
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(notice()).toBeNull();
      operation.outcome = "failed";
      await act(() => vi.advanceTimersByTimeAsync(5000));
      fireEvent.click(
        within(notice()!).getByRole("button", { name: "Open Sync" }),
      );
      expect(screen.getByRole("heading", { name: "Sync" })).toBeTruthy();
      expect(fetch.mock.calls.filter(([url]) => url === "/api/sync")).toEqual(
        [],
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not label empty Sync coverage or ungrounded chat as Garmin data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (
          url.startsWith("/api/chat") ||
          url.startsWith("/api/conversations/")
        )
          return jsonResponse({
            ...emptyChat,
            messages: [
              {
                id: "plain-answer",
                role: "assistant",
                createdAt: "2026-11-25T12:00:00Z",
                content: "A general suggestion without local data.",
                grounding: null,
              },
            ],
          });
        if (url === "/api/profile") return jsonResponse(profile([]));
        if (url === "/api/summary")
          return jsonResponse(
            importSummary({
              activities: 0,
              healthDays: 0,
              detailedActivities: 0,
              athleteBaseline: emptyAthleteBaseline,
              bodyMetrics: emptyBodyMetrics,
            }),
          );
        return jsonResponse({ ok: true });
      }),
    );
    render(<TrainerDashboard />);
    await screen.findByText("A general suggestion without local data.");
    expect(screen.queryByText("Source: Garmin")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));
    await screen.findByText("Stored activities");
    expect(screen.queryByText("Source: Garmin")).toBeNull();
  });

  it("opens Sync as navigation without starting a sync and renders metrics", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary") return jsonResponse(importSummary());
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));

    expect(
      screen.getByRole("heading", { name: "Sync", level: 1 }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Refresh metrics")).toBeNull();
    expect(screen.queryByText(/Import the latest Garmin data/)).toBeNull();
    expect(screen.queryByText(/Logs below are kept only/)).toBeNull();
    expect(screen.queryByText(/Import summary:/)).toBeNull();
    const metricsSection = screen.getByRole("region", {
      name: "Local Garmin coverage",
    });
    expect(screen.getAllByText("Source: Garmin")).toHaveLength(1);
    expect(
      document.querySelector(".sync-view-header .garmin-source-label"),
    ).toBeTruthy();
    const metricLabels = Array.from(
      metricsSection.querySelectorAll("dt"),
      (term) => term.textContent,
    );
    expect(metricLabels.slice(0, 3)).toEqual([
      "Stored activities",
      "Your baseline",
      "Body metrics",
    ]);
    expect(metricLabels.slice(3)).toEqual([
      "Health coverage",
      "Detail coverage",
    ]);
    expect(screen.getByText("Stored activities")).toBeTruthy();
    expect(screen.getByText("247")).toBeTruthy();
    expect(screen.getByText("Health coverage")).toBeTruthy();
    const healthCoverageText = screen.getAllByText(
      /933 health calendar rows/,
    )[0].textContent;
    expect(healthCoverageText).toContain("13 source-unavailable");
    expect(healthCoverageText).toContain("pre-watch/pre-device");
    expect(healthCoverageText).toContain("not estimated");
    expect(screen.getByText("Detail coverage")).toBeTruthy();
    expect(
      screen.getAllByText(/230 available, 15 partial/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Your baseline")).toBeTruthy();
    expect(screen.getByText("Body metrics")).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          String(input) === "/api/sync" && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("discloses weigh-in source and history source in Profile & data body-metrics rows", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary") return jsonResponse(importSummary());
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(await screen.findByRole("button", { name: "Menu" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Main menu" })).getByRole(
        "button",
        { name: "Profile & data" },
      ),
    );

    const dialog = screen.getByRole("dialog", { name: "Profile & data" });
    expect(dialog.textContent).not.toContain("current weight imported");
    expect(
      within(dialog).getByText("Current weight").nextElementSibling
        ?.textContent,
    ).toBe("75 kg (source: latest weigh-in)");
    expect(
      within(dialog).getByText("Weight history").nextElementSibling
        ?.textContent,
    ).toBe("42 rows (2026-01-01 to 2026-07-22, source: weigh_in)");
    expect(dialog.textContent).toContain("(source: latest weigh-in)");
    expect(dialog.textContent).toContain("Weigh-in status");
    expect(dialog.textContent).toContain("available");
  });

  it("streams from the internal Sync now action, auto-scrolls, and preserves logs across section navigation", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return (this.textContent ?? "").length;
      },
    );
    const stream = controlledSyncStream();
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary") return jsonResponse(importSummary());
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [activityListItem(0)],
          nextOffset: null,
          totalApprox: 1,
          limit: 100,
          offset: 0,
        });
      }
      if (url === "/api/sync" && init?.method === "POST") {
        return stream.response;
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    const syncNowButton = screen.getByRole("button", {
      name: "Sync now — import latest Garmin data",
    });
    fireEvent.click(syncNowButton);

    await waitFor(() =>
      expect(syncNowButton.hasAttribute("disabled")).toBe(true),
    );
    expect(screen.getAllByText(/Sync in progress/).length).toBeGreaterThan(0);

    stream.push({
      stage: "health",
      message: "Imported daily health 1/1: 2026-07-21.",
      activitiesImported: 247,
      healthDaysImported: 933,
    });

    await waitFor(() => {
      expect(
        screen.getByText(/health: Imported daily health 1\/1/).textContent,
      ).toContain("processed activity records 247, refreshed health dates 933");
      const syncLog = screen.getByLabelText(
        "Current sync progress log",
      ) as HTMLPreElement;
      expect(syncLog.scrollTop).toBe(syncLog.scrollHeight);
    });

    stream.push({
      type: "result",
      status: "completed",
      activitiesImported: 247,
      healthDaysImported: 933,
      detailsProcessed: 0,
      storedActivities: 247,
      storedHealthRows: 933,
      detail: "done",
    });
    stream.close();

    await waitFor(() =>
      expect(syncNowButton.hasAttribute("disabled")).toBe(false),
    );
    expect(screen.getAllByText(/Result: completed/).length).toBeGreaterThan(0);
    await waitFor(() => {
      const syncLog = screen.getByLabelText(
        "Current sync progress log",
      ) as HTMLPreElement;
      expect(syncLog.scrollTop).toBe(syncLog.scrollHeight);
    });
    expect(screen.getByText("Latest refresh finished.")).toBeTruthy();
    expect(
      screen.getByLabelText("Current sync progress log").textContent,
    ).toContain("stored totals 247 activities");
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/summary")
        .length,
    ).toBeGreaterThan(1);

    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    expect(await screen.findByText("Activity 0")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Sync" }));

    expect(screen.getAllByText(/Result: completed/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/health: Imported daily health 1\/1/).length,
    ).toBeGreaterThan(0);
    const remountedSyncLog = screen.getByLabelText(
      "Current sync progress log",
    ) as HTMLPreElement;
    expect(remountedSyncLog.scrollTop).toBe(remountedSyncLog.scrollHeight);
  });

  it("keeps successful result copy concise and non-duplicative", async () => {
    const longDetail =
      "Garmin sync completed through the pinned stdio MCP connector with a very long paragraph that should not be repeated in the UI success result.";
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary") return jsonResponse(importSummary());
      if (url === "/api/sync" && init?.method === "POST") {
        return syncStreamResponse([
          {
            type: "result",
            status: "completed",
            activitiesProcessed: 12,
            healthDaysRefreshed: 8,
            detailsProcessed: 3,
            storedActivities: 247,
            storedHealthRows: 933,
            healthCoverage: importSummary().healthCoverage,
            detailCoverage: importSummary().detailCoverage,
            athleteBaseline: importSummary().athleteBaseline,
            bodyMetrics: importSummary().bodyMetrics,
            detail: longDetail,
          },
        ]);
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );

    await waitFor(() => {
      const log =
        screen.getByLabelText("Current sync progress log").textContent ?? "";
      expect(log).toContain("Result: completed");
      expect(log).toContain(
        "health coverage 900 complete, 20 partial, 13 source-unavailable",
      );
      expect(log).not.toContain(longDetail);
    });
    expect(
      screen.getByText("Latest refresh finished.").textContent,
    ).not.toContain(longDetail);
  });

  it("uses clear activity-detail wording for detail Sync now progress", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/summary") return jsonResponse(importSummary());
      if (url === "/api/sync" && init?.method === "POST") {
        return syncStreamResponse([
          {
            stage: "detail",
            message: "Refreshing missing activity detail 3/5: 123456…",
            activitiesImported: 247,
            healthDaysImported: 933,
            detailsProcessed: 2,
            detailTotal: 5,
          },
        ]);
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(await screen.findByRole("button", { name: "Sync" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Sync now — import latest Garmin data",
      }),
    );

    await waitFor(() => {
      const statusText =
        screen.getByLabelText("Current sync progress log").textContent ?? "";
      expect(statusText).toContain("activity details 2/5");
      expect(statusText).not.toContain(", details 2/5");
    });
  });
});

describe("TrainerDashboard memory and new chat", () => {
  it("renders one whole summary and separate preferences without generated Source/Forget claims, with versioned edit and focus return", async () => {
    let patchedBody: unknown;
    const memories = [
      {
        id: "memory-old",
        kind: "conversation",
        text: "Plans winter snowboard trips around resort comparison notes",
        conversationId: "chat-1",
        updatedAt: "2026-07-15T12:00:00Z",
      },
      {
        id: "memory-pref",
        kind: "saved_preference",
        text: "Prefers morning hikes",
        conversationId: "chat-2",
        updatedAt: "2026-07-18T12:00:00Z",
      },
      {
        id: "memory-correction",
        kind: "correction",
        text: "Corrected threshold pace estimate",
        updatedAt: "2026-07-17T12:00:00Z",
      },
      {
        id: "memory-temporary",
        kind: "temporary",
        text: "Temporary plan for taper week",
        updatedAt: "2026-07-16T12:00:00Z",
      },
    ];
    const memoryPayload = {
      version: 1,
      state: "fresh",
      reason: null,
      revision: 3,
      frontier: 4,
      pending: 0,
      items: 1,
      characters: memories.map((item) => item.text).join("\n").length,
      cap: 6000,
      publishedAt: 1,
      enabled: true,
      coverageLost: false,
      model: "gpt-6-luna",
      usedByChat: false,
      attemptsToday: 0,
      reservedUsdToday: 0,
      estimatedUsdToday: 0,
      unknownReservedUsd: 0,
      priceBasis: "synthetic-review-basis",
      expected: { revision: 3, privacy: 0, control: 1, manual: 0 },
      stored: {
        version: 2,
        text: memories.map((item) => item.text).join("\n"),
      },
      preferences: [
        { id: "authored-note", text: "Keep explanations concise." },
      ],
      selectedChat: null,
      authority: "Untrusted user-derived continuity.",
    };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/cross-chat-summary" && init?.method === "POST") {
        patchedBody = JSON.parse(String(init.body));
        return jsonResponse({ ok: true });
      }
      if (url.startsWith("/api/cross-chat-summary"))
        return jsonResponse(memoryPayload);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(React.createElement(TrainerDashboard));
    const memoryButton = screen.getByRole("button", { name: "Memory" });
    fireEvent.click(memoryButton);

    let memoryDialog = await screen.findByRole("dialog", { name: "Memory" });
    expect(memoryDialog).toBeTruthy();
    expect(
      await screen.findByRole("heading", {
        name: "What your trainer remembers",
      }),
    ).toBeTruthy();
    expect(container.querySelector(".memory-view-panel")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();
    expect(screen.getByRole("log", { name: "Chat transcript" })).toBeTruthy();
    let closeButton = within(memoryDialog).getByRole("button", {
      name: "Close",
    });
    await waitFor(() => expect(document.activeElement).toBe(closeButton));
    expect(screen.queryByRole("dialog", { name: "Profile & data" })).toBeNull();
    expect(screen.queryByText(/Latest revision 3/)).toBeNull();
    const disclosure = within(memoryDialog).getByRole("button", {
      name: "Show summary",
    });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosure);
    fireEvent.click(closeButton);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Memory" })).toBeNull(),
    );
    fireEvent.click(memoryButton);
    const reopened = await screen.findByRole("dialog", { name: "Memory" });
    expect(
      within(reopened)
        .getByRole("button", { name: "Hide summary" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    fireEvent.click(
      within(reopened).getByRole("button", { name: "Hide summary" }),
    );
    fireEvent.click(within(reopened).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Memory" })).toBeNull(),
    );
    fireEvent.click(memoryButton);
    memoryDialog = await screen.findByRole("dialog", { name: "Memory" });
    closeButton = within(memoryDialog).getByRole("button", { name: "Close" });
    expect(
      screen
        .getByRole("button", { name: "Show summary" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      screen
        .getByText(memoryPayload.stored.text, {
          normalizer: (text) => text,
        })
        .hasAttribute("hidden"),
    ).toBe(true);
    expect(screen.getByText("Keep explanations concise.")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Edit summary" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Edit preference" }),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Forget" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Source" })).toBeNull();
    expect(screen.queryByLabelText("Search memory text")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Update this chat" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit summary" }));
    const editBox = screen.getByRole("textbox", {
      name: "Complete generated summary",
    }) as HTMLTextAreaElement;
    expect(screen.getByRole("dialog", { name: "Edit generated summary" })).toBe(
      memoryDialog,
    );
    expect(memoryDialog.classList.contains("memory-summary-sheet")).toBe(true);
    expect(document.activeElement).toBe(editBox);
    expect(
      within(memoryDialog).queryByRole("button", { name: "Add preference" }),
    ).toBeNull();
    const cancelEdit = within(memoryDialog).getByRole("button", {
      name: "Cancel edit",
    });
    expect(
      Array.from(memoryDialog.querySelectorAll("*"))
        .filter((node) =>
          node.matches(
            "button:not(:disabled), textarea:not(:disabled), input:not(:disabled), summary, [tabindex='0']",
          ),
        )
        .map((node) =>
          node.tagName === "TEXTAREA" ? "editor" : node.textContent,
        ),
    ).toEqual(["Close", "editor", "Save summary", "Cancel edit"]);
    cancelEdit.focus();
    fireEvent.keyDown(cancelEdit, { key: "Tab" });
    expect(document.activeElement).toBe(closeButton);
    fireEvent.keyDown(closeButton, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancelEdit);
    fireEvent.change(editBox, { target: { value: "Prefers sunrise hikes" } });
    const nativeConfirm = vi.fn(async () => false);
    vi.stubGlobal("confirm", nativeConfirm);
    fireEvent.click(closeButton);
    const discard = within(memoryDialog).getByRole("region", {
      name: "Discard unsaved memory changes?",
    });
    fireEvent.click(within(discard).getByRole("button", { name: "Cancel" }));
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(editBox.isConnected).toBe(true);
    expect(editBox.value).toBe("Prefers sunrise hikes");
    const historyRequestsBeforeSave = fetchMock.mock.calls.filter(
      ([input, init]) =>
        String(input).startsWith("/api/conversations/default?") &&
        init?.method === "GET",
    ).length;
    fireEvent.click(screen.getByRole("button", { name: "Save summary" }));
    await waitFor(() =>
      expect(patchedBody).toMatchObject({
        version: 2,
        expected: memoryPayload.expected,
        action: "edit-summary",
        text: "Prefers sunrise hikes",
      }),
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(
          ([input, init]) =>
            String(input).startsWith("/api/conversations/default?") &&
            init?.method === "GET",
        ).length,
      ).toBeGreaterThan(historyRequestsBeforeSave),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Edit summary" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Complete generated summary" }),
      {
        target: { value: "Throwaway draft" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Close memory" }));
    const backdropDiscard = screen.getByRole("region", {
      name: "Discard unsaved memory changes?",
    });
    fireEvent.click(
      within(backdropDiscard).getByRole("button", { name: "Discard changes" }),
    );
    await waitFor(() => expect(memoryDialog.isConnected).toBe(false));
    expect(patchedBody).toMatchObject({ text: "Prefers sunrise hikes" });
    expect(nativeConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(memoryButton));
  });

  it("renames the active saved conversation from the row menu", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    let conversations = [
      {
        id: "default",
        title: "Active plan",
        createdAt: updatedAt,
        updatedAt,
      },
      {
        id: "previous-chat",
        title: "Previous climb chat",
        createdAt: updatedAt,
        updatedAt,
      },
    ];
    let patchBody: unknown = null;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations") return jsonResponse({ conversations });
      if (url === "/api/conversations/default" && init?.method === "PATCH") {
        patchBody = JSON.parse(String(init.body));
        conversations = conversations.map((item) =>
          item.id === "default"
            ? { ...item, title: "Long run planning", updatedAt }
            : item,
        );
        return jsonResponse({ conversation: conversations[0] });
      }
      if (url.startsWith("/api/conversations/default")) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-active",
              role: "assistant",
              content: "Active visible transcript",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("Active visible transcript")).toBeTruthy();
    await openConversationMenu("Active plan");
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Rename", "Delete"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const titleInput = screen.getByLabelText(
      "Conversation title",
    ) as HTMLInputElement;
    expect(titleInput.value).toBe("Active plan");
    fireEvent.change(titleInput, { target: { value: "Long run planning" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(patchBody).toEqual({ title: "Long run planning" }),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Long run planning").length).toBeGreaterThan(
        0,
      ),
    );
    expect(screen.getByText("Active visible transcript")).toBeTruthy();
  });

  it("cancels or saves a non-active rename without selecting the conversation", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    let conversations = [
      {
        id: "default",
        title: "Active plan",
        createdAt: updatedAt,
        updatedAt,
      },
      {
        id: "previous-chat",
        title: "Previous climb chat",
        createdAt: updatedAt,
        updatedAt,
      },
    ];
    const patchBodies: unknown[] = [];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations") return jsonResponse({ conversations });
      if (
        url === "/api/conversations/previous-chat" &&
        init?.method === "PATCH"
      ) {
        patchBodies.push(JSON.parse(String(init.body)));
        conversations = conversations.map((item) =>
          item.id === "previous-chat"
            ? { ...item, title: "Climb notes", updatedAt }
            : item,
        );
        return jsonResponse({ conversation: conversations[1] });
      }
      if (url.startsWith("/api/conversations/default")) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-active",
              role: "assistant",
              content: "Active visible transcript",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (url.startsWith("/api/conversations/previous-chat")) {
        return jsonResponse({
          conversationId: "previous-chat",
          messages: [
            {
              id: "assistant-previous",
              role: "assistant",
              content: "Previous transcript should not open",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("Active visible transcript")).toBeTruthy();
    await openConversationMenu("Previous climb chat");
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Rename", "Delete"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(patchBodies).toEqual([]);

    await openConversationMenu("Previous climb chat");
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Conversation title"), {
      target: { value: "Climb notes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(patchBodies).toEqual([{ title: "Climb notes" }]),
    );
    expect(screen.getAllByText("Active plan").length).toBeGreaterThan(0);
    expect(screen.getByText("Active visible transcript")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByText("Climb notes").length).toBeGreaterThan(0),
    );
    expect(
      screen.queryByText("Previous transcript should not open"),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/conversations/previous-chat?"),
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("enables rename but keeps destructive actions disabled during a request", async () => {
    const stream = controlledSyncStream();
    const updatedAt = "2026-07-17T12:00:00.000Z";
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations")
        return jsonResponse({
          conversations: [
            {
              id: "default",
              title: "Active plan",
              createdAt: updatedAt,
              updatedAt,
            },
          ],
        });
      if (url.startsWith("/api/conversations/default")) {
        return jsonResponse({
          conversationId: "default",
          messages: [],
          contextWindow: 0,
          historyLimit: 12,
        });
      }
      if (url === "/api/chat" && init?.method === "POST") {
        return stream.response;
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));

    await expandConversationSelector();
    await screen.findByRole("button", {
      name: 'Conversation options for "Active plan"',
    });
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Plan tomorrow" },
    });
    await waitFor(() =>
      expect(
        (
          chatControls().getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(chatControls().getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Streaming…" })).toBeTruthy(),
    );
    await openConversationMenu("Active plan");
    expect(
      (screen.getByRole("menuitem", { name: "Rename" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByRole("menuitem", { name: "Delete" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    stream.close();
    await screen.findByRole("button", { name: "Send" });
  });

  it("deletes a previous saved conversation without selecting it", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    let conversations = [
      {
        id: "default",
        title: "Active plan",
        createdAt: updatedAt,
        updatedAt,
      },
      {
        id: "previous-chat",
        title: "Previous climb chat",
        createdAt: updatedAt,
        updatedAt,
      },
    ];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations") return jsonResponse({ conversations });
      if (
        url === "/api/conversations/previous-chat" &&
        init?.method === "DELETE"
      ) {
        conversations = conversations.filter(
          (item) => item.id !== "previous-chat",
        );
        return jsonResponse({
          deleted: true,
          conversationId: "previous-chat",
          nextConversationId: "default",
          conversations,
        });
      }
      if (url.startsWith("/api/conversations/default")) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-active",
              role: "assistant",
              content: "Active visible transcript",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (url.startsWith("/api/conversations/previous-chat")) {
        return jsonResponse({
          conversationId: "previous-chat",
          messages: [
            {
              id: "assistant-previous",
              role: "assistant",
              content: "Previous transcript should not open",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("Active visible transcript")).toBeTruthy();
    await openConversationMenu("Previous climb chat");
    expect(screen.getByRole("menu").className).toContain(
      "conversation-menu-floating",
    );
    expect(screen.getByRole("menu").getAttribute("style")).toContain("top:");
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const prompt = within(
      screen.getByRole("dialog", { name: "Delete conversation?" }),
    );
    expect(
      prompt.getByText(/memory may keep what it learned from this chat/i),
    ).toBeTruthy();
    fireEvent.click(
      prompt.getByRole("button", { name: "Delete conversation" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Previous climb chat")).toBeNull();
    });
    expect(screen.getByText("Active visible transcript")).toBeTruthy();
    expect(
      screen.queryByText("Previous transcript should not open"),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/conversations/previous-chat?"),
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("closes an open conversation menu on outside pointer interaction", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations")
        return jsonResponse({
          conversations: [
            {
              id: "default",
              title: "Active plan",
              createdAt: updatedAt,
              updatedAt,
            },
            {
              id: "previous-chat",
              title: "Previous climb chat",
              createdAt: updatedAt,
              updatedAt,
            },
          ],
        });
      if (url.startsWith("/api/conversations/default"))
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-active",
              role: "assistant",
              content: "Active visible transcript",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("Active visible transcript")).toBeTruthy();
    await expandConversationSelector();
    const trigger = await screen.findByRole("button", {
      name: 'Conversation options for "Previous climb chat"',
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.textContent?.trim()).toBe("⋯");
    const css = readFileSync("src/app/style.css", "utf8");
    expect(css).toMatch(
      /\.conversation-menu-trigger \{\s*display: grid;\s*width: 34px;\s*height: 34px;\s*place-items: center;\s*padding: 0;\s*line-height: 1;/,
    );
    expect(css).toMatch(
      /:not\(\.conversation-menu-trigger\) \{\s*padding: var\(--navigation-button-padding, 10px 14px\);/,
    );
    expect(css).toMatch(
      /:not\(\s*\.conversation-menu-trigger\s*\) \{\s*padding: var\(--navigation-button-padding, 9px 11px\);/,
    );

    fireEvent.click(trigger);

    expect(screen.getByRole("menu")).toBeTruthy();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    fireEvent.pointerDown(screen.getByRole("log", { name: "Chat transcript" }));

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a previous saved conversation when delete confirmation is cancelled", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations")
        return jsonResponse({
          conversations: [
            {
              id: "default",
              title: "Active plan",
              createdAt: updatedAt,
              updatedAt,
            },
            {
              id: "previous-chat",
              title: "Previous climb chat",
              createdAt: updatedAt,
              updatedAt,
            },
          ],
        });
      if (url.startsWith("/api/conversations/default"))
        return jsonResponse({
          conversationId: "default",
          messages: [],
          contextWindow: 0,
          historyLimit: 12,
        });
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    await clickConversationMenuItem("Previous climb chat", "Delete");
    const prompt = within(
      screen.getByRole("dialog", { name: "Delete conversation?" }),
    );
    fireEvent.click(prompt.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Previous climb chat")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/conversations/previous-chat",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("falls back to a remaining chat when deleting the active conversation from the list", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    let conversations = [
      {
        id: "default",
        title: "Active plan",
        createdAt: updatedAt,
        updatedAt,
      },
      {
        id: "remaining-chat",
        title: "Remaining chat",
        createdAt: updatedAt,
        updatedAt,
      },
    ];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/conversations") return jsonResponse({ conversations });
      if (url === "/api/conversations/default" && init?.method === "DELETE") {
        conversations = conversations.filter((item) => item.id !== "default");
        return jsonResponse({
          deleted: true,
          conversationId: "default",
          nextConversationId: "remaining-chat",
          conversations,
        });
      }
      if (url.startsWith("/api/conversations/default")) {
        return jsonResponse({
          conversationId: "default",
          messages: [
            {
              id: "assistant-active",
              role: "assistant",
              content: "Active answer before delete",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (url.startsWith("/api/conversations/remaining-chat")) {
        return jsonResponse({
          conversationId: "remaining-chat",
          messages: [
            {
              id: "assistant-remaining",
              role: "assistant",
              content: "Remaining chat transcript",
              createdAt: updatedAt,
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("Active answer before delete")).toBeTruthy();
    await clickConversationMenuItem("Active plan", "Delete");
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Delete conversation?" }),
      ).getByRole("button", { name: "Delete conversation" }),
    );

    expect(await screen.findByText("Remaining chat transcript")).toBeTruthy();
    expect(screen.queryByText("Active answer before delete")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/conversations/selection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "remaining-chat" }),
    });
  });

  it("keeps parallel progress, answers, unread, cancellation and retry with their own chats", async () => {
    const updatedAt = "2026-07-17T12:00:00.000Z";
    const rows = [
      { id: "default", title: "Active plan", createdAt: updatedAt, updatedAt },
      {
        id: "previous",
        title: "Previous climb",
        createdAt: updatedAt,
        updatedAt,
      },
      { id: "idle", title: "Idle chat", createdAt: updatedAt, updatedAt },
    ];
    const streams = new Map<string, ReturnType<typeof controlledSyncStream>>();
    let persisted = false;
    const user = {
      id: "user-a",
      role: "user",
      content: "Question for A",
      createdAt: updatedAt,
    };
    const posted: {
      conversationId: string;
      turnId: string;
      channelId: string;
      message: string;
    }[] = [];
    const transport = vi.fn(
      withChatChannel((input, init) => {
        const url = String(input);
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (url === "/api/profile") return jsonResponse(profile([]));
        if (url === "/api/conversations")
          return jsonResponse({ conversations: rows });
        if (url === "/api/conversations/idle" && init?.method === "DELETE") {
          rows.pop();
          return jsonResponse({
            deleted: true,
            nextConversationId: "previous",
            conversations: rows,
          });
        }
        if (url === "/api/chat" && init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          posted.push(body);
          const stream = controlledSyncStream();
          streams.set(body.conversationId, stream);
          return stream.response;
        }
        if (url.startsWith("/api/conversations/"))
          return jsonResponse({
            ...emptyChat,
            messages: persisted && url.includes("/default?") ? [user] : [],
          });
        return jsonResponse({ ok: true });
      }),
    );
    vi.stubGlobal("fetch", transport);
    render(React.createElement(TrainerDashboard));

    const send = async (value: string) => {
      fireEvent.change(screen.getByLabelText("Message"), { target: { value } });
      const button = screen.getByRole<HTMLButtonElement>("button", {
        name: "Send",
      });
      await waitFor(() => expect(button.disabled).toBe(false));
      fireEvent.click(button);
    };
    const row = (title: string) =>
      within(
        screen
          .getByRole("button", { name: new RegExp(`^${title}`) })
          .closest('[role="listitem"]') as HTMLElement,
      );
    await send(user.content);
    await waitFor(() => expect(posted).toHaveLength(1));
    const a = streams.get("default")!;
    a.push({ type: "start", userMessage: user });
    a.push({ type: "status", message: "Progress for A" });
    expect(await screen.findByText("Progress for A")).toBeTruthy();
    await openConversationMenu("Active plan");
    expect(
      screen.getByRole<HTMLButtonElement>("menuitem", { name: "Delete" })
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^Previous climb/ }));
    expect(screen.queryByText("Progress for A")).toBeNull();
    await send("Question for B");
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[0].channelId).toBe(posted[1].channelId);
    expect(posted[0].turnId).not.toBe(posted[1].turnId);
    expect(
      row("Active plan").getByRole("img", { name: "Answering" }),
    ).toBeTruthy();
    expect(
      row("Previous climb").getByRole("img", { name: "Answering" }),
    ).toBeTruthy();
    const b = streams.get("previous")!;
    b.push({ type: "status", message: "Progress for B" });
    expect(await screen.findByText("Progress for B")).toBeTruthy();

    await clickConversationMenuItem("Idle chat", "Delete");
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Delete conversation?" }),
      ).getByRole("button", { name: "Delete conversation" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^Idle chat/ })).toBeNull(),
    );
    expect(screen.getByText("Progress for B")).toBeTruthy();
    persisted = true;
    fireEvent.click(screen.getByRole("button", { name: /^Active plan/ }));
    expect(await screen.findByText("Progress for A")).toBeTruthy();
    expect(screen.getAllByText(user.content)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Cancelled")).toBeTruthy();
    expect(
      row("Active plan").queryByRole("img", { name: "Unread reply" }),
    ).toBeNull();
    expect(
      transport.mock.calls.find(
        ([, init]) =>
          init?.method === "DELETE" &&
          String(init.body).includes(posted[0].turnId),
      ),
    ).toBeDefined();
    a.push({ type: "delta", textDelta: "Obsolete cancelled answer" });
    b.push({
      type: "done",
      assistantMessage: {
        id: "b",
        role: "assistant",
        content: "Only B finished",
        createdAt: updatedAt,
      },
    });
    expect(
      await row("Previous climb").findByRole("img", { name: "Unread reply" }),
    ).toBeTruthy();
    expect(screen.queryByText("Only B finished")).toBeNull();
    expect(screen.queryByText("Obsolete cancelled answer")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse conversation selector" }),
    );
    expect(
      screen
        .getByRole("button", { name: "Expand conversation selector" })
        .getAttribute("aria-description"),
    ).toBe("Unread replies");
    await expandConversationSelector();
    fireEvent.click(screen.getByRole("button", { name: /^Previous climb/ }));
    expect(await screen.findByText("Only B finished")).toBeTruthy();
    expect(
      row("Previous climb").queryByRole("img", { name: "Unread reply" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Active plan/ }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(posted.at(-1)).toMatchObject({
        conversationId: "default",
        message: user.content,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Previous climb/ }));
    streams.get("default")!.push({
      type: "error",
      code: "chat_failed",
      message: "Only A failed",
      retryable: true,
    });
    expect(
      await row("Active plan").findByRole("img", { name: "Unread reply" }),
    ).toBeTruthy();
    expect(screen.queryByText("Only A failed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Active plan/ }));
    expect(await screen.findByText("Only A failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      transport.mock.calls.filter(
        ([url, init]) => url === "/api/chat" && !init?.method,
      ),
    ).toHaveLength(1);
  });

  it("starts a manual new chat without replaying the visible transcript", async () => {
    const created = {
      id: "local-explicit-new",
      title: "New chat",
      createdAt: "2026-07-17T12:01:00Z",
      updatedAt: "2026-07-17T12:01:00Z",
    };
    let postedBody: { conversationId?: string } | undefined;
    const initialMessages = [
      {
        id: "assistant-old",
        role: "assistant",
        content: "Old visible transcript",
        createdAt: "2026-07-17T12:00:00Z",
      },
    ];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url.startsWith("/api/chat") && init?.method === "POST") {
        postedBody = JSON.parse(String(init.body));
        return jsonResponse({
          conversationId: postedBody?.conversationId,
          messages: [
            {
              id: "user-new",
              role: "user",
              content: "Fresh question",
              createdAt: "2026-07-17T12:01:00Z",
            },
          ],
          contextWindow: 1,
          historyLimit: 12,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse({
          ...emptyChat,
          messages: url.includes(created.id) ? [] : initialMessages,
        });
      if (url === "/api/conversations" && init?.method === "POST")
        return jsonResponse({ conversation: created });
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("Old visible transcript")).toBeTruthy();
    await expandConversationSelector();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await waitFor(() => {
      expect(screen.queryByText("Old visible transcript")).toBeNull();
    });
    openSettings();
    fireEvent.click(screen.getByText(/Current operation/));
    expect(
      await screen.findByText(
        "New chat created. Prior transcripts, Profile and Garmin data are preserved. Inspect Memory for the actual selected snapshot and pending updates; later work requires explicit Refresh.",
      ),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Fresh question" },
    });
    await waitFor(() =>
      expect(
        (
          chatControls().getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    fireEvent.click(chatControls().getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(postedBody?.conversationId).toMatch(/^local-/);
    });
  });
});

describe("TrainerDashboard transcript scrolling", () => {
  it.each(["follow", "pause", "resume", "error"] as const)(
    "respects %s intent across growing streamed content and terminal layout",
    async (intent) => {
      const stream = controlledSyncStream();
      vi.stubGlobal(
        "fetch",
        withChatChannel(
          vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (url === "/api/conversations/selection")
              return selectionResponse(init);
            if (url === "/api/profile") return jsonResponse(profile([]));
            if (url.startsWith("/api/chat") && init?.method === "POST")
              return stream.response;
            if (
              url.startsWith("/api/chat") ||
              (url.startsWith("/api/conversations/") && init?.method === "GET")
            )
              return jsonResponse(emptyChat);
            return jsonResponse({ ok: true, conversations: [], memories: [] });
          }),
        ),
      );
      render(React.createElement(TrainerDashboard));
      const transcript = screen.getByRole("log", { name: "Chat transcript" });
      let height = 200;
      let top = 0;
      Object.defineProperties(transcript, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, value: 200 },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = Math.max(0, Math.min(value, height - 200));
          },
        },
      });
      fireEvent.change(screen.getByLabelText("Message"), {
        target: { value: "Grow the reply" },
      });
      await waitFor(() =>
        expect(
          (
            chatControls().getByRole("button", {
              name: "Send",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(chatControls().getByRole("button", { name: "Send" }));
      await screen.findByText("Starting your request…");

      height = 450;
      stream.push({ type: "status", message: "A growing pending status" });
      await screen.findByText("A growing pending status");
      expect(top).toBe(250);
      fireEvent.scroll(transcript);
      for (const [index, nextHeight] of [700, 1100, 1600].entries()) {
        height = nextHeight;
        stream.push({ type: "delta", textDelta: `Chunk ${index}. ` });
        await screen.findByText(new RegExp(`Chunk ${index}\\.`));
        expect(top).toBe(height - 200);
        fireEvent.scroll(transcript);
      }

      if (intent !== "follow") {
        transcript.scrollTop = 400;
        fireEvent.scroll(transcript);
      }
      height = 1900;
      stream.push({ type: "delta", textDelta: "Paused growth. " });
      await screen.findByText(/Paused growth/);
      expect(top).toBe(intent === "follow" ? 1700 : 400);
      if (intent === "resume") {
        transcript.scrollTop = height - 200 - 50;
        fireEvent.scroll(transcript);
      }
      height = 2300;
      stream.push({ type: "delta", textDelta: "Later growth." });
      await screen.findByText(/Later growth/);
      const following = intent === "follow" || intent === "resume";
      expect(top).toBe(following ? 2100 : 400);
      fireEvent.scroll(transcript);

      height = 2500;
      stream.push(
        intent === "error"
          ? { type: "error", code: "provider_error", message: "Test failure" }
          : {
              type: "done",
              assistantMessage: {
                id: "final-answer",
                role: "assistant",
                content: "**Final Markdown answer**",
                createdAt: "2026-09-17T09:00:00Z",
              },
            },
      );
      stream.close();
      if (intent === "error") {
        const retry = await screen.findByRole("button", { name: "Retry" });
        const send = chatControls().getByRole("button", { name: "Send" });
        expect(retry.nextElementSibling).toBe(send.parentElement);
        expect(
          screen
            .getByRole("combobox", { name: "Trainer model" })
            .closest(".chat-model-control")?.nextElementSibling,
        ).toBe(send);
        expect(screen.queryByText(/Later growth/)).toBeNull();
      } else {
        await screen.findByText("Final Markdown answer");
      }
      expect(top).toBe(following ? 2300 : 400);
      expect(screen.queryByTestId("pending-step-status")).toBeNull();
    },
  );

  it("keeps transcript scrolling immediate and the shell viewport-constrained at every width", () => {
    const css = readFileSync("src/app/style.css", "utf8");
    expect(css.match(/\.transcript \{[^}]+\}/)?.[0]).toContain(
      "scroll-behavior: auto",
    );
    expect(css.match(/\.dashboard-shell \{[^}]+\}/)?.[0]).toContain(
      "height: 100dvh",
    );
  });

  it("forces the latest turn into view when the user sends a message", async () => {
    const responseMessages = [
      {
        id: "user-1",
        role: "user",
        content: "What should I do tomorrow?",
        createdAt: "2026-07-17T12:00:00Z",
      },
      {
        id: "assistant-1",
        role: "assistant",
        content: "Take an easy aerobic day.",
        createdAt: "2026-07-17T12:00:30Z",
      },
    ];
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/model-settings")
        return jsonResponse({
          version: 3,
          options: [
            {
              id: "entry_scroll",
              provider: "ollama",
              modelId: "synthetic/scroll",
              label: "ollama / synthetic/scroll",
              available: true,
            },
          ],
          selected: "entry_scroll",
          status: "selected",
          available: true,
        });
      if (url.startsWith("/api/chat") && init?.method === "POST")
        return jsonResponse({ ...emptyChat, messages: responseMessages });
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", withChatChannel(fetchMock));

    render(React.createElement(TrainerDashboard));

    const transcript = screen.getByRole("log", { name: "Chat transcript" });
    setTranscriptMetrics(transcript, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollTop: 100,
    });
    fireEvent.scroll(transcript);

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "What should I do tomorrow?" },
    });
    await waitFor(() =>
      expect(
        (
          chatControls().getByRole("button", {
            name: "Send",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
    await screen.findByRole("option", {
      name: "ollama / synthetic/scroll",
    });
    fireEvent.click(chatControls().getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Take an easy aerobic day.")).toBeTruthy();
    await waitFor(() => expect(transcript.scrollTop).toBe(1000));
  });

  it("restores a scrolled-up transcript after returning from Activity charts", async () => {
    const animationFrames = captureAnimationFrames();
    const messages = Array.from({ length: 4 }, (_, index) => ({
      id: `assistant-${index}`,
      role: "assistant",
      content: `Activity return transcript line ${index}`,
      createdAt: `2026-07-17T12:0${index}:00Z`,
    }));
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/training-plan")
        return jsonResponse({ plan: null, stale: true, staleAfterDays: 14 });
      if (url.startsWith("/api/activities?")) {
        return jsonResponse({
          activities: [],
          nextOffset: null,
          totalApprox: 0,
          limit: 100,
          offset: 0,
        });
      }
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({ ...emptyChat, messages, contextWindow: 4 });
      }
      return jsonResponse({ ok: true, conversations: [], memories: [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(
      await screen.findByText("Activity return transcript line 3"),
    ).toBeTruthy();
    const transcript = screen.getByRole("log", { name: "Chat transcript" });
    setTranscriptMetrics(transcript, {
      scrollHeight: 1200,
      clientHeight: 200,
      scrollTop: 320,
    });
    fireEvent.scroll(transcript);

    fireEvent.click(screen.getByRole("button", { name: "Activities" }));
    expect(
      await screen.findByRole("button", { name: "Back to chat" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    const restoredTranscript = screen.getByRole("log", {
      name: "Chat transcript",
    });
    setTranscriptMetrics(restoredTranscript, {
      scrollHeight: 1200,
      clientHeight: 200,
      scrollTop: 0,
    });
    animationFrames.flush();

    expect(restoredTranscript.scrollTop).toBe(320);
  });

  it("restores a scrolled-up transcript after returning from Training Plan", async () => {
    const animationFrames = captureAnimationFrames();
    const messages = Array.from({ length: 4 }, (_, index) => ({
      id: `assistant-${index}`,
      role: "assistant",
      content: `Training Plan return transcript line ${index}`,
      createdAt: `2026-07-17T12:1${index}:00Z`,
    }));
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/training-plan")
        return jsonResponse({ plan: null, stale: true, staleAfterDays: 14 });
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({ ...emptyChat, messages, contextWindow: 4 });
      }
      return jsonResponse({ ok: true, conversations: [], memories: [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(
      await screen.findByText("Training Plan return transcript line 3"),
    ).toBeTruthy();
    const transcript = screen.getByRole("log", { name: "Chat transcript" });
    setTranscriptMetrics(transcript, {
      scrollHeight: 1400,
      clientHeight: 240,
      scrollTop: 450,
    });
    fireEvent.scroll(transcript);

    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    expect(
      await screen.findByRole("button", { name: "Back to chat" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    const restoredTranscript = screen.getByRole("log", {
      name: "Chat transcript",
    });
    setTranscriptMetrics(restoredTranscript, {
      scrollHeight: 1400,
      clientHeight: 240,
      scrollTop: 0,
    });
    animationFrames.flush();

    expect(restoredTranscript.scrollTop).toBe(450);
  });

  it("restores a scrolled-up transcript after returning from Health", async () => {
    const animationFrames = captureAnimationFrames();
    const message = "Health return transcript line";
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/conversations/selection")
          return selectionResponse(init);
        if (url === "/api/profile") return jsonResponse(profile([]));
        if (url === "/api/health-dashboard")
          return jsonResponse({ days: [], latestDate: null });
        if (
          url.startsWith("/api/chat") ||
          (url.startsWith("/api/conversations/") && init?.method === "GET")
        ) {
          return jsonResponse({
            ...emptyChat,
            messages: [
              {
                id: "assistant-health",
                role: "assistant",
                content: message,
                createdAt: "2026-07-17T12:00:00Z",
              },
            ],
          });
        }
        return jsonResponse({ ok: true, conversations: [], memories: [] });
      }),
    );
    render(React.createElement(TrainerDashboard));
    await screen.findByText(message);
    const transcript = screen.getByRole("log", { name: "Chat transcript" });
    const metrics = { scrollHeight: 1200, clientHeight: 200, scrollTop: 320 };
    setTranscriptMetrics(transcript, metrics);
    fireEvent.scroll(transcript);

    fireEvent.click(screen.getByRole("button", { name: "Health" }));
    await screen.findByText("No health data yet");
    expect(screen.queryByRole("log", { name: "Chat transcript" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    const restored = screen.getByRole("log", { name: "Chat transcript" });
    setTranscriptMetrics(restored, { ...metrics, scrollTop: 0 });
    animationFrames.flush();
    expect(restored.scrollTop).toBe(metrics.scrollTop);
  });

  it("keeps near-bottom users at the latest turn after section return", async () => {
    const animationFrames = captureAnimationFrames();
    const messages = Array.from({ length: 4 }, (_, index) => ({
      id: `assistant-${index}`,
      role: "assistant",
      content: `Near-bottom transcript line ${index}`,
      createdAt: `2026-07-17T12:2${index}:00Z`,
    }));
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/training-plan")
        return jsonResponse({ plan: null, stale: true, staleAfterDays: 14 });
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      ) {
        return jsonResponse({ ...emptyChat, messages, contextWindow: 4 });
      }
      return jsonResponse({ ok: true, conversations: [], memories: [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(
      await screen.findByText("Near-bottom transcript line 3"),
    ).toBeTruthy();
    const transcript = screen.getByRole("log", { name: "Chat transcript" });
    setTranscriptMetrics(transcript, {
      scrollHeight: 1200,
      clientHeight: 200,
      scrollTop: 930,
    });
    fireEvent.scroll(transcript);

    fireEvent.click(screen.getByRole("button", { name: "Plan" }));
    expect(
      await screen.findByRole("button", { name: "Back to chat" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));

    const restoredTranscript = screen.getByRole("log", {
      name: "Chat transcript",
    });
    setTranscriptMetrics(restoredTranscript, {
      scrollHeight: 1600,
      clientHeight: 240,
      scrollTop: 0,
    });
    animationFrames.flush();

    expect(restoredTranscript.scrollTop).toBe(1600);
  });
});

describe("TrainerDashboard Training Plan section", () => {
  it("shows a new-chat suggestion when no Training Plan exists", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/training-plan")
        return jsonResponse({ plan: null, stale: true, staleAfterDays: 14 });
      return jsonResponse({ ok: true, conversations: [], memories: [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    expect(await screen.findByText("No Plan saved yet.")).toBeTruthy();
    expect(screen.getByText(/Ask chat to create it/)).toBeTruthy();
  });

  it("opens Training Plan, renders safe Markdown, and supports manual save/cancel", async () => {
    let storedPlan = {
      title: "Summit base",
      contentMarkdown: "# Week 1\n- Easy hike\n[bad](javascript:alert(1))",
      revisedAt: "2026-08-01T09:00:00.000Z",
    };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return selectionResponse(init);
      if (
        url.startsWith("/api/chat") ||
        (url.startsWith("/api/conversations/") && init?.method === "GET")
      )
        return jsonResponse(emptyChat);
      if (url === "/api/profile") return jsonResponse(profile([]));
      if (url === "/api/training-plan" && (!init || init.method === "GET"))
        return jsonResponse({
          plan: storedPlan,
          stale: true,
          staleAfterDays: 14,
        });
      if (url === "/api/training-plan" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        storedPlan = {
          title: body.title,
          contentMarkdown: body.contentMarkdown,
          revisedAt: "2026-08-12T12:00:00.000Z",
        };
        return jsonResponse({ plan: storedPlan });
      }
      return jsonResponse({ ok: true, conversations: [], memories: [] });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(React.createElement(TrainerDashboard));

    fireEvent.click(await screen.findByRole("button", { name: "Plan" }));
    expect(
      await screen.findByRole("heading", { name: "Current week" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "General Plan" }));
    expect(
      await screen.findByRole("heading", { name: "Summit base" }),
    ).toBeTruthy();
    expect(await screen.findByText("Week 1")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(screen.getByText("bad")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("Summit base"), {
      target: { value: "Revised base" },
    });
    fireEvent.change(screen.getByDisplayValue(/Easy hike/), {
      target: { value: "## Revised\n- Hill repeats" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByDisplayValue("Revised base")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("Summit base"), {
      target: { value: "Revised base" },
    });
    fireEvent.change(screen.getByDisplayValue(/Easy hike/), {
      target: { value: "## Revised\n- Hill repeats" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Revised base" }),
      ).toBeTruthy(),
    );
    expect(screen.getByText("Hill repeats")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/training-plan",
      expect.objectContaining({ method: "PUT" }),
    );
  });
});

/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  finiteNumberLabel,
  numberLabel,
} from "../src/app/dashboard/formatting";
import { useHealthFeature } from "../src/app/dashboard/use-health";
import { useProfileFeature } from "../src/app/dashboard/use-profile";
import { useSyncFeature } from "../src/app/dashboard/use-sync";
import { syncFailureRecovery } from "../src/app/dashboard/sync-presentation";
import { useTrainingPlanFeature } from "../src/app/dashboard/use-training-plan";

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("independent dashboard feature ownership", () => {
  it("reconciles an unknown Sync response and refuses replay while the server still owns work", async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url) === "/api/sync")
        throw new TypeError("synthetic lost response");
      return response({
        syncActive: fetch.mock.calls.some(
          ([input]) => String(input) === "/api/sync",
        ),
        activities: 0,
        healthDays: 0,
        detailedActivities: 0,
      });
    });
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() =>
      useSyncFeature({
        setStatus: vi.fn(),
        refreshHealthAfterSync: vi.fn(async () => {}),
        runAction: vi.fn(async () => {}),
      }),
    );
    await act(() => result.current.loadImportSummary("startup", false));
    await act(() => result.current.syncNow());
    expect(result.current.importSummary?.syncActive).toBe(true);
    expect(result.current.syncRun.finalMessage).toContain("Effect is unknown");
    expect(result.current.syncRun.finalMessage).toContain(
      "local Sync connection was interrupted",
    );
    await act(() => result.current.syncNow());
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      "/api/summary",
      "/api/sync",
      "/api/summary",
    ]);
  });
  it("does not fetch merely because a feature owner mounts or rerenders", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { rerender } = renderHook(() => {
      useHealthFeature();
      useProfileFeature({ setStatus: vi.fn() });
      useTrainingPlanFeature({ setStatus: vi.fn() });
    });
    rerender();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("preserves the selected Health date when refreshed rows shift", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        response({ days: [{ date: "2026-09-18" }, { date: "2026-09-17" }] }),
      )
      .mockResolvedValueOnce(
        response({
          days: [
            { date: "2026-09-19" },
            { date: "2026-09-18" },
            { date: "2026-09-17" },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(useHealthFeature);
    await act(() => result.current.loadHealthDashboard());
    act(() => result.current.setHealthRangeEnd("2026-09-17"));
    await act(() => result.current.loadHealthDashboard());
    expect(result.current.healthRangeEnd).toBe("2026-09-17");
    expect(result.current.healthDashboardState).toBe("loaded");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps range selection made during refresh, rejects superseded reads, and announces lost-window reanchoring", async () => {
    const pending: Array<(value: Response) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))),
    );
    const { result } = renderHook(useHealthFeature);
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.loadHealthDashboard();
    });
    act(() => {
      second = result.current.loadHealthDashboard();
    });
    act(() => result.current.setHealthRangeEnd("2026-09-10"));
    await act(async () => {
      pending[1](
        response({ days: [{ date: "2026-09-19" }, { date: "2026-09-01" }] }),
      );
      await second;
    });
    expect(result.current.healthRangeEnd).toBe("2026-09-10");
    await act(async () => {
      pending[0](response({ days: [] }));
      await first;
    });
    expect(result.current.healthDashboardData?.days).toHaveLength(2);
    expect(result.current.healthRangeEnd).toBe("2026-09-10");
    act(() => {
      first = result.current.loadHealthDashboard();
    });
    await act(async () => {
      pending[2](response({ days: [{ date: "2026-10-01" }] }));
      await first;
    });
    expect(result.current.healthRangeEnd).toBe("2026-10-01");
    expect(result.current.healthRangeNotice).toContain("no longer available");
  });

  it("retains Health range after failed refresh without presenting old data as loaded", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response({ days: [{ date: "2026-09-19" }] }))
      .mockRejectedValueOnce(new Error("offline"));
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(useHealthFeature);
    await act(() => result.current.loadHealthDashboard());
    await act(() => result.current.loadHealthDashboard());
    expect(result.current.healthRangeEnd).toBe("2026-09-19");
    expect(result.current.healthDashboardState).toBe("error");
    expect(result.current.healthDashboardError).toContain("offline");
  });

  it("retains Profile save progress, newer-edit protection and failure feedback", async () => {
    let resolve!: (value: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() =>
      useProfileFeature({ setStatus: vi.fn() }),
    );
    act(() => result.current.updateProfileField("goals", "Submitted draft"));
    expect(result.current.profileMessage).toContain("Unsaved changes");
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.saveProfile();
    });
    expect(result.current.profileMessage).toBe(
      "Saving Profile to local SQLite…",
    );
    expect(result.current.profileControlsDisabled).toBe(true);
    act(() => result.current.updateProfileField("goals", "Newer draft"));
    await act(async () => {
      resolve(
        response({
          ok: true,
          profile: { goals: ["Submitted draft"], sports: [], constraints: [] },
        }),
      );
      await pending;
    });
    expect(result.current.profileMessage).toBe(
      "Previous Profile values were saved; current edits remain unsaved.",
    );
    expect(result.current.profileFields.goals).toBe("Newer draft");
    expect(result.current.isProfileDirty).toBe(true);
    act(() => {
      pending = result.current.saveProfile();
    });
    await act(async () => {
      resolve(response({ error: "Storage unavailable" }, 500));
      await pending;
    });
    expect(result.current.profileMessage).toContain(
      "Profile save failed; unsaved edits are still in the form:",
    );
    expect(result.current.profileFields.goals).toBe("Newer draft");
    expect(result.current.isProfileDirty).toBe(true);
    expect(result.current.profileControlsDisabled).toBe(false);
    act(() => {
      pending = result.current.saveProfile();
    });
    await act(async () => {
      resolve(
        response({
          ok: true,
          profile: { goals: ["Newer draft"], sports: [], constraints: [] },
        }),
      );
      await pending;
    });
    expect(result.current.profileMessage).toBe(
      "Profile saved and ready for trainer grounding.",
    );
    expect(result.current.isProfileDirty).toBe(false);
  });

  it("keeps Profile edits made while a reload is in flight", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          }),
      ),
    );
    const { result } = renderHook(() =>
      useProfileFeature({ setStatus: vi.fn() }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.loadProfile("manual");
    });
    act(() => result.current.updateProfileField("goals", "Keep this draft"));
    await act(async () => {
      resolve(
        response({ goals: ["Saved value"], sports: [], constraints: [] }),
      );
      await pending;
    });
    expect(result.current.profileFields.goals).toBe("Keep this draft");
    expect(result.current.isProfileDirty).toBe(true);
    expect(result.current.profileMessage).toContain("edits were preserved");
  });

  it.each([
    [false, "2026-09-29T00:00:00.000Z", "loaded from local SQLite"],
    [true, "2026-08-01T00:00:00.000Z", "More than 60 days"],
    [true, "invalid", "Revision date unavailable"],
  ])(
    "uses neutral review status without writes (review=%s, date=%s)",
    async (stale, revisedAt, message) => {
      const plan = {
        title: "Saved",
        contentMarkdown: "Tuesday strength; Thursday hike",
        revisedAt,
      };
      const fetch = vi
        .fn()
        .mockResolvedValue(response({ plan, stale, staleAfterDays: 60 }));
      vi.stubGlobal("fetch", fetch);
      const { result } = renderHook(() =>
        useTrainingPlanFeature({ setStatus: vi.fn() }),
      );
      expect(result.current.trainingPlanStaleAfterDays).toBe(60);
      await act(() => result.current.loadTrainingPlan("startup", false));
      expect(result.current.trainingPlanMessage).toContain(message);
      expect(result.current.trainingPlanMessage).not.toMatch(
        /stale|invalid|expired|older than/,
      );
      expect(result.current.trainingPlan).toEqual(plan);
      expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/training-plan", {
        method: "GET",
      });
    },
  );

  it("keeps Training Plan drafts on failed saves and restores saved text on cancel", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          response({
            plan: {
              title: "Saved plan",
              contentMarkdown: "Saved text",
              revisedAt: null,
            },
            stale: false,
            staleAfterDays: 60,
          }),
        )
        .mockResolvedValueOnce(response({ error: "Unavailable" }, 503)),
    );
    const { result } = renderHook(() =>
      useTrainingPlanFeature({ setStatus: vi.fn() }),
    );
    await act(() => result.current.loadTrainingPlan("startup", false));
    act(() => result.current.startTrainingPlanEdit());
    act(() => result.current.setTrainingPlanMarkdownDraft("Draft text"));
    await act(() => result.current.saveTrainingPlan());
    expect(result.current.trainingPlanMarkdownDraft).toBe("Draft text");
    expect(result.current.trainingPlanEditing).toBe(true);
    act(() => result.current.cancelTrainingPlanEdit());
    expect(result.current.trainingPlanMarkdownDraft).toBe("Saved text");
    expect(result.current.trainingPlanEditing).toBe(false);
  });

  it.each(["budget-limited", "cancelled"])(
    "reports %s as a resumable pause, not a failed or all-history result",
    async (outcome) => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          response({ activities: 0, healthDays: 0, syncActive: false }),
        )
        .mockResolvedValueOnce(
          new Response(
            `${JSON.stringify({ type: "result", status: outcome, detail: "History remains unknown; continue explicitly." })}\n`,
          ),
        )
        .mockResolvedValueOnce(
          response({ activities: 0, healthDays: 0, syncActive: false }),
        );
      vi.stubGlobal("fetch", fetch);
      const refreshHealthAfterSync = vi.fn(async () => {});
      const { result } = renderHook(() =>
        useSyncFeature({
          setStatus: vi.fn(),
          refreshHealthAfterSync,
          runAction: vi.fn(),
        }),
      );
      await act(() => result.current.loadImportSummary("startup", false));
      await act(() => result.current.syncNow());
      expect(result.current.syncRun.kind).toBe("paused");
      expect(result.current.syncRun.failureSummary).toBeNull();
      expect(result.current.syncRun.finalMessage).toBe(
        outcome === "cancelled"
          ? "Latest refresh cancelled. Saved progress is retained."
          : "Latest refresh paused at its safety limit.",
      );
      expect(result.current.syncRun.lines.at(-1)?.text).toContain(
        "History remains unknown; continue explicitly.",
      );
      expect(
        result.current.syncRun.lines.every((line) => line.severity === "info"),
      ).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(3);
    },
  );

  it("uses live server ownership, not a stale interrupted outcome, to gate explicit continuation", async () => {
    let active = true;
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url === "/api/summary"
          ? response({
              activities: 0,
              healthDays: 0,
              syncActive: active,
              history: { outcome: "running" },
            })
          : new Response('{"type":"result","status":"completed"}\n'),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() =>
      useSyncFeature({
        setStatus: vi.fn(),
        refreshHealthAfterSync: vi.fn(async () => {}),
        runAction: vi.fn(),
      }),
    );
    await act(() => result.current.loadImportSummary("startup", false));
    await act(() => result.current.syncNow());
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(0);
    active = false;
    await act(() => result.current.refreshSummary());
    await act(() => result.current.syncNow());
    expect(
      fetch.mock.calls.filter(([url]) => url === "/api/sync"),
    ).toHaveLength(1);
  });

  it("deduplicates sync starts and refreshes summary before the Health callback", async () => {
    const order: string[] = [];
    let finish!: (response: Response) => void;
    const fetch = vi.fn((url: string) => {
      order.push(url);
      if (url === "/api/sync")
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      return Promise.resolve(response({ activities: 0, healthDays: 0 }));
    });
    vi.stubGlobal("fetch", fetch);
    const refreshHealthAfterSync = vi.fn(() => {
      order.push("health");
      return Promise.resolve();
    });
    const { result } = renderHook(() =>
      useSyncFeature({
        setStatus: vi.fn(),
        refreshHealthAfterSync,
        runAction: vi.fn(),
      }),
    );
    await act(() => result.current.loadImportSummary("startup", false));
    order.length = 0;
    fetch.mockClear();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.syncNow();
    });
    await act(() => result.current.syncNow());
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(new Response('{"type":"result","status":"completed"}\n'));
      await pending;
    });
    expect(order).toEqual(["/api/sync", "/api/summary", "health"]);
    expect(result.current.syncRun.kind).toBe("completed");
    expect(result.current.isSyncing).toBe(false);
  });

  it.each([
    [
      "Garmin sync stopped after a connection or storage failure; committed data and unresolved history are retained.",
      "connector",
    ],
    ["Garmin protocol failure: the response was unrecognized.", "connector"],
    [
      "Garmin protocol failure: the response exceeded its size bound.",
      "connector",
    ],
    ["Garmin rate limit reached (HTTP 429); retry later.", "rate-limit"],
    [
      "Garmin rate limit reached (HTTP 429); retry later. (HTTP 429)",
      "rate-limit",
    ],
    [
      "Garmin connection failed; authentication validity is inconclusive.",
      "network",
    ],
    [
      "Garmin service is unavailable; authentication validity is inconclusive. (HTTP 503)",
      "network",
    ],
    ["Garmin request timed out; no successful coverage recorded.", "network"],
    [
      "Garmin authentication failed: the Personal API key was rejected or has expired. (HTTP 401)",
      "auth",
    ],
    [
      "Garmin authentication failed: the access token was rejected. (HTTP 403)",
      "auth",
    ],
    [
      "Garmin authentication is not configured: add your Personal API key in native Settings, Save, then quit and reopen Trainer.",
      "auth",
    ],
    // Retired connector vocabulary is no longer recognized as current guidance.
    [
      "Garmin connector request failed; upstream details are withheld to protect credentials and local paths.",
      null,
    ],
    ["Configured token location must be a directory, not a symlink.", null],
    ["Application token counter failed", null],
    ["Garmin rate limit reached (HTTP 429); retry later. extra", null],
    [undefined, null],
  ] as const)(
    "classifies only recognized sanitized failure vocabulary: %s",
    (detail, expected) => {
      expect(syncFailureRecovery(detail)).toBe(expected);
    },
  );

  it.each([
    {
      name: "retired dependency field",
      body: '{"type":"result","status":"failed","dependency":"launcher-unavailable"}\n',
      recovery: null,
    },
    {
      name: "failed result without progress",
      body: '{"type":"result","status":"failed","detail":"Garmin protocol failure: the response was unrecognized."}\n',
      recovery: "connector",
    },
    {
      name: "failed progress with detail-less result",
      body: '{"stage":"failed","message":"Garmin protocol failure: the response was unrecognized."}\n{"type":"result","status":"failed"}\n',
      recovery: "connector",
    },
    {
      name: "failed progress without result",
      body: '{"stage":"failed"}\n',
      recovery: null,
    },
    {
      name: "missing detail",
      body: '{"type":"result","status":"failed"}\n',
      recovery: null,
    },
    {
      name: "unrelated error",
      body: '{"type":"result","status":"failed","detail":"Application token counter failed"}\n',
      recovery: null,
    },
    {
      name: "malformed response",
      body: "not JSON token auth\n",
      recovery: null,
    },
    {
      name: "unrelated HTTP",
      body: '{"status":"blocked","detail":"Garmin authentication is not configured: add your Personal API key in native Settings, Save, then quit and reopen Trainer."}',
      http: 500,
      recovery: null,
    },
    {
      name: "unrelated 409",
      body: '{"status":"blocked","detail":"Application token counter failed"}',
      http: 409,
      recovery: null,
    },
    { name: "thrown fetch", body: "", throws: true, recovery: null },
  ])(
    "keeps failure severity separate from login eligibility: $name",
    async ({ body, http, throws, recovery }) => {
      const fetch = vi.fn((url: string) => {
        if (url === "/api/sync") {
          if (throws)
            return Promise.reject(new Error("Private diagnostic token auth"));
          return Promise.resolve(new Response(body, { status: http ?? 200 }));
        }
        return Promise.resolve(response({ activities: 0, healthDays: 0 }));
      });
      vi.stubGlobal("fetch", fetch);
      const refreshHealthAfterSync = vi.fn();
      const { result } = renderHook(() =>
        useSyncFeature({
          setStatus: vi.fn(),
          refreshHealthAfterSync,
          runAction: vi.fn(),
        }),
      );
      await act(() => result.current.loadImportSummary("startup", false));
      await act(() => result.current.syncNow());
      expect(result.current.syncRun.kind).toBe("failed");
      expect(
        result.current.syncRun.lines.some((line) => line.severity === "error"),
      ).toBe(true);
      expect(result.current.syncRun.lines[0].severity).toBe("info");
      expect(result.current.syncRun.recovery).toBe(recovery);
      expect(result.current.syncRun.failureSummary).toBeTruthy();
      expect(refreshHealthAfterSync).not.toHaveBeenCalled();
      expect(JSON.stringify(result.current.syncRun)).not.toContain(
        "Private diagnostic",
      );
    },
  );

  it("preserves distinct null and finite-number presentation contracts", () => {
    expect(numberLabel(null)).toBe("Unavailable");
    expect(numberLabel(0)).toBe("0");
    expect(finiteNumberLabel(Number.NaN)).toBe("Unavailable");
    expect(finiteNumberLabel(0, 1)).toBe("0.0");
  });
});

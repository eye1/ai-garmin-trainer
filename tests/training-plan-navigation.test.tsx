/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TrainerDashboard } from "../src/app/trainer-dashboard";
import { WeeklyPlanView } from "../src/app/dashboard/weekly-plan-view";
import { useWeeklyFeature } from "../src/app/dashboard/use-weekly";
import { useTrainingPlanFeature } from "../src/app/dashboard/use-training-plan";
import type { WeeklyDocument, WeeklyRecord } from "../src/lib/weekly/contracts";

const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
/** Routes the separate next-week existence probe; other calls keep their ordered mock. */
/** Document reads only: excludes the separate next-week existence probe. */
const documentReads = (fetch: { mock: { calls: unknown[][] } }) =>
  fetch.mock.calls.filter(
    ([input]) => !String(input).includes("view=upcoming"),
  ) as [unknown, RequestInit | undefined][];
const withUpcomingProbe = (
  ordered: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) =>
  vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("view=upcoming"))
      return Promise.resolve(
        response({ weekStart: "2026-09-28", hasPlan: true }),
      );
    return ordered(input, init);
  });
const doc: WeeklyDocument = {
  title: "Commitment",
  contentMarkdown: "First saved work",
  revision: "first",
  savedAt: "2026-10-01T00:00:00Z",
};
const general = (title: string) => ({
  plan: {
    title,
    contentMarkdown: `${title} content`,
    revisedAt: "2026-10-20T00:00:00Z",
  },
  stale: false,
  staleAfterDays: 60,
});
function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  [
    "identical document, different metadata",
    { ...doc, revision: "later", savedAt: "2026-10-02T00:00:00Z" },
    doc,
  ],
  ["different title", { ...doc, title: "Adapted" }, doc],
  ["different Markdown", { ...doc, contentMarkdown: "Adaptation" }, doc],
  [
    "whitespace is not normalized",
    { ...doc, contentMarkdown: `${doc.contentMarkdown}\n` },
    doc,
  ],
  ["original without latest", null, doc],
  ["review without original", null, null],
] as const)(
  "shows latest narrative without competing original copies for %s",
  (_label, latest, original) => {
    const record: WeeklyRecord = {
      weekStart: "2026-09-28",
      timeZone: "UTC",
      revision: "r",
      latest,
      original,
      review: {
        ...doc,
        title: "Review",
        asOf: doc.savedAt,
        planRevision: null,
      },
    };
    const load = vi.fn(async () => {});
    const { container } = render(
      <WeeklyPlanView
        weekly={{
          mode: "current",
          hasUpcoming: true,
          kpis: null,
          progress: null,
          progressRange: null,
          progressPeriod: "2m",
          measuring: "idle" as const,
          loadError: "",
          measurementError: "",
          refreshMeasurements: vi.fn(async () => undefined),
          loadSet: load,
          loadProgress: load,
          record,
          week: record.weekStart,
          basis: "UTC",
          items: [],
          next: null,
          state: "loaded",
          load,
          refresh: load,
        }}
        close={vi.fn()}
        closeRef={createRef()}
        openGeneral={load}
        run={(work) => {
          work.catch(() => {
            throw new Error("Unexpected test action failure");
          });
        }}
      >
        General
      </WeeklyPlanView>,
    );
    expect(container.querySelectorAll("details")).toHaveLength(latest ? 2 : 1);
    expect(
      screen.queryByText(
        /Original commitment|first saved plan, retained|latest plan is identical/,
      ),
    ).toBeNull();
    if (latest)
      expect(
        screen.getByText(`Plan notes · ${latest.title}`).closest("details")
          ?.open,
      ).toBe(true);
    else
      expect(screen.getByText(/No narrative weekly plan saved/)).toBeTruthy();
    expect(
      container.querySelector("details:last-of-type")?.hasAttribute("open") ??
        false,
    ).toBe(false);
  },
);

it("refreshes loaded history range using new cursors, deduplicates and retains selected detail", async () => {
  const summary = (weekStart: string, hasReview = false) => ({
    weekStart,
    timeZone: "UTC",
    hasPlan: true,
    hasReview,
  });
  const fetch = withUpcomingProbe(
    vi
      .fn()
      .mockResolvedValueOnce(
        response({
          items: [summary("2026-09-28"), summary("2026-09-21")],
          next: "2026-09-21",
        }),
      )
      .mockResolvedValueOnce(
        response({ items: [summary("2026-09-14")], next: "2026-09-14" }),
      )
      .mockResolvedValueOnce(
        response({
          items: [summary("2026-10-05"), summary("2026-09-28", true)],
          next: "2026-09-28",
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [summary("2026-09-21"), summary("2026-09-14", true)],
          next: "2026-09-14",
        }),
      )
      .mockResolvedValueOnce(
        response({
          items: [summary("2026-09-14", true), summary("2026-09-07")],
          next: null,
        }),
      )
      .mockResolvedValueOnce(response({ record: { revision: "old" } }))
      .mockResolvedValueOnce(response({ record: { revision: "new" } })),
  );
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useWeeklyFeature);
  await act(() => result.current.load("history"));
  await act(() =>
    result.current.load("history", undefined, result.current.next!),
  );
  await act(() => result.current.refresh());
  expect(result.current.items.map((item) => item.weekStart)).toEqual([
    "2026-10-05",
    "2026-09-28",
    "2026-09-21",
    "2026-09-14",
  ]);
  expect(result.current.items.at(-1)?.hasReview).toBe(true);
  expect(result.current.next).toBe("2026-09-14");
  expect(String(documentReads(fetch)[3][0])).toContain("before=2026-09-28");
  await act(() =>
    result.current.load("history", undefined, result.current.next!),
  );
  expect(result.current.items.map((item) => item.weekStart)).toEqual([
    "2026-10-05",
    "2026-09-28",
    "2026-09-21",
    "2026-09-14",
    "2026-09-07",
  ]);
  await act(() => result.current.load("history", "2026-09-21"));
  await act(() => result.current.refresh());
  expect(result.current.week).toBe("2026-09-21");
  expect(result.current.record?.revision).toBe("new");
  expect(result.current.items).toHaveLength(5);
  expect(String(documentReads(fetch)[6][0])).toContain("weekStart=2026-09-21");
});

it("keeps the pending history destination and ignores late list results after a newer detail", async () => {
  const first = deferred();
  const fetch = withUpcomingProbe(
    vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(response({ record: { revision: "detail" } })),
  );
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useWeeklyFeature);
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.load("history");
  });
  await act(() => result.current.load("history", "2026-09-21"));
  await act(async () => {
    first.resolve(response({ items: [], next: null }));
    await pending;
  });
  expect(result.current.week).toBe("2026-09-21");
  expect(result.current.record?.revision).toBe("detail");
});

it.each(["title", "Markdown"])(
  "protects %s drafts begun after dispatch, refreshes snapshot for cancel and rejects older responses",
  async (field) => {
    const first = deferred();
    const second = deferred();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(general("Initial")))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() =>
      useTrainingPlanFeature({ setStatus: vi.fn() }),
    );
    await act(() => result.current.loadTrainingPlan("startup", false));
    let old!: Promise<void>;
    act(() => {
      old = result.current.loadTrainingPlan("manual", false);
    });
    act(() => {
      result.current.startTrainingPlanEdit();
      if (field === "title")
        result.current.setTrainingPlanTitleDraft("Keep title");
      else result.current.setTrainingPlanMarkdownDraft("Keep Markdown");
    });
    let fresh!: Promise<void>;
    act(() => {
      fresh = result.current.loadTrainingPlan("chat-save", false);
    });
    await act(async () => {
      second.resolve(response(general("New saved")));
      await fresh;
    });
    await act(async () => {
      first.resolve(response(general("Old response")));
      await old;
    });
    expect(result.current.trainingPlan?.title).toBe("New saved");
    expect(result.current.trainingPlanTitleDraft).toBe(
      field === "title" ? "Keep title" : "Initial",
    );
    expect(result.current.trainingPlanMarkdownDraft).toBe(
      field === "Markdown" ? "Keep Markdown" : "Initial content",
    );
    expect(result.current.trainingPlanMessage).toContain(
      "unsaved edits were preserved",
    );
    act(() => result.current.cancelTrainingPlanEdit());
    expect(result.current.trainingPlanTitleDraft).toBe("New saved");
    expect(result.current.trainingPlanMarkdownDraft).toBe("New saved content");
    expect(fetch.mock.calls.every((call) => call[1].method === "GET")).toBe(
      true,
    );
  },
);

it.each([200, 500])(
  "does not let a late read (HTTP %s) undo successful save or admit reads during save",
  async (status) => {
    const oldRead = deferred();
    const save = deferred();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(general("Initial")))
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValueOnce(save.promise);
    vi.stubGlobal("fetch", fetch);
    const { result } = renderHook(() =>
      useTrainingPlanFeature({ setStatus: vi.fn() }),
    );
    await act(() => result.current.loadTrainingPlan("startup", false));
    act(() => {
      result.current.startTrainingPlanEdit();
      result.current.setTrainingPlanTitleDraft("Explicit save");
    });
    let read!: Promise<void>;
    let saving!: Promise<void>;
    act(() => {
      read = result.current.loadTrainingPlan("manual", false);
      saving = result.current.saveTrainingPlan();
    });
    await act(() => result.current.loadTrainingPlan("chat-save", false));
    await act(async () => {
      save.resolve(response(general("Explicit save")));
      await saving;
    });
    await act(async () => {
      oldRead.resolve(
        response(
          status === 200 ? general("Old saved") : { error: "Late error" },
          status,
        ),
      );
      await read;
    });
    expect(result.current.trainingPlan?.title).toBe("Explicit save");
    expect(result.current.trainingPlanState).toBe("loaded");
    expect(result.current.trainingPlanEditing).toBe(false);
    expect(result.current.trainingPlanMessage).toContain("saved and rendered");
    expect(fetch).toHaveBeenCalledTimes(3);
  },
);

it("reopens the actual shell at This Week while retaining history and hidden General Plan drafts without request loops", async () => {
  let version = 1;
  const fetch = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/training-plan")
      return Promise.resolve(response(general(`General ${version}`)));
    if (url.startsWith("/api/weekly?")) {
      const query = new URL(url, "http://localhost").searchParams;
      if (query.get("view") === "upcoming")
        return Promise.resolve(
          response({ weekStart: "2026-09-28", hasPlan: true }),
        );
      if (query.has("before"))
        return Promise.resolve(
          response({
            items: [
              {
                weekStart: "2026-09-21",
                hasPlan: true,
                hasReview: version % 2 === 0,
              },
            ],
            next: null,
          }),
        );
      return Promise.resolve(
        response({
          record: {
            weekStart: query.get("weekStart"),
            timeZone: "UTC",
            revision: `r${version}`,
            original: doc,
            latest: {
              ...doc,
              title: `Weekly ${version}`,
              contentMarkdown: `Version ${version}`,
            },
            review: null,
          },
        }),
      );
    }
    if (url.startsWith("/api/chat"))
      return Promise.resolve(
        response({
          conversationId: "default",
          messages: [],
          contextWindow: 0,
          historyLimit: 12,
        }),
      );
    return Promise.resolve(response({ conversations: [], memories: [] }));
  });
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<TrainerDashboard />);
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Training Plan" }));
  const close = () =>
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  open();
  await screen.findByText("Version 1");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Back to chat" }),
  );
  for (const tab of ["Current week", "Next week", "History"]) {
    fireEvent.click(screen.getByRole("button", { name: tab }));
    if (tab === "History") {
      await screen.findByRole("button", { name: /2026-09-21.*No review/ });
      close();
      version++;
      open();
      await screen.findByText(`Version ${version}`);
      fireEvent.click(screen.getByRole("button", { name: "History" }));
      fireEvent.click(
        await screen.findByRole("button", { name: /2026-09-21.*Review/ }),
      );
    }
    await screen.findByText(`Version ${version}`);
    close();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Training Plan" }),
    );
    version++;
    open();
    await screen.findByText(`Version ${version}`);
    expect(
      screen
        .getByRole("button", { name: "Current week" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByText("2026-09-21 – 2026-09-27")).toBeNull();
  }
  version++;
  fireEvent.click(screen.getByRole("button", { name: "General Plan" }));
  await screen.findByText(`General ${version} content`);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Retained title" },
  });
  fireEvent.change(screen.getByLabelText("Markdown plan"), {
    target: { value: "Retained Markdown" },
  });
  close();
  version++;
  open();
  await screen.findByText(`Version ${version}`);
  fireEvent.click(screen.getByRole("button", { name: "General Plan" }));
  await screen.findByText(/unsaved edits were preserved/);
  expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe(
    "Retained title",
  );
  expect(
    (screen.getByLabelText("Markdown plan") as HTMLTextAreaElement).value,
  ).toBe("Retained Markdown");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await screen.findByText(`General ${version} content`);
  const count = fetch.mock.calls.length;
  rerender(<TrainerDashboard />);
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(count));
  expect(fetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(
    false,
  );
});

it("hides Next week when the upcoming week has no saved plan, and when its check fails", async () => {
  for (const upcoming of ["absent", "failed"] as const) {
    const fetch = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/weekly?")) {
        const query = new URL(url, "http://localhost").searchParams;
        if (query.get("view") === "upcoming")
          return Promise.resolve(
            upcoming === "absent"
              ? response({ weekStart: "2026-09-28", hasPlan: false })
              : response({ error: "unavailable" }, 503),
          );
        return Promise.resolve(
          response({
            record: {
              weekStart: query.get("weekStart"),
              timeZone: "UTC",
              revision: "r",
              original: doc,
              latest: { ...doc, title: "Current saved plan" },
              review: null,
            },
          }),
        );
      }
      if (url === "/api/training-plan")
        return Promise.resolve(response(general("General")));
      if (url.startsWith("/api/chat"))
        return Promise.resolve(
          response({ conversationId: "default", messages: [] }),
        );
      return Promise.resolve(response({ conversations: [], memories: [] }));
    });
    vi.stubGlobal("fetch", fetch);
    const view = render(<TrainerDashboard />);
    fireEvent.click(screen.getByRole("button", { name: "Training Plan" }));
    await screen.findByText("Plan notes · Current saved plan");
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(([u]) => String(u).includes("view=upcoming")),
      ).toBe(true),
    );
    expect(screen.queryByRole("button", { name: "Next week" })).toBeNull();
    expect(screen.getByRole("button", { name: "Current week" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Progress" })).toBeTruthy();
    view.unmount();
    cleanup();
  }
});

it("returns from empty Upcoming and Progress to the device-current week on explicit entry, not on in-view reload", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-11T12:00:00Z"));
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/weekly?")) {
        expect(init?.method ?? "GET").toBe("GET");
        requests.push(url);
        const query = new URL(url, "http://localhost").searchParams;
        if (query.get("view") === "progress")
          return response({
            from: "2026-08-24",
            through: "2026-11-09",
            weeks: [],
          });
        if (query.get("view") === "upcoming")
          return response({ weekStart: "2026-11-16", hasPlan: true });
        return response({
          record:
            query.get("weekStart") === "2026-11-09"
              ? {
                  weekStart: "2026-11-09",
                  timeZone: "UTC",
                  revision: "current",
                  original: doc,
                  latest: { ...doc, title: "Current saved plan" },
                  review: null,
                }
              : null,
        });
      }
      if (url === "/api/training-plan") return response(general("General"));
      if (url.startsWith("/api/chat"))
        return response({ conversationId: "default", messages: [] });
      return response({ conversations: [], memories: [] });
    }),
  );
  render(<TrainerDashboard />);
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "Training Plan" }));
  open();
  await screen.findByText("Plan notes · Current saved plan");
  fireEvent.click(screen.getByRole("button", { name: "Next week" }));
  await screen.findByText("2026-11-16 – 2026-11-22");
  await screen.findByText(/No narrative weekly plan saved/);
  expect(screen.queryByRole("button", { name: /Reload/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Next week" }));
  await waitFor(() =>
    expect(requests.at(-1)).toContain("weekStart=2026-11-16"),
  );
  await screen.findByText(/No narrative weekly plan saved/);
  expect(
    screen
      .getByRole("button", { name: "Next week" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Current week" }));
  await screen.findByText("Plan notes · Current saved plan");
  expect(screen.getByRole("heading", { name: "Current week" })).toBeTruthy();
  expect(requests.at(-1)).toContain("weekStart=2026-11-09");
  fireEvent.click(screen.getByRole("button", { name: "Progress" }));
  await screen.findByRole("heading", { name: "Weekly achievement" });
  fireEvent.click(screen.getByRole("button", { name: "Current week" }));
  await screen.findByText("Plan notes · Current saved plan");
  expect(requests.at(-1)).toContain("weekStart=2026-11-09");
  expect(
    screen
      .getByRole("button", { name: "Current week" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    screen.queryByRole("button", { name: /Discuss|Review \/ correct/ }),
  ).toBeNull();
});

it("retains historical civil selection on calendar rollover and advances Upcoming to the new current week", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-21T12:00:00Z"));
  const fetch = vi
    .fn()
    .mockImplementation(() => Promise.resolve(response({ record: null })));
  vi.stubGlobal("fetch", fetch);
  const { result } = renderHook(useWeeklyFeature);
  await act(() => result.current.load("history", "2026-09-21"));
  vi.setSystemTime(new Date("2026-10-28T12:00:00Z"));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current.mode).toBe("history");
  expect(result.current.week).toBe("2026-09-21");
  expect(String(fetch.mock.calls.at(-1)?.[0])).toContain(
    "weekStart=2026-09-21",
  );
  await act(() => result.current.load("upcoming"));
  vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(result.current.mode).toBe("current");
  expect(result.current.week).toBe("2026-11-02");
});

it("defaults notes by view, preserves mounted toggles, and closes narrative-only History with Review first", () => {
  const load = vi.fn(async () => {});
  const record: WeeklyRecord = {
    weekStart: "2026-11-09",
    timeZone: "UTC",
    revision: "r",
    original: doc,
    latest: doc,
    review: { ...doc, asOf: doc.savedAt, planRevision: doc.revision },
  };
  const weekly = {
    mode: "current" as const,
    record,
    hasUpcoming: true,
    week: record.weekStart,
    basis: "UTC",
    kpis: null,
    progress: null,
    progressRange: null,
    progressPeriod: "2m" as const,
    measuring: "idle" as const,
    loadError: "",
    measurementError: "",
    refreshMeasurements: vi.fn(async () => undefined),
    items: [],
    next: null,
    state: "loaded" as const,
    load,
    refresh: load,
    loadSet: load,
    loadProgress: load,
  };
  const props = {
    close: vi.fn(),
    closeRef: createRef<HTMLButtonElement>(),
    openGeneral: load,
    run: (work: Promise<unknown>) => {
      work.catch(() => {
        throw new Error("Unexpected notes action failure");
      });
    },
    children: null,
  };
  const { container, rerender } = render(
    <WeeklyPlanView {...props} weekly={weekly} />,
  );
  const plan = screen
    .getByText(`Plan notes · ${doc.title}`)
    .closest("details")!;
  expect(plan.open).toBe(true);
  plan.open = false;
  rerender(<WeeklyPlanView {...props} weekly={{ ...weekly }} />);
  expect(plan.open).toBe(false);
  rerender(
    <WeeklyPlanView {...props} weekly={{ ...weekly, mode: "upcoming" }} />,
  );
  expect(
    screen.getByText(`Plan notes · ${doc.title}`).closest("details")?.open,
  ).toBe(true);
  rerender(
    <WeeklyPlanView {...props} weekly={{ ...weekly, mode: "history" }} />,
  );
  expect(
    [...container.querySelectorAll("details.training-plan-report")].every(
      (detail) => !(detail as HTMLDetailsElement).open,
    ),
  ).toBe(true);
  expect(
    [...container.querySelectorAll("summary")].map((node) => node.textContent),
  ).toEqual([
    expect.stringContaining("Review notes"),
    expect.stringContaining("Plan notes"),
  ]);
  expect(screen.queryByRole("button", { name: /Reload|Retry/ })).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

it("offers Retry only after failure and rereads the same historical civil week without writes", async () => {
  const fetch = withUpcomingProbe(
    vi
      .fn()
      .mockResolvedValueOnce(response({}, 500))
      .mockResolvedValue(
        response({
          record: {
            weekStart: "2026-09-21",
            timeZone: "UTC",
            revision: "r",
            original: doc,
            latest: doc,
            review: null,
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  function View() {
    const weekly = useWeeklyFeature();
    const run = (work: Promise<unknown>) => {
      work.catch(() => {
        throw new Error("Unexpected retry action failure");
      });
    };
    return (
      <>
        <button onClick={() => run(weekly.load("history", "2026-09-21"))}>
          Read historical week
        </button>
        <WeeklyPlanView
          weekly={weekly}
          close={() => {}}
          closeRef={createRef()}
          openGeneral={async () => {}}
          run={run}
        >
          {null}
        </WeeklyPlanView>
      </>
    );
  }
  render(<View />);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  fireEvent.click(screen.getByText("Read historical week"));
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText(`Plan notes · ${doc.title}`);
  expect(screen.queryByRole("button", { name: /Retry|Reload/ })).toBeNull();
  expect(documentReads(fetch)).toHaveLength(2);
  for (const [url, init] of documentReads(fetch)) {
    expect(url).toContain("weekStart=2026-09-21");
    expect(init?.method ?? "GET").toBe("GET");
  }
});

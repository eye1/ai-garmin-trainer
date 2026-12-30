/** @vitest-environment jsdom */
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
import { afterEach, expect, it, vi } from "vitest";
import { TrainerDashboard } from "../src/app/trainer-dashboard";
import { stubNativeDialog } from "./native-dialog-stub";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const date = "2026-10-26T12:00:00.000Z";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
function memory(waiting: boolean) {
  return {
    version: 1,
    state: "stale",
    reason: waiting ? "summary_provider_failure" : null,
    processing: waiting
      ? { state: "delayed", retryAt: 3_600_001, retryCadence: "hourly" }
      : { state: "eligible" },
    providerFailure: waiting
      ? { category: "http_503", stage: "upstream_request", status: 503 }
      : undefined,
    revision: 3,
    frontier: 4,
    pending: 2,
    items: 0,
    characters: 0,
    cap: 6000,
    publishedAt: 1,
    enabled: true,
    coverageLost: false,
    model: "gpt-6-luna",
    usedByChat: false,
    attemptsToday: 0,
    expected: { revision: 3, privacy: 0, control: 1, manual: 0 },
    stored: { version: 2, text: "" },
    preferences: [],
    selectedChat: null,
  };
}
function setup(options: {
  waiting?: boolean;
  memoryResponse?: () => Response;
  titleExcerpt?: boolean;
  titleResponse?: () => Response;
}) {
  stubNativeDialog();
  let waiting = options.waiting ?? false;
  let title = "Plan a trail run";
  let excerpt = options.titleExcerpt ?? true;
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/conversations/selection")
        return json({ conversationId: "default" });
      if (url === "/api/conversations")
        return json({
          conversations: [
            {
              id: "default",
              title,
              titlePending: false,
              titleExcerpt: excerpt,
              createdAt: date,
              updatedAt: date,
            },
          ],
        });
      if (url === "/api/conversations/default/title") {
        const result =
          options.titleResponse?.() ?? json({ title: "Trail plan" });
        if (result.ok) {
          title = "Trail plan";
          excerpt = false;
        }
        return result;
      }
      if (url.startsWith("/api/conversations/default"))
        return json({ messages: [] });
      if (url.startsWith("/api/cross-chat-summary")) {
        if (init?.method === "POST") {
          waiting = false;
          return json({ ok: true });
        }
        return options.memoryResponse?.() ?? json(memory(waiting));
      }
      if (url === "/api/profile")
        return json({
          goals: [],
          sports: [],
          constraints: [],
          preferences: {},
        });
      return json({ ok: true });
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  render(<TrainerDashboard />);
  return fetchMock;
}
const posts = (fetchMock: ReturnType<typeof setup>, path: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => String(url).startsWith(path) && init?.method === "POST",
  );

it("shows a visible Generate title action for an excerpt chat and replaces the title on success", async () => {
  const fetchMock = setup({});
  const action = await screen.findByRole("button", { name: "Generate title" });
  fireEvent.click(action);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Generate title" })).toBeNull(),
  );
  expect(posts(fetchMock, "/api/conversations/default/title")).toHaveLength(1);
  fireEvent.click(
    screen.getByRole("button", { name: "Expand conversation selector" }),
  );
  await screen.findByRole("button", {
    name: 'Conversation options for "Trail plan"',
  });
});

it("keeps the action and shows short inline text when generation fails", async () => {
  setup({
    titleResponse: () =>
      json(
        { error: "Title unavailable right now.", reason: "unavailable" },
        503,
      ),
  });
  fireEvent.click(
    await screen.findByRole("button", { name: "Generate title" }),
  );
  await screen.findByText("Title unavailable right now. Try again later.");
  expect(screen.getByRole("button", { name: "Generate title" })).toBeTruthy();
});

it("offers Generate title in the conversation menu and hides it for titled chats", async () => {
  setup({});
  fireEvent.click(
    await screen.findByRole("button", { name: "Expand conversation selector" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: 'Conversation options for "Plan a trail run"',
    }),
  );
  const menu = await screen.findByRole("menu");
  expect(
    within(menu).getByRole("menuitem", { name: "Generate title" }),
  ).toBeTruthy();
  cleanup();
  setup({ titleExcerpt: false });
  fireEvent.click(
    await screen.findByRole("button", { name: "Expand conversation selector" }),
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: 'Conversation options for "Plan a trail run"',
    }),
  );
  const titled = await screen.findByRole("menu");
  expect(
    within(titled).queryByRole("menuitem", { name: "Generate title" }),
  ).toBeNull();
  expect(screen.queryByRole("button", { name: "Generate title" })).toBeNull();
});

const noticeName = "Memory updates need attention";
const hourlyNotice =
  "Memory isn't updating: the provider's service is having problems. Outbeat tries again about every hour.";

it("the hourly wait shows the chat notice and navigation dot; Retry now posts once and clears both", async () => {
  const fetchMock = setup({ waiting: true, titleExcerpt: false });
  const notice = await screen.findByRole("status", { name: noticeName });
  expect(notice.textContent).toContain(hourlyNotice);
  const nav = screen.getAllByRole("button", { name: "Memory" });
  expect(nav.length).toBeGreaterThan(0);
  for (const button of nav) {
    expect(button.getAttribute("aria-describedby")).toBe(
      "memory-attention-description",
    );
    expect(button.querySelector(".attention-dot")).toBeTruthy();
  }
  expect(
    document.getElementById("memory-attention-description")?.textContent,
  ).toBe(hourlyNotice);
  expect(posts(fetchMock, "/api/cross-chat-summary")).toHaveLength(0);
  fireEvent.click(within(notice).getByRole("button", { name: "Retry now" }));
  await waitFor(() =>
    expect(screen.queryByRole("status", { name: noticeName })).toBeNull(),
  );
  expect(posts(fetchMock, "/api/cross-chat-summary")).toHaveLength(1);
  expect(document.querySelector(".attention-dot")).toBeNull();
});

it("dismissal survives a running retry and a failed read, but not a changed cause or a success", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let response = () => json(memory(true));
  setup({ titleExcerpt: false, memoryResponse: () => response() });
  const findNotice = () => screen.findByRole("status", { name: noticeName });
  const visibleNotice = () =>
    screen.queryByRole("status", { name: noticeName });
  const dismiss = async () =>
    fireEvent.click(
      within(await findNotice()).getByRole("button", {
        name: "Dismiss memory notice",
      }),
    );
  const observe = async (ms: number) => {
    await act(async () => vi.advanceTimersByTimeAsync(ms));
  };
  await dismiss();
  expect(document.querySelector(".attention-dot")).toBeTruthy();
  response = () =>
    json({
      ...memory(true),
      processing: { state: "running", retryCadence: "hourly" },
    });
  await observe(30_000);
  expect(visibleNotice()).toBeNull();
  response = () => json({}, 503);
  await observe(2000);
  expect(visibleNotice()).toBeNull();
  response = () => json(memory(true));
  await observe(2000);
  expect(visibleNotice()).toBeNull();
  response = () =>
    json({
      ...memory(true),
      reason: "summary_missing_key",
      providerFailure: undefined,
    });
  await observe(30_000);
  expect((await findNotice()).textContent).toMatch(/connection isn't set up/);
  await dismiss();
  response = () => json({ ...memory(false), publishedAt: 2 });
  await observe(30_000);
  expect(document.querySelector(".attention-dot")).toBeNull();
  response = () =>
    json({
      ...memory(true),
      publishedAt: 2,
      reason: "summary_missing_key",
      providerFailure: undefined,
    });
  await observe(2000);
  fireEvent.click(
    within(await findNotice()).getByRole("button", { name: "Open Memory" }),
  );
  await screen.findByRole("dialog", { name: "Memory" });
});

it("short backoff shows no notice or dot", async () => {
  setup({
    titleExcerpt: false,
    memoryResponse: () =>
      json({
        ...memory(true),
        processing: { state: "delayed", retryAt: 61_000 },
      }),
  });
  await screen.findAllByRole("button", { name: "Memory" });
  expect(screen.queryByRole("status", { name: noticeName })).toBeNull();
  expect(document.querySelector(".attention-dot")).toBeNull();
});

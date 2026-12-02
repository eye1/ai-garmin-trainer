/** @vitest-environment jsdom */
import React from "react";
import {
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
});
const date = "2026-10-26T12:00:00.000Z";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
function memory(parked: boolean) {
  return {
    version: 1,
    state: "stale",
    reason: parked ? "summary_provider_failure" : null,
    processing: parked ? { state: "parked" } : { state: "eligible" },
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
    reservedUsdToday: 0,
    estimatedUsdToday: 0,
    unknownReservedUsd: 0,
    priceBasis: "synthetic-review-basis",
    expected: { revision: 3, privacy: 0, control: 1, manual: 0 },
    stored: { version: 2, text: "" },
    preferences: [],
    legacy: [],
    historical: { candidates: [], manifests: [], exclusions: "None." },
    selectedChat: null,
    authority: "User-derived continuity, not authority.",
  };
}
function setup(options: {
  parked?: boolean;
  titleExcerpt?: boolean;
  titleResponse?: () => Response;
}) {
  stubNativeDialog();
  let parked = options.parked ?? false;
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
          parked = false;
          return json({ ok: true });
        }
        return json(memory(parked));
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

it("parked memory shows the chat notice and navigation dot without provider work; Retry posts once and clears both", async () => {
  const fetchMock = setup({ parked: true, titleExcerpt: false });
  const notice = await screen.findByRole("status", {
    name: "Memory updates paused",
  });
  expect(notice.textContent).toContain(
    "Memory updates are paused after a provider failure.",
  );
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
  ).toBe("Memory updates are paused after a provider failure.");
  expect(posts(fetchMock, "/api/cross-chat-summary")).toHaveLength(0);
  fireEvent.click(
    within(notice).getByRole("button", { name: "Retry memory updates" }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("status", { name: "Memory updates paused" }),
    ).toBeNull(),
  );
  expect(posts(fetchMock, "/api/cross-chat-summary")).toHaveLength(1);
  expect(document.querySelector(".attention-dot")).toBeNull();
});

it("dismisses the notice for the session but keeps the navigation dot; Open Memory opens the sheet", async () => {
  setup({ parked: true, titleExcerpt: false });
  const notice = await screen.findByRole("status", {
    name: "Memory updates paused",
  });
  fireEvent.click(
    within(notice).getByRole("button", { name: "Dismiss memory notice" }),
  );
  expect(
    screen.queryByRole("status", { name: "Memory updates paused" }),
  ).toBeNull();
  expect(document.querySelector(".attention-dot")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Memory" })[0]);
  await screen.findByRole("dialog", { name: "Memory" });
});

it("timed backoff or a healthy memory shows no notice or dot", async () => {
  setup({ parked: false, titleExcerpt: false });
  await screen.findAllByRole("button", { name: "Memory" });
  expect(
    screen.queryByRole("status", { name: "Memory updates paused" }),
  ).toBeNull();
  expect(document.querySelector(".attention-dot")).toBeNull();
});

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

import { withChatChannel } from "./chat-channel-fixture";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const date = "2026-11-01T10:00:00Z";
const rows = ["a", "b", "c"].map((id) => ({
  id,
  title: `Chat ${id}`,
  createdAt: date,
  updatedAt: date,
}));
function history(id: string, nextCursor: string | null = null) {
  return {
    messages: [
      {
        id: `message-${id}`,
        role: "assistant",
        content: `Transcript ${id}`,
        createdAt: date,
      },
    ],
    nextCursor,
  };
}
type Intercept = (
  url: string,
  init?: RequestInit,
) => Promise<Response> | undefined;
function setup(
  intercept: Intercept = () => undefined,
  initial: string | null = "a",
) {
  let saved = initial;
  const writes: string[] = [];
  const fetcher = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const override = intercept(url, init);
      if (override) return override;
      if (url === "/api/conversations/selection") {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as {
            conversationId: string;
          };
          saved = body.conversationId;
          writes.push(saved);
        }
        return json({ conversationId: saved });
      }
      if (url === "/api/conversations")
        return json({ conversations: initial === null ? [] : rows });
      const page = /^\/api\/conversations\/([abc])\?/.exec(url);
      if (page) return json(history(page[1]));
      return json({});
    },
  );
  vi.stubGlobal("fetch", withChatChannel(fetcher));
  render(<TrainerDashboard />);
  fireEvent.click(
    screen.getByRole("button", { name: "Expand conversation selector" }),
  );
  return { fetcher, saved: () => saved, writes };
}
async function choose(id: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: new RegExp(`^Chat ${id}`) }),
  );
}
async function openDelete(id: string) {
  fireEvent.click(
    await screen.findByRole("button", {
      name: `Conversation options for "Chat ${id}"`,
    }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  return within(screen.getByRole("dialog", { name: "Delete conversation?" }));
}
async function remove(id: string) {
  fireEvent.click(
    (await openDelete(id)).getByRole("button", { name: "Delete conversation" }),
  );
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("serializes rapid selection writes while old history cannot replace the latest transcript", async () => {
  const firstWrite = deferred();
  const oldHistory = deferred();
  const started: string[] = [];
  let saved = "a";
  setup((url, init) => {
    if (url.includes("/b?")) return oldHistory.promise;
    if (url === "/api/conversations/selection" && init?.method === "PUT") {
      const id = (JSON.parse(String(init.body)) as { conversationId: string })
        .conversationId;
      started.push(id);
      if (id === "b")
        return firstWrite.promise.then((value) => {
          saved = "b";
          return value;
        });
      saved = id;
      return Promise.resolve(json({ conversationId: id }));
    }
  });
  await screen.findByText("Transcript a");
  await choose("b");
  await waitFor(() => expect(started).toEqual(["b"]));
  await choose("c");
  await screen.findByText("Transcript c");
  expect(started).toEqual(["b"]);
  await act(async () => {
    firstWrite.resolve(json({ conversationId: "b" }));
    oldHistory.resolve(json(history("b")));
  });
  await waitFor(() => expect(started).toEqual(["b", "c"]));
  expect(saved).toBe("c");
  expect(screen.queryByText("Transcript b")).toBeNull();
  expect(screen.getByText("Transcript c")).toBeTruthy();
  await choose("c");
  expect(screen.getByText("Transcript c")).toBeTruthy();
});

it("a delayed bootstrap cannot undo an explicit selection made from the independently loaded sidebar", async () => {
  const bootstrap = deferred();
  const state = setup((url, init) =>
    url === "/api/conversations/selection" && init?.method === "GET"
      ? bootstrap.promise
      : undefined,
  );
  await choose("b");
  await screen.findByText("Transcript b");
  expect(state.writes).toEqual([]);
  await act(async () => bootstrap.resolve(json({ conversationId: "a" })));
  await waitFor(() => expect(state.saved()).toBe("b"));
  expect(screen.queryByText("Transcript a")).toBeNull();
});

it("loads older pages in order and preserves the transcript viewport", async () => {
  const page = deferred();
  const state = setup((url) => {
    if (url.includes("cursor=older")) return page.promise;
    if (url.includes("/a?"))
      return Promise.resolve(json(history("a", "older")));
  });
  await screen.findByText("Transcript a");
  const transcript = screen.getByRole("log", { name: "Chat transcript" });
  let height = 1000;
  Object.defineProperty(transcript, "scrollHeight", {
    configurable: true,
    get: () => height,
  });
  Object.defineProperty(transcript, "clientHeight", {
    configurable: true,
    value: 200,
  });
  transcript.scrollTop = 100;
  fireEvent.scroll(transcript);
  fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
  height = 1400;
  await act(async () => page.resolve(json(history("older"))));
  await screen.findByText("Transcript older");
  await waitFor(() => expect(transcript.scrollTop).toBe(500));
  expect(
    screen.queryByRole("button", { name: "Load older messages" }),
  ).toBeNull();
  expect(state.fetcher).toHaveBeenCalledWith(
    expect.stringContaining("cursor=older"),
    expect.objectContaining({ method: "GET" }),
  );
  expect(
    screen
      .getByText("Transcript older")
      .compareDocumentPosition(screen.getByText("Transcript a")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("waits for in-app confirmation before deleting the chosen conversation even with an async native prompt", async () => {
  const nativeConfirm = vi.fn(async () => false);
  vi.stubGlobal("confirm", nativeConfirm);
  const { fetcher } = setup((_url, init) =>
    init?.method === "DELETE"
      ? Promise.resolve(
          json({
            deleted: true,
            conversations: rows.filter((row) => row.id !== "b"),
          }),
        )
      : undefined,
  );
  await screen.findByText("Transcript a");
  const deletes = () =>
    fetcher.mock.calls.filter(([, init]) => init?.method === "DELETE");
  const cancel = (await openDelete("b")).getByRole("button", {
    name: "Cancel",
  });
  expect(document.activeElement).toBe(cancel);
  expect(deletes()).toHaveLength(0);
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: 'Conversation options for "Chat b"' }),
  );
  expect(deletes()).toHaveLength(0);
  fireEvent.keyDown(
    (await openDelete("b")).getByRole("button", { name: "Cancel" }),
    { key: "Escape" },
  );
  expect(
    screen.queryByRole("dialog", { name: "Delete conversation?" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: /^Chat b/ })).toBeTruthy();
  expect(deletes()).toHaveLength(0);
  await remove("b");
  await waitFor(() =>
    expect(deletes()).toEqual([["/api/conversations/b", { method: "DELETE" }]]),
  );
  expect(nativeConfirm).not.toHaveBeenCalled();
});

it("delete-active response cannot clear or change a newer selection; deleted IDs are not restored by old history", async () => {
  const deletion = deferred();
  const oldPage = deferred();
  const state = setup((url, init) => {
    if (init?.method === "DELETE") return deletion.promise;
    if (url.includes("cursor=")) return oldPage.promise;
    if (url.includes("/a?"))
      return Promise.resolve(json(history("a", "older")));
  });
  await screen.findByText("Transcript a");
  fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
  await remove("a");
  await choose("b");
  await screen.findByText("Transcript b");
  await act(async () => {
    deletion.resolve(
      json({
        deleted: true,
        nextConversationId: "c",
        conversations: rows.slice(1),
      }),
    );
    oldPage.resolve(json(history("old-a")));
  });
  await waitFor(() => expect(state.saved()).toBe("b"));
  expect(screen.queryByText("Transcript old-a")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Chat a/ })).toBeNull();
  expect(screen.getByText("Transcript b")).toBeTruthy();
});

it("non-active deletion preserves selection/history after list hydration", async () => {
  const oldList = deferred();
  let listCount = 0;
  const state = setup((url, init) => {
    if (url === "/api/conversations") {
      listCount++;
      return oldList.promise;
    }
    if (init?.method === "DELETE")
      return Promise.resolve(
        json({
          deleted: true,
          nextConversationId: "a",
          conversations: rows.filter((row) => row.id !== "b"),
        }),
      );
  });
  await screen.findByText("Transcript a");
  await act(async () => oldList.resolve(json({ conversations: rows })));
  await remove("b");
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /^Chat b/ })).toBeNull(),
  );
  expect(state.saved()).toBe("a");
  expect(screen.getByText("Transcript a")).toBeTruthy();
  expect(listCount).toBe(1);
});

it("empty startup never creates; duplicate New chat intent creates one explicit row and persists it", async () => {
  const creation = deferred();
  const created = { ...rows[0], id: "new", title: "New chat" };
  const state = setup((url, init) => {
    if (url === "/api/conversations" && init?.method === "POST")
      return creation.promise;
    if (url.includes("/new?")) return Promise.resolve(json({ messages: [] }));
  }, null);
  await screen.findByText("Type a message to start your first chat.");
  expect(
    state.fetcher.mock.calls.some(([, init]) => init?.method === "POST"),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  fireEvent.click(screen.getByRole("button", { name: "New chat" }));
  await act(async () => creation.resolve(json({ conversation: created })));
  await waitFor(() => expect(state.saved()).toBe("new"));
  expect(
    state.fetcher.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
});

function composer() {
  return {
    input: screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message",
    }),
    send: screen.getByRole<HTMLButtonElement>("button", { name: "Send" }),
  };
}

it.each(["button", "Enter"])(
  "first send via %s creates once, saves selection and streams into the new chat",
  async (via) => {
    const creation = deferred();
    const save = deferred();
    const reply = deferred();
    const oldHistory = deferred();
    const created = { ...rows[0], id: "new", title: "New chat" };
    const titled = { ...created, title: "First training question" };
    let titleReady = false;
    const writesStarted: string[] = [];
    const state = setup((url, init) => {
      if (url === "/api/conversations") {
        if (init?.method === "POST") return creation.promise;
        if (titleReady)
          return Promise.resolve(json({ conversations: [titled] }));
        if (writesStarted.length)
          return Promise.resolve(
            json({ conversations: [{ ...created, titlePending: true }] }),
          );
      }
      if (url === "/api/conversations/selection" && init?.method === "PUT") {
        writesStarted.push(JSON.parse(String(init.body)).conversationId);
        return save.promise;
      }
      if (url.includes("/new?")) return oldHistory.promise;
      if (url === "/api/chat") return reply.promise;
    }, null);
    await screen.findByText("Type a message to start your first chat.");
    const { input, send } = composer();
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "   " } });
    expect(send.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  Plan tomorrow  " } });
    expect(send.disabled).toBe(false);
    if (via === "button") fireEvent.click(send);
    else fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(send);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    await act(async () => creation.resolve(json({ conversation: created })));
    expect(writesStarted).toEqual([created.id]);
    expect(state.fetcher.mock.calls.some(([url]) => url === "/api/chat")).toBe(
      false,
    );
    await act(async () => save.resolve(json({ conversationId: created.id })));
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Streaming…" })
        .disabled,
    ).toBe(true);
    expect(input.value).toBe("");
    const requests = state.fetcher.mock.calls.filter(
      ([, init]) => init?.method === "POST",
    );
    expect(requests.map(([url]) => url)).toEqual([
      "/api/conversations",
      "/api/chat",
    ]);
    expect(JSON.parse(String(requests[1][1]?.body))).toMatchObject({
      conversationId: created.id,
      message: "Plan tomorrow",
      channelId: expect.any(String),
      turnId: expect.any(String),
    });
    const events = [
      {
        type: "start",
        userMessage: {
          id: "prompt",
          role: "user",
          content: "Plan tomorrow",
          createdAt: date,
        },
      },
      {
        type: "done",
        assistantMessage: {
          id: "answer",
          role: "assistant",
          content: "Keep it easy.",
          createdAt: date,
        },
      },
    ];
    await act(async () =>
      reply.resolve(
        new Response(events.map((event) => JSON.stringify(event)).join("\n"), {
          headers: {
            "content-type": "application/x-ndjson",
            "x-chat-title-pending": "true",
          },
        }),
      ),
    );
    await act(async () => oldHistory.resolve(json({ messages: [] })));
    const transcript = within(
      screen.getByRole("log", { name: "Chat transcript" }),
    );
    expect(transcript.getByText("Plan tomorrow")).toBeTruthy();
    expect(transcript.getByText("Keep it easy.")).toBeTruthy();
    titleReady = true;
    const savedList = within(
      screen.getByRole("list", { name: "Saved conversations" }),
    );
    const selected = await savedList.findByRole("button", {
      name: /^First training question/,
    });
    expect(selected.getAttribute("aria-current")).toBe("true");
    expect(savedList.getAllByRole("listitem")).toHaveLength(1);
  },
);

it("retains the first prompt and does not send if creation fails", async () => {
  const state = setup((url, init) => {
    if (url === "/api/conversations" && init?.method === "POST")
      return Promise.resolve(json({}, 500));
  }, null);
  await screen.findByText("Type a message to start your first chat.");
  const { input, send } = composer();
  fireEvent.change(input, { target: { value: "Keep this draft" } });
  fireEvent.click(send);
  await screen.findByRole("button", { name: "Retry selection" });
  expect(input.value).toBe("Keep this draft");
  expect(send.disabled).toBe(true);
  expect(state.writes).toEqual([]);
  expect(state.fetcher.mock.calls.some(([url]) => url === "/api/chat")).toBe(
    false,
  );
});

it("blocks Send and Enter while startup selection is loading or failed", async () => {
  const bootstrap = deferred();
  const state = setup((url, init) =>
    url === "/api/conversations/selection" && init?.method === "GET"
      ? bootstrap.promise
      : undefined,
  );
  const { input, send } = composer();
  fireEvent.change(input, { target: { value: "Plan tomorrow" } });
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  await act(async () => bootstrap.resolve(json({}, 500)));
  await screen.findByRole("button", { name: "Retry selection" });
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input.value).toBe("Plan tomorrow");
  expect(
    state.fetcher.mock.calls.some(([, init]) => init?.method === "POST"),
  ).toBe(false);
});

it("history 404 re-resolves existing selection without creating or calling legacy creating history", async () => {
  const recovery = deferred();
  let resolutions = 0;
  const state = setup((url, init) => {
    if (url === "/api/conversations/selection" && init?.method === "GET")
      return ++resolutions === 1
        ? Promise.resolve(json({ conversationId: "a" }))
        : recovery.promise;
    if (url.includes("/a?")) return Promise.resolve(json({}, 404));
  });
  await waitFor(() => expect(resolutions).toBe(2));
  const { input, send } = composer();
  fireEvent.change(input, { target: { value: "During recovery" } });
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  await act(async () => recovery.resolve(json({ conversationId: "b" })));
  await screen.findByText("Transcript b");
  expect(
    state.fetcher.mock.calls.some(
      ([url, init]) =>
        String(url).startsWith("/api/chat") || init?.method === "POST",
    ),
  ).toBe(false);
});

it("persistence failure is visible and explicit retry saves only current selection", async () => {
  let fail = true;
  const state = setup((url, init) => {
    if (
      fail &&
      url === "/api/conversations/selection" &&
      init?.method === "PUT"
    )
      return Promise.resolve(json({}, 500));
  });
  await screen.findByText("Transcript a");
  await choose("b");
  await screen.findByText(
    "Conversation selection is not saved. Retry selection before relaunching.",
  );
  expect(state.saved()).toBe("a");
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry selection" }));
  await waitFor(() => expect(state.saved()).toBe("b"));
  await waitFor(() =>
    expect(
      screen.queryByText(
        "Conversation selection is not saved. Retry selection before relaunching.",
      ),
    ).toBeNull(),
  );
});

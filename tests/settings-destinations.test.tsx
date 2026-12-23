/** @vitest-environment jsdom */
import React from "react";
import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TrainerDashboard } from "@/app/trainer-dashboard";
import { stubNativeDialog } from "./native-dialog-stub";
import type { ModelSettingsSnapshot } from "@/lib/model-settings/contracts";

const model: ModelSettingsSnapshot = {
  version: 3,
  options: [
    {
      id: "entry_openai",
      label: "openai / gpt-6-luna",
      provider: "openai",
      modelId: "gpt-6-luna",
      available: true,
    },
  ],
  selected: "entry_openai",
  status: "selected",
  available: true,
};
const profile = {
  goals: ["Saved goal"],
  sports: [],
  constraints: [],
  preferences: {},
};
function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}
function setup(
  action?: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const result = action?.(url, init);
    if (result) return Promise.resolve(result);
    if (url === "/api/model-settings") return Promise.resolve(response(model));
    if (url === "/api/profile") return Promise.resolve(response(profile));
    if (url.startsWith("/api/chat"))
      return Promise.resolve(
        response({ conversationId: "default", messages: [] }),
      );
    return Promise.resolve(response({ ok: true }));
  });
  vi.stubGlobal("fetch", fetcher);
  render(<TrainerDashboard />);
  return fetcher;
}
function openProfile() {
  fireEvent.click(screen.getByRole("button", { name: "Profile & data" }));
  return screen.getByRole("dialog", { name: "Profile & data" });
}
function closeProfile() {
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Profile & data" })).getByRole(
      "button",
      { name: "Close Profile & data" },
    ),
  );
}
beforeEach(stubNativeDialog);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the inline model selector compact with no card, disclosure or nested scroll", () => {
  setup();
  const control = screen.getByRole("combobox", { name: "Trainer model" });
  expect(control.closest("details, .settings-card, [role=dialog]")).toBeNull();
  expect(
    screen.queryByText(/Choose the model for subsequent trainer turns/),
  ).toBeNull();
  const css = readFileSync("src/app/style.css", "utf8");
  const containerRule = css.match(/\.chat-model-control\s*\{([^}]+)\}/)?.[1];
  expect(containerRule).toBeTruthy();
  expect(containerRule).not.toMatch(/overflow|max-height|height:/);
  expect(css).toMatch(
    /\.chat-model-control select\s*\{[^}]*height:\s*var\(--composer-control-height\);/,
  );
  expect(css).toMatch(
    /\.chat-model-control\s*\{[^}]*grid-template-columns: auto minmax\(0, 320px\);[^}]*gap: var\(--composer-control-gap\);/,
  );
  expect(css).toMatch(
    /\.chat-model-save-state\s*\{[^}]*position: absolute;[^}]*top: calc\(100% \+ 2px\);/,
  );
});

it("keeps relocated Sync groups content-sized inside the outer scroll region", () => {
  const css = readFileSync("src/app/style.css", "utf8");
  expect(css).toMatch(
    /\.sync-view-content\s*\{[^}]*grid-auto-rows:\s*max-content;[^}]*align-content:\s*start;/,
  );
  expect(css).toMatch(
    /\.sync-metrics-card\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/,
  );
});

it("loads the model on initial chat without Profile, retains drafts and returns Profile focus on Escape/backdrop", async () => {
  const fetcher = setup();
  await screen.findByText(/openai \/ gpt-6-luna/, { selector: "span" });
  expect(
    fetcher.mock.calls.filter(([url]) => url === "/api/model-settings"),
  ).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Data & settings" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  const dialog = openProfile();
  const goals = within(dialog).getByLabelText("Goals") as HTMLTextAreaElement;
  await waitFor(() => expect(goals.disabled).toBe(false));
  fireEvent.change(goals, { target: { value: "Unsaved T0236 draft" } });
  expect(within(dialog).queryByRole("combobox")).toBeNull();
  for (const name of [
    "Verify connection",
    "Refresh import summary",
    "Force refresh detail",
    "Show detail coverage",
  ]) {
    expect(within(dialog).queryByRole("button", { name })).toBeNull();
  }
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Profile & data" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Sync" }));
  expect(screen.queryByRole("combobox", { name: "Trainer model" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  const reopened = openProfile();
  expect(
    (within(reopened).getByLabelText("Goals") as HTMLTextAreaElement).value,
  ).toBe("Unsaved T0236 draft");
  const backdrop = screen
    .getAllByRole("button", { name: "Close Profile & data" })
    .find((button) => !reopened.contains(button));
  fireEvent.click(backdrop!);
  expect(screen.queryByRole("dialog", { name: "Profile & data" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Profile & data" }),
  );
  expect(
    fetcher.mock.calls.every(
      ([, init]) => !init?.method || init.method === "GET",
    ),
  ).toBe(true);
});

it("keeps model saves alive while chat is hidden, then revalidates its authoritative saved choice", async () => {
  let finish!: (value: Response) => void;
  let saved = model;
  const fetcher = setup((url, init) => {
    if (url !== "/api/model-settings") return;
    if (init?.method === "PATCH")
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    return response(saved);
  });
  await screen.findByText(/openai \/ gpt-6-luna/, { selector: "span" });
  fireEvent.change(screen.getByRole("combobox", { name: "Trainer model" }), {
    target: { value: "entry_openai" },
  });
  await screen.findByText("Saving model setting…");
  fireEvent.click(screen.getByRole("button", { name: "Sync" }));
  saved = {
    ...model,
    selected: "entry_openai",
    status: "selected",
  };
  await act(async () => finish(response(saved)));
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  await screen.findByText(/openai \/ gpt-6-luna/, { selector: "span" });
  await waitFor(() =>
    expect((screen.getByRole("combobox") as HTMLSelectElement).disabled).toBe(
      false,
    ),
  );
  expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(
    "entry_openai",
  );
  expect(
    fetcher.mock.calls.filter(([, init]) => init?.method === "PATCH"),
  ).toHaveLength(1);
  expect(
    fetcher.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body,
  ).toBe('{"modelId":"entry_openai"}');
});

it("keeps maintenance requests, blank rejection, failures and late feedback in Sync across navigation", async () => {
  let finish!: (value: Response) => void;
  const fetcher = setup((url, init) => {
    if (url === "/api/activity-detail" && init?.method === "POST")
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    if (url === "/api/activity-detail")
      return response({ coverage: "available" });
    if (url === "/api/sync") return response({ ok: true, state: "verified" });
  });
  fireEvent.click(screen.getByRole("button", { name: "Sync" }));
  expect(
    fetcher.mock.calls.some(
      ([url]) => url === "/api/sync" || url === "/api/activity-detail",
    ),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Force refresh detail" }));
  await screen.findByRole("alert", { name: "Garmin maintenance feedback" });
  expect(
    screen.getByText("Enter an imported Garmin activity ID first."),
  ).toBeTruthy();
  expect(
    fetcher.mock.calls.some(([url]) => url === "/api/activity-detail"),
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Verify connection" }));
  await screen.findByText(
    "Garmin connection verified. You can run Sync latest.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Show detail coverage" }));
  await screen.findByText(/Activity detail coverage: success/);
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh import summary" }),
  );
  await screen.findByText(/Import summary:/);
  fireEvent.change(screen.getByLabelText("Garmin activity ID"), {
    target: { value: "  12345  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "Force refresh detail" }));
  await screen.findByText("Detailed activity backfill…");
  fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
  await act(async () => finish(response({ error: "detail unavailable" }, 503)));
  fireEvent.click(screen.getByRole("button", { name: "Sync" }));
  expect(screen.getByRole("alert").textContent).toContain(
    "Detailed activity backfill: failed (503)",
  );
  expect(
    (screen.getByLabelText("Garmin activity ID") as HTMLInputElement).value,
  ).toBe("  12345  ");
  const detail = fetcher.mock.calls.find(
    ([url, init]) => url === "/api/activity-detail" && init?.method === "POST",
  );
  expect(detail?.[1]?.body).toBe('{"garminId":"12345","force":true}');
  expect(
    fetcher.mock.calls.filter(([url]) => url === "/api/sync"),
  ).toHaveLength(1);
});

it.each([
  ["pointer", 1],
  ["keyboard-equivalent", 0],
])(
  "keeps the whole Safety disclosure closed until %s activation without deletion",
  async (_, detail) => {
    const fetcher = setup();
    const dialog = openProfile();
    const summary = within(dialog).getByText("Safety, privacy, and deletion");
    const disclosure = summary.closest("details")!;
    expect(summary.tagName).toBe("SUMMARY");
    expect(disclosure.firstElementChild).toBe(summary);
    expect(disclosure.open).toBe(false);
    const paragraphs = disclosure.querySelectorAll(":scope > p");
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].textContent).toContain("Private AI trainer.");
    expect(paragraphs[1].textContent).toContain("Provider disclosure:");
    expect(paragraphs[1].textContent).toContain(
      "localhost/private loopback only",
    );
    expect(paragraphs[1].textContent).toContain("Garmin credential safety:");
    const actions = within(disclosure).getAllByRole("button");
    expect(actions.map((button) => button.textContent?.trim())).toEqual([
      "Clear chat/profile",
      "Delete imported Garmin data",
    ]);
    for (const element of [...paragraphs, ...actions]) {
      expect(element.closest("details:not([open])")).toBe(disclosure);
      expect(summary.contains(element)).toBe(false);
    }
    summary.focus();
    expect(document.activeElement).toBe(summary);
    fireEvent.click(summary, { detail });
    expect(disclosure.open).toBe(true);
    for (const element of [...paragraphs, ...actions]) {
      expect(element.closest("details:not([open])")).toBeNull();
    }
    const goals = within(dialog).getByLabelText("Goals") as HTMLTextAreaElement;
    await waitFor(() => expect(goals.disabled).toBe(false));
    fireEvent.change(goals, { target: { value: "Unrelated Profile draft" } });
    expect(summary.closest("details")).toBe(disclosure);
    expect(disclosure.open).toBe(true);
    fireEvent.click(summary, { detail });
    expect(disclosure.open).toBe(false);
    expect(document.activeElement).toBe(summary);
    fireEvent.click(summary, { detail });
    expect(disclosure.open).toBe(true);
    closeProfile();
    const reopened = openProfile();
    expect(
      within(reopened)
        .getByText("Safety, privacy, and deletion")
        .closest("details")?.open,
    ).toBe(false);
    expect(
      (within(reopened).getByLabelText("Goals") as HTMLTextAreaElement).value,
    ).toBe("Unrelated Profile draft");
    closeProfile();
    expect(
      fetcher.mock.calls.filter(([url]) => url === "/api/delete"),
    ).toHaveLength(0);
    expect(
      fetcher.mock.calls.every(
        ([, init]) => !init?.method || init.method === "GET",
      ),
    ).toBe(true);
  },
);

it.each([
  [
    "Clear chat/profile",
    "Clear chats and Profile?",
    "Clear chats and Profile",
    "chat-profile",
  ],
  [
    "Delete imported Garmin data",
    "Delete imported Garmin data?",
    "Delete imported Garmin data",
    "garmin-all",
  ],
])(
  "requires explicit confirmation for %s in Profile & data",
  async (label, title, action, scope) => {
    const fetcher = setup();
    const deletions = () =>
      fetcher.mock.calls.filter(([url]) => url === "/api/delete");
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    const dialog = openProfile();
    fireEvent.click(within(dialog).getByText("Safety, privacy, and deletion"));
    const trigger = within(dialog).getByRole("button", { name: label });
    const open = () => {
      fireEvent.click(trigger);
      expect(deletions()).toHaveLength(0);
      return within(dialog).getByRole("region", { name: title });
    };
    const cancel = within(open()).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(within(dialog).queryByRole("region", { name: title })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(deletions()).toHaveLength(0);
    fireEvent.keyDown(within(open()).getByRole("button", { name: "Cancel" }), {
      key: "Escape",
    });
    expect(within(dialog).queryByRole("region", { name: title })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Profile & data" })).toBe(dialog);
    expect(deletions()).toHaveLength(0);
    const confirm = within(open()).getByRole("button", { name: action });
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    expect(deletions()).toEqual([
      [
        "/api/delete",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope }),
        },
      ],
    ]);
    expect(within(dialog).queryByRole("region", { name: title })).toBeNull();
    closeProfile();
  },
);

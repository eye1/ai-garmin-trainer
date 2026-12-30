// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fireEvent, waitFor } from "@testing-library/dom";
import fields from "../src-tauri/ui/settings-fields.json";
const invoke = vi.fn();
const id = "registration_11111111-1111-4111-8111-111111111111";
const otherId = "registration_22222222-2222-4222-8222-222222222222";
const connection = {
  id,
  epoch: 1,
  label: "synthetic@example.invalid · 1",
  state: "connected",
  planEnabled: true,
  disclosed: true,
  models: [
    { slug: "exact-model", displayName: "Account model" },
    { slug: "second-model", displayName: "Second model" },
  ],
};
let connections: (typeof connection)[];
let savedEntries: {
  id: string;
  provider: string;
  modelId: string;
  registrationId?: string;
}[];
let listeners: Record<string, () => void>;
const byId = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const choices = () => [
  ...document.querySelectorAll<HTMLInputElement>("#chatgpt-model input"),
];
const rows = () => [
  ...document.querySelectorAll<HTMLInputElement>("#catalog-chatgpt-rows input"),
];
const choose = (value: string) =>
  fireEvent.click(choices().find((input) => input.value === value)!);
const add = () => fireEvent.click(byId("catalog-chatgpt-add"));
const selectAccount = (value = id) =>
  fireEvent.change(byId("chatgpt-account"), { target: { value } });
async function reload() {
  const before = invoke.mock.calls.filter(
    ([command]) => command === "chatgpt_connections",
  ).length;
  fireEvent.click(byId("cancel"));
  await waitFor(() =>
    expect(
      invoke.mock.calls.filter(([command]) => command === "chatgpt_connections")
        .length,
    ).toBeGreaterThan(before),
  );
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("cancel").disabled).toBe(false),
  );
}
async function openSwitch() {
  fireEvent.click(byId("chatgpt-switch"));
  await waitFor(() =>
    expect(byId("chatgpt-switch-continue").hidden).toBe(false),
  );
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("chatgpt-switch-continue").disabled).toBe(
      false,
    ),
  );
}
beforeEach(async () => {
  document.documentElement.innerHTML = readFileSync(
    "src-tauri/ui/index.html",
    "utf8",
  ).replace(/<script[^>]*>.*?<\/script>/gs, "");
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
      dialog.dispatchEvent(new Event("close"));
    };
  }
  connections = [structuredClone(connection)];
  savedEntries = [];
  listeners = {};
  invoke.mockReset();
  invoke.mockImplementation(async (command, args) => {
    if (command === "read_settings")
      return {
        chatCatalog: {
          version: 1,
          entries: structuredClone(savedEntries),
          defaultEntryId: null,
        },
        revision: "1",
        fields: {
          DATABASE_PATH: "/private/authored.sqlite",
          SUMMARY_MODEL: "unselected",
        },
        keys: {
          OPENAI_API_KEY: "not configured",
          DEEPSEEK_API_KEY: "not configured",
          OPENROUTER_API_KEY: "not configured",
        },
        saved: true,
        running: true,
      };
    if (command === "chatgpt_context") return 0;
    if (command === "chatgpt_connections") return structuredClone(connections);
    if (command === "save_settings") {
      savedEntries = structuredClone(args.input.chatCatalog.entries);
      return { message: "Saved and applied", restartRequired: false };
    }
    if (command === "chatgpt_connect") {
      connections = [{ ...connection, epoch: 2, disclosed: false }];
      return {
        registrationId: id,
        message: "Connected; catalog requires Save",
      };
    }
    if (command === "chatgpt_action" && args.action === "activate") {
      connections = connections.filter(
        (item) => item.id === args.registrationId,
      );
      return "Active connection selected";
    }
    if (command === "chatgpt_action" && args.action === "models") {
      const target = connections.find(
        (item) => item.id === args.registrationId,
      );
      return {
        discovery: { count: target?.models.length ?? 0, changed: false },
      };
    }
    if (command === "chatgpt_action" && args.action === "disclose") {
      connections = connections.map((item) =>
        item.id === args.registrationId ? { ...item, disclosed: true } : item,
      );
      return "Acknowledged";
    }
    return null;
  });
  Object.defineProperty(window, "__TAURI__", {
    configurable: true,
    value: {
      core: { invoke },
      event: {
        listen: vi.fn(async (name, callback) => {
          listeners[name] = callback;
        }),
      },
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ json: async () => fields })),
  );
  window.eval(readFileSync("src-tauri/ui/setup.js", "utf8"));
  await waitFor(() =>
    expect(byId("status").textContent).toContain("Saved settings loaded"),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reuses a sole saved account without signing in or auto-selecting models; providers stay distinct", () => {
  expect(byId("catalog-chatgpt-heading").textContent).toBe(
    "ChatGPT subscription",
  );
  expect(byId("catalog-openai-heading").textContent).toBe("OpenAI API key");
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(id);
  expect(byId("chatgpt-account").closest("label")?.hidden).toBe(true);
  expect(byId("chatgpt-switch").hidden).toBe(false);
  expect(byId("chatgpt-connect").hidden).toBe(true);
  expect(choices().map((input) => input.checked)).toEqual([false, false]);
  expect(choices()[0].closest("label")?.textContent).toBe("Account model");
  expect(byId<HTMLButtonElement>("catalog-chatgpt-add").disabled).toBe(true);
  expect(
    invoke.mock.calls.some(
      ([command]) =>
        command === "chatgpt_action" || command === "chatgpt_connect",
    ),
  ).toBe(false);
});
it("requires explicit choice among multiple saved registrations and preserves same-email labels", async () => {
  connections.push({
    ...connection,
    id: otherId,
    label: "synthetic@example.invalid · 2",
  });
  await reload();
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe("");
  expect(
    [...byId<HTMLSelectElement>("chatgpt-account").options]
      .slice(1)
      .map((option) => option.textContent),
  ).toEqual(["synthetic@example.invalid · 1", "synthetic@example.invalid · 2"]);
  expect(choices()).toHaveLength(0);
  selectAccount();
  expect(choices()).toHaveLength(0);
  fireEvent.click(byId("chatgpt-activate"));
  await waitFor(() => expect(choices()).toHaveLength(2));
  expect(byId("chatgpt-account").closest("label")?.hidden).toBe(true);
});
it("adds several explicit models once in provider order, preserving registration and independent summary choice until Save", async () => {
  choose("second-model");
  choose("exact-model");
  expect(byId("catalog-chatgpt-add").textContent).toBe("Add selected (2)");
  add();
  expect(rows().map((input) => input.value)).toEqual([
    "exact-model",
    "second-model",
  ]);
  expect(rows().every((input) => input.readOnly)).toBe(true);
  expect(choices().every((input) => input.disabled && !input.checked)).toBe(
    true,
  );
  expect(byId<HTMLButtonElement>("catalog-chatgpt-add").disabled).toBe(true);
  expect(
    invoke.mock.calls.some(([command]) => command === "save_settings"),
  ).toBe(false);
  const memory = byId<HTMLSelectElement>("SUMMARY_MODEL");
  const options = [...memory.options].filter((option) =>
    option.textContent?.includes("ChatGPT plan"),
  );
  expect(options).toHaveLength(2);
  expect(JSON.parse(options[0].value)).toMatchObject({
    version: 2,
    registrationId: id,
    provider: "chatgpt",
    modelId: "exact-model",
  });
  expect(memory.value).toBe("unselected");
  fireEvent.submit(byId("settings"));
  await waitFor(() =>
    expect(
      invoke.mock.calls.some(([command]) => command === "save_settings"),
    ).toBe(true),
  );
  const payload = invoke.mock.calls.find(
    ([command]) => command === "save_settings",
  )![1];
  expect(payload.input.chatCatalog.entries).toEqual([
    expect.objectContaining({
      registrationId: id,
      provider: "chatgpt",
      modelId: "exact-model",
    }),
    expect.objectContaining({
      registrationId: id,
      provider: "chatgpt",
      modelId: "second-model",
    }),
  ]);
  expect(payload.input.fields.SUMMARY_MODEL).toBe("unselected");
  expect(JSON.stringify(payload)).not.toMatch(
    /accessToken|refreshToken|clientId/,
  );
});
it("distinguishes saved membership from new and removed drafts through actual Save/reload and window reopen", async () => {
  choose("exact-model");
  add();
  expect(choices()[0].closest("label")?.textContent).toContain(
    "Added — Save pending",
  );
  expect(byId("chatgpt-model-selection").textContent).toBe(
    "0 selected to add.",
  );
  fireEvent.submit(byId("settings"));
  await waitFor(() =>
    expect(choices()[0].closest("label")?.textContent).toContain(
      "Saved in catalog",
    ),
  );
  const saved = structuredClone(savedEntries);
  expect(saved).toHaveLength(1);
  listeners["desktop-settings-closed"]();
  await reload();
  expect(savedEntries).toEqual(saved);
  expect(choices()[0].disabled).toBe(true);
  expect(choices()[0].checked).toBe(false);
  expect(choices()[0].closest("label")?.hidden).toBe(true);
  expect(choices()[1].closest("label")?.hidden).toBe(false);
  expect(byId("chatgpt-model-picker").hidden).toBe(false);
  expect(choices()[0].closest("label")?.textContent).toContain(
    "Saved in catalog",
  );
  choose("second-model");
  expect(byId("chatgpt-model-selection").textContent).toBe(
    "1 selected to add.",
  );
  add();
  expect(choices()[1].closest("label")?.textContent).toContain(
    "Added — Save pending",
  );
  fireEvent.click(document.querySelector("#catalog-chatgpt-rows button")!);
  expect(choices()[0].closest("label")?.textContent).toContain(
    "Removed — Save pending",
  );
  expect(choices()[0].disabled).toBe(false);
  await reload();
  expect(savedEntries).toEqual(saved);
  expect(rows().map((input) => input.value)).toEqual(["exact-model"]);
  expect(choices()[0].closest("label")?.textContent).toContain(
    "Saved in catalog",
  );
  expect(choices()[1].closest("label")?.textContent).toBe("Second model");
  fireEvent.click(document.querySelector("#catalog-chatgpt-rows button")!);
  choose("exact-model");
  add();
  expect(choices()[0].closest("label")?.textContent).toContain(
    "Added — Save pending",
  );
  await reload();
  expect(savedEntries).toEqual(saved);
});
it("hides the add picker when every account model is already in the catalog and restores only removed choices", async () => {
  fireEvent.click(byId("chatgpt-select-all"));
  add();
  expect(choices().every((input) => input.closest("label")?.hidden)).toBe(true);
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
  expect(byId("catalog-chatgpt-add").hidden).toBe(true);
  expect(rows()).toHaveLength(2);
  fireEvent.submit(byId("settings"));
  await waitFor(() => expect(savedEntries).toHaveLength(2));
  await reload();
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
  expect(byId("catalog-chatgpt-add").hidden).toBe(true);
  const saved = structuredClone(savedEntries);
  fireEvent.click(document.querySelector("#catalog-chatgpt-rows button")!);
  expect(byId("chatgpt-model-picker").hidden).toBe(false);
  expect(byId("catalog-chatgpt-add").hidden).toBe(false);
  expect(choices()[0].closest("label")?.hidden).toBe(false);
  expect(choices()[1].closest("label")?.hidden).toBe(true);
  expect(choices()[0].checked).toBe(false);
  await reload();
  expect(savedEntries).toEqual(saved);
  expect(rows()).toHaveLength(2);
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
});
it("select-all and clear use actual checkboxes and cannot add the same pair twice", () => {
  fireEvent.click(byId("chatgpt-select-all"));
  expect(choices().every((input) => input.checked)).toBe(true);
  expect(byId("chatgpt-select-all").textContent).toBe("Clear selection");
  fireEvent.click(byId("chatgpt-select-all"));
  expect(choices().every((input) => !input.checked)).toBe(true);
  choose("exact-model");
  add();
  fireEvent.click(byId("chatgpt-select-all"));
  add();
  add();
  expect(rows()).toHaveLength(2);
  expect(rows().map((input) => input.value)).toEqual([
    "exact-model",
    "second-model",
  ]);
  expect(choices().every((input) => input.disabled)).toBe(true);
});
it("switching the sole connection clears only account model selections and never rebinds saved catalog identities", async () => {
  choose("exact-model");
  add();
  fireEvent.submit(byId("settings"));
  await waitFor(() => expect(savedEntries).toHaveLength(1));
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("chatgpt-switch").disabled).toBe(false),
  );
  const prior = structuredClone(savedEntries[0]);
  choose("second-model");
  await openSwitch();
  selectAccount("new-account");
  invoke.mockImplementationOnce(async (command) => {
    expect(command).toBe("chatgpt_connect");
    connections = [
      {
        ...connection,
        id: otherId,
        models: [{ slug: "exact-model", displayName: "Other account model" }],
      },
    ];
    return {
      registrationId: otherId,
      message: "Replacement active; old records preserved",
    };
  });
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() =>
    expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(otherId),
  );
  expect(byId("chatgpt-account").closest("label")?.hidden).toBe(true);
  expect(choices().map((input) => input.value)).toEqual(["exact-model"]);
  expect(choices().every((input) => !input.checked)).toBe(true);
  expect(savedEntries).toEqual([prior]);
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("chatgpt-models").disabled).toBe(false),
  );
  choose("exact-model");
  add();
  fireEvent.submit(byId("settings"));
  await waitFor(() => expect(savedEntries).toHaveLength(2));
  expect(savedEntries[0]).toEqual(prior);
  expect(
    savedEntries.map((entry) => [entry.registrationId, entry.modelId]),
  ).toEqual([
    [id, "exact-model"],
    [otherId, "exact-model"],
  ]);
  expect(byId<HTMLSelectElement>("SUMMARY_MODEL").value).toBe("unselected");
});
it("reconnect keeps the explicit current registration target instead of creating or silently switching an account", async () => {
  connections = [
    { ...connection, state: "reconnect-required", planEnabled: false },
  ];
  await reload();
  expect(byId("chatgpt-account").closest("label")?.hidden).toBe(true);
  expect(byId("chatgpt-connect").hidden).toBe(false);
  expect(byId("chatgpt-connect").textContent?.trim()).toBe(
    "Continue with ChatGPT",
  );
  expect(byId("chatgpt-connect").querySelector("img")).not.toBeNull();
  fireEvent.click(byId("chatgpt-connect"));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "chatgpt_connect",
      expect.objectContaining({ registrationId: id }),
    ),
  );
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("chatgpt-switch").disabled).toBe(false),
  );
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(id);
  expect(savedEntries).toEqual([]);
});
it("cancelled or failed Switch account leaves the old connection and saved catalog intact", async () => {
  const before = structuredClone(connections);
  await openSwitch();
  invoke.mockImplementationOnce(async () => {
    throw "Sign-in cancelled; previous connection unchanged";
  });
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toContain(
      "previous connection unchanged",
    ),
  );
  expect(connections).toEqual(before);
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(id);
  expect(savedEntries).toEqual([]);
  expect(
    invoke.mock.calls.some(([command]) => command === "save_settings"),
  ).toBe(false);
});
it("over-capacity selection adds nothing rather than partially filling the catalog", async () => {
  savedEntries = Array.from({ length: 31 }, (_, n) => ({
    id: `entry_${n}`,
    provider: "ollama",
    modelId: `authored-${n}`,
  }));
  await reload();
  fireEvent.click(byId("chatgpt-select-all"));
  expect(byId<HTMLButtonElement>("catalog-chatgpt-add").disabled).toBe(true);
  expect(byId("chatgpt-model-selection").textContent).toContain(
    "only 1 catalog slots",
  );
  add();
  expect(rows()).toHaveLength(0);
  choose("second-model");
  add();
  expect(rows()).toHaveLength(1);
  expect(byId("catalog-limit").textContent).toContain("32/32");
  add();
  expect(rows()).toHaveLength(1);
});
it("removal enables an already-added choice again without retaining a hidden selection", () => {
  choose("exact-model");
  add();
  expect(choices()[0].disabled).toBe(true);
  fireEvent.click(document.querySelector("#catalog-chatgpt-rows button")!);
  expect(choices()[0].disabled).toBe(false);
  expect(choices()[0].checked).toBe(false);
  choose("exact-model");
  add();
  expect(rows()).toHaveLength(1);
});
it("Cancel restores saved rows while the batch remains a draft", async () => {
  fireEvent.click(byId("chatgpt-select-all"));
  add();
  expect(rows()).toHaveLength(2);
  await reload();
  expect(rows()).toHaveLength(0);
  expect(savedEntries).toHaveLength(0);
  expect(choices().every((input) => !input.checked)).toBe(true);
});
it("refresh clears removed models without selecting replacements or losing still-eligible selection", async () => {
  choose("exact-model");
  choose("second-model");
  invoke.mockImplementationOnce(async () => {
    connections = [{ ...connection, models: [connection.models[1]] }];
    return { discovery: { count: 1, changed: true } };
  });
  fireEvent.click(byId("chatgpt-models"));
  await waitFor(() => expect(choices()).toHaveLength(1));
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("catalog-chatgpt-add").disabled).toBe(false),
  );
  expect(choices()[0].value).toBe("second-model");
  expect(choices()[0].checked).toBe(true);
});
it("explicit Switch account keeps the old connection while native reused outcome selects an existing unchanged registration", async () => {
  expect(byId("chatgpt-switch").hidden).toBe(false);
  await openSwitch();
  expect(
    invoke.mock.calls.filter(([command]) => command === "chatgpt_connect"),
  ).toHaveLength(0);
  invoke.mockImplementationOnce(async () => ({
    registrationId: id,
    message: "Existing registration reused; credentials unchanged",
  }));
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toContain(
      "Existing registration reused",
    ),
  );
  expect(invoke).toHaveBeenCalledWith("chatgpt_connect", {
    registrationId: id,
    newAccount: false,
    consent: false,
    context: 0,
  });
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(id);
  expect(choices().every((input) => !input.checked)).toBe(true);
  expect(connections).toHaveLength(1);
});
it("shows first-success plan disclosure once with acknowledgment and focus returned to a visible control", async () => {
  await openSwitch();
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() =>
    expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(true),
  );
  expect(document.activeElement).toBe(byId("chatgpt-welcome-dismiss"));
  expect(
    byId("chatgpt-welcome-description").textContent?.replace(/\s+/g, " "),
  ).toContain("plan or credits");
  fireEvent.click(byId("chatgpt-welcome-dismiss"));
  await waitFor(() =>
    expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(false),
  );
  expect(invoke).toHaveBeenCalledWith("chatgpt_action", {
    action: "disclose",
    registrationId: id,
    context: 0,
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(byId("chatgpt-models")),
  );
});
it("reopens the saved-account chooser after Settings closes and invalidates its context", async () => {
  listeners["desktop-settings-closed"]();
  invoke.mockClear();
  listeners["desktop-settings-opened"]?.();
  await waitFor(() =>
    expect(byId<HTMLButtonElement>("chatgpt-switch").disabled).toBe(false),
  );
  await openSwitch();
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "chatgpt_context",
    "chatgpt_connections",
    "chatgpt_connections",
  ]);
  expect(invoke).toHaveBeenLastCalledWith("chatgpt_connections", {
    switching: true,
  });
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(id);
});
it("Switch account starts no authorization until an explicit saved-or-new choice is continued", async () => {
  await openSwitch();
  expect(
    invoke.mock.calls.filter(([command]) => command === "chatgpt_connect"),
  ).toHaveLength(0);
  selectAccount("new-account");
  expect(byId("chatgpt-status").textContent).toContain(
    "creates a connected app",
  );
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("chatgpt_connect", {
      registrationId: null,
      newAccount: true,
      consent: false,
      context: 0,
    }),
  );
});
it("saved recovery choices carry their opaque registration target without exposing credentials or activating on selection", async () => {
  invoke.mockImplementationOnce(async (command, args) => {
    expect(command).toBe("chatgpt_connections");
    expect(args).toEqual({ switching: true });
    return [
      connection,
      {
        ...connection,
        id: otherId,
        label: "Another retained connection · 2",
        state: "unavailable",
        planEnabled: false,
        models: [],
      },
    ];
  });
  await openSwitch();
  selectAccount(otherId);
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
  expect(
    invoke.mock.calls.filter(([command]) => command === "chatgpt_connect"),
  ).toHaveLength(0);
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("chatgpt_connect", {
      registrationId: otherId,
      newAccount: false,
      consent: false,
      context: 0,
    }),
  );
});
it("Back from the chooser restores the active connection without provider actions", async () => {
  await openSwitch();
  selectAccount("new-account");
  fireEvent.click(byId("chatgpt-switch-back"));
  await waitFor(() =>
    expect(byId("chatgpt-switch-continue").hidden).toBe(true),
  );
  expect(byId<HTMLSelectElement>("chatgpt-account").value).toBe(id);
  expect(
    invoke.mock.calls.filter(([command]) => command === "chatgpt_connect"),
  ).toHaveLength(0);
});
it("failed switch-choice discovery cannot fall back to fresh registration", async () => {
  invoke.mockImplementationOnce(async () => {
    throw Error("Unavailable");
  });
  fireEvent.click(byId("chatgpt-switch"));
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toContain(
      "no new registration was started",
    ),
  );
  expect(byId("chatgpt-switch-continue").hidden).toBe(true);
  expect(
    invoke.mock.calls.filter(([command]) => command === "chatgpt_connect"),
  ).toHaveLength(0);
});
it("first connection explicitly declares new registration intent", async () => {
  connections = [];
  await reload();
  fireEvent.click(byId("chatgpt-connect"));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("chatgpt_connect", {
      registrationId: null,
      newAccount: true,
      consent: false,
      context: 0,
    }),
  );
});
it("loads the first model list automatically under the new Settings context", async () => {
  connections = [];
  await reload();
  invoke.mockImplementationOnce(async () => {
    connections = [{ ...connection, epoch: 2, disclosed: false, models: [] }];
    return { registrationId: id, message: "Connection saved." };
  });
  invoke.mockImplementationOnce(async () => 1);
  invoke.mockImplementationOnce(async () => structuredClone(connections));
  invoke.mockImplementationOnce(async (command, args) => {
    expect(command).toBe("chatgpt_action");
    expect(args).toEqual({ action: "models", registrationId: id, context: 1 });
    connections = [{ ...connection, epoch: 3, disclosed: false }];
    return { discovery: { count: 2, changed: true } };
  });
  fireEvent.click(byId("chatgpt-connect"));
  await waitFor(() =>
    expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(true),
  );
  await waitFor(() => expect(choices()).toHaveLength(2));
  expect(choices().every((input) => !input.checked)).toBe(true);
  expect(document.activeElement).toBe(byId("chatgpt-welcome-dismiss"));
  expect(byId("chatgpt-status").textContent).toBe(
    "Connection saved. ChatGPT listed 2 models; 2 new to add. Model list updated.",
  );
  expect(
    invoke.mock.calls.filter(
      ([command, args]) =>
        command === "chatgpt_action" && args.action === "models",
    ),
  ).toHaveLength(1);
});
it.each([
  {
    count: 2,
    alreadyAdded: false,
    outcome: "ChatGPT listed 2 models; 2 new to add. Model list unchanged.",
  },
  {
    count: 2,
    alreadyAdded: true,
    outcome:
      "ChatGPT listed 2 models; all are already in your catalog. Model list unchanged.",
  },
  {
    count: 0,
    alreadyAdded: false,
    outcome: "ChatGPT returned no listable models. Model list updated.",
  },
])(
  "distinguishes Refresh outcomes: $outcome",
  async ({ count, alreadyAdded, outcome }) => {
    if (alreadyAdded) {
      savedEntries = connection.models.map(({ slug }, index) => ({
        id: `entry_authored_${index}`,
        provider: "chatgpt",
        registrationId: id,
        modelId: slug,
      }));
      await reload();
    }
    invoke.mockImplementationOnce(async () => {
      connections = [
        { ...connection, models: connection.models.slice(0, count) },
      ];
      return { discovery: { count, changed: count !== 2 } };
    });
    fireEvent.click(byId("chatgpt-models"));
    expect(byId("chatgpt-status").textContent).toContain(
      "Loading ChatGPT models",
    );
    await waitFor(() =>
      expect(byId("chatgpt-status").textContent).toBe(outcome),
    );
    expect(byId("chatgpt-model-picker").hidden).toBe(
      alreadyAdded || count === 0,
    );
  },
);
it.each([
  "Outbeat couldn't reach ChatGPT to load models. Check your internet connection and try again. Your saved connection was kept.",
  "ChatGPT has received too many requests. Wait a while, then try Refresh models again. Your saved connection was kept.",
  "The ChatGPT connection changed while loading models. Reopen Settings before trying again.",
])(
  "Refresh shows the native refusal without clearing prior models: %s",
  async (reason) => {
    invoke.mockRejectedValueOnce(reason);
    fireEvent.click(byId("chatgpt-models"));
    await waitFor(() =>
      expect(byId("chatgpt-status").textContent).toBe(reason),
    );
    expect(choices()).toHaveLength(2);
  },
);
it("explains why Refresh cannot run if Settings loses its context", () => {
  listeners["desktop-settings-closed"]();
  invoke.mockClear();
  fireEvent.click(byId("chatgpt-models"));
  expect(byId("chatgpt-status").textContent).toContain(
    "Connection status unavailable. Reopen Settings.",
  );
  expect(invoke).not.toHaveBeenCalled();
  expect(byId<HTMLButtonElement>("chatgpt-models").disabled).toBe(true);
});
it("keeps sign-in and the catalog when automatic discovery fails and accepts welcome dismissal while loading", async () => {
  const entry = {
    id: "entry_saved",
    provider: "chatgpt",
    registrationId: id,
    modelId: "exact-model",
  };
  savedEntries = [entry];
  connections = [
    { ...connection, state: "reconnect-required", planEnabled: false },
  ];
  await reload();
  const connected = { ...connection, epoch: 2, disclosed: false, models: [] };
  let rejectLoad: (reason: string) => void = () => {};
  invoke.mockImplementationOnce(async () => {
    connections = [connected];
    return { registrationId: id, message: "Connection saved." };
  });
  invoke.mockImplementationOnce(async () => 1);
  invoke.mockImplementationOnce(async () => structuredClone(connections));
  invoke.mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectLoad = reject;
      }),
  );
  fireEvent.click(byId("chatgpt-connect"));
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toContain(
      "Loading ChatGPT models",
    ),
  );
  expect(byId<HTMLButtonElement>("chatgpt-models").disabled).toBe(true);
  expect(byId<HTMLButtonElement>("cancel").disabled).toBe(false);
  expect(document.activeElement).toBe(byId("chatgpt-welcome-dismiss"));
  fireEvent.click(byId("chatgpt-welcome-dismiss"));
  expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(false);
  rejectLoad(
    "Outbeat couldn't reach ChatGPT to load models. Check your internet connection and try again. Your saved connection was kept.",
  );
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toContain(
      "Connection saved. Outbeat couldn't reach ChatGPT to load models.",
    ),
  );
  expect(byId("chatgpt-connect").hidden).toBe(true);
  expect(rows().map((row) => row.value)).toEqual([entry.modelId]);
  expect(savedEntries).toEqual([entry]);
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
  expect(document.activeElement).toBe(byId("chatgpt-models"));
});
it("ignores a late automatic discovery outcome after Settings closes", async () => {
  connections = [];
  await reload();
  let finish: (value: unknown) => void = () => {};
  invoke.mockImplementationOnce(async () => {
    connections = [{ ...connection, models: [] }];
    return { registrationId: id, message: "Connection saved." };
  });
  invoke.mockImplementationOnce(async () => 1);
  invoke.mockImplementationOnce(async () => structuredClone(connections));
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(byId("chatgpt-connect"));
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toContain(
      "Loading ChatGPT models",
    ),
  );
  listeners["desktop-settings-closed"]();
  const calls = invoke.mock.calls.length;
  finish({ discovery: { count: 2, changed: true } });
  await Promise.resolve();
  await Promise.resolve();
  expect(invoke.mock.calls).toHaveLength(calls);
  expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(false);
  expect(choices()).toHaveLength(0);
});
it("identity-only state cannot add models and asks for plan consent only by explicit action", async () => {
  connections = [
    { ...connection, state: "identity-only", planEnabled: false, models: [] },
  ];
  await reload();
  expect(byId("chatgpt-status").textContent).toContain(
    "plan permission required",
  );
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
  expect(byId<HTMLButtonElement>("catalog-chatgpt-add").disabled).toBe(true);
  expect(byId("chatgpt-consent").hidden).toBe(false);
  fireEvent.click(byId("chatgpt-consent"));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("chatgpt_connect", {
      registrationId: id,
      newAccount: false,
      consent: true,
      context: 0,
    }),
  );
});
it("does not load models after sign-in without plan permission", async () => {
  connections = [];
  await reload();
  invoke.mockClear();
  invoke.mockImplementationOnce(async () => {
    connections = [
      { ...connection, state: "identity-only", planEnabled: false, models: [] },
    ];
    return { registrationId: id, message: "Connection saved." };
  });
  fireEvent.click(byId("chatgpt-connect"));
  await waitFor(() =>
    expect(byId("chatgpt-status").textContent).toBe(
      "Connection saved. Models not loaded. Enable plan permission first.",
    ),
  );
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "chatgpt_connect",
    "chatgpt_context",
    "chatgpt_connections",
  ]);
  expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(false);
  expect(byId("chatgpt-model-picker").hidden).toBe(true);
});
it("a closed Settings window cannot show a late sign-in or select a late reused registration", async () => {
  await openSwitch();
  let finish: (value: unknown) => void = () => {};
  invoke.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(byId("chatgpt-switch-continue"));
  await waitFor(() => expect(byId("chatgpt-cancel").hidden).toBe(false));
  listeners["desktop-settings-closed"]();
  finish({ registrationId: id, message: "Late result" });
  await Promise.resolve();
  await Promise.resolve();
  expect(byId<HTMLDialogElement>("chatgpt-welcome").open).toBe(false);
  expect(byId("chatgpt-status").textContent).not.toBe("Late result");
});

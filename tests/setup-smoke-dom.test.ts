// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/dom";
import fields from "../src-tauri/ui/settings-fields.json";
import { legacyChatCatalog } from "../src/lib/model-settings/catalog";

const invoke = vi.fn();
const controller = window as typeof window & {
  __trainerSetupSmoke: (action: unknown) => Record<string, boolean>;
  __trainerSetupSmokeRestore: () => void;
};
beforeEach(async () => {
  document.documentElement.innerHTML = readFileSync(
    "src-tauri/ui/index.html",
    "utf8",
  ).replace(/<script[^>]*>.*?<\/script>/gs, "");
  const dialog = document.getElementById(
    "restart-required",
  ) as HTMLDialogElement;
  dialog.showModal = vi.fn(() => {
    dialog.open = true;
  });
  dialog.close = vi.fn(() => {
    dialog.open = false;
    dialog.dispatchEvent(new Event("close"));
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [{ width: 10 }] as unknown as DOMRectList,
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, 300, 45),
  );
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ json: async () => fields })),
  );
  Object.defineProperty(window, "__TAURI__", {
    configurable: true,
    value: { core: { invoke }, event: { listen: vi.fn(async () => {}) } },
  });
  invoke.mockReset();
  invoke.mockImplementation(async (command) => {
    if (command === "chatgpt_context") return 0;
    if (command === "read_settings")
      return {
        revision: "synthetic-revision",
        chatCatalog: (() => {
          const catalog = legacyChatCatalog(
            { AI_PROVIDER: "ollama" },
            { openai: false, deepseek: false },
          );
          return {
            ...catalog,
            entries: catalog.entries.map((entry) => ({
              ...entry,
              displayName: "Synthetic model",
            })),
          };
        })(),
        fields: {
          DATABASE_PATH: "/private/run/trainer.sqlite",
          AI_PROVIDER: "ollama",
          GARMIN_HISTORY_START_DATE: "2024-01-01",
        },
        keys: {
          OPENAI_API_KEY: "not configured",
          DEEPSEEK_API_KEY: "not configured",
          OPENROUTER_API_KEY: "not configured",
          ANTHROPIC_API_KEY: "not configured",
        },
        garmin: "not configured",
        saved: true,
        running: true,
      };
    if (command === "read_onboarding") return { eligible: false };
    if (command === "save_settings")
      return {
        message:
          "Settings committed. Live fields applied for subsequent operations; captured work is unchanged.",
        restartRequired: false,
      };
    return "";
  });
  window.eval(readFileSync("src-tauri/ui/setup.js", "utf8"));
  window.eval(readFileSync("src-tauri/debug/capture-mask.js", "utf8"));
  window.eval(readFileSync("src-tauri/debug/setup-smoke.js", "utf8"));
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").ready).toBe(true),
  );
});
afterEach(() => {
  controller.__trainerSetupSmokeRestore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function chatgptFixture() {
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) =>
    command === "chatgpt_connections"
      ? [
          {
            id: "registration_11111111-1111-4111-8111-111111111111",
            epoch: 1,
            label: "synthetic@example.invalid · 1",
            state: "connected",
            planEnabled: true,
            disclosed: true,
            models: [
              {
                slug: "synthetic/chatgpt:one",
                displayName: "Authored model one",
              },
              {
                slug: "synthetic/chatgpt:three",
                displayName: "Authored model three",
              },
            ],
          },
        ]
      : original(command, args),
  );
  document.getElementById("cancel")!.click();
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").chatgptReady).toBe(true),
  );
}
it("finite switch presentation captures only saved-versus-new intent and Back without authorization", async () => {
  await chatgptFixture();
  expect(controller.__trainerSetupSmoke("chatgptSwitch").ok).toBe(true);
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").chatgptChoosing).toBe(
      true,
    ),
  );
  for (const action of ["captureChatgptWide", "captureChatgptNarrow"]) {
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    controller.__trainerSetupSmokeRestore();
  }
  expect(controller.__trainerSetupSmoke("chatgptNew").ok).toBe(true);
  expect(document.getElementById("chatgpt-status")!.textContent).toContain(
    "creates a connected app",
  );
  for (const action of ["captureChatgptWide", "captureChatgptNarrow"]) {
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    controller.__trainerSetupSmokeRestore();
  }
  expect(controller.__trainerSetupSmoke("chatgptSwitchBack").ok).toBe(true);
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").chatgptChoosing).toBe(
      false,
    ),
  );
  expect(controller.__trainerSetupSmoke("observe").chatgptReady).toBe(true);
  expect(
    invoke.mock.calls.some(([command]) =>
      ["chatgpt_connect", "chatgpt_action", "save_settings"].includes(command),
    ),
  ).toBe(false);
});
it.each(["chatgptSwitch", "chatgptNew", "chatgptSwitchBack"])(
  "%s refuses absent or wrong fictional state",
  (action) => {
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
  },
);
it("switch capture refuses unknown labels and restores private styles", async () => {
  await chatgptFixture();
  controller.__trainerSetupSmoke("chatgptSwitch");
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").chatgptChoosing).toBe(
      true,
    ),
  );
  document.getElementById("chatgpt-account-label")!.textContent =
    "private-unit-sentinel";
  expect(controller.__trainerSetupSmoke("captureChatgptWide").ok).toBe(false);
  expect(document.body.style.visibility).not.toBe("hidden");
});
it("closed ChatGPT presentation exercises actual account/model/draft controls without auth or Save, then resets", async () => {
  await chatgptFixture();
  const before = document.querySelectorAll(".catalog-row").length;
  expect(controller.__trainerSetupSmoke("chatgptExercise")).toMatchObject({
    ok: true,
    chatgptReady: true,
    chatgptExercised: true,
  });
  expect(document.querySelectorAll(".catalog-row").length).toBe(before + 2);
  expect(
    [
      ...document.querySelectorAll<HTMLInputElement>("#chatgpt-model input"),
    ].every((input) => !input.checked && input.disabled),
  ).toBe(true);
  expect(
    [
      ...document.querySelectorAll<HTMLInputElement>(
        "#catalog-chatgpt-rows input",
      ),
    ].map((input) => input.value),
  ).toEqual(["synthetic/chatgpt:one", "synthetic/chatgpt:three"]);
  expect(controller.__trainerSetupSmoke("chatgptReset")).toMatchObject({
    ok: true,
    chatgptReady: true,
    chatgptExercised: false,
  });
  expect(document.querySelectorAll(".catalog-row").length).toBe(before);
  expect(
    invoke.mock.calls.some(([command]) =>
      ["chatgpt_connect", "chatgpt_action", "save_settings"].includes(command),
    ),
  ).toBe(false);
});
it.each(["captureChatgptWide", "captureChatgptNarrow"])(
  "%s reveals only exact fictional/static nodes and restores all private styles",
  async (action) => {
    await chatgptFixture();
    const privateNode = document.createElement("div");
    privateNode.textContent = "private-unit-sentinel";
    privateNode.style.color = "red";
    document.body.append(privateNode);
    const original = privateNode.style.cssText;
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    expect(getComputedStyle(privateNode).visibility).toBe("hidden");
    controller.__trainerSetupSmokeRestore();
    expect(privateNode.style.cssText).toBe(original);
    expect(controller.__trainerSetupSmoke("chatgptExercise").ok).toBe(true);
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    expect(
      getComputedStyle(document.getElementById("chatgpt-status")!).visibility,
    ).toBe("visible");
    controller.__trainerSetupSmokeRestore();
    expect(privateNode.style.cssText).toBe(original);
  },
);
it("finite narrow batch-row framing requires exact rows and restores masks without revealing account controls", async () => {
  await chatgptFixture();
  expect(controller.__trainerSetupSmoke("captureChatgptRowsNarrow").ok).toBe(
    false,
  );
  expect(controller.__trainerSetupSmoke("chatgptExercise").ok).toBe(true);
  expect(controller.__trainerSetupSmoke("captureChatgptRowsNarrow").ok).toBe(
    true,
  );
  expect(
    getComputedStyle(document.getElementById("chatgpt-status")!).visibility,
  ).toBe("hidden");
  expect(
    getComputedStyle(document.querySelector("#catalog-chatgpt-rows input")!)
      .visibility,
  ).toBe("visible");
  controller.__trainerSetupSmokeRestore();
  vi.spyOn(
    document.querySelector("#catalog-chatgpt-rows input")!,
    "getBoundingClientRect",
  ).mockReturnValue(new DOMRect(-1, 24, 300, 45));
  expect(controller.__trainerSetupSmoke("captureChatgptRowsNarrow").ok).toBe(
    false,
  );
});
it.each(["option", "status", "unknown-child", "overflow"])(
  "ChatGPT capture refuses %s drift and restores masks without invoking private actions",
  async (fault) => {
    await chatgptFixture();
    const root = document.getElementById("catalog-chatgpt")!;
    if (fault === "option")
      (
        document.getElementById("chatgpt-account") as HTMLSelectElement
      ).options[1].textContent = "private-unit-sentinel";
    if (fault === "status")
      document.getElementById("chatgpt-status")!.textContent =
        "private-unit-sentinel";
    if (fault === "unknown-child") root.append(document.createElement("p"));
    if (fault === "overflow")
      vi.spyOn(
        document.getElementById("chatgpt-switch")!,
        "getBoundingClientRect",
      ).mockReturnValue(new DOMRect(-1, 24, 300, 45));
    const before = root.style.cssText;
    expect(controller.__trainerSetupSmoke("captureChatgptWide").ok).toBe(false);
    expect(root.style.cssText).toBe(before);
    expect(
      invoke.mock.calls.some(([command]) =>
        ["chatgpt_connect", "chatgpt_action", "save_settings"].includes(
          command,
        ),
      ),
    ).toBe(false);
  },
);
it.each([
  "checkbox-text",
  "checkbox-value",
  "checkbox-raw-text",
  "row-raw-text",
  "selection",
])(
  "ChatGPT batch capture refuses %s drift without leaking or invoking private actions",
  async (fault) => {
    await chatgptFixture();
    expect(controller.__trainerSetupSmoke("chatgptExercise").ok).toBe(true);
    const checkbox = document.querySelector<HTMLInputElement>(
      "#chatgpt-model input",
    )!;
    const label = checkbox.closest("label")!;
    if (fault === "checkbox-text")
      label.querySelector("span")!.firstChild!.textContent =
        "private-unit-sentinel";
    if (fault === "checkbox-value") checkbox.value = "private-unit-sentinel";
    if (fault === "checkbox-raw-text") label.append("private-unit-sentinel");
    if (fault === "row-raw-text")
      document
        .querySelector("#catalog-chatgpt-rows label")!
        .append("private-unit-sentinel");
    if (fault === "selection") checkbox.checked = true;
    for (const action of [
      "captureChatgptWide",
      "captureChatgptNarrow",
      "captureChatgptRowsNarrow",
    ]) {
      expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
      controller.__trainerSetupSmokeRestore();
    }
    expect(
      invoke.mock.calls.some(([command]) =>
        ["chatgpt_connect", "chatgpt_action", "save_settings"].includes(
          command,
        ),
      ),
    ).toBe(false);
  },
);
it("ChatGPT controller refuses absent metadata and arbitrary values/actions", () => {
  expect(controller.__trainerSetupSmoke("chatgptExercise").ok).toBe(false);
  expect(
    controller.__trainerSetupSmoke({
      action: "chatgptExercise",
      value: "private",
    }).ok,
  ).toBe(false);
  expect(controller.__trainerSetupSmoke("chatgptSignIn").ok).toBe(false);
});

it.each(["configured", "not configured"])(
  "presents one exact scalar/catalog match with explicit Save-only binding (%s key), no render writes, and cancel/reload safety",
  async (key) => {
    const original = invoke.getMockImplementation()!;
    let saved = "gpt-6-luna";
    let entryModel = "gpt-6-luna";
    const submitted: string[] = [];
    invoke.mockImplementation(async (command, args) => {
      const result = await original(command, args);
      if (command === "read_settings")
        return {
          ...result,
          fields: { ...result.fields, SUMMARY_MODEL: saved },
          keys: { ...result.keys, OPENAI_API_KEY: key },
          chatCatalog: {
            version: 1,
            entries: [
              { id: "exact_luna", provider: "openai", modelId: entryModel },
            ],
          },
        };
      if (command === "save_settings") {
        submitted.push(args.input.fields.SUMMARY_MODEL);
        saved = args.input.fields.SUMMARY_MODEL;
      }
      return result;
    });
    controller.__trainerSetupSmoke("cancel");
    const select = document.getElementById(
      "SUMMARY_MODEL",
    ) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("gpt-6-luna"));
    const luna = [...select.options].filter((o) =>
      o.textContent?.includes("gpt-6-luna"),
    );
    expect(luna).toHaveLength(1);
    expect(luna[0].textContent).not.toContain("legacy");
    if (key === "not configured")
      expect(luna[0].textContent).toContain("key unavailable");
    expect(submitted).toEqual([]);
    controller.__trainerSetupSmoke("save");
    await waitFor(() => expect(submitted).toEqual(["gpt-6-luna"]));
    const bind = document.getElementById(
      "memory-bind-catalog",
    ) as HTMLButtonElement;
    await waitFor(() => expect(bind.disabled).toBe(false));
    bind.click();
    expect(JSON.parse(select.value)).toEqual({
      version: 1,
      entryId: "exact_luna",
      provider: "openai",
      modelId: "gpt-6-luna",
    });
    expect(submitted).toHaveLength(1);
    controller.__trainerSetupSmoke("cancel");
    await waitFor(() => expect(select.value).toBe("gpt-6-luna"));
    bind.click();
    controller.__trainerSetupSmoke("save");
    await waitFor(() => expect(submitted).toHaveLength(2));
    expect(JSON.parse(saved).entryId).toBe("exact_luna");
    entryModel = "gpt-6-luna-different";
    controller.__trainerSetupSmoke("cancel");
    await waitFor(() =>
      expect(select.selectedOptions[0].textContent).toContain(
        "unavailable; reselect explicitly",
      ),
    );
    expect(select.value).toBe(saved);
    expect(bind.hidden).toBe(true);
    expect(submitted).toHaveLength(2);
  },
);
it("drives only actual Connect/Back/cancel/Save controls without entering a key", async () => {
  expect(controller.__trainerSetupSmoke("observe")).toMatchObject({
    notConnected: true,
    manualControlsAbsent: true,
    formVisible: false,
  });
  expect(controller.__trainerSetupSmoke("later").ok).toBe(false);
  expect(controller.__trainerSetupSmoke("connect").formVisible).toBe(true);
  expect(document.getElementById("connect-later")?.textContent).toBe(
    "Back — keep saved connection",
  );
  expect(controller.__trainerSetupSmoke("later").formVisible).toBe(false);
  expect(controller.__trainerSetupSmoke("later").ok).toBe(false);
  expect(controller.__trainerSetupSmoke("cancel").ok).toBe(true);
  await waitFor(() =>
    expect(document.getElementById("status")?.textContent).toContain(
      "Edits cancelled",
    ),
  );
  expect(controller.__trainerSetupSmoke("save").ok).toBe(true);
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").liveApplied).toBe(true),
  );
  const commands = invoke.mock.calls.map(([command]) => command);
  expect(commands).toContain("save_settings");
  expect(
    commands.some((name) =>
      [
        "open_garmin_key_page",
        "choose_path",
        "finish_onboarding",
        "adopt_provider_settings",
      ].includes(name),
    ),
  ).toBe(false);
});
it.each(["liveCatalog", "liveRotate", "liveClear", "liveEmpty"])(
  "uses only fixed synthetic %s form presets and never returns values",
  async (action) => {
    if (action === "liveClear" || action === "liveEmpty") {
      const previous = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command, args) => {
        const result = await previous(command, args);
        return command === "read_settings"
          ? {
              ...result,
              keys: {
                OPENAI_API_KEY: "configured",
                DEEPSEEK_API_KEY: "configured",
                OPENROUTER_API_KEY: "configured",
                ANTHROPIC_API_KEY: "configured",
              },
            }
          : result;
      });
      controller.__trainerSetupSmoke("cancel");
      await waitFor(() =>
        expect(
          document.getElementById("OPENAI_API_KEY-status")?.textContent,
        ).toBe("Configured — saved key hidden"),
      );
    }
    let submitted: Record<string, unknown> | undefined;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings") submitted = structuredClone(args.input);
      return original(command, args);
    });
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    expect(invoke.mock.calls.some(([name]) => name === "save_settings")).toBe(
      false,
    );
    expect(controller.__trainerSetupSmoke("save").ok).toBe(true);
    await waitFor(() =>
      expect(controller.__trainerSetupSmoke("observe").liveApplied).toBe(true),
    );
    const payload = submitted as {
      chatCatalog: {
        entries: Array<{ provider: string; modelId: string }>;
        defaultEntryId: string | null;
      };
      fields: Record<string, string>;
      keys: Record<string, unknown>;
    };
    if (action === "liveCatalog") {
      expect(
        payload.chatCatalog.entries.find(
          (entry: { provider: string }) => entry.provider === "openai",
        )?.modelId,
      ).toBe("Synthetic/Live:one");
      expect(payload.chatCatalog.defaultEntryId).toBeNull();
      expect(document.getElementById("catalog-default")).toBeNull();
    }
    if (action === "liveRotate")
      expect(payload.fields.SUMMARY_CHAR_LIMIT).toBe("7000");
    for (const slot of [
      "OPENAI_API_KEY",
      "DEEPSEEK_API_KEY",
      "OPENROUTER_API_KEY",
      "ANTHROPIC_API_KEY",
    ]) {
      expect(payload.keys[slot]).toEqual(
        action === "liveClear" || action === "liveEmpty"
          ? { intent: "clear" }
          : {
              intent: "replace",
              value: `T0257-synthetic-${slot}-${action === "liveCatalog" ? "one" : "two"}`,
            },
      );
    }
    if (action === "liveClear")
      expect(payload.chatCatalog.entries).toHaveLength(3);
    if (action === "liveEmpty")
      expect(payload.chatCatalog.entries).toHaveLength(0);
    expect(
      JSON.stringify(controller.__trainerSetupSmoke("observe")),
    ).not.toMatch(/synthetic|API_KEY|sqlite|Live:one/);
    expect(controller.__trainerSetupSmoke("captureLive").ok).toBe(true);
    expect(
      getComputedStyle(document.getElementById("status")!).visibility,
    ).toBe("visible");
    expect(
      getComputedStyle(document.getElementById("OPENAI_API_KEY")!).visibility,
    ).toBe("hidden");
    controller.__trainerSetupSmokeRestore();
    document.getElementById("status")!.textContent += " private-sentinel";
    expect(controller.__trainerSetupSmoke("captureLive")).toMatchObject({
      ok: false,
      captureFeedbackRejected: true,
      captureMaskRejected: false,
    });
  },
);

async function openRestart(warning: string | null = null, restart = true) {
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) =>
    command === "save_settings"
      ? {
          message:
            "Settings committed. Live fields applied for subsequent operations; captured work is unchanged.",
          restartRequired: restart,
          warning,
        }
      : original(command, args),
  );
  controller.__trainerSetupSmoke("save");
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").restartFocused).toBe(true),
  );
}
it.each(["restartDismiss", "restartEscape"])(
  "observes finite modal focus, contains Tab and %s without Save replay",
  async (action) => {
    expect(controller.__trainerSetupSmoke("restartChange").ok).toBe(true);
    expect(
      (document.getElementById("SUMMARY_CHAR_LIMIT") as HTMLInputElement).value,
    ).toBe("7000");
    expect(controller.__trainerSetupSmoke("restartRestore").ok).toBe(true);
    await openRestart();
    expect(controller.__trainerSetupSmoke("restartTab").restartFocused).toBe(
      true,
    );
    expect(controller.__trainerSetupSmoke("save").ok).toBe(false);
    expect(controller.__trainerSetupSmoke(action)).toMatchObject({
      restartVisible: false,
      saveFocused: true,
    });
    expect(
      invoke.mock.calls.filter(([name]) => name === "save_settings"),
    ).toHaveLength(1);
  },
);
it.each(["captureRestartWide", "captureRestartNarrow"])(
  "masks %s to exact static modal nodes and restores on expiry",
  async (action) => {
    await openRestart();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, 300, 45),
    );
    vi.useFakeTimers();
    try {
      expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
      for (const el of document.body.querySelectorAll("*"))
        if (el instanceof HTMLElement)
          expect(getComputedStyle(el).visibility).toBe(
            [
              "restart-required",
              "restart-heading",
              "restart-description",
              "restart-dismiss",
            ].includes(el.id)
              ? "visible"
              : "hidden",
          );
      vi.advanceTimersByTime(5000);
      for (const el of document.body.querySelectorAll("*"))
        expect((el as HTMLElement).style.cssText).toBe("");
    } finally {
      vi.useRealTimers();
    }
  },
);
const warningText =
  "Saved; live fields not applied. Reload to reconcile, or explicitly quit/reopen; no automatic retry.";
it.each([
  ["warning only", false, ["restart-heading", "save-warning"]],
  [
    "restart and warning",
    true,
    ["restart-heading", "restart-description", "save-warning"],
  ],
])(
  "observes and masks the %s notice to exact fixed nodes",
  async (_label, restart, revealed) => {
    await openRestart(warningText, restart);
    expect(controller.__trainerSetupSmoke("observe")).toMatchObject({
      restartVisible: true,
      restartCopyVisible: restart,
      warningVisible: true,
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, 300, 45),
    );
    vi.useFakeTimers();
    try {
      expect(controller.__trainerSetupSmoke("captureRestartWide").ok).toBe(
        true,
      );
      for (const el of document.body.querySelectorAll("*"))
        if (el instanceof HTMLElement)
          expect(getComputedStyle(el).visibility).toBe(
            ["restart-required", "restart-dismiss", ...revealed].includes(el.id)
              ? "visible"
              : "hidden",
          );
      vi.advanceTimersByTime(5000);
      for (const el of document.body.querySelectorAll("*"))
        expect((el as HTMLElement).style.cssText).toBe("");
    } finally {
      vi.useRealTimers();
    }
  },
);
it("refuses to capture a warning that is not a fixed native sentence", async () => {
  await openRestart("private-sentinel database detail", false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, 300, 45),
  );
  expect(controller.__trainerSetupSmoke("captureRestartWide").ok).toBe(false);
  for (const el of document.body.querySelectorAll("*"))
    expect((el as HTMLElement).style.cssText).toBe("");
});
it.each(["private-copy", "nested", "overflow", "ineffective-mask", "focus"])(
  "refuses modal capture on %s and restores all styles",
  async (fault) => {
    await openRestart();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, fault === "overflow" ? 2000 : 300, 45),
    );
    if (fault === "private-copy")
      document.getElementById("restart-description")!.textContent +=
        " private-sentinel";
    if (fault === "nested")
      document
        .getElementById("restart-required")!
        .append(document.createElement("input"));
    if (fault === "focus") document.getElementById("save")!.focus();
    if (fault === "ineffective-mask") {
      const original = window.getComputedStyle.bind(window);
      vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
        el.id === "DATABASE_PATH"
          ? new Proxy(original(el, pseudo), {
              get(target, key) {
                return key === "visibility"
                  ? "visible"
                  : Reflect.get(target, key);
              },
            })
          : original(el, pseudo),
      );
    }
    expect(controller.__trainerSetupSmoke("captureRestartWide").ok).toBe(false);
    for (const el of document.body.querySelectorAll("*"))
      expect((el as HTMLElement).style.cssText).toBe("");
    expect(
      JSON.stringify(controller.__trainerSetupSmoke("observe")),
    ).not.toMatch(/private-sentinel|sqlite|API_KEY/);
  },
);
it("positions live feedback after releasing retained Save focus and refuses overflow", async () => {
  controller.__trainerSetupSmoke("save");
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").liveApplied).toBe(true),
  );
  document.getElementById("save")!.focus();
  expect(controller.__trainerSetupSmoke("captureLive").ok).toBe(true);
  expect(document.activeElement).not.toBe(document.getElementById("save"));
  controller.__trainerSetupSmokeRestore();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, -500, 300, 45),
  );
  expect(controller.__trainerSetupSmoke("captureLive").ok).toBe(false);
  for (const el of document.body.querySelectorAll("*"))
    expect((el as HTMLElement).style.cssText).toBe("");
});
it("accepts non-rendered closed-dialog visibility caching but refuses any rendered mask leak", async () => {
  controller.__trainerSetupSmoke("save");
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").liveApplied).toBe(true),
  );
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
    el.id === "restart-description"
      ? new Proxy(original(el, pseudo), {
          get(target, key) {
            return key === "visibility" ? "visible" : Reflect.get(target, key);
          },
        })
      : original(el, pseudo),
  );
  const rects = vi.spyOn(HTMLElement.prototype, "getClientRects");
  rects.mockImplementation(function (this: HTMLElement) {
    return (this.closest("dialog:not([open])")
      ? []
      : [{ width: 10 }]) as unknown as DOMRectList;
  });
  expect(controller.__trainerSetupSmoke("captureLive").ok).toBe(true);
  controller.__trainerSetupSmokeRestore();
  rects.mockImplementation(() => [{ width: 10 }] as unknown as DOMRectList);
  expect(controller.__trainerSetupSmoke("captureLive")).toMatchObject({
    ok: false,
    captureMaskRejected: true,
  });
  for (const el of document.body.querySelectorAll("*"))
    expect((el as HTMLElement).style.cssText).toBe("");
});
it("provider capture tolerates only non-rendered cached visibility and still rejects rendered leaks", async () => {
  await chatgptFixture();
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(true);
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
    el.id === "chatgpt-account-label"
      ? new Proxy(original(el, pseudo), {
          get(target, key) {
            return key === "visibility" ? "visible" : Reflect.get(target, key);
          },
        })
      : original(el, pseudo),
  );
  const rects = vi.spyOn(HTMLElement.prototype, "getClientRects");
  rects.mockImplementation(function (this: HTMLElement) {
    return (this.closest("[hidden]")
      ? []
      : [{ width: 10 }]) as unknown as DOMRectList;
  });
  expect(controller.__trainerSetupSmoke("captureOpenai").ok).toBe(true);
  controller.__trainerSetupSmokeRestore();
  rects.mockImplementation(() => [{ width: 10 }] as unknown as DOMRectList);
  expect(controller.__trainerSetupSmoke("captureOpenai")).toMatchObject({
    ok: false,
    captureMaskRejected: true,
  });
  expect(document.getElementById("chatgpt-account-label")!.style.cssText).toBe(
    "",
  );
});
it("refuses private/arbitrary actions and never reads secrets, paths or copied text back", () => {
  for (const id of ["OPENAI_API_KEY", "DATABASE_PATH"])
    (document.getElementById(id) as HTMLInputElement).value =
      "private-sentinel";
  invoke.mockClear();
  for (const action of [
    "auth",
    "email",
    "mfa",
    "input",
    "picker",
    "finish",
    "eval",
    { target: "password" },
  ])
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  expect(JSON.stringify(controller.__trainerSetupSmoke("observe"))).not.toMatch(
    /private-sentinel|trainer.sqlite|provider-key/,
  );
  expect(controller.__trainerSetupSmoke("capture").ok).toBe(true);
  for (const id of ["DATABASE_PATH", "OPENAI_API_KEY", "GARMIN_API_KEY-status"])
    expect(getComputedStyle(document.getElementById(id)!).visibility).toBe(
      "hidden",
    );
  (document.getElementById("GARMIN_API_KEY") as HTMLInputElement).value =
    "private-sentinel";
  controller.__trainerSetupSmokeRestore();
  expect(controller.__trainerSetupSmoke("capture").ok).toBe(false);
  (document.getElementById("GARMIN_API_KEY") as HTMLInputElement).value = "";
  expect(
    getComputedStyle(document.getElementById("garmin-fields")!).position,
  ).not.toBe("fixed");
  controller.__trainerSetupSmokeRestore();
  expect(
    (document.getElementById("DATABASE_PATH") as HTMLElement).style.cssText,
  ).toBe("");
});
it.each(["capture", "captureWide", "captureNarrow"])(
  "verifies contextual Back visibility and copy for %s before capturing",
  (action) => {
    const back = document.getElementById("connect-later")!;
    expect(back.hidden).toBe(true);
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    controller.__trainerSetupSmokeRestore();
    expect(controller.__trainerSetupSmoke("connect").formVisible).toBe(true);
    expect(back.hidden).toBe(false);
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    controller.__trainerSetupSmokeRestore();
    back.hidden = true;
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
    expect(document.querySelector('[style*="visibility"]')).toBeNull();
    back.hidden = false;
    back.textContent = "Back — keep current selection";
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
    expect(document.querySelector('[style*="visibility"]')).toBeNull();
  },
);
it.each(["capture", "captureWide", "captureNarrow", "capturePrivacy"])(
  "refuses %s and restores styles when the privacy mask is not effective",
  (action) => {
    const original = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const computed = original(element, pseudo);
        return element.id === "DATABASE_PATH"
          ? new Proxy(computed, {
              get(target, key) {
                return key === "visibility"
                  ? "visible"
                  : Reflect.get(target, key);
              },
            })
          : computed;
      },
    );
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
    expect(
      (document.getElementById("garmin-fields") as HTMLElement).style.cssText,
    ).toBe("");
  },
);
it.each(["captureFooterWide", "captureFooterNarrow"])(
  "captures the notice-free %s footer without private fields and restores",
  (action) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, 200, 45),
    );
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    expect(getComputedStyle(document.getElementById("save")!).visibility).toBe(
      "visible",
    );
    expect(
      getComputedStyle(document.getElementById("DATABASE_PATH")!).visibility,
    ).toBe("hidden");
    controller.__trainerSetupSmokeRestore();
    expect(document.querySelector('[style*="visibility"]')).toBeNull();
    const notice = document.createElement("p");
    notice.textContent = "External uv/uvx, Python remain operator-managed";
    document.querySelector("main")!.append(notice);
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
    expect(document.querySelector('[style*="visibility"]')).toBeNull();
  },
);
it("captures only verified static intro text at its real geometry and restores it", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, 800, 45),
  );
  const intro = Array.from(document.querySelector("main")!.children).slice(
    0,
    1,
  );
  const before = intro.map((el) => el.getBoundingClientRect().toJSON());
  invoke.mockClear();
  expect(controller.__trainerSetupSmoke("captureIntro").ok).toBe(true);
  for (const element of document.body.querySelectorAll("*")) {
    if (!(element instanceof HTMLElement)) continue;
    expect(getComputedStyle(element).visibility).toBe(
      intro.includes(element) ? "visible" : "hidden",
    );
  }
  expect(intro.map((el) => el.getBoundingClientRect().toJSON())).toEqual(
    before,
  );
  expect(invoke).not.toHaveBeenCalled();
  controller.__trainerSetupSmokeRestore();
  for (const element of document.body.querySelectorAll("*"))
    expect((element as HTMLElement).style.cssText).toBe("");
});
it.each([
  "private-text",
  "nested-control",
  "hidden",
  "overflow",
  "ineffective-mask",
])("refuses intro capture on %s and restores every style", (scenario) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, scenario === "overflow" ? 2000 : 800, 45),
  );
  const notice = document.querySelector("main > h1") as HTMLElement;
  if (scenario === "private-text") notice.textContent = "private-sentinel";
  if (scenario === "nested-control")
    notice.append(document.createElement("input"));
  if (scenario === "hidden") notice.hidden = true;
  if (scenario === "ineffective-mask") {
    const original = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) => {
        const computed = original(element, pseudo);
        return element.id === "DATABASE_PATH"
          ? new Proxy(computed, {
              get(target, key) {
                return key === "visibility"
                  ? "visible"
                  : Reflect.get(target, key);
              },
            })
          : computed;
      },
    );
  }
  expect(controller.__trainerSetupSmoke("captureIntro").ok).toBe(false);
  for (const element of document.body.querySelectorAll("*"))
    expect((element as HTMLElement).style.cssText).toBe("");
});
it("expires the intro privacy mask if native capture completion never arrives", () => {
  vi.useFakeTimers();
  try {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, 800, 45),
    );
    expect(controller.__trainerSetupSmoke("captureIntro").ok).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(
      (document.querySelector("main > p") as HTMLElement).style.cssText,
    ).toBe("");
  } finally {
    vi.useRealTimers();
  }
});
async function configuredProviders() {
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) => {
    const result = await original(command, args);
    return command === "read_settings"
      ? {
          ...result,
          keys: {
            OPENAI_API_KEY: "configured",
            DEEPSEEK_API_KEY: "configured",
            OPENROUTER_API_KEY: "not configured",
          },
        }
      : result;
  });
  controller.__trainerSetupSmoke("cancel");
  await waitFor(() =>
    expect(controller.__trainerSetupSmoke("observe").keysReady).toBe(true),
  );
}
it("exercises finite configured/replacement/removal/absent fields and copies only genuine intent payloads", async () => {
  await configuredProviders();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, 300, 45),
  );
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(true);
  expect(controller.__trainerSetupSmoke("captureOpenai").ok).toBe(true);
  controller.__trainerSetupSmokeRestore();
  expect(controller.__trainerSetupSmoke("keysExercise")).toMatchObject({
    ok: true,
    keysEdited: true,
  });
  expect(controller.__trainerSetupSmoke("keysExercise").ok).toBe(false);
  expect(controller.__trainerSetupSmoke("captureOpenai").ok).toBe(true);
  expect(
    getComputedStyle(document.getElementById("DATABASE_PATH")!).visibility,
  ).toBe("hidden");
  controller.__trainerSetupSmokeRestore();
  let sent: unknown;
  const original = invoke.getMockImplementation()!;
  invoke.mockImplementation(async (command, args) => {
    if (command === "save_settings") sent = structuredClone(args.input.keys);
    return original(command, args);
  });
  controller.__trainerSetupSmoke("save");
  await waitFor(() =>
    expect(sent).toEqual({
      OPENAI_API_KEY: {
        intent: "replace",
        value: "synthetic-openai-replacement",
      },
      DEEPSEEK_API_KEY: { intent: "clear" },
      OPENROUTER_API_KEY: { intent: "unchanged" },
      ANTHROPIC_API_KEY: { intent: "unchanged" },
    }),
  );
  expect(JSON.stringify(controller.__trainerSetupSmoke("observe"))).not.toMatch(
    /synthetic-openai|••|sqlite/,
  );
});
it("preserves hidden legacy names through real ID-only form submission", async () => {
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(true);
  controller.__trainerSetupSmoke("save");
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("save_settings", expect.anything()),
  );
  const catalog = invoke.mock.calls.find(
    ([command]) => command === "save_settings",
  )![1].input.chatCatalog;
  expect(
    catalog.entries
      .slice(0, 4)
      .every(
        (entry: { displayName?: string }) =>
          entry.displayName === "Synthetic model",
      ),
  ).toBe(true);
  expect(
    catalog.entries
      .slice(4)
      .every((entry: object) => !("displayName" in entry)),
  ).toBe(true);
});
it("removes the complete no-default catalog while preserving synthetic pending key intents", async () => {
  await configuredProviders();
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(true);
  expect(controller.__trainerSetupSmoke("keysExercise").keysEdited).toBe(true);
  expect(controller.__trainerSetupSmoke("catalogEmpty")).toMatchObject({
    ok: true,
    emptyCatalog: true,
    catalogWithoutDefaults: true,
    keysEdited: true,
  });
  expect(document.querySelectorAll(".catalog-row")).toHaveLength(0);
  expect(document.getElementById("catalog-default")).toBeNull();
});
it("refuses field exercise without exact presence and extra/private action input", async () => {
  expect(controller.__trainerSetupSmoke("keysExercise").ok).toBe(false);
  await configuredProviders();
  invoke.mockClear();
  for (const action of [
    "keysInput",
    { action: "keysExercise", value: "private" },
    { type: "keysExercise" },
  ])
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  (document.getElementById("OPENAI_API_KEY") as HTMLInputElement).value =
    "private-sentinel";
  expect(controller.__trainerSetupSmoke("keysExercise").ok).toBe(false);
  expect(
    JSON.stringify(controller.__trainerSetupSmoke("observe")),
  ).not.toContain("private-sentinel");
});
it("exercises real grouped controls and masks only canonical synthetic provider sections at unchanged geometry", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, 300, 45),
  );
  expect(controller.__trainerSetupSmoke("catalogExercise")).toMatchObject({
    ok: true,
    catalogReady: true,
    catalogExercised: true,
  });
  expect(document.querySelectorAll(".catalog-row")).toHaveLength(8);
  expect(document.querySelectorAll(".catalog-row input")).toHaveLength(8);
  expect(document.body.textContent).not.toContain("Name (optional)");
  expect(document.body.textContent).not.toContain("Synthetic model");
  expect(
    document.querySelectorAll('.catalog-row [aria-pressed="true"]'),
  ).toHaveLength(0);
  expect(document.getElementById("catalog-default")).toBeNull();
  expect(
    invoke.mock.calls.some(([command]) => command === "save_settings"),
  ).toBe(false);
  const values = Array.from(
    document.querySelectorAll<HTMLInputElement>(".catalog-row input"),
  ).map((el) => [el.id, el.value]);
  const connection = document.querySelector<HTMLDetailsElement>(
    "#catalog-ollama details",
  )!;
  const endpoint = document.getElementById(
    "OLLAMA_BASE_URL",
  ) as HTMLInputElement;
  expect(connection.open).toBe(false);
  for (const provider of ["Openai", "Deepseek", "Ollama", "Openrouter"]) {
    expect(controller.__trainerSetupSmoke(`capture${provider}`).ok).toBe(true);
    expect(connection.open).toBe(provider === "Ollama");
    expect(getComputedStyle(endpoint).visibility).toBe(
      provider === "Ollama" ? "visible" : "hidden",
    );
    expect(
      getComputedStyle(document.getElementById("DATABASE_PATH")!).visibility,
    ).toBe("hidden");
    expect(
      getComputedStyle(document.getElementById("status")!).visibility,
    ).toBe("hidden");
    expect(
      getComputedStyle(
        document.getElementById(`catalog-${provider.toLowerCase()}-add`)!,
      ).position,
    ).not.toBe("fixed");
    controller.__trainerSetupSmokeRestore();
  }
  expect(connection.open).toBe(false);
  endpoint.value = "http://127.0.0.1:11435/private-sentinel";
  const refused = controller.__trainerSetupSmoke("captureOllama");
  expect(refused.ok).toBe(false);
  expect(JSON.stringify(refused)).not.toContain("private-sentinel");
  expect(connection.open).toBe(false);
  expect(
    Array.from(
      document.querySelectorAll<HTMLInputElement>(".catalog-row input"),
    ).map((el) => [el.id, el.value]),
  ).toEqual(values);
  for (const el of document.body.querySelectorAll<HTMLElement>("*"))
    expect(el.style.cssText).toBe("");
});
it.each([
  "private-model",
  "extra-name-control",
  "private-key",
  "private-label",
  "trailing-text",
  "nested",
  "overflow",
  "mask",
])("refuses provider capture on %s and restores", (scenario) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, scenario === "overflow" ? 2000 : 300, 45),
  );
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(true);
  const model = document.getElementById(
    "entry_legacy_openai-modelId",
  ) as HTMLInputElement;
  if (scenario === "private-model") model.value = "private-sentinel";
  if (scenario === "extra-name-control") {
    const alias = document.createElement("input");
    alias.value = "private-sentinel";
    model.closest(".catalog-row")!.append(alias);
  }
  if (scenario === "private-key")
    (document.getElementById("OPENAI_API_KEY") as HTMLInputElement).value =
      "private-sentinel";
  if (scenario === "private-label")
    model.parentElement!.firstChild!.textContent = "private-sentinel";
  if (scenario === "trailing-text")
    model.parentElement!.append(document.createTextNode("private-sentinel"));
  if (scenario === "nested")
    model.parentElement!.append(document.createElement("span"));
  if (scenario === "mask") {
    const original = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      const computed = original(el, pseudo);
      return el.id === "DATABASE_PATH"
        ? new Proxy(computed, {
            get(target, key) {
              return key === "visibility"
                ? "visible"
                : Reflect.get(target, key);
            },
          })
        : computed;
    });
  }
  expect(controller.__trainerSetupSmoke("captureOpenai").ok).toBe(false);
  for (const el of document.body.querySelectorAll<HTMLElement>("*"))
    expect(el.style.cssText).toBe("");
});
it("expires provider masks and refuses mutation replay or noncanonical starting data", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(24, 24, 300, 45),
  );
  expect(controller.__trainerSetupSmoke("captureOpenai").ok).toBe(false);
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(true);
  expect(controller.__trainerSetupSmoke("catalogExercise").ok).toBe(false);
  vi.useFakeTimers();
  try {
    expect(controller.__trainerSetupSmoke("captureOpenai").ok).toBe(true);
    vi.advanceTimersByTime(5000);
    for (const el of document.body.querySelectorAll<HTMLElement>("*"))
      expect(el.style.cssText).toBe("");
  } finally {
    vi.useRealTimers();
  }
});
it("removes every fixed synthetic row including prior default through actual handlers and refuses unknown starting states", async () => {
  expect(controller.__trainerSetupSmoke("catalogEmpty").ok).toBe(false);
  expect(
    controller.__trainerSetupSmoke("catalogExercise").catalogWithoutDefaults,
  ).toBe(true);
  expect(controller.__trainerSetupSmoke("catalogEmpty")).toMatchObject({
    ok: true,
    emptyCatalog: true,
    catalogWithoutDefaults: true,
  });
  expect(document.querySelectorAll(".catalog-row")).toHaveLength(0);
  expect(controller.__trainerSetupSmoke("save").ok).toBe(true);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("save_settings", expect.anything()),
  );
  const sent = invoke.mock.calls.find(([name]) => name === "save_settings")![1]
    .input.chatCatalog;
  expect(sent).toEqual({ version: 1, entries: [], defaultEntryId: null });
  for (const action of [
    "catalog",
    "captureCatalog",
    { action: "catalogEmpty", value: "private" },
  ])
    expect(controller.__trainerSetupSmoke(action).ok).toBe(false);
});
it.each(["captureWide", "captureNarrow"])(
  "captures %s with unchanged Garmin geometry and a finite static-only mask",
  (action) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, 350, 600),
    );
    const root = document.getElementById("garmin-fields")!;
    const before = root.getBoundingClientRect().toJSON();
    expect(controller.__trainerSetupSmoke(action).ok).toBe(true);
    expect(root.getBoundingClientRect().toJSON()).toEqual(before);
    expect(getComputedStyle(root).position).not.toBe("fixed");
    expect(
      getComputedStyle(document.getElementById("GARMIN_API_KEY-status")!)
        .visibility,
    ).toBe("hidden");
    controller.__trainerSetupSmokeRestore();
    expect((root as HTMLElement).style.cssText).toBe("");
  },
);
it.each(["text", "nested", "disclosure", "overflow"])(
  "refuses Garmin capture on %s without leaking values",
  (scenario) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(24, 24, scenario === "overflow" ? 2000 : 350, 600),
    );
    if (scenario === "text")
      document.getElementById("connection-status")!.textContent += " private";
    if (scenario === "nested")
      document
        .getElementById("connect")!
        .append(document.createElement("span"));
    if (scenario === "disclosure")
      (document.getElementById("garmin-privacy") as HTMLDetailsElement).open =
        true;
    expect(controller.__trainerSetupSmoke("captureNarrow").ok).toBe(false);
    for (const element of document.body.querySelectorAll("*"))
      expect((element as HTMLElement).style.cssText).toBe("");
  },
);
it.each([false, true])(
  "captures only reviewed expanded privacy copy and restores prior open=%s on expiry",
  (open) => {
    vi.useFakeTimers();
    try {
      const disclosure = document.getElementById(
        "garmin-privacy",
      ) as HTMLDetailsElement;
      disclosure.open = open;
      expect(controller.__trainerSetupSmoke("capturePrivacy").ok).toBe(true);
      expect(disclosure.open).toBe(true);
      for (const paragraph of disclosure.querySelectorAll("p"))
        expect(getComputedStyle(paragraph).visibility).toBe("visible");
      expect(
        getComputedStyle(document.getElementById("DATABASE_PATH")!).visibility,
      ).toBe("hidden");
      vi.advanceTimersByTime(5000);
      expect(disclosure.open).toBe(open);
      expect(document.querySelector('[style*="visibility"]')).toBeNull();
      expect(
        invoke.mock.calls.some(([name]) => name === "open_garmin_key_page"),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each(["text", "nested", "extra", "overflow"])(
  "refuses expanded privacy capture on %s and restores collapse/styles",
  (scenario) => {
    const disclosure = document.getElementById(
      "garmin-privacy",
    ) as HTMLDetailsElement;
    if (scenario === "text")
      disclosure.querySelector("p")!.textContent += " private";
    if (scenario === "nested")
      disclosure.querySelector("p")!.append(document.createElement("span"));
    if (scenario === "extra") disclosure.append(document.createElement("p"));
    if (scenario === "overflow")
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(24, 24, 2000, 600),
      );
    expect(controller.__trainerSetupSmoke("capturePrivacy").ok).toBe(false);
    expect(disclosure.open).toBe(false);
    expect(document.querySelector('[style*="visibility"]')).toBeNull();
  },
);
it("refuses disabled, hidden or ambiguous controls before dispatch", () => {
  const button = document.getElementById("connect") as HTMLButtonElement;
  button.disabled = true;
  expect(controller.__trainerSetupSmoke("connect").ok).toBe(false);
  button.disabled = false;
  button.hidden = true;
  expect(controller.__trainerSetupSmoke("connect").ok).toBe(false);
  button.hidden = false;
  button.parentElement?.append(button.cloneNode(true));
  expect(controller.__trainerSetupSmoke("connect").ok).toBe(false);
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import fields from "../src-tauri/ui/settings-fields.json";

const invoke = vi.fn();
let listeners: Record<string, (event: { payload: string }) => void>;
beforeEach(async () => {
  document.documentElement.innerHTML = readFileSync(
    "src-tauri/ui/index.html",
    "utf8",
  ).replace(/<script[^>]*>.*?<\/script>/gs, "");
  listeners = {};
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
  invoke.mockReset();
  invoke.mockImplementation(async (command) => {
    if (command === "read_settings")
      return {
        chatCatalog: {
          version: 1,
          entries: [
            {
              id: "entry_existing",
              provider: "openai",
              modelId: "custom/Exact:Tag",
            },
          ],
          defaultEntryId: "entry_existing",
        },
        revision: "revision-one",
        activation: "Saved live revision is active for subsequent operations.",
        fields: {
          DATABASE_PATH: "/private/test-only.sqlite",
          AI_PROVIDER: "openai",
        },
        keys: {
          OPENAI_API_KEY: "configured",
          DEEPSEEK_API_KEY: "not configured",
          OPENROUTER_API_KEY: "unavailable",
        },
        garmin: "not configured",
        saved: true,
        running: true,
      };
    if (command === "setup_status") return "";
    if (command === "save_settings")
      return {
        message:
          "Settings committed. Live fields applied for subsequent operations; captured work is unchanged. Other saved settings are pending explicit quit/reopen.",
        restartRequired: false,
      };
    return null;
  });
  window.eval(readFileSync("src-tauri/ui/setup.js", "utf8"));
  await waitFor(() =>
    expect(document.getElementById("OPENAI_API_KEY")).not.toBeNull(),
  );
  await waitFor(() =>
    expect(document.getElementById("status")?.textContent).toContain(
      "Saved settings loaded",
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function input(id: string): HTMLInputElement {
  return document.getElementById(id) as HTMLInputElement;
}

function visible(id: string) {
  return !document.getElementById(id)!.closest("[hidden]");
}

describe("trusted local desktop settings UI", () => {
  it("shows default-on Auto-sync with hourly eligibility help and saves explicit Off", async () => {
    const control = input("GARMIN_AUTO_SYNC");
    expect(control.value).toBe("true");
    expect(control.getAttribute("aria-describedby")).toBe("auto-sync-help");
    expect(document.getElementById("auto-sync-help")?.textContent).toMatch(
      /hourly after history import completes/,
    );
    fireEvent.change(control, { target: { value: "false" } });
    fireEvent.click(document.getElementById("save")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "save_settings",
        expect.objectContaining({
          input: expect.objectContaining({
            fields: expect.objectContaining({ GARMIN_AUTO_SYNC: "false" }),
          }),
        }),
      ),
    );
  });
  it("reveals only the fixed native diagnostics folder and reports the outcome", async () => {
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) =>
      command === "reveal_diagnostics"
        ? "Opened the diagnostics folder in Finder."
        : original(command, args),
    );
    fireEvent.click(
      within(document.getElementById("diagnostics-section")!).getByRole(
        "button",
        { name: "Show diagnostics in Finder" },
      ),
    );
    await waitFor(() =>
      expect(document.getElementById("diagnostics-status")?.textContent).toBe(
        "Opened the diagnostics folder in Finder.",
      ),
    );
    expect(invoke.mock.calls.map(([name]) => name)).toContain(
      "reveal_diagnostics",
    );
    invoke.mockImplementation(async (command, args) => {
      if (command === "reveal_diagnostics") throw new Error("private detail");
      return original(command, args);
    });
    fireEvent.click(document.getElementById("reveal-diagnostics")!);
    await waitFor(() =>
      expect(document.getElementById("diagnostics-status")?.textContent).toBe(
        "Diagnostics folder could not open.",
      ),
    );
  });
  async function savedKeys() {
    let sent: unknown;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings") sent = structuredClone(args.input.keys);
      return original(command, args);
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(sent).toBeDefined());
    await waitFor(() => expect(input("save").disabled).toBe(false));
    return sent;
  }
  it("keeps untouched configured/absent/unavailable slots unchanged across focus and programmatic clearing", async () => {
    expect(document.querySelectorAll('[id$="-intent"]')).toHaveLength(0);
    for (const slot of [
      "OPENAI_API_KEY",
      "DEEPSEEK_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      const key = input(slot);
      key.focus();
      key.setSelectionRange(0, 4);
      key.blur();
      key.value = "";
      expect(key.getAttribute("value")).toBeNull();
    }
    expect(input("OPENROUTER_API_KEY").disabled).toBe(true);
    expect(await savedKeys()).toEqual({
      OPENAI_API_KEY: { intent: "unchanged" },
      DEEPSEEK_API_KEY: { intent: "unchanged" },
      OPENROUTER_API_KEY: { intent: "unchanged" },
      ANTHROPIC_API_KEY: { intent: "unchanged" },
    });
  });
  it.each([0, 2, 8])(
    "replaces presence at cursor %i without mask fragments and edits replacement normally",
    async (cursor) => {
      const key = input("OPENAI_API_KEY");
      key.focus();
      key.setSelectionRange(cursor, cursor + 1);
      fireEvent.paste(key, {
        clipboardData: { getData: () => "synthetic-paste" },
      });
      fireEvent.input(key, {
        target: { value: "synthetic-paste" },
        inputType: "insertFromPaste",
      });
      key.setSelectionRange(0, 9);
      fireEvent.input(key, {
        target: { value: "edited-paste" },
        inputType: "insertText",
      });
      expect(key.placeholder).not.toContain("•");
      expect(await savedKeys()).toMatchObject({
        OPENAI_API_KEY: { intent: "replace", value: "edited-paste" },
      });
      expect(key.value).toBe("");
      expect(key.placeholder).toBe("••••••••");
    },
  );
  it.each(["Backspace", "Delete"])(
    "%s removes configured presence but absent deletion stays unchanged",
    async (key) => {
      fireEvent.keyDown(input("OPENAI_API_KEY"), { key });
      fireEvent.keyDown(input("DEEPSEEK_API_KEY"), { key });
      expect(
        document.getElementById("OPENAI_API_KEY-status")?.textContent,
      ).toBe("Removal pending Save");
      expect(await savedKeys()).toMatchObject({
        OPENAI_API_KEY: { intent: "clear" },
        DEEPSEEK_API_KEY: { intent: "unchanged" },
      });
    },
  );
  it("handles beforeinput deletion, configured edited-empty and absent edited-empty without destructive reset", async () => {
    input("OPENAI_API_KEY").dispatchEvent(
      new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        inputType: "deleteContentBackward",
      }),
    );
    for (const slot of ["OPENAI_API_KEY", "DEEPSEEK_API_KEY"]) {
      fireEvent.input(input(slot), { target: { value: "new-draft" } });
      fireEvent.input(input(slot), {
        target: { value: "" },
        inputType: "deleteContentBackward",
      });
    }
    expect(await savedKeys()).toMatchObject({
      OPENAI_API_KEY: { intent: "clear" },
      DEEPSEEK_API_KEY: { intent: "unchanged" },
    });
  });
  it("clears replacement references on close without converting cleanup to deletion", async () => {
    fireEvent.input(input("OPENAI_API_KEY"), {
      target: { value: "synthetic-close-draft" },
    });
    listeners["desktop-settings-closed"]({ payload: "" });
    expect(input("OPENAI_API_KEY").value).toBe("");
    expect(await savedKeys()).toMatchObject({
      OPENAI_API_KEY: { intent: "unchanged" },
    });
  });
  it.each(["existing installation", "first run"])(
    "removes all five redundant blocks without hiding status or key descriptions for %s",
    async (context) => {
      if (context === "first run") await firstRun();
      const main = within(document.body).getByRole("main");
      const heading = within(main).getByRole("heading", {
        level: 1,
        name: "Settings",
      });
      expect(heading.nextElementSibling).toBe(
        document.getElementById("status"),
      );
      const copy = main.textContent?.replace(/\s+/g, " ");
      for (const removed of [
        "Settings and API keys are saved locally without encryption.",
        "The app can update the selected database.",
        "Saved keys stay hidden behind a fixed mask.",
        "Choose a model explicitly in Trainer.",
        "Save can apply chat catalog and provider keys now;",
      ])
        expect(copy).not.toContain(removed);
      expect(document.getElementById("keys")).toBeNull();
      expect(document.getElementById("next-launch-guidance")).toBeNull();
      for (const slot of [
        "OPENAI_API_KEY",
        "DEEPSEEK_API_KEY",
        "OPENROUTER_API_KEY",
      ]) {
        expect(input(slot).getAttribute("aria-describedby")).toBe(
          `${slot}-status`,
        );
        expect(document.getElementById(`${slot}-status`)).not.toBeNull();
      }
      const status = document.getElementById("status")!;
      expect(within(main).getAllByRole("status")).toContain(status);
      expect(status.closest("[hidden], [aria-hidden='true']")).toBeNull();
      const normalCopy = [status, document.getElementById("storage-status")!]
        .map((element) => element.textContent)
        .join(" ");
      expect(normalCopy).not.toMatch(
        /0700|0600|owner-private|plaintext file|same user|privileged|backups|env|exclusive|evaluation|disposable|unused destination/i,
      );
      expect(document.getElementById("storage-status")?.textContent).toBe("");
      expect(document.getElementById("wizard")?.hidden).toBe(
        context !== "first run",
      );
      expect(
        (document.getElementById("restart-required") as HTMLDialogElement).open,
      ).toBe(false);
    },
  );
  it.each([
    "Live fields applied",
    "Saved; live fields not applied",
    "Saved; live outcome unknown/unconfirmed",
  ])(
    "shows one dismissal-only modal independently of %s and restores focus without replay",
    async (message) => {
      const original = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command, args) =>
        command === "save_settings"
          ? { message, restartRequired: true }
          : original(command, args),
      );
      const dialog = document.getElementById(
        "restart-required",
      ) as HTMLDialogElement;
      input("save").focus();
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() => expect(dialog.open).toBe(true));
      expect(dialog.getAttribute("aria-labelledby")).toBe("restart-heading");
      expect(dialog.getAttribute("aria-describedby")).toBe(
        "restart-description",
      );
      expect(document.activeElement).toBe(input("restart-dismiss"));
      expect(dialog.querySelectorAll("button")).toHaveLength(1);
      expect(input("restart-dismiss").type).toBe("button");
      for (const shiftKey of [false, true]) {
        fireEvent.keyDown(input("restart-dismiss"), { key: "Tab", shiftKey });
        expect(document.activeElement).toBe(input("restart-dismiss"));
      }
      fireEvent.submit(document.getElementById("settings")!);
      expect(
        invoke.mock.calls.filter(([name]) => name === "save_settings"),
      ).toHaveLength(1);
      fireEvent.keyDown(input("restart-dismiss"), { key: "Escape" });
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(input("save"));
      expect(document.getElementById("status")?.textContent).toBe(message);
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() => expect(dialog.open).toBe(true));
      fireEvent.click(input("restart-dismiss"));
      expect(dialog.open).toBe(false);
      expect(
        invoke.mock.calls.filter(([name]) => name === "save_settings"),
      ).toHaveLength(2);
      expect(
        invoke.mock.calls.some(([name]) => /restart|quit|launch/.test(name)),
      ).toBe(false);
    },
  );
  it("never derives a modal from pending prose, editing, Cancel, refusal or first-run Finish", async () => {
    const dialog = document.getElementById(
      "restart-required",
    ) as HTMLDialogElement;
    fireEvent.input(input("MEMORY_EMBEDDING_DIMS"), {
      target: { value: "2048" },
    });
    expect(dialog.open).toBe(false);
    fireEvent.click(input("cancel"));
    await waitFor(() =>
      expect(input("MEMORY_EMBEDDING_DIMS").value).toBe("1536"),
    );
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(input("save").disabled).toBe(false));
    expect(dialog.open).toBe(false);
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings")
        throw "Validation/revision/private-store refusal";
      return original(command, args);
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "refusal",
      ),
    );
    expect(dialog.open).toBe(false);
    await firstRun();
    for (let i = 0; i < 3; i++) fireEvent.click(input("next"));
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "finish_onboarding",
        expect.anything(),
      ),
    );
    expect(dialog.open).toBe(false);
  });
  it("closes stale dialogs and suppresses a late modal after Settings closes or metadata reload fails", async () => {
    const original = invoke.getMockImplementation()!;
    let release: (value: unknown) => void = () => {};
    let failRead = false;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings")
        return new Promise((resolve) => {
          release = resolve;
        });
      if (command === "read_settings" && failRead) throw "metadata unavailable";
      return original(command, args);
    });
    const dialog = document.getElementById(
      "restart-required",
    ) as HTMLDialogElement;
    fireEvent.submit(document.getElementById("settings")!);
    listeners["desktop-settings-closed"]({ payload: "" });
    release({ message: "Committed", restartRequired: true });
    await waitFor(() => expect(input("save").disabled).toBe(false));
    expect(dialog.open).toBe(false);
    fireEvent.submit(document.getElementById("settings")!);
    release({ message: "Committed", restartRequired: true });
    await waitFor(() => expect(dialog.open).toBe(true));
    listeners["desktop-settings-closed"]({ payload: "" });
    expect(dialog.open).toBe(false);
    fireEvent.submit(document.getElementById("settings")!);
    failRead = true;
    release({
      message: "Durability uncertain; reconcile",
      restartRequired: true,
    });
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "reload failed",
      ),
    );
    expect(dialog.open).toBe(false);
    expect(input("save").disabled).toBe(true);
    expect(document.getElementById("status")?.textContent).toContain(
      "Durability uncertain",
    );
  });
  it("reports live application separately from pending restart after Save and reload", async () => {
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Live fields applied for subsequent operations",
      ),
    );
    expect(document.getElementById("storage-status")?.textContent).toBe("");
    expect(document.getElementById("status")?.textContent).toContain(
      "pending explicit quit/reopen",
    );
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Edits cancelled.",
      ),
    );
    expect(document.getElementById("storage-status")?.textContent).toBe("");
  });
  async function withGarmin(
    status: string,
    extra: Record<string, unknown> = {},
  ) {
    const original = invoke.getMockImplementation()!;
    const sent: Array<Record<string, unknown>> = [];
    invoke.mockImplementation(async (command, args) => {
      const result = await original(command, args);
      if (command === "read_settings")
        return { ...result, garmin: status, ...extra };
      if (["save_settings", "finish_onboarding"].includes(command))
        sent.push(JSON.parse(JSON.stringify(args)));
      return result;
    });
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Edits cancelled",
      ),
    );
    return sent;
  }
  const garminKey = (call: Record<string, unknown>) =>
    (call.input as { garminKey?: unknown; settings?: { garminKey?: unknown } })
      .garminKey ??
    (call.input as { settings: { garminKey?: unknown } }).settings.garminKey;
  it("has one compact Garmin owner: status, connect, private key control and fixed key link only", () => {
    const garmin = document.getElementById("garmin-fields")!;
    expect(garmin.querySelectorAll("fieldset")).toHaveLength(0);
    expect(document.querySelector("form form")).toBeNull();
    expect(visible("garmin-key-section")).toBe(false);
    expect(visible("connect-later")).toBe(false);
    expect(
      (document.getElementById("garmin-privacy") as HTMLDetailsElement).open,
    ).toBe(false);
    const key = input("GARMIN_API_KEY");
    expect(key.type).toBe("password");
    expect(key.autocomplete).toBe("new-password");
    expect(key.getAttribute("spellcheck")).toBe("false");
    expect(key.closest("label")?.textContent).toContain(
      "Garmin Personal API key",
    );
    fireEvent.click(input("connect"));
    expect(visible("garmin-key-section")).toBe(true);
    expect(document.activeElement).toBe(key);
    expect(visible("connect")).toBe(false);
    expect(input("connect-later").textContent).toBe(
      "Back — keep saved connection",
    );
    const copy = garmin.textContent!.replace(/\s+/g, " ");
    expect(copy).toContain("Create a Personal API key in Garmin Connect");
    expect(copy).toContain("Save, then quit and reopen Trainer");
    expect(copy).not.toMatch(/email|MFA|uvx|Python|unofficial|sign-in/i);
    expect(
      (document.getElementById("garmin-key-link") as HTMLAnchorElement).href,
    ).toBe("https://connect.garmin.com/app/settings/personalApiToken");
    input("connect-later").focus();
    fireEvent.click(input("connect-later"));
    expect(visible("garmin-key-section")).toBe(false);
    expect(document.activeElement?.id).toBe("connect");
  });
  it("opens the key page only through the fixed native command, never in-window navigation", async () => {
    fireEvent.click(input("connect"));
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.getElementById("garmin-key-link")!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("open_garmin_key_page", undefined),
    );
  });
  it("sends unchanged by default, replace for typed keys and clear for deleted presence; never reads a key back", async () => {
    const sent = await withGarmin("configured");
    expect(document.getElementById("connection-status")?.textContent).toContain(
      "Key saved",
    );
    expect(input("connect").textContent).toBe("Replace Garmin key");
    expect(input("GARMIN_API_KEY").value).toBe("");
    fireEvent.click(input("connect"));
    expect(input("GARMIN_API_KEY").placeholder).toBe("••••••••");
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(garminKey(sent[0])).toEqual({ intent: "unchanged" });
    await waitFor(() => expect(input("save").disabled).toBe(false));
    fireEvent.click(input("connect"));
    fireEvent.input(input("GARMIN_API_KEY"), {
      target: { value: "synthetic-personal-key" },
    });
    expect(document.getElementById("connection-status")?.textContent).toContain(
      "New key entered — pending Save, then quit and reopen",
    );
    expect(document.getElementById("GARMIN_API_KEY-status")?.textContent).toBe(
      "Replacement pending Save",
    );
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(garminKey(sent[1])).toEqual({
      intent: "replace",
      value: "synthetic-personal-key",
    });
    await waitFor(() => expect(input("save").disabled).toBe(false));
    expect(input("GARMIN_API_KEY").value).toBe("");
    expect(document.body.innerHTML).not.toContain("synthetic-personal-key");
    fireEvent.click(input("connect"));
    fireEvent.keyDown(input("GARMIN_API_KEY"), { key: "Backspace" });
    expect(document.getElementById("GARMIN_API_KEY-status")?.textContent).toBe(
      "Removal pending Save",
    );
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(garminKey(sent[2])).toEqual({ intent: "clear" });
  });
  it("Back and Cancel discard a typed key draft without saving; Settings close clears it", async () => {
    const sent = await withGarmin("configured");
    fireEvent.click(input("connect"));
    fireEvent.input(input("GARMIN_API_KEY"), {
      target: { value: "synthetic-draft-key" },
    });
    fireEvent.click(input("connect-later"));
    expect(input("GARMIN_API_KEY").value).toBe("");
    expect(document.getElementById("connection-status")?.textContent).toContain(
      "Key saved",
    );
    fireEvent.click(input("connect"));
    fireEvent.input(input("GARMIN_API_KEY"), {
      target: { value: "synthetic-draft-key" },
    });
    listeners["desktop-settings-closed"]({ payload: "" });
    expect(input("GARMIN_API_KEY").value).toBe("");
    expect(visible("garmin-key-section")).toBe(false);
    expect(sent).toEqual([]);
    expect(invoke.mock.calls.some(([name]) => name === "save_settings")).toBe(
      false,
    );
  });
  it("explains reconnection for a saved unofficial connection without touching it", async () => {
    const sent = await withGarmin("reconnect-required", {
      fields: {
        DATABASE_PATH: "/private/test-only.sqlite",
        AI_PROVIDER: "openai",
      },
    });
    const status = document.getElementById("connection-status")!.textContent!;
    expect(status).toContain("Reconnect needed");
    expect(status).toContain("official Personal API key");
    expect(status).toContain(
      "saved history and earlier connection files are kept",
    );
    expect(input("connect").textContent).toBe("Connect Garmin");
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(garminKey(sent[0])).toEqual({ intent: "unchanged" });
    expect(
      (sent[0].input as { fields: Record<string, string> }).fields,
    ).not.toHaveProperty("GARMIN_MCP_TOKEN_DIR");
  });
  it("keeps a failed Save's key out of the retained draft and the status text", async () => {
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings")
        throw "Enter a valid Garmin Personal API key or choose unchanged/clear.";
      return original(command, args);
    });
    fireEvent.click(input("connect"));
    fireEvent.input(input("GARMIN_API_KEY"), {
      target: { value: "synthetic-bad key" },
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "valid Garmin Personal API key",
      ),
    );
    expect(input("GARMIN_API_KEY").value).toBe("");
    expect(document.body.innerHTML).not.toContain("synthetic-bad key");
  });
  it("renders every normal/advanced setting with masked status and no secret readback", () => {
    for (const field of fields)
      expect(document.getElementById(field.key)).not.toBeNull();
    for (const id of [
      "GARMIN_MCP_TOKEN_DIR",
      "GARMIN_MCP_COMMAND",
      "GARMIN_FIT_SPEED_COMMAND",
      "email",
      "password",
      "mfa",
      "auth",
      "destination",
      "auth-parent",
    ])
      expect(document.getElementById(id)).toBeNull();
    expect(visible("garmin-key-section")).toBe(false);
    expect(document.getElementById("connection-status")?.textContent).toContain(
      "Not connected",
    );
    expect(input("OPENAI_API_KEY").value).toBe("");
    expect(input("OPENAI_API_KEY").disabled).toBe(false);
    expect(input("OPENAI_API_KEY").placeholder).toBe("••••••••");
    expect(document.getElementById("OPENAI_API_KEY-status")?.textContent).toBe(
      "Configured — saved key hidden",
    );
    expect(document.getElementById("LLM_DEBUG_TRACES")).toBeNull();
    for (const key of ["DATABASE_PATH", "AI_MODEL"]) {
      expect(input(key).autocapitalize).toBe("off");
      expect(input(key).getAttribute("autocorrect")).toBe("off");
      expect(input(key).spellcheck).toBe(false);
    }
  });
  it("manages durable grouped rows without default controls or removal guard; preserves separate extraction inputs", async () => {
    const screen = within(document.body);
    expect(input("AI_PROVIDER").closest("label")?.hidden).toBe(true);
    expect(input("AI_MODEL").closest("label")?.hidden).toBe(true);
    expect(document.getElementById("extraction-compatibility")).toBeNull();
    fireEvent.input(screen.getByLabelText("Model ID — OpenAI model 1"), {
      target: { value: "Vendor/Edited:Tag" },
    });
    expect(screen.queryByLabelText(/Name \(optional\)/)).toBeNull();
    expect(screen.queryByLabelText("Default chat model (optional)")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Default/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add Ollama model" }));
    expect(document.activeElement).toBe(
      screen.getByLabelText("Model ID — Ollama model 1"),
    );
    fireEvent.input(screen.getByLabelText("Model ID — Ollama model 1"), {
      target: { value: "local:Exact" },
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_settings", expect.anything()),
    );
    const sent = invoke.mock.calls.find(
      ([name]) => name === "save_settings",
    )![1].input;
    expect(sent.expectedRevision).toBe("revision-one");
    expect(sent.chatCatalog).toMatchObject({
      version: 1,
      defaultEntryId: null,
      entries: [
        {
          id: "entry_existing",
          provider: "openai",
          modelId: "Vendor/Edited:Tag",
        },
        { provider: "ollama", modelId: "local:Exact" },
      ],
    });
    expect(sent.chatCatalog.entries[1].id).toMatch(/^entry_[a-f0-9-]+$/);
    expect(
      sent.chatCatalog.entries.every(
        (entry: object) => !("displayName" in entry),
      ),
    ).toBe(true);
    expect(sent.fields.AI_PROVIDER).toBe("openai");
    expect(sent.fields.AI_MODEL).toBe("gpt-6-luna");
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Live fields applied for subsequent operations",
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Remove — OpenAI model 1" }),
    );
    expect(screen.queryByLabelText("Model ID — OpenAI model 1")).toBeNull();
    expect(document.activeElement).toBe(
      document.getElementById("catalog-openai-add"),
    );
  });
  it("groups shared controls once, keeps secret/cursor drafts mounted and has no default controls", () => {
    const screen = within(document.body);
    expect(
      Array.from(document.querySelectorAll(".catalog-provider h2")).map(
        (el) => el.textContent,
      ),
    ).toEqual([
      "ChatGPT subscription",
      "OpenAI API key",
      "DeepSeek",
      "Ollama",
      "OpenRouter",
      "Anthropic API",
    ]);
    for (const provider of ["openai", "deepseek", "openrouter", "anthropic"]) {
      const slot = `${provider.toUpperCase()}_API_KEY`;
      expect(document.querySelectorAll(`#${slot}`)).toHaveLength(1);
      expect(input(slot).closest(`#catalog-${provider}`)).not.toBeNull();
    }
    expect(
      input("OLLAMA_BASE_URL").closest("#catalog-ollama details"),
    ).not.toBeNull();
    expect(
      [
        ...document.querySelectorAll(
          "#catalog-entries select:not([id$='-intent'])",
        ),
      ].map((select) => select.id),
    ).toEqual(["chatgpt-account"]);
    expect(
      document.querySelector("#chatgpt-model-picker legend")?.textContent,
    ).toBe("Models to add");
    expect(document.querySelector("#chatgpt-model")?.tagName).toBe("DIV");
    const key = input("OPENAI_API_KEY");
    fireEvent.input(key, { target: { value: "synthetic-draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Add DeepSeek model" }));
    fireEvent.input(screen.getByLabelText("Model ID — DeepSeek model 1"), {
      target: { value: "custom/Exact:Tag" },
    });
    const model = input("entry_existing-modelId");
    model.focus();
    model.setSelectionRange(2, 5);
    fireEvent.input(model);
    expect(document.activeElement).toBe(model);
    expect(model.selectionStart).toBe(2);
    expect(input("OPENAI_API_KEY")).toBe(key);
    expect(key.value).toBe("synthetic-draft");
    expect(key.disabled).toBe(false);
    expect(document.getElementById("catalog-default")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Default/ })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove — DeepSeek model 1" }),
    );
    expect(key.value).toBe("synthetic-draft");
  });
  it("reports same-provider duplicates without rejecting cross-provider literals and enforces the global cap", () => {
    const screen = within(document.body);
    for (const provider of ["OpenAI", "Ollama"]) {
      fireEvent.click(
        screen.getByRole("button", { name: `Add ${provider} model` }),
      );
      fireEvent.input(
        screen.getByLabelText(
          `Model ID — ${provider} model ${provider === "OpenAI" ? 2 : 1}`,
        ),
        { target: { value: "custom/Exact:Tag" } },
      );
    }
    const duplicate = screen.getByLabelText(
      "Model ID — OpenAI model 2",
    ) as HTMLInputElement;
    expect(duplicate.validationMessage).toContain("already exist");
    expect(
      (screen.getByLabelText("Model ID — Ollama model 1") as HTMLInputElement)
        .validity.valid,
    ).toBe(true);
    fireEvent.input(duplicate, { target: { value: "custom/Exact:tag" } });
    expect(duplicate.validity.valid).toBe(true);
    for (let index = 3; index < 32; index++)
      fireEvent.click(
        screen.getByRole("button", { name: "Add OpenRouter model" }),
      );
    expect(document.querySelectorAll(".catalog-row")).toHaveLength(32);
    for (const add of document.querySelectorAll<HTMLButtonElement>(
      ".catalog-add",
    ))
      expect(add.disabled).toBe(true);
    fireEvent.click(document.getElementById("catalog-openai-add")!);
    expect(document.querySelectorAll(".catalog-row")).toHaveLength(32);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove — OpenRouter model 29" }),
    );
    for (const add of document.querySelectorAll<HTMLButtonElement>(
      ".catalog-add",
    ))
      expect(add.disabled).toBe(add.id === "catalog-chatgpt-add");
  });
  it("preserves catalog drafts/array order and IDs on stale save, clears secrets, and restores persisted catalog only on cancel", async () => {
    const original = invoke.getMockImplementation()!;
    let sent: unknown;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings") {
        sent = structuredClone(args);
        throw "Stale settings revision; reload required.";
      }
      return original(command, args);
    });
    const screen = within(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Add Ollama model" }));
    fireEvent.input(screen.getByLabelText("Model ID — Ollama model 1"), {
      target: { value: "Local/Case:Tag" },
    });
    expect(screen.queryByLabelText(/Name \(optional\)/)).toBeNull();
    const id = (
      screen.getByLabelText("Model ID — Ollama model 1") as HTMLInputElement
    ).id;
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Stale settings",
      ),
    );
    expect(
      (screen.getByLabelText("Model ID — Ollama model 1") as HTMLInputElement)
        .id,
    ).toBe(id);
    expect(
      (screen.getByLabelText("Model ID — Ollama model 1") as HTMLInputElement)
        .value,
    ).toBe("Local/Case:Tag");
    expect(sent).toMatchObject({
      input: {
        chatCatalog: {
          entries: [{ id: "entry_existing" }, { modelId: "Local/Case:Tag" }],
        },
      },
    });
    expect(input("OPENAI_API_KEY").value).toBe("");
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(screen.queryByLabelText("Model ID — Ollama model 1")).toBeNull(),
    );
  });
  it("round trips interleaved identities/literals and independent fields; permits all-empty without inventing a default", async () => {
    const original = invoke.getMockImplementation()!;
    const entries = [
      { id: "entry_o", provider: "ollama", modelId: "Local/Exact:TAG" },
      {
        id: "entry_a",
        provider: "openai",
        modelId: "Vendor/Model:Case",
        displayName: "Repeated",
      },
      {
        id: "entry_r",
        provider: "openrouter",
        modelId: "Vendor/Model:Case",
        displayName: "Repeated",
      },
      { id: "entry_b", provider: "openai", modelId: "X".repeat(256) },
    ];
    let saved = { version: 1, entries, defaultEntryId: null };
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings")
        saved = structuredClone(args.input.chatCatalog);
      const result = await original(command, args);
      return command === "read_settings"
        ? { ...result, chatCatalog: saved }
        : result;
    });
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(document.getElementById("entry_b-modelId")).not.toBeNull(),
    );
    expect(document.querySelectorAll(".catalog-row input")).toHaveLength(4);
    expect(document.body.textContent).not.toContain("Repeated");
    expect(document.body.textContent).not.toContain("Name (optional)");
    fireEvent.input(document.getElementById("entry_a-modelId")!, {
      target: { value: "Vendor/Edited:TAG" },
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "backend unchanged",
      ),
    );
    expect(saved).toEqual({
      version: 1,
      entries: entries.map((entry) =>
        entry.id === "entry_a"
          ? { ...entry, modelId: "Vendor/Edited:TAG" }
          : entry,
      ),
      defaultEntryId: null,
    });
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(input("entry_a-modelId").value).toBe("Vendor/Edited:TAG"),
    );
    expect(document.body.textContent).not.toContain("Repeated");
    expect(document.getElementById("catalog-default")).toBeNull();
    for (const id of ["entry_o", "entry_a", "entry_r", "entry_b"]) {
      const row = document.querySelector(`[data-entry-id="${id}"]`)!;
      fireEvent.click(
        within(row as HTMLElement).getByRole("button", { name: /Remove/ }),
      );
    }
    expect(document.querySelectorAll(".catalog-row")).toHaveLength(0);
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(saved.entries).toHaveLength(0));
    expect(saved.defaultEntryId).toBeNull();
  });
  it("deliberate deletion of configured presence sends clear, never blank replacement", async () => {
    fireEvent.keyDown(input("OPENAI_API_KEY"), { key: "Backspace" });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "save_settings",
        expect.objectContaining({
          input: expect.objectContaining({
            keys: expect.objectContaining({
              OPENAI_API_KEY: { intent: "clear" },
            }),
          }),
        }),
      ),
    );
  });
  it("sends unchanged blank keys, explicit replacement/clear and clears transient form values", async () => {
    let submitted: unknown;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings")
        submitted = JSON.parse(JSON.stringify(args));
      return original(command, args);
    });
    fireEvent.input(input("DEEPSEEK_API_KEY"), {
      target: { value: "temporary" },
    });
    fireEvent.input(input("DEEPSEEK_API_KEY"), { target: { value: "" } });
    fireEvent.input(input("OPENAI_API_KEY"), {
      target: { value: "sentinel-secret" },
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("save_settings", expect.anything()),
    );
    expect(submitted).toMatchObject({
      input: {
        keys: {
          OPENAI_API_KEY: { intent: "replace", value: "sentinel-secret" },
          DEEPSEEK_API_KEY: { intent: "unchanged" },
          OPENROUTER_API_KEY: { intent: "unchanged" },
        },
      },
    });
    await waitFor(() => expect(input("OPENAI_API_KEY").value).toBe(""));
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Live fields applied for subsequent operations",
      ),
    );
    expect(invoke).not.toHaveBeenCalledWith("start_auth", expect.anything());
  });
  async function legacySettings() {
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      const result = await original(command, args);
      if (command === "read_settings")
        return {
          ...result,
          storage: "legacy-required",
          running: false,
          keys: {
            OPENAI_API_KEY: "legacy — adoption or re-entry required",
            DEEPSEEK_API_KEY: "not configured",
            OPENROUTER_API_KEY: "legacy — adoption or re-entry required",
          },
        };
      if (command === "adopt_provider_settings")
        throw "Legacy access denied; privately re-enter all configured slots. Originals unchanged.";
      return result;
    });
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(document.getElementById("migration")?.hidden).toBe(false),
    );
  }
  it("preserves actionable legacy recovery and never auto-adopts settings or retries denial", async () => {
    await legacySettings();
    expect(document.body.textContent).not.toContain("without encryption");
    expect(document.getElementById("storage-status")?.textContent).toBe(
      "Storage: legacy settings preserved. Explicit adoption or private re-entry required.",
    );
    const recovery = within(document.getElementById("migration")!);
    expect(
      recovery.getByRole("heading", {
        name: "Legacy settings need one-time adoption",
      }),
    ).toBeTruthy();
    expect(
      recovery.getByRole("button", {
        name: "Adopt referenced Keychain keys once",
      }),
    ).toBeTruthy();
    expect(
      recovery.getByRole("button", {
        name: "Save private re-entry without Keychain",
      }),
    ).toBeTruthy();
    expect(document.getElementById("migration")?.textContent).toContain(
      "Refusal never retries automatically",
    );
    expect(document.getElementById("save")?.hidden).toBe(true);
    expect(
      invoke.mock.calls.filter(
        ([command]) => command === "adopt_provider_settings",
      ),
    ).toHaveLength(0);
    fireEvent.click(document.getElementById("adopt-provider")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Legacy access denied",
      ),
    );
    const calls = invoke.mock.calls.filter(
      ([command]) => command === "adopt_provider_settings",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({
      readLegacy: true,
      input: { keys: { OPENAI_API_KEY: { intent: "unchanged" } } },
    });
    expect(input("OPENAI_API_KEY").value).toBe("");
  });
  it("sends private re-entry without legacy access and clears transient values on refusal", async () => {
    await legacySettings();
    fireEvent.input(input("OPENAI_API_KEY"), {
      target: { value: "synthetic-private-reentry" },
    });
    fireEvent.keyDown(input("OPENROUTER_API_KEY"), { key: "Delete" });
    fireEvent.click(document.getElementById("reenter-provider")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "adopt_provider_settings",
        expect.objectContaining({ readLegacy: false }),
      ),
    );
    const call = invoke.mock.calls.find(
      ([command]) => command === "adopt_provider_settings",
    )!;
    expect(call[1]).toMatchObject({
      input: {
        keys: {
          OPENAI_API_KEY: {
            intent: "replace",
            value: "synthetic-private-reentry",
          },
          OPENROUTER_API_KEY: { intent: "clear" },
        },
      },
    });
    await waitFor(() => expect(input("OPENAI_API_KEY").value).toBe(""));
    expect(document.body.textContent).not.toContain(
      "synthetic-private-reentry",
    );
  });
  it("cancel restores persisted fields without saving or initiating login", async () => {
    input("AI_MODEL").value = "unsaved-model";
    input("OPENAI_API_KEY").value = "unsaved-secret";
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() => expect(input("AI_MODEL").value).toBe("gpt-6-luna"));
    expect(input("OPENAI_API_KEY").value).toBe("");
    expect(invoke.mock.calls.some((call) => call[0] === "save_settings")).toBe(
      false,
    );
    expect(invoke.mock.calls.some((call) => call[0] === "start_auth")).toBe(
      false,
    );
  });
  async function firstRun() {
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "read_settings")
        return {
          fields: {},
          keys: {},
          saved: false,
          running: false,
          chatCatalog: { version: 1, entries: [], defaultEntryId: null },
          revision: "absent",
        };
      if (command === "read_onboarding")
        return {
          id: "native-first-run",
          eligible: true,
          database: "/private/task/new ü.sqlite",
          tokens: "/private/task/garmin-tokens",
          databaseCommitted: false,
          settingsCommitted: false,
        };
      return original(command, args);
    });
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(document.getElementById("wizard")?.hidden).toBe(false),
    );
  }
  it("uses the same ID-only catalog for every provider on first run and Finish", async () => {
    await firstRun();
    fireEvent.click(input("next"));
    const screen = within(document.body);
    for (const provider of ["OpenAI", "DeepSeek", "Ollama", "OpenRouter"]) {
      fireEvent.click(
        screen.getByRole("button", { name: `Add ${provider} model` }),
      );
      fireEvent.input(screen.getByLabelText(`Model ID — ${provider} model 1`), {
        target: { value: "Vendor/Exact:Tag" },
      });
    }
    expect(document.querySelectorAll(".catalog-row input")).toHaveLength(4);
    expect(document.body.textContent).not.toContain("Name (optional)");
    fireEvent.click(input("next"));
    fireEvent.click(input("connect-later"));
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "finish_onboarding",
        expect.anything(),
      ),
    );
    const catalog = invoke.mock.calls.find(
      ([name]) => name === "finish_onboarding",
    )![1].input.settings.chatCatalog;
    expect(catalog.entries).toHaveLength(4);
    expect(
      catalog.entries.every((entry: object) => !("displayName" in entry)),
    ).toBe(true);
  });
  it("removes the blanket notice and scopes optional Ollama to its selected features", () => {
    expect(document.querySelector("main")?.textContent).not.toContain(
      "External uv/uvx, Python",
    );
    expect(document.getElementById("catalog-ollama")?.textContent).toContain(
      "Cloud chat does not require Ollama",
    );
    expect(document.getElementById("review")?.textContent).toContain(
      "enabled Ollama embeddings",
    );
  });
  it("continues without Garmin while retaining provider draft and starting no login", async () => {
    await firstRun();
    fireEvent.input(input("OPENAI_API_KEY"), {
      target: { value: "synthetic-provider" },
    });
    fireEvent.click(document.getElementById("next")!);
    fireEvent.click(document.getElementById("next")!);
    expect(visible("connect-later")).toBe(true);
    expect(document.getElementById("connect-later")?.textContent).toBe(
      "Continue without Garmin",
    );
    fireEvent.click(document.getElementById("connect-later")!);
    expect(document.getElementById("review")?.hidden).toBe(false);
    expect(document.getElementById("review-summary")?.textContent).toContain(
      "Garmin: not connected",
    );
    expect(input("OPENAI_API_KEY").value).toBe("synthetic-provider");
    expect(invoke.mock.calls.some(([name]) => name === "start_auth")).toBe(
      false,
    );
  });
  function review() {
    for (let index = 0; index < 3; index++)
      fireEvent.click(document.getElementById("next")!);
  }
  it("guides blank data/provider/optional-Garmin/review with private defaults and explicit intents", async () => {
    await firstRun();
    expect(input("DATABASE_PATH").value).toBe("/private/task/new ü.sqlite");
    expect(input("GARMIN_HISTORY_START_DATE").value).toBe("");
    expect(
      document
        .getElementById("history-options")
        ?.contains(input("GARMIN_HISTORY_START_DATE")),
    ).toBe(true);
    expect(
      document
        .getElementById("data-fields")
        ?.contains(input("GARMIN_HISTORY_START_DATE")),
    ).toBe(false);
    expect(input("database-selection").value).toBe("create-new");
    expect(document.getElementById("save")?.hidden).toBe(true);
    review();
    expect(document.getElementById("review")?.hidden).toBe(false);
    expect(document.getElementById("review-summary")?.textContent).toContain(
      "Garmin: not connected",
    );
    expect(document.getElementById("save")?.textContent).toBe(
      "Finish and open Trainer",
    );
    expect(
      invoke.mock.calls.some(([name]) =>
        ["start_auth", "finish_onboarding", "save_settings"].includes(name),
      ),
    ).toBe(false);
    input("database-selection").value = "use-existing";
    let submitted: unknown;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "finish_onboarding") {
        submitted = JSON.parse(JSON.stringify(args));
        throw "Existing database refused; original preserved.";
      }
      return original(command, args);
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(submitted).toMatchObject({
        input: {
          id: "native-first-run",
          selection: "use-existing",
          settings: {
            fields: { DATABASE_PATH: "/private/task/new ü.sqlite" },
            keys: { OPENAI_API_KEY: { intent: "unchanged" } },
          },
        },
      }),
    );
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "original preserved",
      ),
    );
    expect(invoke.mock.calls.some(([name]) => name === "save_settings")).toBe(
      false,
    );
  });
  it("shows shared summary/title controls and preserves inactive legacy controls without using them", () => {
    expect(input("SUMMARY_ENABLED").closest("#memory-control")).not.toBeNull();
    expect(input("SUMMARY_MODEL").closest("label")?.hidden).toBe(false);
    expect(input("SUMMARY_MODEL").closest("label")?.textContent).toContain(
      "Memory and automatic chat-title model",
    );
    expect(input("SUMMARY_CONTRACT_VERSION").value).toBe("2");
    for (const field of fields.filter((field) =>
      field.key.startsWith("MEMORY_"),
    ))
      expect(input(field.key).closest("label")?.hidden).toBe(true);
    expect(
      input("SUMMARY_ENABLED").querySelector('option[value="true"]')
        ?.textContent,
    ).toBe("On");
    expect(
      input("MEMORY_EMBEDDING_PROVIDER").closest("#preserved-fields[hidden]"),
    ).not.toBeNull();
    for (const key of [
      "MEMORY_EMBEDDING_DIMS",
      "MEMORY_TIMEOUT_MS",
      "MEMORY_EXTRACTION_TIMEOUT_MS",
      ...fields.filter((f) => f.key.endsWith("_COMMAND")).map((f) => f.key),
    ])
      expect(
        input(key).closest("#preserved-fields[hidden][inert]"),
      ).not.toBeNull();
    for (const id of [
      "advanced-settings",
      "memory-configuration",
      "memory-technical",
      "external-tools",
      "advanced",
      "memory-processing",
      "memory-check",
      "memory-active",
    ])
      expect(document.getElementById(id)).toBeNull();
    const screen = within(document.body);
    expect(screen.getByLabelText("Remember across chats")).toBe(
      input("SUMMARY_ENABLED"),
    );
    expect(screen.getByLabelText("Generated summary target (characters)")).toBe(
      input("SUMMARY_CHAR_LIMIT"),
    );
    expect(input("SUMMARY_MODEL").getAttribute("aria-describedby")).toBe(
      "memory-model-help",
    );
    const automaticCost = document.getElementById("memory-off-help");
    expect(automaticCost?.textContent?.replace(/\s+/g, " ")).toContain(
      "Automatic processing may incur charges and has no daily spending cap",
    );
    expect(input("SUMMARY_ENABLED").getAttribute("aria-describedby")).toBe(
      "memory-off-help",
    );
    expect(input("SUMMARY_ENABLED").closest("label")?.nextElementSibling).toBe(
      automaticCost,
    );
    expect(document.getElementById("memory-help")?.textContent).not.toContain(
      "no daily spending cap",
    );
    expect(
      invoke.mock.calls.some(([command]) => command === "read_memory_status"),
    ).toBe(false);
  });
  it.each(["save", "legacy"])(
    "preserves collapsed/off/disabled custom scalar values through %s without clearing keys",
    async (action) => {
      if (action === "legacy") await legacySettings();
      const custom = {
        MEMORY_ENABLED: "false",
        MEMORY_EMBEDDING_PROVIDER: "ollama",
        MEMORY_EMBEDDING_MODEL: "custom-embedding",
        MEMORY_EMBEDDING_BASE_URL: "http://127.0.0.1:11435",
        MEMORY_EMBEDDING_DIMS: "768",
        MEMORY_TIMEOUT_MS: "15432",
        MEMORY_EXTRACTION_MODE: "off",
        MEMORY_EXTRACTION_TIMEOUT_MS: "5432",
        ...Object.fromEntries(
          fields
            .filter((f) => f.key.endsWith("_COMMAND"))
            .map((f) => [f.key, `/private/synthetic-tools/${f.key}`]),
        ),
      };
      for (const [key, value] of Object.entries(custom))
        input(key).value = value;
      input("MEMORY_EMBEDDING_MODEL").disabled = true;
      fireEvent.change(input("MEMORY_ENABLED"));
      let captured: unknown;
      const original = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command, args) => {
        if (
          command ===
          (action === "legacy" ? "adopt_provider_settings" : "save_settings")
        )
          captured = JSON.parse(JSON.stringify(args));
        return original(command, args);
      });
      if (action === "legacy")
        fireEvent.click(document.getElementById("reenter-provider")!);
      else fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() =>
        expect(captured).toMatchObject({
          input: {
            fields: custom,
            keys: { OPENAI_API_KEY: { intent: "unchanged" } },
          },
        }),
      );
      expect(
        Object.keys((captured as { input: { fields: object } }).input.fields),
      ).toHaveLength(fields.length);
      await waitFor(() =>
        expect(input("MEMORY_EMBEDDING_MODEL").disabled).toBe(false),
      );
    },
  );
  it("preserves explicit invalid hidden values for native validation without exposing technical editors", async () => {
    input("MEMORY_EMBEDDING_MODEL").value = "";
    let captured: unknown;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings")
        captured = JSON.parse(JSON.stringify(args));
      return original(command, args);
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(captured).toMatchObject({
        input: { fields: { MEMORY_EMBEDDING_MODEL: "" } },
      }),
    );
    fireEvent.invalid(input("MEMORY_TIMEOUT_MS"));
    expect(
      input("MEMORY_TIMEOUT_MS").closest("[hidden][inert]"),
    ).not.toBeNull();
    expect(document.getElementById("advanced-settings")).toBeNull();
  });
  it("retains non-secret failed-write drafts but cancel restores persisted custom values without another write", async () => {
    const original = invoke.getMockImplementation()!;
    let writes = 0;
    invoke.mockImplementation(async (command, args) => {
      if (command === "save_settings") {
        writes++;
        throw "Invalid configuration; precommit unchanged";
      }
      const result = await original(command, args);
      if (command === "read_settings")
        return {
          ...result,
          fields: {
            ...result.fields,
            MEMORY_EMBEDDING_MODEL: "persisted-custom",
            MEMORY_TIMEOUT_MS: "15432",
          },
        };
      return result;
    });
    input("MEMORY_EMBEDDING_MODEL").value = "draft-custom";
    input("MEMORY_TIMEOUT_MS").value = "23456";
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Non-secret draft retained",
      ),
    );
    expect(input("MEMORY_EMBEDDING_MODEL").value).toBe("draft-custom");
    expect(input("MEMORY_TIMEOUT_MS").value).toBe("23456");
    expect(
      input("MEMORY_EMBEDDING_MODEL").closest("[hidden][inert]"),
    ).not.toBeNull();
    expect(document.getElementById("memory-configuration")).toBeNull();
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(input("MEMORY_EMBEDDING_MODEL").value).toBe("persisted-custom"),
    );
    expect(input("MEMORY_TIMEOUT_MS").value).toBe("15432");
    expect(writes).toBe(1);
  });
  it("distinguishes unsaved memory drafts from saved startup settings without claiming running enablement", async () => {
    const draft = document.getElementById("memory-draft")!;
    fireEvent.change(input("SUMMARY_ENABLED"), { target: { value: "true" } });
    expect(draft.textContent).toContain(
      "Draft: On. Saved startup setting: Off. Unsaved changes.",
    );
    expect(draft.textContent).toContain("Save, then quit and reopen");
    expect(
      document
        .getElementById("memory-off-help")
        ?.textContent?.replace(/\s+/g, " "),
    ).toContain("saving On does not undo it");
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(draft.textContent).not.toContain("Unsaved changes"),
    );
    fireEvent.input(input("SUMMARY_CHAR_LIMIT"), { target: { value: "7000" } });
    expect(draft.textContent).toContain("Unsaved changes");
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() => expect(input("SUMMARY_CHAR_LIMIT").value).toBe("6000"));
    fireEvent.change(input("SUMMARY_MODEL"), {
      target: { value: "gpt-6-luna" },
    });
    expect(draft.textContent).toContain("Unsaved changes");
  });
  it("never requests memory diagnostics on open, navigation, Save, cancel or close", async () => {
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() => expect(input("save").disabled).toBe(false));
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "Edits cancelled",
      ),
    );
    await firstRun();
    review();
    fireEvent.click(document.getElementById("back")!);
    fireEvent.click(document.getElementById("next")!);
    listeners["desktop-settings-closed"]({ payload: "" });
    expect(
      invoke.mock.calls.some(([name]) => name === "read_memory_status"),
    ).toBe(false);
    for (const id of [
      "memory-active",
      "memory-check",
      "memory-configuration",
      "advanced-settings",
      "external-tools",
    ])
      expect(document.getElementById(id)).toBeNull();
    for (const field of fields.filter(
      (f) => f.legacy || f.key.endsWith("_COMMAND"),
    ))
      expect(input(field.key).closest("[hidden][inert]")).not.toBeNull();
  });
  it("hides the whole history date while off, requires an explicit date on, and preserves unsaved off/on drafts", async () => {
    const date = input("GARMIN_HISTORY_START_DATE");
    expect(date.value).toBe("");
    expect(date.defaultValue).toBe("");
    expect(date.type).toBe("text");
    expect(date.placeholder).toBe("YYYY-MM-DD");
    expect(date.closest("label")?.hidden).toBe(true);
    expect(date.disabled).toBe(true);
    expect(date.required).toBe(false);
    fireEvent.click(input("history-limited"));
    expect(date.closest("label")?.hidden).toBe(false);
    expect(date.disabled).toBe(false);
    expect(date.required).toBe(true);
    expect(date.validity.valueMissing).toBe(true);
    const savesBefore = invoke.mock.calls.filter(
      ([name]) => name === "save_settings",
    ).length;
    (document.getElementById("settings") as HTMLFormElement).requestSubmit();
    expect(
      invoke.mock.calls.filter(([name]) => name === "save_settings"),
    ).toHaveLength(savesBefore);
    for (const value of ["2025-02-30", "9999-01-01", "not-a-date"]) {
      fireEvent.input(date, { target: { value } });
      expect(date.validity.valid).toBe(false);
      expect(date.value).toBe(value);
    }
    fireEvent.input(date, { target: { value: "2024-01-01" } });
    expect(date.validity.valid).toBe(true);
    fireEvent.click(input("history-limited"));
    expect(date.closest("label")?.hidden).toBe(true);
    expect(date.value).toBe("2024-01-01");
    fireEvent.click(input("history-limited"));
    expect(date.value).toBe("2024-01-01");
    expect(within(document.body).getByLabelText("Import from")).toBe(date);
  });
  it.each(["2024-01-01", "not-a-date", "2025-02-30"])(
    "preserves saved limit %s on unrelated Save/failure/cancel; only explicit Off-and-Save clears it",
    async (savedDate) => {
      const original = invoke.getMockImplementation()!;
      const captured: Record<string, string>[] = [];
      invoke.mockImplementation(async (command, args) => {
        if (command === "save_settings") {
          captured.push(structuredClone(args.input.fields));
          throw "Invalid configuration; precommit unchanged.";
        }
        const result = await original(command, args);
        return command === "read_settings"
          ? {
              ...result,
              fields: {
                ...result.fields,
                GARMIN_HISTORY_START_DATE: savedDate,
              },
            }
          : result;
      });
      fireEvent.click(input("cancel"));
      await waitFor(() => expect(input("history-limited").checked).toBe(true));
      expect(input("GARMIN_HISTORY_START_DATE").closest("label")?.hidden).toBe(
        false,
      );
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() => expect(captured).toHaveLength(1));
      await waitFor(() => expect(input("save").disabled).toBe(false));
      expect(captured[0].GARMIN_HISTORY_START_DATE).toBe(savedDate);
      fireEvent.click(input("history-limited"));
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() => expect(captured).toHaveLength(2));
      await waitFor(() => expect(input("save").disabled).toBe(false));
      expect(captured[1].GARMIN_HISTORY_START_DATE).toBe("");
      fireEvent.click(input("cancel"));
      await waitFor(() => expect(input("history-limited").checked).toBe(true));
      expect(input("GARMIN_HISTORY_START_DATE").closest("label")?.hidden).toBe(
        false,
      );
    },
  );
  it("keeps Memory/custom maintenance draft through first-run navigation and Finish", async () => {
    await firstRun();
    review();
    input("MEMORY_ENABLED").value = "true";
    input("MEMORY_EMBEDDING_MODEL").value = "custom-first-run";
    fireEvent.click(document.getElementById("back")!);
    fireEvent.click(document.getElementById("next")!);
    let captured: unknown;
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "finish_onboarding") {
        captured = JSON.parse(JSON.stringify(args));
        throw "precommit failure; unchanged";
      }
      return original(command, args);
    });
    fireEvent.submit(document.getElementById("settings")!);
    await waitFor(() =>
      expect(captured).toMatchObject({
        input: {
          settings: {
            fields: {
              MEMORY_ENABLED: "true",
              MEMORY_EMBEDDING_MODEL: "custom-first-run",
            },
          },
        },
      }),
    );
    await waitFor(() =>
      expect(document.getElementById("status")?.textContent).toContain(
        "precommit failure",
      ),
    );
    expect(input("MEMORY_EMBEDDING_MODEL").value).toBe("custom-first-run");
  });
  it("serializes duplicate Finish, allows exact cancellation and exposes committed-state retry", async () => {
    await firstRun();
    review();
    let reject: (reason: string) => void = () => {};
    const original = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (command, args) => {
      if (command === "finish_onboarding")
        return new Promise((_, failure) => {
          reject = failure;
        });
      if (command === "read_onboarding")
        return {
          id: "native-first-run",
          eligible: true,
          database: "/private/task/new ü.sqlite",
          databaseCommitted: true,
          settingsCommitted: true,
        };
      return original(command, args);
    });
    fireEvent.submit(document.getElementById("settings")!);
    fireEvent.submit(document.getElementById("settings")!);
    expect(
      invoke.mock.calls.filter(([name]) => name === "finish_onboarding"),
    ).toHaveLength(1);
    expect(input("DATABASE_PATH").disabled).toBe(true);
    fireEvent.click(document.getElementById("cancel")!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("cancel_onboarding", {
        id: "native-first-run",
      }),
    );
    reject("Startup cancelled after settings commit; retained.");
    await waitFor(() =>
      expect(document.getElementById("save")?.textContent).toBe(
        "Retry opening saved Trainer",
      ),
    );
    expect(document.getElementById("review-summary")?.textContent).toContain(
      "Settings committed: true",
    );
    await waitFor(() => expect(input("save").disabled).toBe(false));
    expect(input("DATABASE_PATH").disabled).toBe(true);
    expect(input("AI_PROVIDER").disabled).toBe(true);
    expect(input("OPENAI_API_KEY").disabled).toBe(true);
    expect(document.getElementById("back")?.hidden).toBe(true);
    expect(document.getElementById("next")?.hidden).toBe(true);
    expect(document.getElementById("status")?.textContent).toContain(
      "retained",
    );
  });
  describe("closes Settings after a completed ordinary Save or Cancel", () => {
    const dialog = () =>
      document.getElementById("restart-required") as HTMLDialogElement;
    const closes = () =>
      invoke.mock.calls.filter(([name]) => name === "settings_close").length;
    function saveReturns(result: unknown) {
      const original = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command, args) =>
        command === "save_settings"
          ? typeof result === "function"
            ? (result as () => unknown)()
            : result
          : original(command, args),
      );
    }
    async function saved() {
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() =>
        expect(
          invoke.mock.calls.some(([name]) => name === "save_settings"),
        ).toBe(true),
      );
      await waitFor(() => expect(input("save").disabled).toBe(false));
    }
    it("closes on a clean Save without a modal", async () => {
      saveReturns({
        message: "Settings committed. Live fields applied.",
        restartRequired: false,
        warning: null,
      });
      await saved();
      await waitFor(() => expect(closes()).toBe(1));
      expect(dialog().open).toBe(false);
      expect(document.getElementById("status")?.textContent).toBe(
        "Settings committed. Live fields applied.",
      );
    });
    it.each(["OK", "Escape"])(
      "shows the restart notice and closes when dismissed with %s",
      async (how) => {
        saveReturns({
          message: "Settings committed.",
          restartRequired: true,
          warning: null,
        });
        input("save").focus();
        await saved();
        await waitFor(() => expect(dialog().open).toBe(true));
        expect(closes()).toBe(0);
        expect(document.getElementById("restart-heading")?.textContent).toBe(
          "Restart required",
        );
        expect(visible("restart-description")).toBe(true);
        expect(visible("save-warning")).toBe(false);
        expect(dialog().getAttribute("aria-describedby")).toBe(
          "restart-description",
        );
        expect(document.activeElement).toBe(input("restart-dismiss"));
        if (how === "OK") fireEvent.click(input("restart-dismiss"));
        else fireEvent.keyDown(input("restart-dismiss"), { key: "Escape" });
        expect(dialog().open).toBe(false);
        await waitFor(() => expect(closes()).toBe(1));
        expect(document.activeElement).toBe(input("save"));
      },
    );
    it("shows a native warning alone in the same modal contract, then closes", async () => {
      const warning =
        "Saved; live fields not applied. Reload to reconcile, or explicitly quit/reopen; no automatic retry.";
      saveReturns({
        message: `Settings committed. ${warning}`,
        restartRequired: false,
        warning,
      });
      input("save").focus();
      await saved();
      await waitFor(() => expect(dialog().open).toBe(true));
      expect(document.getElementById("restart-heading")?.textContent).toBe(
        "Saved with a warning",
      );
      expect(visible("restart-description")).toBe(false);
      expect(document.getElementById("save-warning")?.textContent).toBe(
        warning,
      );
      expect(dialog().getAttribute("aria-describedby")).toBe("save-warning");
      expect(dialog().querySelectorAll("button")).toHaveLength(1);
      expect(document.activeElement).toBe(input("restart-dismiss"));
      for (const shiftKey of [false, true]) {
        fireEvent.keyDown(input("restart-dismiss"), { key: "Tab", shiftKey });
        expect(document.activeElement).toBe(input("restart-dismiss"));
      }
      expect(closes()).toBe(0);
      fireEvent.keyDown(input("restart-dismiss"), { key: "Escape" });
      await waitFor(() => expect(closes()).toBe(1));
      expect(document.activeElement).toBe(input("save"));
    });
    it("combines restart and warning in one modal and resets copy for the next notice", async () => {
      const warning = "ChatGPT availability was not confirmed.";
      saveReturns({
        message: `Settings committed. ${warning}`,
        restartRequired: true,
        warning,
      });
      await saved();
      await waitFor(() => expect(dialog().open).toBe(true));
      expect(document.getElementById("restart-heading")?.textContent).toBe(
        "Restart required",
      );
      expect(visible("restart-description")).toBe(true);
      expect(visible("save-warning")).toBe(true);
      expect(document.getElementById("save-warning")?.textContent).toBe(
        warning,
      );
      expect(dialog().getAttribute("aria-describedby")).toBe(
        "restart-description save-warning",
      );
      fireEvent.click(input("restart-dismiss"));
      await waitFor(() => expect(closes()).toBe(1));
      saveReturns({
        message: "Settings committed.",
        restartRequired: true,
        warning: null,
      });
      await saved();
      await waitFor(() => expect(dialog().open).toBe(true));
      expect(visible("save-warning")).toBe(false);
      expect(document.getElementById("save-warning")?.textContent).toBe("");
    });
    it("closes after a successful Cancel without a modal", async () => {
      fireEvent.input(input("MEMORY_EMBEDDING_DIMS"), {
        target: { value: "2048" },
      });
      fireEvent.click(input("cancel"));
      await waitFor(() => expect(closes()).toBe(1));
      expect(input("MEMORY_EMBEDDING_DIMS").value).toBe("1536");
      expect(dialog().open).toBe(false);
      expect(document.getElementById("status")?.textContent).toContain(
        "Edits cancelled.",
      );
    });
    it("keeps Settings open with a short status when the close is refused", async () => {
      const original = invoke.getMockImplementation()!;
      invoke.mockImplementation(async (command, args) => {
        if (command === "settings_close")
          throw "Settings stays open without Trainer; use the window close button.";
        return original(command, args);
      });
      fireEvent.click(input("cancel"));
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toBe(
          "Edits cancelled. Saved settings and current backend unchanged; any independently committed database is retained. Settings could not close. Use the window close button.",
        ),
      );
      expect(input("save").disabled).toBe(false);
      await saved();
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toMatch(
          /Settings could not close\. Use the window close button\.$/,
        ),
      );
      expect(closes()).toBe(2);
    });
    it("never closes on Save refusal, unknown outcome, failed reload or failed Cancel reconcile", async () => {
      saveReturns(() => {
        throw "Validation/revision/private-store refusal";
      });
      await saved();
      expect(document.getElementById("status")?.textContent).toContain(
        "refusal",
      );
      saveReturns(() => {
        throw new Error("transport lost");
      });
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toContain(
          "Save outcome unknown",
        ),
      );
      const original = invoke.getMockImplementation()!;
      let failRead = false;
      invoke.mockImplementation(async (command, args) => {
        if (command === "save_settings")
          return { message: "Settings committed.", restartRequired: false };
        if (command === "read_settings" && failRead)
          throw "metadata unavailable";
        return original(command, args);
      });
      failRead = true;
      fireEvent.click(input("cancel"));
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toContain(
          "Saved settings are invalid or inaccessible.",
        ),
      );
      failRead = false;
      fireEvent.click(input("cancel"));
      await waitFor(() => expect(closes()).toBe(1));
      failRead = true;
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toContain(
          "reload failed",
        ),
      );
      expect(closes()).toBe(1);
      expect(dialog().open).toBe(false);
    });
    it("never closes when Settings closed during Save or after the notice was cleared by close", async () => {
      let release: (value: unknown) => void = () => {};
      saveReturns(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      fireEvent.submit(document.getElementById("settings")!);
      listeners["desktop-settings-closed"]({ payload: "" });
      release({ message: "Committed", restartRequired: false, warning: null });
      await waitFor(() => expect(input("save").disabled).toBe(false));
      expect(closes()).toBe(0);
      fireEvent.submit(document.getElementById("settings")!);
      release({ message: "Committed", restartRequired: true, warning: null });
      await waitFor(() => expect(dialog().open).toBe(true));
      listeners["desktop-settings-closed"]({ payload: "" });
      expect(dialog().open).toBe(false);
      fireEvent.click(input("restart-dismiss"));
      fireEvent.keyDown(input("restart-dismiss"), { key: "Escape" });
      await Promise.resolve();
      expect(closes()).toBe(0);
    });
    it("lets an in-flight Save decide closing when Cancel is pressed meanwhile", async () => {
      let release: (value: unknown) => void = () => {};
      saveReturns(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      fireEvent.submit(document.getElementById("settings")!);
      fireEvent.click(input("cancel"));
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toContain(
          "Edits cancelled.",
        ),
      );
      expect(closes()).toBe(0);
      release({ message: "Settings committed.", restartRequired: false });
      await waitFor(() => expect(closes()).toBe(1));
    });
    it("never closes in first-run setup, on Cancel or Finish", async () => {
      await firstRun();
      fireEvent.click(input("cancel"));
      await waitFor(() =>
        expect(document.getElementById("status")?.textContent).toContain(
          "Edits cancelled.",
        ),
      );
      for (let i = 0; i < 3; i++) fireEvent.click(input("next"));
      fireEvent.submit(document.getElementById("settings")!);
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith(
          "finish_onboarding",
          expect.anything(),
        ),
      );
      await waitFor(() => expect(input("save").disabled).toBe(false));
      expect(closes()).toBe(0);
      expect(dialog().open).toBe(false);
    });
  });
});

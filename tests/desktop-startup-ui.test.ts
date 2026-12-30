// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { fireEvent, waitFor } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("renders the closed progress stages and offers only Settings and Quit on failure", async () => {
  const html = readFileSync("src-tauri/ui/startup.html", "utf8");
  document.body.innerHTML = new DOMParser().parseFromString(
    html,
    "text/html",
  ).body.innerHTML;
  const get = (id: string) => document.getElementById(id)!;
  let notify = (_event: { payload: object }) => {};
  const invoke = vi.fn(async (command: string) =>
    command === "startup_status" ? { stage: "starting-outbeat" } : undefined,
  );
  vi.stubGlobal("__TAURI__", {
    core: { invoke },
    event: {
      async listen(name: string, callback: typeof notify) {
        expect(name).toBe("startup-stage");
        notify = callback;
      },
    },
  });
  window.eval(readFileSync("src-tauri/ui/startup.js", "utf8"));
  await waitFor(() =>
    expect(get("stage").textContent).toBe("Starting Outbeat"),
  );
  notify({ payload: { stage: "upgrading-data" } });
  expect(get("stage").textContent).toBe(
    "Upgrading your data. This can take a few minutes.",
  );
  expect(get("progress").hidden).toBe(false);
  notify({ payload: { stage: "opening" } });
  expect(get("stage").textContent).toBe("Opening");
  notify({ payload: { stage: "arbitrary text" } });
  expect(get("stage").textContent).toBe("Opening");
  const message =
    "Its local service didn't start. Quit Outbeat, then open it again.";
  notify({ payload: { stage: "error", message } });
  expect(get("progress").hidden).toBe(true);
  expect(get("error").hidden).toBe(false);
  expect(get("error").querySelector("h1")?.textContent).toBe(
    "Outbeat couldn't start",
  );
  expect(get("detail").textContent).toBe(message);
  fireEvent.click(get("open-settings"));
  fireEvent.click(get("quit"));
  expect(invoke.mock.calls).toEqual([
    ["startup_status"],
    ["startup_open_settings"],
    ["startup_quit"],
  ]);
});

/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const source = readFileSync("src-tauri/debug/smoke.js", "utf8");
const invoke = vi.fn(async (_name: string, _args: unknown) => {});
const scroll = vi.fn();
const select = vi.fn();

async function command(command: unknown) {
  await window.__trainerSmoke({
    requestId: "unit",
    expectedRunId: "unit",
    command,
  });
  return (invoke.mock.calls.at(-1)?.[1] as { result?: Record<string, unknown> })
    ?.result;
}
const selectFixture = () =>
  command({ type: "activityLabels", action: "trim-select" });
const charts = () => command({ type: "activityLabels", action: "trim-charts" });
const capture = () =>
  command({ type: "inspectView", view: "trimmedActivity", preset: "wide" });

beforeEach(() => {
  invoke.mockClear();
  scroll.mockClear();
  select.mockClear();
  window.__trainerOrdinaryIsolated = { runId: "unit" };
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: { invoke },
    configurable: true,
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [{ width: 10 }] as unknown as DOMRectList,
  );
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  document.body.innerHTML = `
    <main aria-label="AI trainer dashboard" data-renderer-ready="true">
      <button class="activity-list-item"><strong>Authored trimmed walk</strong></button>
      <button class="activity-list-item private-row"><strong>Private data</strong></button>
      <div class="selected-activity-heading"><h2>Authored trimmed walk</h2><p>2026-02-01 · walking · Garmin ID 83381</p></div>
      <div class="activity-chart-grid">
        <figure aria-label="Heart rate chart"><svg><polyline /></svg></figure>
        <figure aria-label="Elevation profile chart"><svg><polyline /></svg></figure>
        <figure aria-label="Speed chart"><figcaption><span>4.3 km/h–5.8 km/h</span></figcaption><svg><polyline /></svg></figure>
      </div>
    </main>`;
  document
    .querySelectorAll("button")
    .forEach((button) =>
      button.addEventListener("click", () => select(button.textContent)),
    );
  document.querySelector(".activity-chart-grid")!.scrollIntoView = scroll;
  window.eval(readFileSync("src-tauri/debug/capture-mask.js", "utf8"));
  window.eval(source);
});
afterEach(() => {
  window.__trainerSmokeRestore();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("selects and reveals only the known authored detail after the renderer confirms the clipped chart", async () => {
  expect(await selectFixture()).toMatchObject({ ok: true, choicesReady: true });
  expect(select.mock.calls).toEqual([["Authored trimmed walk"]]);
  expect(await charts()).toEqual({
    ok: true,
    action: "trim-charts",
    trustedInput: false,
    choicesReady: true,
    ready: true,
    contained: true,
  });
  expect(await capture()).toMatchObject({ ok: true, view: "trimmedActivity" });
  expect(
    document.querySelector("figure svg")?.hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  expect(
    document.querySelector(".private-row")?.hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  window.__trainerSmokeRestore();
  expect(document.querySelector("[data-smoke-reveal]")).toBeNull();
});

it("rejects extra fields, duplicate matches and a mismatched or unclipped panel", async () => {
  expect(
    (
      await command({
        type: "activityLabels",
        action: "trim-select",
        selector: "body",
      })
    )?.ok,
  ).toBe(false);
  const duplicate = document
    .querySelector(".activity-list-item")!
    .cloneNode(true);
  document.querySelector("main")!.append(duplicate);
  expect((await selectFixture())?.ok).toBe(false);
  expect(select).not.toHaveBeenCalled();
  document.querySelector(".selected-activity-heading p")!.textContent =
    "Unknown ID";
  expect((await charts())?.ready).toBe(false);
  expect((await capture())?.ok).toBe(false);
  document.querySelector(".selected-activity-heading p")!.textContent =
    "2026-02-01 · walking · Garmin ID 83381";
  document.querySelector("figcaption span")!.textContent = "3.6 km/h–53.2 km/h";
  expect((await charts())?.ready).toBe(false);
  expect((await capture())?.ok).toBe(false);
  expect(scroll).not.toHaveBeenCalled();
});

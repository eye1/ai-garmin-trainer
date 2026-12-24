// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("src-tauri/debug/smoke.js", "utf8");
const invoke = vi.fn(async (_command: string, _args: unknown) => {});
type Result = { ok: boolean; ready?: boolean; error?: string };
const smoke = window as unknown as {
  __trainerOrdinaryIsolated?: { runId: string; demo?: boolean };
  __trainerSmoke: (value: unknown) => Promise<void>;
  __trainerSmokeRestore: () => void;
};

async function demo(step: Record<string, unknown>): Promise<Result> {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    const pending = smoke.__trainerSmoke({
      requestId: "request",
      expectedRunId: "run",
      command: { type: "demo", step },
    });
    await vi.advanceTimersByTimeAsync(400);
    await pending;
  } finally {
    vi.useRealTimers();
  }
  return (invoke.mock.calls.at(-1)![1] as { result: Result }).result;
}

function load(options: { demo?: boolean; ordinary?: boolean } = {}) {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: { invoke },
    configurable: true,
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [{ width: 10 }] as unknown as DOMRectList,
  );
  document.body.innerHTML = `<section aria-label="AI trainer dashboard" data-renderer-ready="true">
    <div class="weekly-plan-panel">
      <nav class="weekly-tabs">
        ${["Current week", "Next week", "General Plan", "Charts", "History"]
          .map(
            (tab) =>
              `<button type="button" aria-pressed="false">${tab}</button>`,
          )
          .join("")}
      </nav>
      <div class="training-plan-content">
        <ul><li><button>2026-11-23 – 2026-11-29 · Plan · Review</button></li>
        <li><button>2026-11-16 – 2026-11-22 · Plan · Review</button></li></ul>
        <table class="weekly-kpi-table">
          <tbody>
            <tr><th>Ascent</th><td>900</td><td>812</td><td>36</td></tr>
            <tr><th>Outing</th><td>120</td><td>186</td><td>30</td></tr>
          </tbody>
          <tfoot><tr><th>Total</th><td colspan="3">96 of 100</td></tr></tfoot>
        </table>
      </div>
    </div>
    <div class="health-mode-controls">
      ${["Daily", "Weekly", "Monthly"]
        .map(
          (tab) => `<button role="tab" aria-selected="false">${tab}</button>`,
        )
        .join("")}
    </div>
    <div class="weekly-kpi-progress">
      <div class="weekly-progress-controls">
        <select>
          ${["1m", "2m", "3m", "6m", "12m"].map((v) => `<option value="${v}">${v}</option>`).join("")}
        </select>
      </div>
      <figure class="weekly-chart-block" aria-label="Weekly goal achievement (%)">
        <div class="weekly-progress-chart">
          <div class="recharts-wrapper"><svg>
            <circle class="recharts-line-dot"></circle>
            <circle class="recharts-line-dot"></circle>
          </svg>
          <div class="recharts-tooltip-wrapper" style="visibility: hidden">94%</div></div>
        </div>
      </figure>
    </div>
    <div class="activity-search-field"><input type="search" /></div>
    <select id="trainer-model"><option value="e1">Scripted demo — outbeat-demo-script</option></select>
  </section>`;
  smoke.__trainerOrdinaryIsolated =
    options.ordinary === false
      ? undefined
      : { runId: "run", demo: options.demo ?? true };
  window.eval(readFileSync("src-tauri/debug/capture-mask.js", "utf8"));
  window.eval(source);
}

beforeEach(() => invoke.mockReset());
afterEach(() => {
  smoke.__trainerSmokeRestore?.();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-trainer-demo-readout");
  delete smoke.__trainerOrdinaryIsolated;
  vi.restoreAllMocks();
});

const NEW_STEPS: Record<string, unknown>[] = [
  { action: "plan-tab", tab: "history" },
  { action: "plan-state", tab: "history" },
  { action: "history-week", index: 1 },
  { action: "history-week-state" },
  { action: "health-period", period: "monthly" },
  { action: "health-period-state", period: "monthly" },
  { action: "progress-period", period: "6m" },
  { action: "progress-period-state", period: "6m" },
  { action: "activity-search", text: "snow" },
  { action: "activity-search-state" },
  { action: "activity-tidy" },
  { action: "cell-mark", row: 1, column: 2 },
  { action: "total-mark" },
  { action: "readout", chart: "achievement", point: 1 },
  { action: "readout-state" },
  { action: "readout-clear" },
  { action: "chat-pending-state" },
  { action: "parallel-chat", operation: "held" },
  { action: "enlarge", widget: "route" },
  { action: "enlarge-state", widget: "route" },
  { action: "enlarge-close" },
  { action: "route-metric", metric: "speed" },
  { action: "route-metric-state", metric: "speed" },
  { action: "map-control", control: "two-d" },
  { action: "map-control", control: "rotate" },
  { action: "map-control", control: "north" },
  { action: "map-control", control: "fit" },
  { action: "map-state", expect: "mapbox" },
  { action: "presentation", zone: "UTC", label: "Outbeat coach" },
];

describe("demo-admitted scene actions", () => {
  it.each(["default (not isolated)", "ordinary without demo admission"])(
    "refuse every new action in a %s run",
    async (mode) => {
      load(mode.startsWith("default") ? { ordinary: false } : { demo: false });
      for (const step of NEW_STEPS) {
        const result = await demo(step);
        expect(result.ok, String(step.action)).toBe(false);
      }
      expect(
        document.querySelector("[data-trainer-demo-highlight]"),
      ).toBeNull();
      expect(
        document.querySelector("#trainer-model option")!.textContent,
      ).toContain("Scripted demo");
    },
  );

  it("observes only authored parallel-chat state and rejects extra fields or unbounded selection", async () => {
    load();
    const area = document.createElement("aside");
    area.className = "conversation-sidebar";
    area.innerHTML = `<button class="conversation-selector-toggle" aria-expanded="true"></button>
      <div class="conversation-list">
        <button class="conversation-select"><span>Parallel chat 1</span></button>
        <button class="conversation-select"><span>Private unrelated title</span></button>
        ${'<span class="conversation-marker-working"></span>'.repeat(7)}
      </div>`;
    document.body.append(area);
    const selection = area.querySelectorAll(".conversation-select");
    selection[0].addEventListener("click", () =>
      selection[0].setAttribute("aria-current", "true"),
    );
    const unrelated = vi.fn();
    selection[1].addEventListener("click", unrelated);
    expect(await demo({ action: "parallel-chat", operation: "held" })).toEqual({
      ok: true,
      ready: true,
    });
    expect(
      await demo({ action: "parallel-chat", operation: "select", slot: 1 }),
    ).toEqual({ ok: true, ready: true });
    for (const step of [
      { operation: "select", slot: 2 },
      { operation: "select", slot: 0 },
      { operation: "held", slot: 1 },
      { operation: "select", slot: 1, selector: "button" },
    ])
      expect((await demo({ action: "parallel-chat", ...step })).ok).toBe(false);
    expect(unrelated).not.toHaveBeenCalled();
  });

  it("completes an admitted snapshot request even when WebKit pauses animation frames", async () => {
    load();
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(123);
    const cancelFrame = vi.spyOn(window, "cancelAnimationFrame");
    expect((await demo({ action: "snapshot" })).ok).toBe(true);
    expect(cancelFrame).toHaveBeenCalledWith(123);
  });

  it("opens a plan tab by clicking the real tab button", async () => {
    load();
    const clicked = vi.fn();
    const button = [...document.querySelectorAll(".weekly-tabs button")].find(
      (el) => el.textContent === "History",
    ) as HTMLButtonElement;
    button.addEventListener("click", () => {
      clicked();
      button.setAttribute("aria-pressed", "true");
    });
    expect((await demo({ action: "plan-tab", tab: "history" })).ok).toBe(true);
    expect(clicked).toHaveBeenCalledOnce();
    expect(
      document.querySelector(".weekly-plan-panel .weekly-tabs"),
    ).not.toBeNull();
  });

  it("opens the Nth History week and refuses one past the list", async () => {
    load();
    const second = document.querySelectorAll(
      ".training-plan-content li button",
    )[1]!;
    const clicked = vi.fn();
    second.addEventListener("click", clicked);
    expect((await demo({ action: "history-week", index: 2 })).ok).toBe(true);
    expect(clicked).toHaveBeenCalledOnce();
    const result = await demo({ action: "history-week", index: 3 });
    expect(result.ok).toBe(false);
  });

  it("selects the Health and Progress periods and refuses an unknown period", async () => {
    load();
    const clicked = vi.fn();
    document
      .querySelectorAll(".health-mode-controls button")[2]!
      .addEventListener("click", clicked);
    expect(
      (await demo({ action: "health-period", period: "monthly" })).ok,
    ).toBe(true);
    expect(clicked).toHaveBeenCalledOnce();
    const select = document.querySelector(
      ".weekly-progress-controls select",
    ) as HTMLSelectElement;
    const changed = vi.fn();
    select.addEventListener("change", changed);
    expect((await demo({ action: "progress-period", period: "12m" })).ok).toBe(
      true,
    );
    expect(select.value).toBe("12m");
    expect(changed).toHaveBeenCalledOnce();
    expect((await demo({ action: "progress-period", period: "24m" })).ok).toBe(
      false,
    );
  });

  it("opens an enlarged widget through its real icon button and closes it through the real Close button", async () => {
    load();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button class="activity-widget-enlarge" aria-label="Enlarge Route map"></button>`,
    );
    const opener = document.querySelector(
      ".activity-widget-enlarge",
    ) as HTMLButtonElement;
    opener.addEventListener("click", () =>
      document.body.insertAdjacentHTML(
        "beforeend",
        `<dialog open class="activity-widget-dialog" aria-label="Route map">
          <div class="activity-widget-header"><h2>Route map</h2><button>Close</button></div>
          <svg class="route-map-svg"></svg></dialog>`,
      ),
    );
    document.addEventListener("click", (event) => {
      if ((event.target as Element).textContent === "Close")
        document.querySelector("dialog")?.remove();
    });
    expect(
      (await demo({ action: "enlarge-state", widget: "route" })).ready,
    ).toBe(false);
    expect((await demo({ action: "enlarge", widget: "route" })).ok).toBe(true);
    expect(
      (await demo({ action: "enlarge-state", widget: "route" })).ready,
    ).toBe(true);
    expect(
      (await demo({ action: "enlarge-state", widget: "zones" })).ready,
    ).toBe(false);
    expect((await demo({ action: "enlarge", widget: "speed" })).ok).toBe(false);
    expect((await demo({ action: "enlarge-close" })).ok).toBe(true);
    expect(document.querySelector("dialog")).toBeNull();
    expect((await demo({ action: "enlarge-close" })).ok).toBe(false);
  });

  it("presses a route colour button inside the enlarged route map only", async () => {
    load();
    const button = (label: string, disabled = false) =>
      `<button aria-pressed="${label === "Grade"}"${disabled ? ' aria-disabled="true"' : ""}>${label}</button>`;
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div role="group" aria-label="Route colour">${button("Speed")}</div>`,
    );
    expect((await demo({ action: "route-metric", metric: "speed" })).ok).toBe(
      false,
    );
    document.body.insertAdjacentHTML(
      "beforeend",
      `<dialog open class="activity-widget-dialog" aria-label="Route map">
        <div role="group" aria-label="Route colour">
          ${button("Grade")}${button("HR zone", true)}${button("Speed")}${button("Plain")}
        </div></dialog>`,
    );
    const dialog = document.querySelector("dialog")!;
    dialog.addEventListener("click", (event) => {
      const pressed = event.target as Element;
      if (pressed.getAttribute("aria-disabled") === "true") return;
      for (const other of dialog.querySelectorAll("button"))
        other.setAttribute("aria-pressed", String(other === pressed));
    });
    expect(
      (await demo({ action: "route-metric-state", metric: "speed" })).ready,
    ).toBe(false);
    expect((await demo({ action: "route-metric", metric: "speed" })).ok).toBe(
      true,
    );
    expect(
      (await demo({ action: "route-metric-state", metric: "speed" })).ready,
    ).toBe(true);
    expect(
      (await demo({ action: "route-metric-state", metric: "grade" })).ready,
    ).toBe(false);
    expect((await demo({ action: "route-metric", metric: "hr-zone" })).ok).toBe(
      false,
    );
    expect((await demo({ action: "route-metric", metric: "power" })).ok).toBe(
      false,
    );
    dialog.remove();
    expect(
      (await demo({ action: "route-metric-state", metric: "speed" })).ready,
    ).toBe(false);
  });

  it("switches Mapbox view and reports which route map is shown without a style picker", async () => {
    load();
    expect((await demo({ action: "map-control", control: "two-d" })).ok).toBe(
      false,
    );
    expect((await demo({ action: "map-state", expect: "mapbox" })).ready).toBe(
      false,
    );
    document.body.insertAdjacentHTML(
      "beforeend",
      `<dialog open class="activity-widget-dialog" aria-label="Route map">
        <div role="group" aria-label="Map view"><button aria-pressed="false">2D</button><button aria-pressed="true">3D</button></div>
        <svg class="route-map-svg"></svg>
        <div class="route-map-mapbox is-ready"></div>
        <p class="route-map-attribution">Map © Mapbox © OpenStreetMap.</p></dialog>`,
    );
    const dialog = document.querySelector("dialog")!;
    const [twoD, threeD] = dialog.querySelectorAll("button");
    const switchTo2D = vi.fn();
    const switchTo3D = vi.fn();
    twoD.addEventListener("click", switchTo2D);
    threeD.addEventListener("click", switchTo3D);
    expect((await demo({ action: "map-state", expect: "mapbox" })).ready).toBe(
      true,
    );
    expect(
      (await demo({ action: "map-state", expect: "standard" })).ready,
    ).toBe(false);
    expect((await demo({ action: "map-control", control: "two-d" })).ok).toBe(
      true,
    );
    expect((await demo({ action: "map-control", control: "three-d" })).ok).toBe(
      true,
    );
    expect(switchTo2D).toHaveBeenCalledOnce();
    expect(switchTo3D).toHaveBeenCalledOnce();
    expect(
      (await demo({ action: "map-control", control: "satellite" })).ok,
    ).toBe(false);
    threeD.disabled = true;
    expect((await demo({ action: "map-state", expect: "mapbox" })).ready).toBe(
      true,
    );
    expect((await demo({ action: "map-control", control: "three-d" })).ok).toBe(
      false,
    );
    expect(switchTo3D).toHaveBeenCalledOnce();
    twoD.disabled = true;
    expect((await demo({ action: "map-state", expect: "mapbox" })).ready).toBe(
      false,
    );
    dialog.querySelector(".route-map-mapbox")!.remove();
    const status = document.createElement("p");
    status.dataset.mapboxStatus = "fallback";
    dialog.append(status);
    for (const note of [
      "Mapbox unavailable",
      "Mapbox token refused",
      "Mapbox rate limit",
    ]) {
      status.textContent = `${note}; showing standard map.`;
      expect(
        (await demo({ action: "map-state", expect: "fallback" })).ready,
      ).toBe(true);
      expect(
        (await demo({ action: "map-state", expect: "standard" })).ready,
      ).toBe(false);
    }
    status.remove();
    expect(
      (await demo({ action: "map-state", expect: "standard" })).ready,
    ).toBe(true);
  });

  it("rotates a route-specific camera and distinguishes Fit from the compass's north reset", async () => {
    load();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<dialog open class="activity-widget-dialog" aria-label="Route map">
      <button aria-label="Reset route map view">Fit</button>
      <div class="route-map-mapbox is-ready">
        <canvas class="mapboxgl-canvas"></canvas>
        <button aria-label="Reset map north"><span class="mapboxgl-ctrl-icon" style="transform: rotate(-178deg)"></span></button>
      </div>
    </dialog>`,
    );
    const icon = document.querySelector<HTMLElement>(".mapboxgl-ctrl-icon")!;
    const canvas = document.querySelector("canvas")!;
    const mouseup = vi.fn();
    canvas.addEventListener("mouseup", mouseup);
    canvas.addEventListener("mousemove", (event) => {
      if (event.buttons === 2) icon.style.transform = "rotate(160deg)";
    });
    const compass = document.querySelector<HTMLButtonElement>(
      '[aria-label="Reset map north"]',
    )!;
    const fit = document.querySelector<HTMLButtonElement>(
      '[aria-label="Reset route map view"]',
    )!;
    compass.addEventListener("click", () => {
      icon.style.transform = "rotate(0deg)";
    });
    fit.addEventListener("click", () => {
      icon.style.transform = "rotate(-178deg)";
    });
    const control = (name: string) =>
      demo({ action: "map-control", control: name });
    expect(await control("fit")).toMatchObject({ ok: false });
    expect(await control("rotate")).toEqual({ ok: true });
    expect(mouseup).toHaveBeenCalledOnce();
    expect(await control("fit")).toEqual({ ok: true });
    expect(icon.style.transform).toBe("rotate(-178deg)");
    expect(await control("rotate")).toEqual({ ok: true });
    expect(await control("north")).toEqual({ ok: true });
    expect(document.activeElement).toBe(compass);
    expect(icon.style.transform).toBe("rotate(0deg)");
  });

  it("types the activity search through the real input and clears it after selection", async () => {
    load();
    const input = document.querySelector(
      "input[type=search]",
    ) as HTMLInputElement;
    const seen: string[] = [];
    input.addEventListener("input", () => seen.push(input.value));
    expect((await demo({ action: "activity-search", text: "snow" })).ok).toBe(
      true,
    );
    expect(input.value).toBe("snow");
    expect((await demo({ action: "activity-tidy" })).ok).toBe(true);
    expect(input.value).toBe("");
    expect(seen).toEqual(["snow", ""]);
  });

  it("marks one cell, then the total row, replacing the earlier mark", async () => {
    load();
    expect((await demo({ action: "cell-mark", row: 2, column: 3 })).ok).toBe(
      true,
    );
    const marked = () => [
      ...document.querySelectorAll("[data-trainer-demo-highlight]"),
    ];
    expect(marked().map((el) => el.textContent)).toEqual(["186"]);
    expect((await demo({ action: "total-mark" })).ok).toBe(true);
    expect(marked().map((el) => el.textContent)).toEqual([
      "Total",
      "96 of 100",
    ]);
    expect((await demo({ action: "cell-mark", row: 3, column: 1 })).ok).toBe(
      false,
    );
    expect((await demo({ action: "cell-mark", row: 1, column: 9 })).ok).toBe(
      false,
    );
  });

  it("lifts tooltip suppression only for an explicit read-out, then restores it", async () => {
    load();
    await demo({ action: "progress-period", period: "3m" });
    const root = document.documentElement;
    expect(
      document.getElementById("trainer-demo-chart-presentation")!.textContent,
    ).toContain("html:not([data-trainer-demo-readout])");
    const moved = vi.fn();
    document
      .querySelector(".recharts-wrapper")!
      .addEventListener("mousemove", moved);
    expect(
      (await demo({ action: "readout", chart: "achievement", point: 2 })).ok,
    ).toBe(true);
    expect(moved).toHaveBeenCalledOnce();
    expect(root.hasAttribute("data-trainer-demo-readout")).toBe(true);
    expect(
      (await demo({ action: "readout", chart: "achievement", point: 3 })).ok,
    ).toBe(false);
    expect((await demo({ action: "readout-clear" })).ok).toBe(true);
    expect(root.hasAttribute("data-trainer-demo-readout")).toBe(false);
  });

  it("relabels the model option for demo runs and keeps it through a re-render", async () => {
    load();
    expect(
      (
        await demo({
          action: "presentation",
          zone: "UTC",
          label: "Outbeat coach",
        })
      ).ok,
    ).toBe(true);
    const select = document.querySelector("#trainer-model")!;
    expect(select.querySelector("option")!.textContent).toBe("Outbeat coach");
    select.innerHTML =
      '<option value="e1">Scripted demo — outbeat-demo-script</option>';
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(select.querySelector("option")!.textContent).toBe("Outbeat coach");
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("UTC");
    expect(
      (
        await demo({
          action: "presentation",
          zone: "Europe/Rome",
          label: "Outbeat coach",
        })
      ).ok,
    ).toBe(true);
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
      "Europe/Rome",
    );
  });
});

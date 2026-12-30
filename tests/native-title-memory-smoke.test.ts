/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const source = readFileSync("src-tauri/debug/smoke.js", "utf8");
const invoke = vi.fn(async (_name: string, _args: unknown) => {});
const smoke = window;
const prompt = "T0435 authored recovery week question";
const notice =
  "Memory isn't updating: the provider's service is having problems. Outbeat tries again about every hour.";
let clicks: string[];

async function command(command: unknown) {
  await smoke.__trainerSmoke({
    requestId: "unit",
    expectedRunId: "unit",
    command,
  });
  return (invoke.mock.calls.at(-1)?.[1] as { result: Record<string, unknown> })
    .result;
}

function render(title = prompt, noticeText = notice) {
  document.body.innerHTML = `
    <section aria-label="AI trainer dashboard" data-renderer-ready="true">
      <header class="app-topbar"><nav class="app-nav">
        <button aria-label="Memory" class="chrome-button">Memory<span class="attention-dot" aria-hidden="true"></span></button>
      </nav></header>
      <section class="trainer-card"><div class="chat-header-notices">
        <div class="chat-title-bar"><span class="chat-title-text"></span>
          <button class="secondary-button chat-title-action">Generate title</button></div>
        <div class="memory-paused-notice" role="status"><span></span>
          <button class="secondary-button">Retry now</button>
          <button class="secondary-button">Open Memory</button>
          <button class="memory-paused-dismiss" aria-label="Dismiss memory notice">×</button></div>
      </div><div class="transcript">private copied transcript</div></section>
    </section>`;
  document.querySelector(".chat-title-text")!.textContent = title;
  document.querySelector(".memory-paused-notice > span")!.textContent =
    noticeText;
  for (const button of document.querySelectorAll("button"))
    button.addEventListener("click", () =>
      clicks.push(
        button.getAttribute("aria-label") || button.textContent!.trim(),
      ),
    );
}

beforeEach(() => {
  invoke.mockReset();
  clicks = [];
  smoke.__trainerOrdinaryIsolated = { runId: "unit" };
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: { invoke },
    configurable: true,
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    () => [{ width: 10 }] as unknown as DOMRectList,
  );
  vi.stubGlobal("innerWidth", 1280);
  vi.stubGlobal("innerHeight", 850);
  render();
  window.eval(readFileSync("src-tauri/debug/capture-mask.js", "utf8"));
  window.eval(source);
});
afterEach(() => {
  smoke.__trainerSmokeRestore();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("observes only closed booleans and clicks only the fixed controls", async () => {
  const observed = await command({ type: "titleMemory", action: "observe" });
  expect(observed).toEqual({
    ok: true,
    action: "observe",
    trustedInput: false,
    titleAction: true,
    titleRunning: false,
    titleFailed: false,
    authoredExcerpt: true,
    noticeVisible: true,
    noticeRetryEnabled: true,
    attention: true,
    contained: true,
  });
  expect(JSON.stringify(observed)).not.toContain("private");
  await command({ type: "titleMemory", action: "generate-title" });
  const otherRetry = document.createElement("button");
  otherRetry.textContent = "Retry now";
  const otherClick = vi.fn();
  otherRetry.addEventListener("click", otherClick);
  document.body.append(otherRetry);
  await command({ type: "titleMemory", action: "memory-retry" });
  expect(clicks).toEqual(["Generate title", "Retry now"]);
  expect(otherClick).not.toHaveBeenCalled();
});

it("refuses extra fields, unknown actions and non-authored titles", async () => {
  for (const request of [
    { type: "titleMemory", action: "rename" },
    { type: "titleMemory", action: "observe", selector: "body" },
  ])
    expect((await command(request)).ok).toBe(false);
  render("Private copied first message");
  expect(
    (await command({ type: "titleMemory", action: "generate-title" })).ok,
  ).toBe(false);
  expect(clicks).toEqual([]);
});

it("reveals only the authored header controls and masks the transcript", async () => {
  const result = await command({
    type: "inspectView",
    view: "chat-header",
    preset: "wide",
  });
  expect(result.ok).toBe(true);
  expect(
    document
      .querySelector(".chat-title-text")!
      .hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  expect(
    document
      .querySelector(".memory-paused-notice > span")!
      .hasAttribute("data-smoke-reveal"),
  ).toBe(true);
  expect(
    document.querySelector(".transcript")!.hasAttribute("data-smoke-reveal"),
  ).toBe(false);
  smoke.__trainerSmokeRestore();
  render(prompt, "Private changed notice text");
  expect(
    (
      await command({
        type: "inspectView",
        view: "chat-header",
        preset: "wide",
      })
    ).ok,
  ).toBe(false);
});

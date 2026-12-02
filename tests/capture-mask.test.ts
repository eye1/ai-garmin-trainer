/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("src-tauri/debug/capture-mask.js", "utf8");
type Mask = {
  revealPath(
    nodes: Iterable<Element>,
    options: {
      mark(el: HTMLElement): void;
      allowText?(el: HTMLElement): boolean;
    },
  ): void;
  assertNoRenderedLeak(
    isAllowed: (el: HTMLElement) => boolean,
    options?: { includeUnrendered: boolean },
  ): void;
};
let mask: Mask;
const get = (id: string) => document.getElementById(id)!;

beforeEach(() => {
  document.body.innerHTML = "";
  window.eval(source);
  mask = (window as unknown as { __trainerCaptureMask: Mask })
    .__trainerCaptureMask;
});

describe("capture mask mechanics", () => {
  it("marks distinct ancestors with attributes or inline visibility, not leaves or body", () => {
    document.body.innerHTML =
      '<main id="main">  <div id="container"><p id="leaf">Allowed leaf</p><p id="other">Another leaf</p></div></main>';
    const nodes = [get("leaf"), get("other")];
    const mark = vi.fn((el: HTMLElement) => el.setAttribute("data-reveal", ""));
    mask.revealPath(nodes, { mark });
    expect(mark.mock.calls).toEqual([[get("container")], [get("main")]]);
    expect([...document.querySelectorAll("[data-reveal]")]).toEqual([
      get("main"),
      get("container"),
    ]);
    mask.revealPath(nodes, {
      mark: (el) => el.style.setProperty("visibility", "visible", "important"),
    });
    expect(get("main").style.getPropertyPriority("visibility")).toBe(
      "important",
    );
    expect(get("container").style.visibility).toBe("visible");
    expect(get("leaf").style.visibility).toBe("");
  });

  it("does not mark either path if one ancestor has unapproved direct text", () => {
    document.body.innerHTML =
      '<main><div><p id="safe">Safe</p></div><div id="status">Reviewed<small id="label">Status</small></div></main>';
    const mark = vi.fn();
    const nodes = [get("safe"), get("label")];
    expect(() => mask.revealPath(nodes, { mark })).toThrow(
      "direct ancestor text",
    );
    expect(mark).not.toHaveBeenCalled();
    mask.revealPath(nodes, { mark, allowText: (el) => el === get("status") });
    expect(mark).toHaveBeenCalledWith(get("status"));
  });

  it("refuses rendered leaks without mistaking hidden or unrendered boxes for leaks", () => {
    document.body.innerHTML =
      '<div id="hidden" style="visibility:hidden"></div><div id="cached" hidden style="visibility:visible"></div><div id="visible"></div>';
    for (const id of ["hidden", "visible"])
      Object.defineProperty(get(id), "getClientRects", {
        value: () => [{ width: 10 }],
      });
    expect(() => mask.assertNoRenderedLeak(() => false)).toThrow(
      "rendered leak",
    );
    const allowed = (el: HTMLElement) => el === get("visible");
    expect(() => mask.assertNoRenderedLeak(allowed)).not.toThrow();
    expect(() =>
      mask.assertNoRenderedLeak(allowed, { includeUnrendered: true }),
    ).toThrow("rendered leak");
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MiniLineChart } from "../src/app/dashboard/activity-charts";

const elapsed = [0, 10, 20, 200, 210, 300];
const points = elapsed.map((elapsedSec, index) => ({
  elapsedSec,
  sourceElapsedSec: elapsedSec,
  heartRate: 100 + index * 10,
  altitudeMeters: 50 + index,
  speedKmh: 5 + index,
  gradePct: null,
}));
const pause = { startSec: 20, endSec: 200 };

function chart(
  props: Partial<React.ComponentProps<typeof MiniLineChart>> = {},
) {
  return (
    <MiniLineChart
      title="Metric"
      unit="units"
      valueKey="heartRate"
      points={points}
      domainStartSec={0}
      domainEndSec={300}
      {...props}
    />
  );
}
const svg = (name: string | RegExp = /^Metric over elapsed time/) =>
  screen.getByRole("img", { name });

beforeEach(() => {
  // 320x120 CSS pixels: one model unit per pixel.
  vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 320,
    height: 120,
    right: 320,
    bottom: 120,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Activity chart pauses", () => {
  it.each(["heartRate", "altitudeMeters", "speedKmh"] as const)(
    "breaks the %s line at the pause and shades a labelled band",
    (valueKey) => {
      render(chart({ valueKey, pauses: [pause] }));
      const lines = svg().querySelectorAll("polyline");
      expect(lines).toHaveLength(2);
      // The first line ends where the pause starts, the second begins where it ends.
      const band = svg().querySelector(".activity-chart-pause-band")!;
      const bandStart = Number(band.getAttribute("x"));
      const bandEnd = bandStart + Number(band.getAttribute("width"));
      const lastX = (polyline: Element, which: "first" | "last") => {
        const pairs = polyline.getAttribute("points")!.split(" ");
        return Number(
          pairs[which === "first" ? 0 : pairs.length - 1]!.split(",")[0],
        );
      };
      expect(lastX(lines[0]!, "last")).toBeCloseTo(bandStart, 0);
      expect(lastX(lines[1]!, "first")).toBeCloseTo(bandEnd, 0);
      expect(band.getAttribute("height")).toBe("96");
      expect(
        svg().querySelector(".activity-chart-pause-label")?.textContent,
      ).toBe("Paused");
    },
  );

  it("mentions paused stretches in the accessible name only when there are any", () => {
    const { unmount } = render(chart({ pauses: [pause] }));
    expect(
      svg("Metric over elapsed time; paused stretches shown"),
    ).toBeTruthy();
    unmount();
    render(chart({ pauses: [] }));
    expect(svg()).toBeTruthy();
  });

  it.each([{ pauses: [] }, {}])(
    "draws one unbroken line and no band without pauses (%j)",
    (props) => {
      render(chart(props));
      expect(svg().querySelectorAll("polyline")).toHaveLength(1);
      expect(svg().querySelector(".activity-chart-pause-band")).toBeNull();
      expect(svg().querySelector(".activity-chart-pause-label")).toBeNull();
    },
  );

  it("draws several pauses as several bands and segments", () => {
    render(
      chart({
        points: [0, 10, 100, 110, 200, 210].map((elapsedSec) => ({
          elapsedSec,
          heartRate: 100 + elapsedSec / 10,
          altitudeMeters: null,
          gradePct: null,
        })),
        domainEndSec: 210,
        pauses: [
          { startSec: 10, endSec: 100 },
          { startSec: 110, endSec: 200 },
        ],
      }),
    );
    expect(svg().querySelectorAll("polyline")).toHaveLength(3);
    expect(svg().querySelectorAll(".activity-chart-pause-band")).toHaveLength(
      2,
    );
  });

  it("keeps a lone sample between two pauses visible as a zero-length segment", () => {
    render(
      chart({
        points: [0, 10, 100, 200, 210].map((elapsedSec) => ({
          elapsedSec,
          heartRate: 100,
          altitudeMeters: null,
          gradePct: null,
        })),
        domainEndSec: 210,
        pauses: [
          { startSec: 10, endSec: 100 },
          { startSec: 100, endSec: 200 },
        ],
      }),
    );
    const lines = [...svg().querySelectorAll("polyline")];
    expect(lines).toHaveLength(3);
    const [a, b] = lines[1]!.getAttribute("points")!.split(" ");
    expect(a).toBe(b);
  });

  it("omits the label, not the shading, when the band is too narrow", () => {
    render(
      chart({
        points: [0, 10, 41, 51, 3000].map((elapsedSec) => ({
          elapsedSec,
          heartRate: 100,
          altitudeMeters: null,
          gradePct: null,
        })),
        domainEndSec: 3000,
        pauses: [{ startSec: 10, endSec: 41 }],
      }),
    );
    expect(svg().querySelector(".activity-chart-pause-band")).not.toBeNull();
    expect(svg().querySelector(".activity-chart-pause-label")).toBeNull();
  });

  it("neither intercepts pointer events nor changes hover snapping", () => {
    render(chart({ pauses: [pause] }));
    expect(
      svg()
        .querySelector(".activity-chart-pauses")!
        .getAttribute("aria-hidden"),
    ).toBe("true");
    // x=100 is inside the pause band (model x 8..314): nearest sample is still recorded.
    fireEvent.pointerMove(svg(), { clientX: 100 });
    const cursor = svg().querySelector(".activity-chart-cursor line")!;
    const x = Number(cursor.getAttribute("x1"));
    const recordedXs = points.map((p) => 8 + (p.elapsedSec / 300) * 306);
    expect(recordedXs.some((rx) => Math.abs(rx - x) < 0.01)).toBe(true);
  });

  it("keeps the terrain highlight drawn alongside a pause band", () => {
    render(
      chart({ pauses: [pause], selectedInterval: { start: 10, end: 210 } }),
    );
    expect(svg().querySelector(".terrain-selection")).not.toBeNull();
    expect(svg().querySelector(".activity-chart-pause-band")).not.toBeNull();
  });
});

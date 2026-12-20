import { vi } from "vitest";

export function stubJsdomChartSize() {
  const measurements = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(
        private readonly callback: (
          entries: { target: Element; contentRect: DOMRectReadOnly }[],
        ) => void,
      ) {}

      private measure?: () => void;

      observe(target: Element) {
        this.disconnect();
        if (target.classList.contains("recharts-responsive-container")) {
          Object.defineProperties(target, {
            clientWidth: { configurable: true, value: 720 },
            clientHeight: { configurable: true, value: 240 },
          });
        }
        this.measure = () =>
          this.callback([
            { target, contentRect: new DOMRectReadOnly(0, 0, 720, 240) },
          ]);
        measurements.add(this.measure);
      }

      disconnect() {
        if (this.measure) measurements.delete(this.measure);
        this.measure = undefined;
      }
    },
  );
  return () => {
    for (const measure of measurements) measure();
  };
}

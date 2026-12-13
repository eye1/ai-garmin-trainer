// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildActivityDashboardRoute } from "../src/lib/analytics/activity-dashboard-calculations";
import { routeMetricScale } from "../src/lib/analytics/route-metric-colour";
import {
  MAPBOX_FALLBACK_NOTE,
  mapboxErrorReason,
  mapboxLineGradient,
  mapboxMarkers,
  mapboxPosition,
  mapboxRouteBounds,
  mapboxSelection,
} from "../src/app/dashboard/mapbox-route-layers";

type Handler = (event: unknown) => void;

class FakeMap {
  static instances: FakeMap[] = [];
  handlers = new Map<string, Handler[]>();
  sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  layers = new Map<string, Record<string, unknown>>();
  canvas = document.createElement("canvas");
  removed = false;
  styleLoading = true;
  setTerrain = vi.fn((_terrain: unknown) => {
    if (this.styleLoading) throw new Error("Style is not done loading");
  });
  setFog = vi.fn((_fog: unknown) => {
    if (this.styleLoading) throw new Error("Style is not done loading");
  });
  setStyle = vi.fn((_url: string, _options?: unknown) => {
    this.styleLoading = true;
    this.layers.clear();
    this.sources.clear();
  });
  easeTo = vi.fn();
  fitBounds = vi.fn();
  cameraForBounds = vi.fn(() => ({ zoom: 12, center: [14, 46] }));
  zoomIn = vi.fn();
  zoomOut = vi.fn();
  setPaintProperty = vi.fn();
  constructor(readonly options: Record<string, unknown>) {
    FakeMap.instances.push(this);
  }
  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  once(event: string, handler: Handler) {
    this.on(event, handler);
  }
  off() {}
  emit(event: string, payload: unknown = {}) {
    if (event === "style.load") this.styleLoading = false;
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
  remove() {
    this.removed = true;
  }
  addSource(id: string) {
    this.sources.set(id, { setData: vi.fn() });
  }
  getSource(id: string) {
    return this.sources.get(id);
  }
  addLayer(layer: Record<string, unknown>) {
    this.layers.set(layer.id as string, layer);
  }
  getLayer(id: string) {
    return this.layers.get(id);
  }
  getCanvas() {
    return this.canvas;
  }
  resize() {}
  setConfigProperty() {}
}

const PUBLIC_TOKEN = "pk.synthetic-public-token";

function northRoute() {
  const route = buildActivityDashboardRoute(
    Array.from({ length: 9 }, (_, index) => ({
      elapsedSec: index * 60,
      lat: 46 + index * 0.0045,
      lon: 14,
      altitudeMeters: 300 + index * 10,
      gradePct: null,
      distanceMeters: index * 500,
      heartRate: 150,
    })),
  );
  route.points = route.points.map((point, index) => ({
    ...point,
    gradePct: index % 2 ? 8 : -8,
    speedKmh: 4 + index,
  }));
  return route;
}

let tokenStatus = 200;
let tokenSaved = true;
let scriptOutcome: "load" | "error" | "silent" = "load";
let supported = true;
let webgl = true;

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "HEAD")
        return new Response(null, { status: tokenSaved ? 204 : 404 });
      return new Response(
        JSON.stringify(tokenStatus === 200 ? { token: PUBLIC_TOKEN } : {}),
        { status: tokenStatus },
      );
    }),
  );
}

function installScriptLoader() {
  const append = document.head.append.bind(document.head);
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    append(...nodes);
    for (const node of nodes) {
      if (!(node instanceof HTMLScriptElement)) continue;
      if (scriptOutcome === "silent") continue;
      queueMicrotask(() => {
        if (scriptOutcome === "load")
          (window as unknown as { mapboxgl: unknown }).mapboxgl = {
            accessToken: "",
            supported: () => supported,
            Map: FakeMap,
          };
        node.dispatchEvent(new Event(scriptOutcome));
      });
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() =>
    webgl ? ({} as RenderingContext) : null,
  );
}

async function renderExpanded(configured = true) {
  const { RouteMap } = await import("../src/app/dashboard/activity-charts");
  const view = render(
    <RouteMap
      route={northRoute()}
      viewport={{ width: 900, height: 520 }}
      mapboxConfigured={configured}
      expanded
    />,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return view;
}

function attribution() {
  return document.querySelector(".route-map-attribution")?.textContent ?? "";
}

beforeEach(() => {
  vi.resetModules();
  FakeMap.instances = [];
  tokenStatus = 200;
  tokenSaved = true;
  scriptOutcome = "load";
  supported = true;
  webgl = true;
  delete (window as unknown as { mapboxgl?: unknown }).mapboxgl;
  document.head.innerHTML = "";
  installFetch();
  installScriptLoader();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Mapbox layer helpers", () => {
  const route = northRoute();
  const scale = routeMetricScale("grade", route.points, []);

  it("builds a monotonic line-progress gradient from the shared colours", () => {
    const gradient = mapboxLineGradient(route.points, scale) as unknown[];
    expect(gradient.slice(0, 3)).toEqual([
      "interpolate",
      ["linear"],
      ["line-progress"],
    ]);
    const stops = gradient.slice(3);
    const positions = stops.filter((_, index) => index % 2 === 0) as number[];
    expect(positions[0]).toBe(0);
    expect(positions.at(-1)).toBe(1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(positions.length);
    expect(stops[1]).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("returns a plain colour for degenerate routes", () => {
    expect(mapboxLineGradient(route.points.slice(0, 1), scale)).toMatch(/^#/);
  });

  it("places start, finish and km markers and finds bounds", () => {
    const markers = mapboxMarkers(route.points, route.kmMarkers);
    expect(markers.features.map((feature) => feature.properties.kind)).toEqual([
      "km",
      "km",
      "km",
      "start",
      "finish",
    ]);
    expect(mapboxRouteBounds(route.points)).toEqual([
      [14, 46],
      [14, route.points.at(-1)!.lat],
    ]);
    expect(mapboxRouteBounds([])).toBeNull();
  });

  it("follows chart hover and the terrain selection", () => {
    expect(mapboxPosition(route.points, 125).features).toHaveLength(1);
    expect(mapboxPosition(route.points, null).features).toHaveLength(0);
    expect(mapboxPosition(route.points, 9999).features).toHaveLength(0);
    expect(
      mapboxSelection(route.points, { start: 60, end: 240 }).features,
    ).toHaveLength(1);
    expect(mapboxSelection(route.points, null).features).toHaveLength(0);
  });

  it("classifies authorisation and quota errors only", () => {
    expect(mapboxErrorReason({ error: { status: 401 } })).toBe("auth");
    expect(mapboxErrorReason({ error: { status: 403 } })).toBe("auth");
    expect(mapboxErrorReason({ error: { status: 429 } })).toBe("quota");
    expect(mapboxErrorReason({ error: { status: 404 } })).toBeNull();
    expect(mapboxErrorReason({ error: new Error("tile") })).toBeNull();
  });
});

describe("Mapbox view and fallback", () => {
  it("never requests Mapbox without a saved token, inline or expanded", async () => {
    tokenSaved = false;
    await renderExpanded(false);
    expect(document.head.querySelector("script")).toBeNull();
    expect(FakeMap.instances).toHaveLength(0);
    expect(attribution()).toMatch(/OpenTopoMap/);
    expect(attribution()).not.toContain(MAPBOX_FALLBACK_NOTE);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([
      "/api/route-map/mapbox-token",
    ]);
    expect(vi.mocked(fetch).mock.calls[0][1]?.method).toBe("HEAD");
    const { RouteMap } = await import("../src/app/dashboard/activity-charts");
    cleanup();
    vi.mocked(fetch).mockClear();
    render(<RouteMap route={northRoute()} mapboxConfigured />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(document.head.querySelector("script")).toBeNull();
  });

  it("loads the pinned SDK with SRI and shows Mapbox only after load", async () => {
    await renderExpanded();
    const script = document.head.querySelector("script")!;
    expect(script.src).toMatch(
      /^https:\/\/api\.mapbox\.com\/mapbox-gl-js\/v3\.\d+\.\d+\/mapbox-gl\.js$/,
    );
    expect(script.integrity).toMatch(/^sha384-/);
    expect(script.crossOrigin).toBe("anonymous");
    const link = document.head.querySelector("link")!;
    expect(link.integrity).toMatch(/^sha384-/);
    const [map] = FakeMap.instances;
    expect(map.options.accessToken).toBe(PUBLIC_TOKEN);
    expect(map.options.style).toBe("mapbox://styles/mapbox/outdoors-v12");
    expect(map.options.pitch).toBe(50);
    expect(document.querySelector(".route-map-svg")).toBeTruthy();
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeNull();
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    expect(map.cameraForBounds).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ pitch: 50 }),
    );
    expect(map.easeTo).toHaveBeenCalledWith(
      expect.objectContaining({ zoom: 12.5, pitch: 50, duration: 0 }),
    );
    expect(map.setTerrain).toHaveBeenCalledWith({
      source: "trainer-dem",
      exaggeration: 1.6,
    });
    expect(map.layers.get("trainer-route")!.paint).toMatchObject({
      "line-occlusion-opacity": 0.45,
    });
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeTruthy();
    expect(attribution()).toMatch(/Mapbox/);
    expect(attribution()).toMatch(/route area and your IP/);
    expect(document.body.textContent).not.toContain(PUBLIC_TOKEN);
    fireEvent.click(screen.getByRole("button", { name: "2D" }));
    expect(map.setTerrain).toHaveBeenLastCalledWith(null);
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0 }),
    );
    expect(map.setStyle).not.toHaveBeenCalled();
    const terrainCalls = map.setTerrain.mock.calls.length;
    fireEvent.change(screen.getByLabelText("Map style"), {
      target: { value: "standard" },
    });
    expect(map.setStyle).toHaveBeenLastCalledWith(
      "mapbox://styles/mapbox/standard",
      { diff: false, config: { basemap: { lightPreset: "dusk" } } },
    );
    expect(map.setTerrain).toHaveBeenCalledTimes(terrainCalls);
    expect(
      (screen.getByLabelText("Map style") as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "3D" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "HR zone" }));
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeTruthy();
    act(() => map.emit("style.load"));
    expect(
      (screen.getByLabelText("Map style") as HTMLSelectElement).disabled,
    ).toBe(false);
    expect(map.layers.get("trainer-route")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    expect(map.setTerrain).toHaveBeenLastCalledWith({
      source: "trainer-dem",
      exaggeration: 1.6,
    });
    fireEvent.click(screen.getByRole("button", { name: "Speed" }));
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      "trainer-route",
      "line-gradient",
      expect.arrayContaining(["interpolate"]),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Reset route map view" }),
    );
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ duration: 600 }),
    );
  });

  async function expectFallback() {
    expect(attribution()).toContain(MAPBOX_FALLBACK_NOTE);
    expect(attribution().split(MAPBOX_FALLBACK_NOTE)).toHaveLength(2);
    expect(attribution()).toMatch(/OpenTopoMap/);
    expect(document.querySelector(".route-map-svg")).toBeTruthy();
    expect(document.querySelector(".route-map-mapbox")).toBeNull();
    expect(
      document.querySelectorAll(".route-map-route-line line").length,
    ).toBeGreaterThan(0);
  }

  it.each([
    ["token fetch failure", () => (tokenStatus = 404)],
    ["SDK or SRI load failure", () => (scriptOutcome = "error")],
    ["WebGL unavailable", () => (webgl = false)],
    ["SDK reports unsupported", () => (supported = false)],
  ])("falls back on %s without a map", async (_name, arrange) => {
    arrange();
    await renderExpanded();
    await expectFallback();
    expect(FakeMap.instances).toHaveLength(0);
  });

  it.each([
    ["401", { error: { status: 401 } }],
    ["403", { error: { status: 403 } }],
    ["429", { error: { status: 429 } }],
  ])(
    "falls back on a %s map error and removes the map",
    async (_name, event) => {
      await renderExpanded();
      const [map] = FakeMap.instances;
      act(() => map.emit("error", event));
      await expectFallback();
      expect(map.removed).toBe(true);
    },
  );

  it("keeps the Mapbox map on unrelated tile errors", async () => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("error", { error: { status: 404 } });
      map.emit("style.load");
      map.emit("load");
    });
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeTruthy();
  });

  it("falls back on WebGL context loss", async () => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    act(() => {
      map.canvas.dispatchEvent(new Event("webglcontextlost"));
    });
    await expectFallback();
  });

  it("falls back on a style-load timeout and does not retry in a loop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    scriptOutcome = "silent";
    const { RouteMap } = await import("../src/app/dashboard/activity-charts");
    render(
      <RouteMap
        route={northRoute()}
        viewport={{ width: 900, height: 520 }}
        mapboxConfigured
        expanded
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    await expectFallback();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(document.head.querySelectorAll("script")).toHaveLength(0);
    expect(FakeMap.instances).toHaveLength(0);
  });

  it("does not fall back when the style loaded but drawing is paused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { RouteMap } = await import("../src/app/dashboard/activity-charts");
    render(
      <RouteMap
        route={northRoute()}
        viewport={{ width: 900, height: 520 }}
        mapboxConfigured
        expanded
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const [map] = FakeMap.instances;
    act(() => map.emit("style.load"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(attribution()).not.toContain(MAPBOX_FALLBACK_NOTE);
    expect(document.querySelector(".route-map-svg")).toBeTruthy();
    act(() => map.emit("load"));
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeTruthy();
  });

  it("applies a saved or removed token live after Settings Save", async () => {
    tokenSaved = false;
    await renderExpanded(false);
    expect(FakeMap.instances).toHaveLength(0);
    tokenSaved = true;
    await act(async () => {
      window.dispatchEvent(new Event("trainer-live-settings-applied"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(FakeMap.instances).toHaveLength(1);
    tokenSaved = false;
    await act(async () => {
      window.dispatchEvent(new Event("trainer-live-settings-applied"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(FakeMap.instances[0].removed).toBe(true);
    expect(document.querySelector(".route-map-mapbox")).toBeNull();
    expect(attribution()).not.toContain(MAPBOX_FALLBACK_NOTE);
  });
});

describe("Mapbox token route", () => {
  it("returns the token only to the app's own same-origin map request, never cached", async () => {
    vi.stubEnv("MAPBOX_ACCESS_TOKEN", PUBLIC_TOKEN);
    const { GET, HEAD } =
      await import("../src/app/api/route-map/mapbox-token/route");
    const request = (headers: Record<string, string>) =>
      new Request("http://127.0.0.1/api/route-map/mapbox-token", { headers });
    const ok = GET(
      request({ "x-trainer-map-token": "1", "sec-fetch-site": "same-origin" }),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ token: PUBLIC_TOKEN });
    for (const headers of [
      {} as Record<string, string>,
      { "x-trainer-map-token": "1", "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-origin" },
    ]) {
      const refused = GET(request(headers));
      expect(refused.status).toBe(403);
      expect(await refused.text()).not.toContain(PUBLIC_TOKEN);
    }
    expect(HEAD(request({ "x-trainer-map-token": "1" })).status).toBe(204);
    vi.stubEnv("MAPBOX_ACCESS_TOKEN", "sk.synthetic-secret");
    expect(GET(request({ "x-trainer-map-token": "1" })).status).toBe(404);
    expect(HEAD(request({ "x-trainer-map-token": "1" })).status).toBe(404);
    vi.unstubAllEnvs();
  });
});

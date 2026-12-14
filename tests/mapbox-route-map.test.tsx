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
  classifyMapboxFailure,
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
  bearing = 0;
  width = 900;
  height = 520;
  easeTo = vi.fn(
    ({
      bearing,
    }: {
      bearing: number;
      pitch: number;
      zoom?: number;
      duration: number;
    }) => {
      this.bearing = bearing;
    },
  );
  addControl = vi.fn();
  fitBounds = vi.fn();
  queryTerrainElevation = vi.fn(
    (_coordinate: [number, number]): number | null => null,
  );
  cameraForBounds = vi.fn(() => ({ zoom: 12, center: [14, 46] }));
  zoomIn = vi.fn();
  zoomOut = vi.fn();
  triggerRepaint = vi.fn();
  setPaintProperty = vi.fn();
  constructor(readonly options: Record<string, unknown>) {
    Object.defineProperties(options.container as HTMLElement, {
      clientWidth: { configurable: true, get: () => this.width },
      clientHeight: { configurable: true, get: () => this.height },
    });
    FakeMap.instances.push(this);
  }
  on(event: string, handler: Handler) {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }
  once(event: string, handler: Handler) {
    const once = (payload: unknown) => {
      this.off(event, once);
      handler(payload);
    };
    this.on(event, once);
  }
  off(event: string, handler: Handler) {
    this.handlers.set(
      event,
      (this.handlers.get(event) ?? []).filter(
        (listener) => listener !== handler,
      ),
    );
  }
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
  removeSource = vi.fn((id: string) => this.sources.delete(id));
  isSourceLoaded = vi.fn(() => true);
  addLayer(layer: Record<string, unknown>) {
    this.layers.set(layer.id as string, layer);
  }
  getLayer(id: string) {
    return this.layers.get(id);
  }
  getCanvas() {
    return this.canvas;
  }
  resize = vi.fn();
  setConfigProperty() {}
}

const PUBLIC_TOKEN = "pk.synthetic-public-token";

function northRoute(direction: 1 | -1 = 1) {
  const route = buildActivityDashboardRoute(
    Array.from({ length: 9 }, (_, index) => ({
      elapsedSec: index * 60,
      lat: 46 + direction * index * 0.0045,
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
            NavigationControl: class {
              constructor(readonly options: object) {}
            },
            AttributionControl: class {
              constructor(readonly options: object) {}
            },
          };
        node.dispatchEvent(new Event(scriptOutcome));
      });
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() =>
    webgl ? ({} as RenderingContext) : null,
  );
}

async function renderExpanded(configured = true, route = northRoute()) {
  const { RouteMap } = await import("../src/app/dashboard/activity-charts");
  const view = render(
    <RouteMap
      route={route}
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

function mapStatus() {
  return document.querySelector(".route-map-status")?.textContent ?? "";
}

function viewButton(mode: "2D" | "3D") {
  return screen.getByRole<HTMLButtonElement>("button", { name: mode });
}

function selectStyle(style: string) {
  fireEvent.change(screen.getByLabelText("Map style"), {
    target: { value: style },
  });
}

const DEM_429 = {
  sourceId: "trainer-dem",
  source: { type: "raster-dem" },
  tile: {},
  error: { status: 429 },
};
const SATELLITE_429 = {
  error: {
    status: 429,
    url: `https://api.mapbox.com/v4/mapbox.satellite/9/7/8.webp?access_token=${PUBLIC_TOKEN}`,
  },
};
const GENERIC_NOTE = "Mapbox unavailable; showing standard map.";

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

  it.each([
    [DEM_429, { kind: "terrain", reason: "quota" }],
    [
      {
        error: {
          status: 503,
          url: "https://api.mapbox.com/v4/mapbox.mapbox-terrain-dem-v1.json",
        },
      },
      { kind: "terrain", reason: "unavailable" },
    ],
    [SATELLITE_429, { kind: "imagery", reason: "quota" }],
    [
      {
        sourceId: "satellite",
        source: { url: "mapbox://mapbox.satellite", type: "raster" },
        error: new Error("network"),
      },
      { kind: "imagery", reason: "unavailable" },
    ],
    [
      { ...DEM_429, error: { status: 401 } },
      { kind: "fallback", reason: "auth" },
    ],
    [
      { ...SATELLITE_429, error: { ...SATELLITE_429.error, status: 403 } },
      { kind: "fallback", reason: "auth" },
    ],
    [{ source: { type: "raster" }, tile: {}, error: { status: 429 } }, null],
    [
      { source: { type: "vector" }, error: { status: 503 } },
      { kind: "fallback", reason: "basemap" },
    ],
    [{ source: { type: "vector" }, tile: {}, error: { status: 503 } }, null],
    [
      { source: { type: "vector" }, tile: {}, error: { status: 429 } },
      { kind: "fallback", reason: "quota" },
    ],
    [
      {
        error: {
          status: 404,
          url: "https://api.mapbox.com/styles/v1/mapbox/dark-v11",
        },
      },
      { kind: "fallback", reason: "basemap" },
    ],
    [{ error: { status: 429 } }, { kind: "fallback", reason: "quota" }],
    [
      {
        error: {
          status: 429,
          url: "https://api.mapbox.com/fonts/v1/mapbox/font/0.pbf",
        },
      },
      null,
    ],
    [{ error: { status: 404 } }, null],
    [{ error: new Error("tile") }, null],
    [
      {
        error: {
          status: 429,
          url: "https://api.mapbox.com.example/v4/mapbox.satellite/1/1/1.jpg",
        },
      },
      { kind: "fallback", reason: "quota" },
    ],
  ])(
    "classifies pinned-SDK resource context without returning raw metadata (%#)",
    (event, expected) => {
      expect(classifyMapboxFailure(event)).toEqual(expected);
    },
  );
});

describe("Mapbox view and fallback", () => {
  it("never requests Mapbox without a saved token, inline or expanded", async () => {
    tokenSaved = false;
    await renderExpanded(false);
    expect(document.head.querySelector("script")).toBeNull();
    expect(FakeMap.instances).toHaveLength(0);
    expect(attribution()).toMatch(/OpenTopoMap/);
    expect(mapStatus()).toBe("");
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

  it("loads the pinned SDK with SRI and shows the first fitted frame only after load", async () => {
    await renderExpanded(true, northRoute(-1));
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
    expect(map.options.projection).toBe("mercator");
    expect(map.options.locale).toEqual({
      "NavigationControl.ResetBearing": "Reset map north",
    });
    expect(map.addControl).toHaveBeenCalledWith(
      expect.objectContaining({
        options: { showCompass: true, showZoom: false },
      }),
      "top-right",
    );
    expect(map.addControl).toHaveBeenCalledWith(
      expect.objectContaining({ options: { compact: false } }),
      "bottom-right",
    );
    expect(map.options.attributionControl).toBe(false);
    expect(document.querySelector(".route-map-svg")).toBeTruthy();
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeNull();
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    expect(map.cameraForBounds).not.toHaveBeenCalled();
    expect(map.easeTo).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        zoom: expect.any(Number),
        pitch: 47,
        duration: 0,
      }),
    );
    const fitted = map.easeTo.mock.calls[0][0];
    expect(Math.abs(fitted.bearing)).toBeGreaterThanOrEqual(135);
    expect(map.setTerrain).toHaveBeenCalledWith({
      source: "trainer-dem",
      exaggeration: 1.6,
    });
    expect(map.layers.get("trainer-route")!.paint).toMatchObject({
      "line-occlusion-opacity": 0.45,
    });
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeTruthy();
    expect(attribution()).toMatch(/Mapbox/);
    expect(attribution()).toMatch(
      /your token and IP; requests may reveal the route area/,
    );
    expect(screen.getByText("Right-drag to rotate and tilt")).toBeTruthy();
    expect(document.body.textContent).not.toContain(PUBLIC_TOKEN);
    fireEvent.click(screen.getByRole("button", { name: "2D" }));
    expect(map.setTerrain).toHaveBeenLastCalledWith(null);
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0, zoom: 12 }),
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
    expect(map.easeTo).toHaveBeenLastCalledWith({ ...fitted, duration: 600 });
    map.bearing = 62;
    const fits = map.easeTo.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Speed" }));
    expect(map.setPaintProperty).toHaveBeenCalledWith(
      "trainer-route",
      "line-gradient",
      expect.arrayContaining(["interpolate"]),
    );
    expect(map.easeTo).toHaveBeenCalledTimes(fits);
    expect(map.bearing).toBe(62);
    fireEvent.click(
      screen.getByRole("button", { name: "Reset route map view" }),
    );
    expect(map.easeTo).toHaveBeenLastCalledWith({ ...fitted, duration: 600 });
  });

  it("preserves a manual 3D turn across style and late tiles, but refits a real resize", async () => {
    let observeResize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observeResize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    const wide = map.easeTo.mock.calls[0][0];
    map.easeTo.mockClear();
    map.bearing = 87;
    act(observeResize);
    selectStyle("light");
    act(() => {
      map.emit("style.load");
      map.emit("sourcedata", { sourceId: "trainer-dem" });
      map.emit("render");
    });
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(map.bearing).toBe(87);

    selectStyle("outdoors");
    map.width = 330;
    act(observeResize);
    expect(map.easeTo).not.toHaveBeenCalled();
    act(() => map.emit("style.load"));
    expect(map.easeTo).toHaveBeenCalledOnce();
    const narrow = map.easeTo.mock.calls[0][0];
    expect(narrow).toMatchObject({ duration: 0, pitch: wide.pitch });
    expect(narrow.zoom).not.toBe(wide.zoom);
    act(observeResize);
    expect(map.easeTo).toHaveBeenCalledOnce();
  });

  it("queries loaded terrain only at a fit and backs off without another camera move", async () => {
    const route = northRoute();
    await renderExpanded(true, route);
    const [map] = FakeMap.instances;
    map.queryTerrainElevation.mockReturnValue(0);
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    const first = map.easeTo.mock.calls[0][0];
    map.easeTo.mockClear();
    const high = route.points.at(-1)!;
    map.queryTerrainElevation.mockImplementation(([, lat]) =>
      lat === high.lat ? 4000 : 0,
    );
    act(() => {
      map.emit("sourcedata", { sourceId: "trainer-dem" });
      map.emit("render");
    });
    expect(map.easeTo).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Reset route map view" }),
    );
    expect(map.queryTerrainElevation).toHaveBeenCalledWith([
      high.lon,
      high.lat,
    ]);
    expect(map.easeTo).toHaveBeenCalledOnce();
    const fitted = map.easeTo.mock.calls[0][0];
    expect(fitted.zoom).toBeLessThan(first.zoom!);
    expect(fitted).toMatchObject({
      bearing: first.bearing,
      pitch: first.pitch,
      duration: 600,
    });
  });

  function expectFallback(note = GENERIC_NOTE) {
    expect(mapStatus()).toBe(note);
    expect(
      document.querySelectorAll('[data-mapbox-status="fallback"]'),
    ).toHaveLength(1);
    expect(attribution()).not.toContain(note);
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
    expectFallback();
    expect(FakeMap.instances).toHaveLength(0);
  });

  it.each([
    [
      "401",
      { ...DEM_429, error: { status: 401 } },
      "Mapbox token refused; showing standard map.",
    ],
    [
      "403",
      { error: { status: 403 } },
      "Mapbox token refused; showing standard map.",
    ],
    [
      "429",
      { error: { status: 429 } },
      "Mapbox rate limit; showing standard map.",
    ],
    [
      "style 404",
      {
        error: {
          status: 404,
          url: "https://api.mapbox.com/styles/v1/mapbox/outdoors-v12",
        },
      },
      GENERIC_NOTE,
    ],
    [
      "vector metadata",
      { source: { type: "vector" }, error: { status: 503 } },
      GENERIC_NOTE,
    ],
  ])("falls back on %s and removes the map", async (_name, event, note) => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => map.emit("error", event));
    expectFallback(note);
    expect(map.removed).toBe(true);
  });

  it("shows a painted 2D route without load after a DEM limit and never restores the failing DEM", async () => {
    let resize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => map.emit("style.load"));
    expect(map.getSource("trainer-dem")).toBeTruthy();
    await act(async () => {
      map.emit("error", DEM_429);
      map.emit("error", DEM_429);
    });
    map.isSourceLoaded.mockReturnValueOnce(false);
    act(() => map.emit("render"));
    expect(document.querySelector(".route-map-mapbox.is-ready")).toBeNull();
    act(() => map.emit("render"));
    expect(map.getLayer("trainer-route-casing")).toBeTruthy();
    expect(map.getLayer("trainer-ends")).toBeTruthy();
    expect(map.removeSource).toHaveBeenCalledExactlyOnceWith("trainer-dem");
    expect(map.setTerrain).toHaveBeenLastCalledWith(null);
    expect(mapStatus()).toBe("Mapbox 3D terrain rate-limited; showing 2D.");
    expect(
      screen.getByRole("region", { name: /^Mapbox 2D route map/ }),
    ).toBeTruthy();
    expect(viewButton("2D").getAttribute("aria-pressed")).toBe("true");
    expect(viewButton("3D").disabled).toBe(true);
    map.easeTo.mockClear();
    act(() => map.emit("load"));
    expect(map.easeTo).not.toHaveBeenCalled();
    const terrainCalls = map.setTerrain.mock.calls.length;
    fireEvent.click(viewButton("3D"));
    fireEvent.click(
      screen.getByRole("button", { name: "Reset route map view" }),
    );
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0, duration: 600 }),
    );
    map.width = 620;
    act(() => resize());
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0, duration: 0 }),
    );
    selectStyle("light");
    act(() => map.emit("style.load"));
    expect(map.getSource("trainer-dem")).toBeUndefined();
    expect(map.setTerrain.mock.calls.slice(terrainCalls)).toEqual([[null]]);
    expect(viewButton("3D").disabled).toBe(true);
    expect(attribution()).toContain("your token and IP");
    expect(map.removed).toBe(false);
  });

  it("offers another style when Satellite imagery fails before style.load, preserving a separate terrain limit", async () => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    selectStyle("satellite");
    act(() => {
      map.emit("error", SATELLITE_429);
      map.emit("style.load");
    });
    expect(mapStatus()).toBe(
      "Satellite imagery rate-limited; try another style.",
    );
    expect(viewButton("3D").disabled).toBe(false);
    expect(map.getLayer("trainer-route")).toBeTruthy();
    map.bearing = 87;
    await act(async () => map.emit("error", DEM_429));
    expect(mapStatus()).toBe(
      "Satellite imagery rate-limited; try another style. 3D terrain rate-limited.",
    );
    expect(map.easeTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ pitch: 0, bearing: 0, zoom: 12, duration: 0 }),
    );
    expect(attribution()).toContain("requests may reveal the route area");
    expect(document.body.textContent).not.toContain(PUBLIC_TOKEN);
    expect(map.setStyle).toHaveBeenCalledTimes(1);
    selectStyle("outdoors");
    act(() => {
      map.emit("style.load");
      map.emit("error", SATELLITE_429);
    });
    expect(mapStatus()).toBe("Mapbox 3D terrain rate-limited; showing 2D.");
    expect(map.getLayer("trainer-route")).toBeTruthy();
    expect(map.removed).toBe(false);
  });

  it("makes Satellite usable on a fresh opening even when imagery blocks load", async () => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    selectStyle("satellite");
    await act(async () => {
      window.dispatchEvent(new Event("trainer-live-settings-applied"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const next = FakeMap.instances[1];
    act(() => {
      next.emit("error", SATELLITE_429);
      next.emit("style.load");
    });
    expect(next.triggerRepaint).toHaveBeenCalledOnce();
    act(() => next.emit("render"));
    expect(
      screen.getByRole("region", { name: /Satellite style/ }),
    ).toBeTruthy();
    expect(screen.getByLabelText<HTMLSelectElement>("Map style").disabled).toBe(
      false,
    );
    expect(next.getLayer("trainer-route")).toBeTruthy();
    expect(mapStatus()).toMatch(/Satellite imagery rate-limited/);
  });

  it("starts a new token generation with terrain available and ignores the removed map's callbacks", async () => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    await act(async () => map.emit("error", DEM_429));
    expect(viewButton("3D").disabled).toBe(true);
    await act(async () => {
      window.dispatchEvent(new Event("trainer-live-settings-applied"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const next = FakeMap.instances[1];
    act(() => {
      map.emit("error", { error: { status: 401 } });
      map.emit("style.load");
      next.emit("style.load");
      next.emit("load");
    });
    expect(map.removed).toBe(true);
    expect(next.removed).toBe(false);
    expect(viewButton("3D").disabled).toBe(false);
    expect(viewButton("3D").getAttribute("aria-pressed")).toBe("true");
    expect(mapStatus()).toBe("");
  });

  it("keeps the Mapbox map on unrelated tile errors", async () => {
    await renderExpanded();
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("error", {
        source: { type: "raster" },
        tile: {},
        error: { status: 429 },
      });
      map.emit("error", { tile: {}, error: { status: 404 } });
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
    expectFallback();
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
    expectFallback();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(document.head.querySelectorAll("script")).toHaveLength(0);
    expect(FakeMap.instances).toHaveLength(0);
  });

  it("falls back when a newly selected style never loads", async () => {
    await renderExpanded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const [map] = FakeMap.instances;
    act(() => {
      map.emit("style.load");
      map.emit("load");
    });
    selectStyle("light");
    await act(async () => vi.advanceTimersByTimeAsync(21_000));
    expectFallback();
    expect(map.removed).toBe(true);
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
    expect(mapStatus()).toBe("");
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
    expect(mapStatus()).toBe("");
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

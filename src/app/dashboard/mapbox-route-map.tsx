"use client";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { acceptFailure } from "@/lib/diagnostics/accepted-failure";
import type { ActivityDashboardPayload } from "./contracts";
import {
  fetchMapboxToken,
  loadMapboxGl,
  mapboxTokenSaved,
  MapboxLoadError,
  MAPBOX_LOAD_TIMEOUT_MS,
  type MapboxMap,
} from "./mapbox-loader";
import {
  MAPBOX_3D_PITCH,
  MAPBOX_STYLES,
  MAPBOX_TERRAIN_EXAGGERATION,
  mapboxErrorReason,
  mapboxLineGradient,
  mapboxMarkers,
  mapboxPosition,
  mapboxRouteBounds,
  mapboxRouteLine,
  mapboxSelection,
  type MapboxFallbackReason,
  type MapboxStyleId,
} from "./mapbox-route-layers";
import type { RouteMetricScale } from "../../lib/analytics/route-metric-colour";

type Route = ActivityDashboardPayload["route"];

type TimeInterval = { start: number; end: number };

export type MapboxViewState = "loading" | "ready" | "fallback";

const DEM_SOURCE = "trainer-dem";

const ROUTE_SOURCE = "trainer-route";

const MARKER_SOURCE = "trainer-markers";

const POSITION_SOURCE = "trainer-position";

const SELECTION_SOURCE = "trainer-selection";

const FIT_PADDING = { top: 48, right: 48, bottom: 112, left: 48 };

function emissive(style: MapboxStyleId, property: string) {
  return style === "standard" ? { [`${property}-emissive-strength`]: 1 } : {};
}

function addRouteLayers(
  map: MapboxMap,
  style: MapboxStyleId,
  route: Route,
  scale: RouteMetricScale,
) {
  const slot = style === "standard" ? { slot: "top" } : {};
  const source = (id: string, definition: Record<string, unknown>) => {
    if (!map.getSource(id)) map.addSource(id, definition);
  };
  const layer = (definition: Record<string, unknown>) => {
    if (!map.getLayer(definition.id as string)) map.addLayer(definition);
  };
  source(DEM_SOURCE, {
    type: "raster-dem",
    url: "mapbox://mapbox.mapbox-terrain-dem-v1",
    tileSize: 512,
    maxzoom: 14,
  });
  source(ROUTE_SOURCE, {
    type: "geojson",
    lineMetrics: true,
    data: mapboxRouteLine(route.points),
  });
  source(SELECTION_SOURCE, {
    type: "geojson",
    data: mapboxSelection(route.points, null),
  });
  source(MARKER_SOURCE, {
    type: "geojson",
    data: mapboxMarkers(route.points, route.kmMarkers ?? []),
  });
  source(POSITION_SOURCE, {
    type: "geojson",
    data: mapboxPosition(route.points, null),
  });
  const round = { "line-cap": "round", "line-join": "round" };
  layer({
    id: "trainer-route-casing",
    type: "line",
    source: ROUTE_SOURCE,
    ...slot,
    layout: round,
    paint: {
      "line-color": "#14121b",
      "line-width": 9,
      "line-opacity": 0.8,
      ...emissive(style, "line"),
    },
  });
  layer({
    id: "trainer-route",
    type: "line",
    source: ROUTE_SOURCE,
    ...slot,
    layout: round,
    paint: {
      "line-width": 5.5,
      "line-occlusion-opacity": 0.45,
      "line-gradient": mapboxLineGradient(route.points, scale),
      ...emissive(style, "line"),
    },
  });
  layer({
    id: "trainer-selection",
    type: "line",
    source: SELECTION_SOURCE,
    ...slot,
    layout: round,
    paint: {
      "line-color": "#ffc3da",
      "line-width": 7,
      ...emissive(style, "line"),
    },
  });
  layer({
    id: "trainer-km",
    type: "circle",
    source: MARKER_SOURCE,
    ...slot,
    filter: ["==", ["get", "kind"], "km"],
    paint: {
      "circle-radius": 8,
      "circle-color": "#1d1b26",
      "circle-stroke-color": "#f6ece4",
      "circle-stroke-width": 1.5,
      ...emissive(style, "circle"),
    },
  });
  layer({
    id: "trainer-km-label",
    type: "symbol",
    source: MARKER_SOURCE,
    ...slot,
    filter: ["==", ["get", "kind"], "km"],
    layout: {
      "text-field": ["get", "label"],
      "text-size": 10,
      "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
      "text-allow-overlap": false,
    },
    paint: { "text-color": "#ffffff", ...emissive(style, "text") },
  });
  layer({
    id: "trainer-ends",
    type: "circle",
    source: MARKER_SOURCE,
    ...slot,
    filter: ["in", ["get", "kind"], ["literal", ["start", "finish"]]],
    paint: {
      "circle-radius": 7,
      "circle-color": ["match", ["get", "kind"], "start", "#8fb58a", "#f6c48a"],
      "circle-stroke-color": "#14121b",
      "circle-stroke-width": 2,
      ...emissive(style, "circle"),
    },
  });
  layer({
    id: "trainer-ends-label",
    type: "symbol",
    source: MARKER_SOURCE,
    ...slot,
    filter: ["in", ["get", "kind"], ["literal", ["start", "finish"]]],
    layout: {
      "text-field": ["get", "label"],
      "text-size": 12,
      "text-offset": [
        "match",
        ["get", "kind"],
        "start",
        ["literal", [0, -1.4]],
        ["literal", [0, 1.4]],
      ],
      "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
      "text-allow-overlap": true,
    },
    paint: {
      "text-color": "#ffffff",
      "text-halo-color": "#14121b",
      "text-halo-width": 1.6,
      ...emissive(style, "text"),
    },
  });
  layer({
    id: "trainer-position",
    type: "circle",
    source: POSITION_SOURCE,
    ...slot,
    paint: {
      "circle-radius": 7,
      "circle-color": "#f6c48a",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 3,
      ...emissive(style, "circle"),
    },
  });
}

const MAPBOX_3D_ZOOM_BOOST = 0.5;

function fitRoute(
  map: MapboxMap,
  route: Route,
  threeD: boolean,
  duration: number,
) {
  const bounds = mapboxRouteBounds(route.points);
  if (!bounds) return;
  const pitch = threeD ? MAPBOX_3D_PITCH : 0;
  const camera = map.cameraForBounds(bounds, {
    padding: FIT_PADDING,
    pitch,
    bearing: 0,
  });
  if (!camera) return;
  map.easeTo({
    ...camera,
    zoom: camera.zoom + (threeD ? MAPBOX_3D_ZOOM_BOOST : 0),
    pitch,
    bearing: 0,
    duration,
  });
}

function applyTerrain(map: MapboxMap, style: MapboxStyleId, threeD: boolean) {
  map.setTerrain(
    threeD
      ? { source: DEM_SOURCE, exaggeration: MAPBOX_TERRAIN_EXAGGERATION }
      : null,
  );
  if (style !== "standard")
    map.setFog(
      threeD
        ? {
            range: [1, 12],
            color: style === "dark" ? "#1d1b26" : "#dfe6ee",
            "horizon-blend": 0.08,
            "high-color": "#5b7bb5",
            "space-color": "#1d1b26",
            "star-intensity": 0.1,
          }
        : null,
    );
}

export function useMapboxRouteMap({
  enabled,
  generation,
  container,
  route,
  scale,
  style,
  threeD,
  selectedSourceElapsedSec,
  selectedStoredElapsedInterval,
  onFallback,
}: {
  enabled: boolean;
  generation: number;
  container: HTMLDivElement | null;
  route: Route;
  scale: RouteMetricScale;
  style: MapboxStyleId;
  threeD: boolean;
  selectedSourceElapsedSec: number | null;
  selectedStoredElapsedInterval: TimeInterval | null;
  onFallback: (reason: MapboxFallbackReason) => void;
}) {
  const [outcome, setOutcome] = useState<{
    generation: number;
    state: MapboxViewState;
  } | null>(null);
  const state: MapboxViewState =
    outcome?.generation === generation ? outcome.state : "loading";
  const [styleGeneration, setStyleGeneration] = useState(0);
  const [loadedStyle, setLoadedStyle] = useState<MapboxStyleId | null>(null);
  const mapRef = useRef<MapboxMap | null>(null);
  const appliedStyle = useRef<MapboxStyleId | null>(null);
  const styleLoaded = useRef(false);
  const snapshot = useEffectEvent(() => ({ route, scale, style, threeD }));
  const reportFallback = useEffectEvent((reason: MapboxFallbackReason) =>
    onFallback(reason),
  );

  useEffect(() => {
    if (!enabled || !container) return;
    const abort = new AbortController();
    let map: MapboxMap | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let finished = false;
    const remove = () => {
      resizeObserver?.disconnect();
      resizeObserver = null;
      try {
        map?.remove();
      } catch (error) {
        acceptFailure("optional-map-unavailable", error);
      }
      map = null;
      mapRef.current = null;
      appliedStyle.current = null;
      styleLoaded.current = false;
    };
    const fail = (reason: MapboxFallbackReason) => {
      if (finished) return;
      finished = true;
      abort.abort();
      setOutcome({ generation, state: "fallback" });
      reportFallback(reason);
      remove();
    };
    const loadTimer = window.setTimeout(
      () => fail("timeout"),
      MAPBOX_LOAD_TIMEOUT_MS * 2,
    );
    const start = async () => {
      let token: string;
      try {
        token = await fetchMapboxToken(abort.signal);
      } catch (error) {
        acceptFailure("optional-map-unavailable", error);
        fail("token");
        return;
      }
      let mapboxgl;
      try {
        mapboxgl = await loadMapboxGl();
      } catch (error) {
        fail(error instanceof MapboxLoadError ? error.reason : "sdk");
        return;
      }
      if (finished) return;
      const initial = snapshot();
      const bounds = mapboxRouteBounds(initial.route.points);
      const selected = MAPBOX_STYLES.find((item) => item.id === initial.style)!;
      mapboxgl.accessToken = token;
      const created = new mapboxgl.Map({
        container,
        style: selected.url,
        accessToken: token,
        bounds: bounds ?? undefined,
        fitBoundsOptions: { padding: FIT_PADDING },
        pitch: initial.threeD ? MAPBOX_3D_PITCH : 0,
        attributionControl: true,
        logoPosition: "bottom-left",
        ...(initial.style === "standard"
          ? { config: { basemap: { lightPreset: "dusk" } } }
          : {}),
      });
      map = created;
      mapRef.current = created;
      appliedStyle.current = initial.style;
      styleLoaded.current = false;
      if (typeof ResizeObserver !== "undefined") {
        let lastSize = "";
        resizeObserver = new ResizeObserver(() => {
          const size = `${container.clientWidth}x${container.clientHeight}`;
          if (size === lastSize) return;
          lastSize = size;
          created.resize();
          if (styleLoaded.current)
            fitRoute(created, snapshot().route, snapshot().threeD, 0);
        });
        resizeObserver.observe(container);
      }
      created.on("error", (event) => {
        const reason = mapboxErrorReason(event);
        if (reason) fail(reason);
      });
      created
        .getCanvas()
        .addEventListener("webglcontextlost", () => fail("context"));
      created.on("style.load", () => {
        window.clearTimeout(loadTimer);
        const now = snapshot();
        try {
          const loadedStyle = appliedStyle.current ?? now.style;
          addRouteLayers(created, loadedStyle, now.route, now.scale);
          applyTerrain(created, loadedStyle, now.threeD);
          styleLoaded.current = true;
          setLoadedStyle(loadedStyle);
          setStyleGeneration((value) => value + 1);
        } catch (error) {
          acceptFailure("optional-map-unavailable", error);
          fail("init");
        }
      });
      created.once("load", () => {
        window.clearTimeout(loadTimer);
        created.resize();
        fitRoute(created, snapshot().route, snapshot().threeD, 0);
        if (!finished) setOutcome({ generation, state: "ready" });
      });
    };
    start().catch((error: unknown) => {
      acceptFailure("optional-map-unavailable", error);
      fail("init");
    });
    return () => {
      finished = true;
      abort.abort();
      window.clearTimeout(loadTimer);
      remove();
    };
  }, [enabled, generation, container]);

  const mutate = useEffectEvent((change: (map: MapboxMap) => void) => {
    const map = mapRef.current;
    if (!map || state !== "ready" || !styleLoaded.current) return;
    try {
      change(map);
    } catch (error) {
      acceptFailure("optional-map-unavailable", error);
    }
  });

  useEffect(() => {
    const map = mapRef.current;
    if (!map || state !== "ready" || appliedStyle.current === style) return;
    const selected = MAPBOX_STYLES.find((item) => item.id === style)!;
    appliedStyle.current = style;
    styleLoaded.current = false;
    try {
      map.setStyle(selected.url, {
        diff: false,
        config:
          style === "standard"
            ? { basemap: { lightPreset: "dusk" } }
            : undefined,
      });
    } catch (error) {
      acceptFailure("optional-map-unavailable", error);
    }
  }, [style, state]);

  useEffect(() => {
    mutate((map) => {
      applyTerrain(map, appliedStyle.current ?? "outdoors", threeD);
      map.easeTo({ pitch: threeD ? MAPBOX_3D_PITCH : 0, duration: 600 });
    });
  }, [threeD, state, styleGeneration]);

  useEffect(() => {
    mutate((map) => {
      if (map.getLayer("trainer-route"))
        map.setPaintProperty(
          "trainer-route",
          "line-gradient",
          mapboxLineGradient(route.points, scale),
        );
    });
  }, [scale, route, state, styleGeneration]);

  useEffect(() => {
    mutate((map) => {
      map
        .getSource(POSITION_SOURCE)
        ?.setData(mapboxPosition(route.points, selectedSourceElapsedSec));
      map
        .getSource(SELECTION_SOURCE)
        ?.setData(mapboxSelection(route.points, selectedStoredElapsedInterval));
    });
  }, [
    route,
    selectedSourceElapsedSec,
    selectedStoredElapsedInterval,
    state,
    styleGeneration,
  ]);

  const fit = () => {
    const map = mapRef.current;
    if (map) fitRoute(map, route, threeD, 600);
  };
  return {
    state,
    styleReady: loadedStyle === style,
    fit,
    zoomIn: () => mapRef.current?.zoomIn(),
    zoomOut: () => mapRef.current?.zoomOut(),
  };
}

export function useMapboxConfigured(initial: boolean, active: boolean) {
  const [configured, setConfigured] = useState(initial);
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!active) return;
    let current = new AbortController();
    const check = (restart: boolean) => {
      current.abort();
      current = new AbortController();
      const signal = current.signal;
      mapboxTokenSaved(signal).then(
        (saved) => {
          if (signal.aborted) return;
          setConfigured(saved);
          if (restart) setGeneration((value) => value + 1);
        },
        (error: unknown) => acceptFailure("optional-map-unavailable", error),
      );
    };
    const applied = () => check(true);
    check(false);
    window.addEventListener("trainer-live-settings-applied", applied);
    return () => {
      current.abort();
      window.removeEventListener("trainer-live-settings-applied", applied);
    };
  }, [active]);
  return { configured, generation };
}

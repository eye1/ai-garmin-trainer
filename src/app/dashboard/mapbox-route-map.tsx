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
import { fitRouteCamera, routeCameraGeometry } from "./mapbox-route-camera";
import {
  classifyMapboxFailure,
  MAPBOX_DEM_SOURCE,
  MAPBOX_DEM_URL,
  MAPBOX_STYLES,
  MAPBOX_TERRAIN_EXAGGERATION,
  mapboxLineGradient,
  mapboxMarkers,
  mapboxPosition,
  mapboxRouteBounds,
  mapboxRouteLine,
  mapboxSelection,
  type MapboxFallbackReason,
  type MapboxSourceLimit,
  type MapboxStyleId,
} from "./mapbox-route-layers";
import type { RouteMetricScale } from "../../lib/analytics/route-metric-colour";

type Route = ActivityDashboardPayload["route"];

type TimeInterval = { start: number; end: number };

type MapboxOutcome = { generation: number } & (
  { state: "ready" } | { state: "fallback"; reason: MapboxFallbackReason }
);

const ROUTE_SOURCE = "trainer-route";

const MARKER_SOURCE = "trainer-markers";

const POSITION_SOURCE = "trainer-position";

const SELECTION_SOURCE = "trainer-selection";

const FIT_PADDING = { top: 98, right: 48, bottom: 112, left: 48 };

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
    paint: {
      "text-color": "#ffffff",
      "text-halo-color": "#14121b",
      "text-halo-width": 1,
      "text-occlusion-opacity": 0.9,
      ...emissive(style, "text"),
    },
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
      "text-occlusion-opacity": 0.9,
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

function fitRoute(
  map: MapboxMap,
  route: Route,
  size: { width: number; height: number },
  threeD: boolean,
  duration: number,
) {
  const viewport = { ...size, padding: FIT_PADDING };
  if (threeD) {
    const geometry = routeCameraGeometry(route.points);
    if (geometry) {
      const center = map.queryTerrainElevation(geometry.center) ?? null;
      const terrain =
        center === null
          ? undefined
          : {
              center,
              elevations: geometry.points.map(
                ({ coordinate }) =>
                  map.queryTerrainElevation(coordinate) ?? null,
              ),
            };
      const camera = fitRouteCamera(
        geometry,
        viewport,
        MAPBOX_TERRAIN_EXAGGERATION,
        terrain,
      );
      if (camera) {
        map.easeTo({ ...camera, duration });
        return;
      }
    }
  }
  const pitch = threeD ? 50 : 0;
  const bounds = mapboxRouteBounds(route.points);
  const camera =
    bounds &&
    size.width > FIT_PADDING.left + FIT_PADDING.right &&
    size.height > FIT_PADDING.top + FIT_PADDING.bottom
      ? map.cameraForBounds(bounds, { padding: FIT_PADDING, pitch, bearing: 0 })
      : undefined;
  map.easeTo({ ...camera, pitch, bearing: 0, duration });
}

function applyTerrain(map: MapboxMap, style: MapboxStyleId, threeD: boolean) {
  if (threeD && !map.getSource(MAPBOX_DEM_SOURCE))
    map.addSource(MAPBOX_DEM_SOURCE, {
      type: "raster-dem",
      url: MAPBOX_DEM_URL,
      tileSize: 512,
      maxzoom: 14,
    });
  map.setTerrain(
    threeD
      ? { source: MAPBOX_DEM_SOURCE, exaggeration: MAPBOX_TERRAIN_EXAGGERATION }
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
}) {
  const [outcome, setOutcome] = useState<MapboxOutcome | null>(null);
  const currentOutcome = outcome?.generation === generation ? outcome : null;
  const state = currentOutcome?.state ?? "loading";
  const [limits, setLimits] = useState<{
    generation: number;
    terrain: MapboxSourceLimit | null;
    imagery: MapboxSourceLimit | null;
  } | null>(null);
  const terrainLimit =
    limits?.generation === generation ? limits.terrain : null;
  const imageryLimit =
    limits?.generation === generation && style === "satellite"
      ? limits.imagery
      : null;
  const [styleGeneration, setStyleGeneration] = useState(0);
  const [loadedStyle, setLoadedStyle] = useState<MapboxStyleId | null>(null);
  const mapRef = useRef<MapboxMap | null>(null);
  const switchStyle = useRef<((style: MapboxStyleId) => void) | null>(null);
  const fitCurrentRoute = useRef<
    ((route: Route, threeD: boolean) => void) | null
  >(null);
  const updateMode = useRef<(() => void) | null>(null);
  const appliedStyle = useRef<MapboxStyleId | null>(null);
  const styleLoaded = useRef(false);
  const terrainDisabled = useRef(false);
  const snapshot = useEffectEvent(() => ({ route, scale, style, threeD }));

  useEffect(() => {
    if (!enabled || !container) return;
    const abort = new AbortController();
    let map: MapboxMap | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let finished = false;
    let ready = false;
    let terrain: MapboxSourceLimit | null = null;
    let imagery: MapboxSourceLimit | null = null;
    let loadTimer: number | undefined;
    const publishLimits = () => setLimits({ generation, terrain, imagery });
    const remove = () => {
      window.clearTimeout(loadTimer);
      resizeObserver?.disconnect();
      resizeObserver = null;
      try {
        map?.remove();
      } catch (error) {
        acceptFailure("optional-map-unavailable", error);
      }
      map = null;
      mapRef.current = null;
      switchStyle.current = null;
      fitCurrentRoute.current = null;
      updateMode.current = null;
      appliedStyle.current = null;
      styleLoaded.current = false;
      terrainDisabled.current = false;
    };
    const fail = (reason: MapboxFallbackReason) => {
      if (finished) return;
      finished = true;
      abort.abort();
      setOutcome({ generation, state: "fallback", reason });
      remove();
    };
    const guardStyleLoad = () => {
      window.clearTimeout(loadTimer);
      loadTimer = window.setTimeout(
        () => fail("timeout"),
        MAPBOX_LOAD_TIMEOUT_MS * 2,
      );
    };
    guardStyleLoad();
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
        projection: "mercator",
        attributionControl: false,
        logoPosition: "bottom-left",
        locale: { "NavigationControl.ResetBearing": "Reset map north" },
        ...(initial.style === "standard"
          ? { config: { basemap: { lightPreset: "dusk" } } }
          : {}),
      });
      map = created;
      mapRef.current = created;
      appliedStyle.current = initial.style;
      styleLoaded.current = false;
      created.addControl(
        new mapboxgl.NavigationControl({ showCompass: true, showZoom: false }),
        "top-right",
      );
      created.addControl(
        new mapboxgl.AttributionControl({ compact: false }),
        "bottom-right",
      );
      const effectiveThreeD = () =>
        snapshot().threeD && !terrainDisabled.current;
      const size = () => ({
        width: container.clientWidth,
        height: container.clientHeight,
      });
      let lastFit: (ReturnType<typeof size> & { threeD: boolean }) | null =
        null;
      const refit = (
        duration: number,
        fittingRoute = snapshot().route,
        mode = effectiveThreeD(),
      ) => {
        const viewport = size();
        fitRoute(created, fittingRoute, viewport, mode, duration);
        lastFit = { ...viewport, threeD: mode };
      };
      const sizeChanged = () =>
        !lastFit ||
        lastFit.width !== container.clientWidth ||
        lastFit.height !== container.clientHeight;
      const showReady = () => {
        if (finished || ready || !styleLoaded.current) return;
        try {
          created.resize();
          refit(0);
          ready = true;
          created.off("render", showDegradedFrame);
          setOutcome({ generation, state: "ready" });
        } catch (error) {
          acceptFailure("optional-map-unavailable", error);
          fail("init");
        }
      };
      fitCurrentRoute.current = (currentRoute, requestedThreeD) => {
        if (!finished && ready)
          refit(600, currentRoute, requestedThreeD && !terrainDisabled.current);
      };
      updateMode.current = () => {
        if (
          finished ||
          !ready ||
          !styleLoaded.current ||
          lastFit?.threeD === effectiveThreeD()
        )
          return;
        try {
          applyTerrain(created, appliedStyle.current!, effectiveThreeD());
          refit(600);
        } catch (error) {
          acceptFailure("optional-map-unavailable", error);
          fail("init");
        }
      };
      switchStyle.current = (style) => {
        if (finished || appliedStyle.current === style) return;
        const selected = MAPBOX_STYLES.find((item) => item.id === style)!;
        appliedStyle.current = style;
        styleLoaded.current = false;
        setLoadedStyle(null);
        if (imagery) {
          imagery = null;
          publishLimits();
        }
        guardStyleLoad();
        try {
          created.setStyle(selected.url, {
            diff: false,
            config:
              style === "standard"
                ? { basemap: { lightPreset: "dusk" } }
                : undefined,
          });
        } catch (error) {
          acceptFailure("optional-map-unavailable", error);
          fail("init");
        }
      };
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => {
          if (finished || !sizeChanged()) return;
          created.resize();
          if (ready && styleLoaded.current) refit(0);
        });
        resizeObserver.observe(container);
      }
      created.on("error", (event) => {
        if (finished) return;
        const failure = classifyMapboxFailure(event);
        if (failure?.kind === "fallback") {
          fail(failure.reason);
        } else if (failure?.kind === "terrain" && !terrain) {
          terrain = failure.reason;
          terrainDisabled.current = true;
          publishLimits();
          queueMicrotask(() => {
            if (
              finished ||
              !styleLoaded.current ||
              !created.getSource(MAPBOX_DEM_SOURCE)
            )
              return;
            try {
              applyTerrain(created, appliedStyle.current!, false);
              created.removeSource(MAPBOX_DEM_SOURCE);
              if (ready && lastFit?.threeD) refit(0);
            } catch (error) {
              acceptFailure("optional-map-unavailable", error);
              fail("init");
            }
          });
        } else if (
          failure?.kind === "imagery" &&
          appliedStyle.current === "satellite" &&
          (imagery === null ||
            (imagery === "unavailable" && failure.reason === "quota"))
        ) {
          imagery = failure.reason;
          publishLimits();
          if (!ready) created.triggerRepaint();
        }
      });
      created
        .getCanvas()
        .addEventListener("webglcontextlost", () => fail("context"));
      created.on("style.load", () => {
        if (finished) return;
        window.clearTimeout(loadTimer);
        const now = snapshot();
        try {
          const loadedStyle = appliedStyle.current ?? now.style;
          addRouteLayers(created, loadedStyle, now.route, now.scale);
          applyTerrain(created, loadedStyle, effectiveThreeD());
          styleLoaded.current = true;
          if (ready && (sizeChanged() || lastFit?.threeD !== effectiveThreeD()))
            refit(0);
          setLoadedStyle(loadedStyle);
          setStyleGeneration((value) => value + 1);
        } catch (error) {
          acceptFailure("optional-map-unavailable", error);
          fail("init");
        }
      });
      created.once("load", showReady);
      function showDegradedFrame() {
        if (
          !finished &&
          styleLoaded.current &&
          (terrain || imagery) &&
          created.isSourceLoaded(ROUTE_SOURCE)
        )
          showReady();
      }
      created.on("render", showDegradedFrame);
    };
    start().catch((error: unknown) => {
      acceptFailure("optional-map-unavailable", error);
      fail("init");
    });
    return () => {
      finished = true;
      abort.abort();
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
    if (state === "ready") switchStyle.current?.(style);
  }, [style, state]);

  useEffect(() => {
    updateMode.current?.();
  }, [threeD]);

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

  return {
    state,
    fallbackReason:
      currentOutcome?.state === "fallback" ? currentOutcome.reason : null,
    terrainLimit,
    imageryLimit,
    threeD: threeD && !terrainLimit,
    styleReady: loadedStyle === style,
    fit: () => fitCurrentRoute.current?.(route, threeD),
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

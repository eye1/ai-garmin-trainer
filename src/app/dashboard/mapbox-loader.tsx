const MAPBOX_GL_VERSION = "3.35.5";

const MAPBOX_GL_BASE = `https://api.mapbox.com/mapbox-gl-js/v${MAPBOX_GL_VERSION}`;

const MAPBOX_GL_SCRIPT = {
  url: `${MAPBOX_GL_BASE}/mapbox-gl.js`,
  integrity:
    "sha384-Vf1LS6WlIkbQeD1YjLvlu6Wc7NTNUss/Q+gfK+9wLlo4ozFXJ+plKQg70SqN4Wbc",
};

const MAPBOX_GL_STYLESHEET = {
  url: `${MAPBOX_GL_BASE}/mapbox-gl.css`,
  integrity:
    "sha384-VGmZ8wDuI0rTlg6/nTK2nvL/m5SskkpZ/7AoUq/Zk3EnuPEbBkRza0p/Hi6LRw4S",
};

export const MAPBOX_LOAD_TIMEOUT_MS = 10_000;

type MapboxEventHandler = (event: unknown) => void;

type MapboxControl = {
  onAdd(map: MapboxMap): HTMLElement;
  onRemove(): void;
};

export type MapboxMap = {
  addControl(
    control: MapboxControl,
    position: "top-right" | "bottom-right",
  ): void;
  on(event: string, handler: MapboxEventHandler): void;
  once(event: string, handler: MapboxEventHandler): void;
  off(event: string, handler: MapboxEventHandler): void;
  remove(): void;
  setStyle(style: string, options?: Record<string, unknown>): void;
  setTerrain(terrain: { source: string; exaggeration: number } | null): void;
  setFog(fog: Record<string, unknown> | null): void;
  setConfigProperty(importId: string, name: string, value: unknown): void;
  addSource(id: string, source: Record<string, unknown>): void;
  removeSource(id: string): void;
  isSourceLoaded(id: string): boolean;
  getSource(id: string): { setData(data: unknown): void } | undefined;
  addLayer(layer: Record<string, unknown>, beforeId?: string): void;
  getLayer(id: string): unknown;
  setPaintProperty(layer: string, name: string, value: unknown): void;
  fitBounds(
    bounds: [[number, number], [number, number]],
    options: Record<string, unknown>,
  ): void;
  easeTo(options: Record<string, unknown>): void;
  cameraForBounds(
    bounds: [[number, number], [number, number]],
    options: Record<string, unknown>,
  ): { zoom: number; center: unknown } | undefined;
  queryTerrainElevation(
    coordinate: [number, number],
  ): number | null | undefined;
  zoomIn(): void;
  zoomOut(): void;
  getCanvas(): HTMLCanvasElement;
  resize(): void;
  triggerRepaint(): void;
};

export type MapboxGl = {
  accessToken: string;
  supported?: (options?: Record<string, unknown>) => boolean;
  Map: new (options: Record<string, unknown>) => MapboxMap;
  AttributionControl: new (options: { compact: boolean }) => MapboxControl;
  NavigationControl: new (options: {
    showCompass: boolean;
    showZoom: boolean;
  }) => MapboxControl;
};

export type MapboxLoadFailure = "sdk" | "timeout" | "webgl";

export class MapboxLoadError extends Error {
  constructor(readonly reason: MapboxLoadFailure) {
    super(`Mapbox unavailable: ${reason}`);
  }
}

let pending: Promise<MapboxGl> | null = null;

function appendOnce(
  element: HTMLScriptElement | HTMLLinkElement,
  marker: string,
) {
  const existing = document.head.querySelector(
    `[data-trainer-mapbox="${marker}"]`,
  );
  if (existing) return existing as HTMLScriptElement | HTMLLinkElement;
  element.dataset.trainerMapbox = marker;
  document.head.append(element);
  return element;
}

function stylesheet() {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = MAPBOX_GL_STYLESHEET.url;
  link.integrity = MAPBOX_GL_STYLESHEET.integrity;
  link.crossOrigin = "anonymous";
  link.referrerPolicy = "no-referrer";
  appendOnce(link, "css");
}

function webglAvailable() {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function loadScript(): Promise<MapboxGl> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = MAPBOX_GL_SCRIPT.url;
    script.integrity = MAPBOX_GL_SCRIPT.integrity;
    script.crossOrigin = "anonymous";
    script.referrerPolicy = "no-referrer";
    script.async = true;
    const timer = window.setTimeout(
      () => reject(new MapboxLoadError("timeout")),
      MAPBOX_LOAD_TIMEOUT_MS,
    );
    const settle = () => window.clearTimeout(timer);
    script.addEventListener("load", () => {
      settle();
      const mapboxgl = (window as unknown as { mapboxgl?: MapboxGl }).mapboxgl;
      if (mapboxgl?.Map) resolve(mapboxgl);
      else reject(new MapboxLoadError("sdk"));
    });
    script.addEventListener("error", () => {
      settle();
      reject(new MapboxLoadError("sdk"));
    });
    appendOnce(script, "js");
  });
}

export function loadMapboxGl(): Promise<MapboxGl> {
  if (!webglAvailable()) return Promise.reject(new MapboxLoadError("webgl"));
  if (!pending) {
    stylesheet();
    pending = loadScript().then(
      (mapboxgl) => {
        if (mapboxgl.supported && !mapboxgl.supported())
          throw new MapboxLoadError("webgl");
        return mapboxgl;
      },
      (error: unknown) => {
        document.head.querySelector('[data-trainer-mapbox="js"]')?.remove();
        pending = null;
        throw error;
      },
    );
  }
  return pending;
}

export async function fetchMapboxToken(signal: AbortSignal): Promise<string> {
  const response = await fetch("/api/route-map/mapbox-token", {
    cache: "no-store",
    credentials: "same-origin",
    headers: { "x-trainer-map-token": "1" },
    signal,
  });
  if (!response.ok) throw new Error("Mapbox token unavailable");
  const body = (await response.json()) as { token?: unknown };
  if (typeof body.token !== "string" || !body.token.startsWith("pk."))
    throw new Error("Mapbox token unavailable");
  return body.token;
}

export async function mapboxTokenSaved(signal: AbortSignal): Promise<boolean> {
  const response = await fetch("/api/route-map/mapbox-token", {
    method: "HEAD",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "x-trainer-map-token": "1" },
    signal,
  });
  if (response.status === 204) return true;
  if (response.status === 404) return false;
  throw new Error("Mapbox token status unavailable");
}

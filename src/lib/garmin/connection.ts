import { GarminSafeFailure } from "./failure";

type GarminConnection = {
  key?: string;
  fixture?: { origin: string; capability: string };
};

const SLOT = "__trainerGarminConnectionV1";
type Holder = { installed?: Readonly<GarminConnection> };
type Owner = typeof process & { [SLOT]?: Holder };

function holder(): Holder {
  const owner = process as Owner;
  if (!Object.hasOwn(owner, SLOT))
    Object.defineProperty(owner, SLOT, {
      value: {},
      enumerable: false,
      writable: false,
      configurable: false,
    });
  return owner[SLOT]!;
}

export function installGarminConnection(connection: GarminConnection): void {
  const slot = holder();
  if (slot.installed) throw new Error("Garmin connection already installed.");
  slot.installed = Object.freeze({ ...connection });
}

function current(): Readonly<GarminConnection> {
  return holder().installed ?? {};
}

export function garminKeyConfigured(): boolean {
  return Boolean(current().key);
}

export const GARMIN_KEY_MISSING =
  "Garmin authentication is not configured: add your Personal API key in native Settings, Save, then quit and reopen Trainer.";

export function garminApiKey(): string {
  const key = current().key;
  if (!key) throw new GarminSafeFailure(GARMIN_KEY_MISSING);
  return key;
}

const OFFICIAL_ORIGIN = "https://personal.connectapi.garmin.com";

export function garminTransport(): typeof fetch {
  const fixture = current().fixture;
  if (!fixture) return fetch;
  return ((input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== OFFICIAL_ORIGIN)
      throw new Error("Garmin fixture refused a non-official origin.");
    const headers = new Headers(init?.headers);
    headers.set("x-trainer-fixture", fixture.capability);
    return fetch(new URL(url.pathname + url.search, fixture.origin), {
      ...init,
      headers,
    });
  }) as typeof fetch;
}

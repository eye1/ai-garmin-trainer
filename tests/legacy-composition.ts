import type { OfficialReaderDeps } from "../src/lib/garmin/official-reader";
import { createGarminReader } from "./legacy-reader-double";

type Connector = Parameters<typeof createGarminReader>[0]["connector"];
const noop = async () => undefined;

export function legacyReaderModule(Connector: new () => Connector) {
  return {
    OFFICIAL_RANGE_LIMITS: {},
    createOfficialReader: (deps: OfficialReaderDeps) =>
      createGarminReader({
        control: deps.control,
        connector: new Connector(),
        lastUsedConnector: () => new Connector(),
        fit: { baseline: noop, altitude: noop, distance: noop, speed: noop },
        archive: deps.archive as unknown as Parameters<
          typeof createGarminReader
        >[0]["archive"],
      }),
  };
}

const SLOT = "__trainerGarminConnectionV1";
export async function installSyntheticKey(): Promise<void> {
  const slot = (process as unknown as Record<string, { installed?: unknown }>)[
    SLOT
  ];
  if (slot) delete slot.installed;
  const { installGarminConnection } =
    await import("../src/lib/garmin/connection");
  installGarminConnection({ key: "synthetic-policy-key" });
}

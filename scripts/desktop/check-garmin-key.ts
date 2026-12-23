import { garminFixture } from "./config";
import {
  garminApiKey,
  garminTransport,
  installGarminConnection,
} from "../../src/lib/garmin/connection";
import { createConnectionCheck } from "../../src/lib/garmin/connection-check";
import { createOfficialReader } from "../../src/lib/garmin/official-reader";

export async function checkGarminKey(frame: unknown) {
  if (!frame || typeof frame !== "object" || Array.isArray(frame))
    throw new Error("Invalid Garmin check frame.");
  const { garminKey: key } = frame as Record<string, unknown>;
  if (
    Object.keys(frame).some(
      (key) => key !== "garminKey" && key !== "garminFixture",
    ) ||
    typeof key !== "string" ||
    key.length < 8 ||
    key.length > 4096 ||
    /[^\x21-\x7e]/.test(key)
  )
    throw new Error("Invalid Garmin check frame.");
  installGarminConnection({ key, fixture: garminFixture(frame) });
  const transport = garminTransport();
  const deadline = AbortSignal.timeout(10_000);
  const verify = createConnectionCheck(() =>
    createOfficialReader({
      apiKey: garminApiKey,
      fetch: (input, init) =>
        transport(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([init.signal, deadline])
            : deadline,
        }),
      archive() {},
    }),
  );
  const { state } = await verify();
  if (state === "verified") return { ok: true, state };
  if (state === "key-rejected" || state === "key-refused")
    return { ok: false, state };
  return { ok: false, state: "inconclusive" } as const;
}

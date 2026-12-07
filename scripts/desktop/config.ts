import { delimiter, win32 } from "node:path";
import { updateInitialEnv } from "@next/env";
import { activationEnvironment, garminActivationKey } from "./settings";
import type { NextConfig } from "next";
import { installGarminConnection } from "../../src/lib/garmin/connection";

function desktopNextConfiguration(base: Record<string, unknown>): NextConfig {
  return {
    ...base,
    distDir: ".next",
    cacheMaxMemorySize: 50 * 1024 * 1024,
    experimental: {
      ...((base.experimental ?? {}) as object),
      isrFlushToDisk: false,
    },
    images: { ...((base.images ?? {}) as object), unoptimized: true },
  };
}

export function configureDesktopNext(
  base: Record<string, unknown>,
): NextConfig {
  const configuration = desktopNextConfiguration(base);
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(configuration);
  updateInitialEnv(process.env);
  return configuration;
}

export function adoptConfiguration(snapshot: unknown): void {
  Object.assign(process.env, activationEnvironment(snapshot));
  installGarminConnection({
    key: garminActivationKey(snapshot),
    fixture: garminFixture(snapshot),
  });
  if (process.platform !== "win32") process.umask(0o077);
  process.env.PATH = (
    process.platform === "win32"
      ? [
          win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32"),
          process.env.SystemRoot ?? "C:\\Windows",
        ]
      : ["/usr/bin", "/bin"]
  ).join(delimiter);
  process.env.TRAINER_DESKTOP = "1";
  Object.assign(process.env, { NODE_ENV: "production" });
  delete process.env.NODE_OPTIONS;
  delete process.env.NODE_PATH;
  updateInitialEnv(process.env);
}

export function garminFixture(
  snapshot: unknown,
): { origin: string; capability: string } | undefined {
  const frame =
    snapshot &&
    typeof snapshot === "object" &&
    "version" in snapshot &&
    snapshot.version === 4
      ? (snapshot as { activation?: unknown }).activation
      : snapshot;
  if (!frame || typeof frame !== "object" || !("garminFixture" in frame))
    return undefined;
  const fixture = frame.garminFixture as Record<string, unknown> | null;
  const origin = typeof fixture?.origin === "string" ? fixture.origin : "";
  const capability =
    typeof fixture?.capability === "string" ? fixture.capability : "";
  if (
    !fixture ||
    Object.keys(fixture).length !== 2 ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(origin) ||
    !/^[a-f0-9]{64}$/.test(capability)
  )
    throw new Error("Invalid Garmin fixture.");
  return { origin, capability };
}

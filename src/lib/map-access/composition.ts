import { getOptionalEnv, mapboxPublicToken } from "@/lib/env";

export function mapboxAccess(): { configured: boolean } {
  return {
    configured: Boolean(
      mapboxPublicToken(getOptionalEnv().MAPBOX_ACCESS_TOKEN),
    ),
  };
}

export function mapboxToken(): string | null {
  return mapboxPublicToken(getOptionalEnv().MAPBOX_ACCESS_TOKEN) ?? null;
}

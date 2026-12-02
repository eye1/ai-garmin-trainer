import {
  TERRAIN_TUNING_DEFAULTS,
  type TerrainTuning,
} from "../analytics/terrain-tuning";

// Next route bundles can load separate module instances in the same backend.
const tuningKey = Symbol.for("ai-garmin-trainer.terrain-tuning.v1");
const backend = globalThis as typeof globalThis & {
  [tuningKey]?: TerrainTuning;
};

export function readTerrainTuning(): TerrainTuning {
  return backend[tuningKey] ?? TERRAIN_TUNING_DEFAULTS;
}

export function writeTerrainTuning(tuning: TerrainTuning): TerrainTuning {
  return (backend[tuningKey] = Object.freeze({ ...tuning }));
}

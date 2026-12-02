export type TerrainTuning = Readonly<{
  minimumSectionMeters: number;
  gradeChangeSplitPct: number;
}>;

export const TERRAIN_TUNING_DEFAULTS: TerrainTuning = Object.freeze({
  minimumSectionMeters: 300,
  gradeChangeSplitPct: 5,
});

export const TERRAIN_TUNING_RANGES = {
  minimumSectionMeters: { min: 100, max: 1000, step: 50 },
  gradeChangeSplitPct: { min: 1, max: 10, step: 0.5 },
} as const;

function onStep(
  value: unknown,
  { min, max, step }: { min: number; max: number; step: number },
): value is number {
  return (
    typeof value === "number" &&
    value >= min &&
    value <= max &&
    Number.isInteger((value - min) / step)
  );
}

export function normalizeTerrainTuning(input: unknown): TerrainTuning | null {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 2)
    return null;
  const { minimumSectionMeters, gradeChangeSplitPct } =
    input as Partial<TerrainTuning>;
  if (
    !Object.hasOwn(input, "minimumSectionMeters") ||
    !Object.hasOwn(input, "gradeChangeSplitPct") ||
    !onStep(minimumSectionMeters, TERRAIN_TUNING_RANGES.minimumSectionMeters) ||
    !onStep(gradeChangeSplitPct, TERRAIN_TUNING_RANGES.gradeChangeSplitPct)
  )
    return null;
  return { minimumSectionMeters, gradeChangeSplitPct };
}

import { useEffect, useRef, useState } from "react";
import type { TerrainAnalysis } from "@/lib/analytics/terrain-sections";
import {
  TERRAIN_TUNING_DEFAULTS,
  type TerrainTuning,
} from "@/lib/analytics/terrain-tuning";
import { readJsonResponse } from "./transport";

export type TerrainControls = {
  values: TerrainTuning;
  updating: boolean;
  error: string | null;
  change: (field: keyof TerrainTuning, value: number) => void;
  reset: () => void;
};

const DEBOUNCE_MS = 250;

export function useTerrainTuning(initial: TerrainAnalysis | undefined) {
  const [recomputed, setRecomputed] = useState<TerrainAnalysis>();
  const [edit, setEdit] = useState<Omit<TerrainControls, "change" | "reset">>();
  const writeGeneration = useRef(0);
  const activityGeneration = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef<{
    timer: ReturnType<typeof setTimeout>;
    submit: () => void;
  } | null>(null);

  useEffect(
    () => () => {
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = null;
      writeGeneration.current++;
      activityGeneration.current++;
    },
    [],
  );

  // Commit an outstanding edit before reading a new activity. It owns new
  // results; responses for the old activity can no longer update this view.
  function beforeActivityRead() {
    activityGeneration.current++;
    setRecomputed(undefined);
    setEdit(undefined);
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current.submit();
    }
    return writes.current;
  }

  const analysis = recomputed ?? initial;
  if (
    !analysis ||
    ["unsupported_sport", "unknown_activity", "invalid_activity_id"].includes(
      analysis.reason ?? "",
    )
  )
    return { analysis, controls: undefined, beforeActivityRead };

  const committed = {
    minimumSectionMeters:
      analysis.parameters?.minimumSectionMeters ??
      TERRAIN_TUNING_DEFAULTS.minimumSectionMeters,
    gradeChangeSplitPct:
      analysis.parameters?.gradeChangeSplitPct ??
      TERRAIN_TUNING_DEFAULTS.gradeChangeSplitPct,
  };
  const state = edit ?? { values: committed, updating: false, error: null };
  const activityId = analysis.activityId;

  function update(values: TerrainTuning, reset: boolean) {
    const generation = ++writeGeneration.current;
    const activity = activityGeneration.current;
    const current = () =>
      generation === writeGeneration.current &&
      activity === activityGeneration.current;
    setEdit({ values, updating: true, error: null });
    if (pending.current) clearTimeout(pending.current.timer);
    const submit = () => {
      pending.current = null;
      // Do not race PUTs: a late old request must not overwrite newer intent
      // on the backend, even if its response would be ignored by the UI.
      const write = writes.current.then(async () => {
        if (generation !== writeGeneration.current) return;
        await readJsonResponse<TerrainTuning>(
          await fetch("/api/terrain-tuning", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(reset ? { reset: true } : values),
          }),
        );
      });
      writes.current = write.then(
        () => undefined,
        () => undefined,
      );
      void (async () => {
        try {
          await write;
          if (!current()) return;
          const next = await readJsonResponse<TerrainAnalysis>(
            await fetch(
              `/api/activities/${encodeURIComponent(activityId)}/terrain`,
            ),
          );
          if (current()) {
            setRecomputed(next);
            setEdit(undefined);
          }
        } catch {
          if (current())
            setEdit({
              values,
              updating: false,
              error:
                "Could not update terrain sections. Adjust a slider or reset to try again.",
            });
        }
      })();
    };
    if (reset) submit();
    else pending.current = { timer: setTimeout(submit, DEBOUNCE_MS), submit };
  }

  const controls: TerrainControls = {
    ...state,
    change: (field, value) =>
      update({ ...state.values, [field]: value }, false),
    reset: () => update(TERRAIN_TUNING_DEFAULTS, true),
  };
  return { analysis, controls, beforeActivityRead };
}

import { useEffect, useRef, useState } from "react";
import type { ProgressPeriod } from "@/lib/weekly/calendar";
import type { KpiComparison } from "@/lib/weekly/comparison-contracts";
import { readJsonResponse } from "./transport";

export function useWeeklyComparison({
  range,
  period,
  timeZone,
  canCompare,
}: {
  range: { from: string; through: string };
  period: ProgressPeriod;
  timeZone: string;
  canCompare: boolean;
}) {
  const active = useRef<AbortController | null>(null);
  const [result, setResult] = useState<
    KpiComparison | { status: "error" | "running" } | null
  >(null);

  function cancel() {
    active.current?.abort();
    active.current = null;
    setResult(null);
  }
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function compare() {
    if (!canCompare || active.current) return;
    const owner = new AbortController();
    active.current = owner;
    setResult({ status: "running" });
    try {
      const data = await readJsonResponse<KpiComparison>(
        await fetch("/api/weekly/comparison", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-outbeat-compare": "1",
          },
          body: JSON.stringify({ ...range, period, timeZone }),
          signal: owner.signal,
        }),
      );
      if (active.current === owner) setResult(data);
    } catch {
      if (active.current === owner) setResult({ status: "error" });
    } finally {
      if (active.current === owner) active.current = null;
    }
  }

  return { result, compare, cancel };
}

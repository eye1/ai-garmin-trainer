import { NextResponse } from "next/server";
import { localFailureResponse } from "../local-failure";
import { LocalFailure } from "@/lib/diagnostics/local-failure";
import { WeeklyValidationError } from "@/lib/weekly/validation-error";
import { kpiMeasurements, weekly } from "@/lib/weekly/composition";
import {
  PROGRESS_MAX_WEEKS,
  validTimeZone,
  weeklyCalendar,
  weekInterval,
} from "@/lib/weekly/calendar";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const timeZone =
    query.get("timeZone") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!validTimeZone(timeZone))
    return NextResponse.json({ error: "Invalid timezone" }, { status: 400 });
  try {
    const calendar = weeklyCalendar(new Date(), timeZone);
    if (query.get("view") === "progress")
      return NextResponse.json(
        weekly.progress(
          query.get("from") ?? calendar.weekStart,
          query.get("through") ?? calendar.weekStart,
          PROGRESS_MAX_WEEKS,
        ),
      );
    if (query.get("view") === "upcoming")
      return NextResponse.json({
        weekStart: calendar.upcoming,
        hasPlan: weekly.hasPlan(calendar.upcoming),
      });
    const before = query.get("before");
    if (before) return NextResponse.json(weekly.history(before));
    const weekStart = query.get("weekStart") ?? calendar.weekStart;
    const detail = weekly.read(weekStart);
    return NextResponse.json({
      ...detail,
      kpis: weekly.readKpis(weekStart, query.get("setId") ?? undefined),
      calendar,
      interval: weekInterval(weekStart, detail.record?.timeZone ?? timeZone),
    });
  } catch (error) {
    return localFailureResponse(
      "Read weekly document",
      error,
      error instanceof WeeklyValidationError ? 400 : 503,
    );
  }
}

/** Explicit recomputation of current and previous week actuals; GET stays a
 * saved read. Points and assessments are never changed. */
export async function POST(request: Request) {
  let body: { action?: unknown; timeZone?: unknown } | null;
  try {
    body = await request.json();
  } catch (error) {
    return localFailureResponse(
      "Read measurement refresh request",
      new LocalFailure(
        "invalid_refresh",
        "Request body must be valid JSON.",
        error,
      ),
      400,
    );
  }
  if (body?.action !== "refresh-current-week" || !validTimeZone(body.timeZone))
    return localFailureResponse(
      "Validate measurement refresh request",
      new LocalFailure(
        "invalid_refresh",
        body?.action !== "refresh-current-week"
          ? "The action must be refresh-current-week."
          : "The timeZone must be a recognized IANA time zone.",
      ),
      400,
    );
  try {
    const result = await kpiMeasurements.refresh(body.timeZone);
    return NextResponse.json({
      weekStart: result.current.weekStart,
      status: result.current.status,
      previous: {
        weekStart: result.previous.weekStart,
        status: result.previous.status,
      },
      failed: [result.current, result.previous].reduce(
        (count, week) =>
          count + week.failed.length + (week.status === "failed" ? 1 : 0),
        0,
      ),
    });
  } catch (error) {
    return localFailureResponse(
      "Refresh weekly measurements",
      error,
      503,
      "Reload the saved week before retrying.",
    );
  }
}

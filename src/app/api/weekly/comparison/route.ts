import { NextResponse } from "next/server";
import { localFailureResponse } from "../../local-failure";
import { compareWeeklyKpis } from "@/lib/weekly/composition";
import { PROGRESS_PERIODS, validTimeZone } from "@/lib/weekly/calendar";
import { WeeklyValidationError } from "@/lib/weekly/validation-error";

export async function POST(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (
    (site !== null && site !== "same-origin") ||
    request.headers.get("x-outbeat-compare") !== "1"
  )
    return NextResponse.json(
      { error: "Same-origin Progress request required." },
      { status: 403 },
    );

  try {
    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    const period = PROGRESS_PERIODS.find((value) => value === body?.period);
    if (
      !body ||
      !period ||
      !validTimeZone(body.timeZone) ||
      typeof body.from !== "string" ||
      typeof body.through !== "string" ||
      Object.keys(body).length !== 4
    )
      throw new WeeklyValidationError(
        "invalid_comparison_request",
        "from",
        "Choose a range of completed weeks in Progress.",
      );
    const result = await compareWeeklyKpis(
      {
        from: body.from,
        through: body.through,
        period,
        timeZone: body.timeZone,
      },
      request.signal,
    );
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return localFailureResponse(
      "Compare weekly scores",
      error,
      error instanceof WeeklyValidationError ? 400 : 503,
      "Saved progress is unchanged.",
    );
  }
}

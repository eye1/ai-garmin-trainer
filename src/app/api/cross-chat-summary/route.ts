import { NextResponse } from "next/server";
import {
  executeSummaryCommand,
  nativeSummaryStatus,
  readCrossChatSummary,
  tickCrossChatSummary,
  summaryRebuildPending,
} from "@/lib/memory/summary-composition";
import { parseSummaryCommand } from "@/lib/memory/summary-controls";
import { LocalFailure } from "@/lib/diagnostics/local-failure";
import { localFailureResponse } from "../local-failure";

// Closed domain codes: never copy arbitrary memory or provider error text.
const controlFailures = new Map<string, { rule: string; stale?: true }>([
  [
    "summary_stale_action",
    { rule: "Saved memory changed after this view was loaded.", stale: true },
  ],
  [
    "summary_rebuild_stale_preflight",
    { rule: "The history review is no longer current.", stale: true },
  ],
  [
    "summary_rebuild_busy",
    { rule: "A history update is already active.", stale: true },
  ],
  [
    "summary_rebuild_identity_conflict",
    {
      rule: "This operation no longer matches the reviewed update.",
      stale: true,
    },
  ],
  [
    "conversation_busy_retry_after_current_turn",
    { rule: "Wait for the current chat turn to finish.", stale: true },
  ],
  [
    "summary_invalid_text",
    { rule: "The replacement does not meet the saved-summary text rules." },
  ],
  ["summary_invalid_preference", { rule: "Enter a nonempty preference." }],
  [
    "summary_preference_unavailable",
    { rule: "The preference is no longer present in saved memory." },
  ],
  [
    "summary_input_capacity",
    { rule: "The replacement exceeds the local storage limit." },
  ],
  [
    "summary_not_configured",
    { rule: "Select an available memory model in Settings." },
  ],
  ["summary_import_busy", { rule: "Another history import is active." }],
  [
    "summary_import_conflict",
    { rule: "The import conflicts with the currently saved history state." },
  ],
  [
    "summary_import_review_required",
    { rule: "Review the saved import again before continuing." },
  ],
  [
    "summary_import_selection_invalid",
    { rule: "Select eligible conversations for the import." },
  ],
  [
    "summary_import_selection_limit",
    { rule: "The selected history exceeds the import size limit." },
  ],
  [
    "summary_import_source_unavailable",
    { rule: "A selected source is no longer available for import." },
  ],
  [
    "summary_import_unavailable",
    { rule: "No matching import is available for this action." },
  ],
  [
    "summary_rebuild_not_ready",
    { rule: "History review has unresolved prerequisites." },
  ],
  [
    "summary_rebuild_selection_invalid",
    { rule: "The selected history does not meet the rebuild selection rules." },
  ],
  [
    "summary_rebuild_selection_changed",
    { rule: "The reviewed history selection changed." },
  ],
  [
    "summary_rebuild_source_changed",
    { rule: "The source history changed during the rebuild." },
  ],
  [
    "summary_rebuild_unavailable",
    { rule: "No matching rebuild is available for this action." },
  ],
  [
    "summary_rebuild_not_active",
    { rule: "The referenced rebuild is no longer active." },
  ],
  [
    "summary_rebuild_conflict",
    { rule: "The requested action conflicts with the saved rebuild state." },
  ],
  [
    "summary_densify_busy",
    { rule: "A shorter summary is already being generated or reviewed." },
  ],
  [
    "summary_densify_identity_changed",
    { rule: "The requested model does not match the active rewrite." },
  ],
  [
    "summary_densify_not_shorter",
    { rule: "Only a shorter reviewed replacement can be accepted." },
  ],
  [
    "summary_densify_unavailable",
    {
      rule: "A saved summary, current review and available model are required for this rewrite action.",
    },
  ],
]);

export async function GET(request: Request) {
  try {
    if (new URL(request.url).searchParams.get("view") === "native")
      return NextResponse.json(nativeSummaryStatus(), {
        headers: { "cache-control": "no-store" },
      });
    return NextResponse.json(
      readCrossChatSummary(
        new URL(request.url).searchParams.get("view") === "content",
        new URL(request.url).searchParams.get("conversationId") ?? undefined,
      ),
    );
  } catch (error) {
    return localFailureResponse(
      "Read cross-chat memory",
      error,
      503,
      "Preserve saved data before attempting recovery.",
    );
  }
}
export async function POST(request: Request) {
  let operation = "Read memory control request";
  try {
    const identity = request.headers.get("x-trainer-identity");
    if (identity) {
      if (
        request.headers.has("origin") ||
        request.headers.has("sec-fetch-site")
      )
        return NextResponse.json(
          { error: "Summary tick denied." },
          { status: 403 },
        );
      operation = "Run native summary maintenance";
      await tickCrossChatSummary(identity);
    } else {
      const command = parseSummaryCommand(await request.json());
      if (!command)
        return NextResponse.json(
          { error: "Unsupported summary control." },
          { status: 400 },
        );
      operation = "Apply cross-chat memory control";
      const review = await executeSummaryCommand(command);
      if (command.action.startsWith("densify-"))
        return NextResponse.json(review, {
          headers: { "cache-control": "no-store" },
        });
      if (command.action === "rebuild-review")
        return NextResponse.json(
          { rebuild: review },
          { headers: { "cache-control": "no-store" } },
        );
    }
    operation = "Read current cross-chat memory after control";
    return NextResponse.json(readCrossChatSummary(), {
      headers: identity
        ? { "x-trainer-rebuild-pending": String(summaryRebuildPending()) }
        : undefined,
    });
  } catch (error) {
    const code =
      error instanceof LocalFailure
        ? error.code
        : error instanceof Error
          ? error.message
          : "";
    const failure = controlFailures.get(code);
    const detail =
      failure && !(error instanceof LocalFailure)
        ? new LocalFailure(code, failure.rule, error)
        : error;
    return localFailureResponse(
      operation,
      detail,
      failure?.stale ? 409 : 503,
      "Reload and review saved memory before trying again.",
    );
  }
}

import {
  TRAINING_PLAN_CONTENT_MAX_LENGTH,
  TRAINING_PLAN_TITLE_MAX_LENGTH,
} from "@/lib/training-plan-limits";
import { NextResponse } from "next/server";
import { LocalFailure } from "@/lib/diagnostics/local-failure";
import { localFailureResponse } from "../local-failure";
import {
  replaceTrainingPlan,
  trainingPlanStatus,
} from "@/lib/training-plan/composition";

function boundedError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function parsePlanBody(
  body: unknown,
): { title?: string; contentMarkdown: string } | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const rawContent =
    record.contentMarkdown ?? record.markdown ?? record.content;
  if (typeof rawContent !== "string") return null;
  const title = typeof record.title === "string" ? record.title : undefined;
  return { title, contentMarkdown: rawContent };
}

export async function GET() {
  try {
    return NextResponse.json(trainingPlanStatus());
  } catch (error) {
    return localFailureResponse("Read General Plan", error, 503);
  }
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    return localFailureResponse(
      "Read General Plan request",
      new LocalFailure(
        "invalid_plan_body",
        "Request body must be valid JSON.",
        error,
      ),
      500,
    );
  }
  try {
    const parsed = parsePlanBody(body);
    if (!parsed)
      return boundedError("Training Plan contentMarkdown is required.");
    const content = parsed.contentMarkdown.trim();
    const title = parsed.title?.trim();
    if (!content) return boundedError("Training Plan content cannot be empty.");
    if (content.length > TRAINING_PLAN_CONTENT_MAX_LENGTH)
      return boundedError(
        `Training Plan content exceeds ${TRAINING_PLAN_CONTENT_MAX_LENGTH} characters.`,
        413,
      );
    if (title && title.length > TRAINING_PLAN_TITLE_MAX_LENGTH)
      return boundedError(
        `Training Plan title exceeds ${TRAINING_PLAN_TITLE_MAX_LENGTH} characters.`,
      );
    return NextResponse.json({
      plan: replaceTrainingPlan({ title, contentMarkdown: content }),
    });
  } catch (error) {
    return localFailureResponse(
      "Save General Plan",
      error,
      500,
      "Reload the saved plan before retrying.",
    );
  }
}

export const POST = PUT;

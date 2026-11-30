import { NextResponse } from "next/server";
import { modelSettings } from "@/lib/model-settings/composition";
import { ModelSettingsValidationError } from "@/lib/model-settings/application";
import { localFailureResponse } from "../local-failure";
import { LocalFailure } from "@/lib/diagnostics/local-failure";

const headers = { "Cache-Control": "no-store" };

export const dynamic = "force-dynamic";

export function GET() {
  try {
    return NextResponse.json(modelSettings.read(), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return localFailureResponse(
      "Read model settings",
      error,
      503,
      undefined,
      headers,
    );
  }
}

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch (error) {
    return localFailureResponse(
      "Read model settings request",
      new LocalFailure(
        "invalid_model_settings_request",
        "Request body must be valid JSON.",
        error,
      ),
      400,
      undefined,
      headers,
    );
  }
  try {
    return NextResponse.json(modelSettings.save(body), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ModelSettingsValidationError) {
      return NextResponse.json(
        { error: error.message },
        { status: 400, headers },
      );
    }
    return localFailureResponse(
      "Confirm saved model setting",
      error,
      503,
      "Use Retry model availability in chat to check the saved state.",
      headers,
    );
  }
}

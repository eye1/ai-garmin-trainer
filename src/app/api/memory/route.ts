import { NextResponse } from "next/server";
import { activeMemoryStatus, memoryManagement } from "@/lib/memory/composition";
import { localFailureResponse } from "../local-failure";
import { LocalFailure } from "@/lib/diagnostics/local-failure";
import { MemoryActionError } from "@/lib/memory/management";

export async function GET(request?: Request) {
  const statusOnly =
    request && new URL(request.url).searchParams.get("view") === "status";
  try {
    if (statusOnly)
      return NextResponse.json(activeMemoryStatus(), {
        headers: { "cache-control": "no-store" },
      });
    return NextResponse.json(await memoryManagement.read());
  } catch (error) {
    return localFailureResponse(
      statusOnly ? "Read memory readiness" : "List memories",
      error,
      500,
    );
  }
}

export async function PATCH(request: Request) {
  try {
    const body = (await request.json()) as {
      id?: unknown;
      action?: unknown;
      text?: unknown;
      enabled?: unknown;
    };
    return NextResponse.json(await memoryManagement.change(body));
  } catch (error) {
    return localFailureResponse(
      "Change memory",
      error instanceof MemoryActionError
        ? new LocalFailure(error.code, error.rule, error)
        : error,
      400,
      "Reload before repeating a change.",
    );
  }
}

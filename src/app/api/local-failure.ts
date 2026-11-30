import { NextResponse } from "next/server";
import { LocalFailure, localException } from "@/lib/diagnostics/local-failure";
import { WeeklyValidationError } from "@/lib/weekly/validation-error";

export function localFailureResponse(
  operation: string,
  error: unknown,
  status: number,
  guidance?: string,
  headers?: HeadersInit,
) {
  const exception = localException(error);
  const known =
    error instanceof WeeklyValidationError || error instanceof LocalFailure;
  const reason = known ? error.code : undefined;
  const path = error instanceof WeeklyValidationError ? error.path : undefined;
  const rule = known ? error.rule : undefined;
  const detail = { operation, ...exception, reason, path, rule };
  const classification = [
    reason,
    exception.code,
    exception.sqliteResult && `SQLite result ${exception.sqliteResult}`,
  ]
    .filter(Boolean)
    .join(", ");
  const explanation = rule
    ? `${path ? `${path}: ` : ""}${rule}${classification ? ` (${classification})` : ""}`
    : `${exception.errorClass}${classification ? ` (${classification})` : ""}`;
  console.warn("Trainer operation failed", { ...detail, status });
  return NextResponse.json(
    {
      error: `${operation}: ${explanation}${guidance ? ` — ${guidance}` : ""}`,
      detail,
    },
    { status, headers },
  );
}

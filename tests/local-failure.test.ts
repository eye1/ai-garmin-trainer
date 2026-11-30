import { expect, it, vi } from "vitest";
import { localFailureResponse } from "../src/app/api/local-failure";
import { LocalFailure } from "../src/lib/diagnostics/local-failure";
import { WeeklyValidationError } from "../src/lib/weekly/validation-error";
import { readJsonResponse } from "../src/app/dashboard/transport";

it("preserves typed rules and safe SQLite codes in the response and log without private cause text", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const cause = Object.assign(new Error("private record sentinel"), {
      code: "SQLITE_BUSY",
    });
    const response = localFailureResponse(
      "Save memory",
      new LocalFailure(
        "summary_save_failed",
        "The local write could not complete.",
        cause,
      ),
      503,
    );
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.detail).toMatchObject({
      operation: "Save memory",
      reason: "summary_save_failed",
      code: "SQLITE_BUSY",
    });
    expect(body.error).toContain("SQLITE_BUSY");
    expect(warning).toHaveBeenCalledWith(
      "Trainer operation failed",
      expect.objectContaining({ ...body.detail, status: 503 }),
    );
    expect(JSON.stringify([body, warning.mock.calls])).not.toContain(
      "private record sentinel",
    );
    const weekly = localFailureResponse(
      "Read week",
      new WeeklyValidationError(
        "invalid_week",
        "weekStart",
        "Use the Monday date.",
      ),
      400,
    );
    await expect(readJsonResponse(weekly, true)).rejects.toThrow(
      "weekStart: Use the Monday date.",
    );
  } finally {
    warning.mockRestore();
  }
});

it("keeps status without displaying raw framework or unstructured Memory error content", async () => {
  await expect(
    readJsonResponse(
      new Response("<html>private framework sentinel</html>", { status: 503 }),
      true,
    ),
  ).rejects.toThrow(/^HTTP 503: response was not valid JSON\.$/);
  const legacy = Response.json(
    { error: "private vendor sent back the user draft" },
    { status: 502 },
  );
  await expect(readJsonResponse(legacy, true)).rejects.toThrow(
    /^HTTP 502: no safe detail returned\.$/,
  );
});

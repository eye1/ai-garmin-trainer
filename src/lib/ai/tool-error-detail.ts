import { WeeklyValidationError } from "../weekly/validation-error";
import { boundedText } from "./tool-evidence";
import type { TrainerToolStepDetail } from "./tool-types";

export function isDomainRejection(
  error: unknown,
): error is WeeklyValidationError {
  return error instanceof WeeklyValidationError;
}

export function rejectionDetail(
  error: WeeklyValidationError,
): TrainerToolStepDetail {
  return {
    ...(error.path ? { path: error.path } : {}),
    rule: boundedText(error.rule, 600),
  };
}

export function exceptionDetail(
  error: unknown,
  withholdMessage = false,
): TrainerToolStepDetail {
  if (!(error instanceof Error))
    return { errorClass: typeof error, message: "non-Error value thrown" };
  const code = (error as { code?: unknown }).code;
  return {
    errorClass: error.name || error.constructor.name,
    ...(withholdMessage
      ? { message: "message withheld: connector errors may carry credentials" }
      : { message: boundedText(error.message, 300) }),
    ...(typeof code === "string" ? { code: boundedText(code, 60) } : {}),
  };
}

export function describeDetail(detail: TrainerToolStepDetail): string {
  if (detail.issues?.length)
    return detail.issues
      .map(({ path, rule }) => `${path || "(input)"}: ${rule}`)
      .join("; ");
  if (detail.rule !== undefined)
    return detail.path ? `${detail.path}: ${detail.rule}` : detail.rule;
  return [detail.errorClass, detail.code, detail.message]
    .filter(Boolean)
    .join(" ");
}

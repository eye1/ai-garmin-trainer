/**
 * Deterministic weekly rejection raised before any persistence write commits.
 * `code` keeps the stable reason; `path` is relative to the tool input and
 * `rule` is plain text the model and the user can act on. The message stays the
 * code so stored diagnostics and callers that match it keep working.
 */
export class WeeklyValidationError extends Error {
  readonly code: string;
  readonly path: string;
  readonly rule: string;
  constructor(code: string, path: string, rule: string) {
    super(code);
    this.name = "WeeklyValidationError";
    this.code = code;
    this.path = path;
    this.rule = rule;
  }
}

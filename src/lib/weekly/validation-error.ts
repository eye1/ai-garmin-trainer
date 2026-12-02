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

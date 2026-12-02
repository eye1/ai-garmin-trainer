export class FixtureError extends Error {
  constructor(
    readonly file: string,
    readonly field: string,
    message: string,
  ) {
    super(`${file}${field ? ` → ${field}` : ""}: ${message}`);
  }
}

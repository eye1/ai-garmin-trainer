// A fixture, scene or overlay refusal that names the file and the field, so an
// agent can fix the exact line it edited.
export class FixtureError extends Error {
  constructor(
    readonly file: string,
    readonly field: string,
    message: string,
  ) {
    super(`${file}${field ? ` → ${field}` : ""}: ${message}`);
  }
}

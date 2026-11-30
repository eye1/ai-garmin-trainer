export async function readResponse(response: Response): Promise<string> {
  const text = await response.text();
  if (!text) return response.ok ? "OK" : `HTTP ${response.status}`;
  try {
    const json = JSON.parse(text) as unknown;
    return JSON.stringify(json, null, 2);
  } catch {
    return text;
  }
}

export class JsonResponseError extends Error {}

export async function readJsonResponse<T>(
  response: Response,
  requireStructuredFailure = false,
): Promise<T> {
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new JsonResponseError(
      `HTTP ${response.status}: ${text ? "response was not valid JSON" : "response body was empty"}.`,
    );
  }
  if (!response.ok) {
    const error =
      json && typeof json === "object" && "error" in json
        ? json.error
        : undefined;
    const structured =
      json &&
      typeof json === "object" &&
      "detail" in json &&
      json.detail &&
      typeof json.detail === "object" &&
      "operation" in json.detail &&
      typeof json.detail.operation === "string" &&
      error &&
      typeof error === "string" &&
      error.startsWith(`${json.detail.operation}: `);
    throw new JsonResponseError(
      typeof error === "string" &&
        error.trim() &&
        (!requireStructuredFailure || structured)
        ? error.slice(0, 600)
        : `HTTP ${response.status}: no safe detail returned.`,
    );
  }
  return json as T;
}

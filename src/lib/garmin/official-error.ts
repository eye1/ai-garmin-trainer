import { GarminSafeFailure, type GarminFailureClass } from "./failure";

type OfficialFailure =
  | "key-refused"
  | "key-rejected"
  | "token-rejected"
  | "rate-limited"
  | "network"
  | "service"
  | "timeout"
  | "protocol"
  | "not-found"
  | "too-large";

const MESSAGES: Record<OfficialFailure, string> = {
  "key-refused": "Garmin did not accept the Personal API key exchange.",
  "key-rejected":
    "Garmin authentication failed: the Personal API key was rejected.",
  "token-rejected":
    "Garmin authentication failed: the access token was rejected.",
  "rate-limited": "Garmin rate limit reached (HTTP 429); retry later.",
  network: "Garmin connection failed; authentication validity is inconclusive.",
  service:
    "Garmin service is unavailable; authentication validity is inconclusive.",
  timeout: "Garmin request timed out; no successful coverage recorded.",
  protocol: "Garmin protocol failure: the response was unrecognized.",
  "not-found": "Garmin resource not found.",
  "too-large": "Garmin protocol failure: the response exceeded its size bound.",
};

const FAILURE_CLASSES: Record<OfficialFailure, GarminFailureClass> = {
  "key-refused": "auth",
  "key-rejected": "auth",
  "token-rejected": "auth",
  "rate-limited": "rate-limit",
  network: "network",
  service: "network",
  timeout: "timeout",
  protocol: "protocol",
  "not-found": "connector",
  "too-large": "protocol",
};

export class OfficialApiError extends GarminSafeFailure {
  constructor(
    readonly kind: OfficialFailure,
    readonly status?: number,
    detail?: string,
  ) {
    super(
      `${MESSAGES[kind]}${status ? ` (HTTP ${status})` : ""}${detail ? ` ${detail}` : ""}`,
      FAILURE_CLASSES[kind],
    );
  }
}

export function officialProtocol(detail: string): OfficialApiError {
  return new OfficialApiError("protocol", undefined, detail);
}

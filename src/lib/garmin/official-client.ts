import { OfficialApiError } from "./official-error";
import { cancelWithoutMaskingOutcome } from "../stream-cleanup";

const OFFICIAL_ORIGIN = "https://personal.connectapi.garmin.com";
const TOKEN_PATH =
  "/personalapitoken-service/personal-api/personal-api-key/token";

const OFFICIAL_LIMITS = {
  tokenBytes: 8_192,
  jsonBytes: 16 * 1024 * 1024,
  binaryBytes: 4 * 1024 * 1024,
  tokenFallbackMs: 3_600_000,
  tokenMaxMs: 23 * 3_600_000,
  tokenSkewMs: 300_000,
} as const;

type OfficialRequestGate = {
  admit(): Promise<{ timeoutMs: number }>;
  signal: AbortSignal;
};

export type OfficialClientDeps = {
  apiKey: () => string | Promise<string>;
  fetch: typeof fetch;
  gate: OfficialRequestGate;
  clock?: () => number;
};

export type OfficialEndpoint =
  | "token"
  | "activity-list"
  | "activity-summary"
  | "activity-file"
  | "daily-summaries"
  | "sleep"
  | "hrv"
  | "body-battery"
  | "vo2-max"
  | "weigh-ins"
  | "body-history"
  | "profile-settings"
  | "heart-rate-zones";

export type OfficialRequestStats = {
  total: number;
  byEndpoint: Partial<Record<OfficialEndpoint, number>>;
};

type Query = Record<string, string | number | boolean>;
type ReadOptions = { endpoint: OfficialEndpoint; accept: "json" | "binary" };

function utf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

async function readBounded(
  response: Response,
  maxBytes: number,
  endpoint: OfficialEndpoint,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes)
    throw new OfficialApiError(
      "too-large",
      response.status,
      `${endpoint}: declared response size exceeds the limit.`,
    );
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch {
        throw new OfficialApiError(
          "protocol",
          response.status,
          `${endpoint}: response body stream ended with an error.`,
        );
      }
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await cancelWithoutMaskingOutcome(reader);
        throw new OfficialApiError(
          "too-large",
          response.status,
          `${endpoint}: streamed response exceeded the limit.`,
        );
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function tokenExpiryMs(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    const exp =
      parsed && typeof parsed === "object"
        ? (parsed as { exp?: unknown }).exp
        : undefined;
    return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}

export function createOfficialClient(deps: OfficialClientDeps) {
  const now = deps.clock ?? (() => Date.now());
  let bearer: { value: string; expiresAt: number } | null = null;
  let keyRejected = false;
  const stats: OfficialRequestStats = { total: 0, byEndpoint: {} };

  async function send(
    method: "GET" | "POST",
    path: string,
    query: Query | undefined,
    headers: Record<string, string>,
    endpoint: OfficialEndpoint,
  ): Promise<Response> {
    const { timeoutMs } = await deps.gate.admit();
    const url = new URL(path, OFFICIAL_ORIGIN);
    for (const [name, value] of Object.entries(query ?? {}))
      url.searchParams.set(name, String(value));
    stats.total += 1;
    stats.byEndpoint[endpoint] = (stats.byEndpoint[endpoint] ?? 0) + 1;
    const deadline = AbortSignal.timeout(timeoutMs);
    try {
      return await deps.fetch(url, {
        method,
        headers,
        redirect: "manual",
        signal: AbortSignal.any([deps.gate.signal, deadline]),
      });
    } catch {
      const interrupted = deps.gate.signal.aborted;
      throw new OfficialApiError(
        interrupted || !deadline.aborted ? "network" : "timeout",
        undefined,
        `${endpoint}: ${interrupted ? "local request was interrupted." : deadline.aborted ? "request deadline expired." : "transport rejected the request before receiving an HTTP response."}`,
      );
    }
  }

  function statusFailure(
    status: number,
    endpoint: OfficialEndpoint,
  ): OfficialApiError {
    const detail = `${endpoint}: request did not succeed.`;
    if (status === 400 && endpoint === "token")
      return new OfficialApiError("key-refused", status, detail);
    if (status === 401 || status === 403)
      return new OfficialApiError(
        endpoint === "token" ? "key-rejected" : "token-rejected",
        status,
        detail,
      );
    if (status === 404)
      return new OfficialApiError("not-found", status, detail);
    if (status === 429)
      return new OfficialApiError("rate-limited", status, detail);
    if (status >= 500) return new OfficialApiError("service", status, detail);
    return new OfficialApiError(
      "protocol",
      status,
      status >= 300 && status < 400
        ? `${endpoint}: redirects are not accepted.`
        : detail,
    );
  }

  async function acquire(): Promise<string> {
    if (keyRejected) throw new OfficialApiError("key-rejected");
    const key = await deps.apiKey();
    if (!key || /[\r\n]/.test(key)) throw new OfficialApiError("key-rejected");
    const response = await send(
      "POST",
      TOKEN_PATH,
      undefined,
      { Authorization: `ApiKey ${key}`, Accept: "text/plain" },
      "token",
    );
    if (response.status !== 200) {
      await cancelWithoutMaskingOutcome(response.body);
      const failure = statusFailure(response.status, "token");
      if (failure.kind === "key-rejected") keyRejected = true;
      throw failure;
    }
    const bytes = await readBounded(
      response,
      OFFICIAL_LIMITS.tokenBytes,
      "token",
    );
    let text: string;
    try {
      text = utf8(bytes).trim();
    } catch {
      throw new OfficialApiError(
        "protocol",
        response.status,
        "token: response was not valid UTF-8.",
      );
    }
    if (!/^[A-Za-z0-9._~+/=-]{16,}$/.test(text))
      throw new OfficialApiError(
        "protocol",
        response.status,
        "token: response did not contain a compact access token.",
      );
    const issued = now();
    const expiry = tokenExpiryMs(text);
    const lifetime =
      expiry === null
        ? OFFICIAL_LIMITS.tokenFallbackMs
        : Math.min(
            expiry - issued - OFFICIAL_LIMITS.tokenSkewMs,
            OFFICIAL_LIMITS.tokenMaxMs,
          );
    if (lifetime <= 0) throw new OfficialApiError("key-rejected");
    bearer = { value: text, expiresAt: issued + lifetime };
    return text;
  }

  async function token(): Promise<string> {
    return bearer && bearer.expiresAt > now() ? bearer.value : acquire();
  }

  async function get(
    path: string,
    query: Query | undefined,
    options: ReadOptions,
  ): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      const reusedToken = bearer !== null;
      const response = await send(
        "GET",
        path,
        query,
        {
          Authorization: `Bearer ${await token()}`,
          Accept: options.accept === "json" ? "application/json" : "*/*",
        },
        options.endpoint,
      );
      if (response.status === 401 && attempt === 0 && reusedToken) {
        await cancelWithoutMaskingOutcome(response.body);
        bearer = null;
        continue;
      }
      if (response.status === 200 || response.status === 204) return response;
      await cancelWithoutMaskingOutcome(response.body);
      throw statusFailure(response.status, options.endpoint);
    }
  }

  return {
    async json(
      path: string,
      query: Query | undefined,
      endpoint: OfficialEndpoint,
    ): Promise<unknown> {
      const response = await get(path, query, { endpoint, accept: "json" });
      if (response.status === 204) return null;
      const bytes = await readBounded(
        response,
        OFFICIAL_LIMITS.jsonBytes,
        endpoint,
      );
      if (bytes.byteLength === 0) return null;
      let text: string;
      try {
        text = utf8(bytes);
      } catch {
        throw new OfficialApiError(
          "protocol",
          response.status,
          `${endpoint}: response was not valid UTF-8.`,
        );
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new OfficialApiError(
          "protocol",
          response.status,
          `${endpoint}: response was not valid JSON.`,
        );
      }
    },
    async binary(
      path: string,
      endpoint: OfficialEndpoint,
    ): Promise<Uint8Array> {
      const response = await get(path, undefined, {
        endpoint,
        accept: "binary",
      });
      const bytes = await readBounded(
        response,
        OFFICIAL_LIMITS.binaryBytes,
        endpoint,
      );
      if (response.status === 204 || bytes.byteLength === 0)
        throw new OfficialApiError(
          "not-found",
          response.status,
          `${endpoint}: response had no activity file.`,
        );
      return bytes;
    },
    stats: (): OfficialRequestStats => ({
      total: stats.total,
      byEndpoint: { ...stats.byEndpoint },
    }),
  };
}

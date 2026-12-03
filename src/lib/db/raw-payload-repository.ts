import { getDatabase } from "./connection";
import {
  redactGarminRawPayload,
  type GarminRawContentType,
  type GarminRawSubjectType,
} from "../garmin/raw-payload";

export type GarminRawPayloadRecord = {
  id: string;
  sourceTool: string;
  subjectType: GarminRawSubjectType;
  subjectId: string;
  fetchedAt: Date;
  contentType: GarminRawContentType;
  payload: unknown;
  sha256: string;
  redactionVersion: number;
  redactedFieldCount: number;
};

export function upsertGarminRawPayload(input: {
  sourceTool: string;
  subjectType: GarminRawSubjectType;
  subjectId: string;
  payload: unknown;
  fetchedAt?: Date;
}): GarminRawPayloadRecord {
  const redacted = redactGarminRawPayload(input.payload);
  const fetchedAt = input.fetchedAt ?? new Date();
  const id =
    `${input.sourceTool}:${input.subjectType}:${input.subjectId}:${redacted.sha256}`.slice(
      0,
      240,
    );
  getDatabase()
    .prepare(
      `insert into garmin_raw_payload (id, source_tool, subject_type, subject_id, fetched_at, content_type, payload_json, payload_text, sha256, redaction_version, redacted_field_count)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       on conflict(id) do update set
         fetched_at=excluded.fetched_at,
         payload_json=excluded.payload_json,
         payload_text=excluded.payload_text,
         redacted_field_count=excluded.redacted_field_count`,
    )
    .run(
      id,
      input.sourceTool,
      input.subjectType,
      input.subjectId.slice(0, 120),
      fetchedAt.getTime(),
      redacted.contentType,
      redacted.contentType === "json" ? JSON.stringify(redacted.payload) : null,
      redacted.contentType === "text" ? String(redacted.payload) : null,
      redacted.sha256,
      redacted.redactionVersion,
      redacted.redactedFieldCount,
    );
  return {
    id,
    sourceTool: input.sourceTool,
    subjectType: input.subjectType,
    subjectId: input.subjectId.slice(0, 120),
    fetchedAt,
    contentType: redacted.contentType,
    payload: redacted.payload,
    sha256: redacted.sha256,
    redactionVersion: redacted.redactionVersion,
    redactedFieldCount: redacted.redactedFieldCount,
  };
}

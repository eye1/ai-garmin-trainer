export type PrimaryUpload =
  | {
      kind: "known";
      primaryId: string;
      uploadedAt: string;
      uploadedThrough?: string;
      via?: "last-used";
    }
  | {
      kind: "unknown";
      reason:
        | "no-devices"
        | "ambiguous-primary"
        | "invalid-device"
        | "invalid-upload"
        | "unrecognized-reply"
        | "last-used-unavailable"
        | "last-used-mismatch"
        | "last-used-invalid";
    };

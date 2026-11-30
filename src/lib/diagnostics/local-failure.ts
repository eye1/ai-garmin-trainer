// These labels are authored by the calling component, never copied from an
// exception or request. A private cause may exist but is not a wire field.
export class LocalFailure extends Error {
  constructor(
    readonly code: string,
    readonly rule: string,
    cause?: unknown,
  ) {
    super(`${code}: ${rule}`, { cause });
    this.name = "LocalFailure";
  }
}

const operatingSystemCodes = new Set([
  "EACCES",
  "EADDRINUSE",
  "EAGAIN",
  "EBADF",
  "EBUSY",
  "ECONNREFUSED",
  "ECONNRESET",
  "EEXIST",
  "EHOSTUNREACH",
  "EIO",
  "EISDIR",
  "ELOOP",
  "EMFILE",
  "ENETUNREACH",
  "ENFILE",
  "ENOENT",
  "ENOSPC",
  "ENOTDIR",
  "ENOTFOUND",
  "EPERM",
  "EPIPE",
  "EROFS",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const sqliteCodes = new Set([
  "ERR_SQLITE_ERROR",
  "SQLITE_ERROR",
  "SQLITE_BUSY",
  "SQLITE_BUSY_RECOVERY",
  "SQLITE_BUSY_SNAPSHOT",
  "SQLITE_LOCKED",
  "SQLITE_LOCKED_SHAREDCACHE",
  "SQLITE_READONLY",
  "SQLITE_READONLY_CANTLOCK",
  "SQLITE_READONLY_DBMOVED",
  "SQLITE_READONLY_DIRECTORY",
  "SQLITE_CORRUPT",
  "SQLITE_CORRUPT_INDEX",
  "SQLITE_NOTADB",
  "SQLITE_FULL",
  "SQLITE_CANTOPEN",
  "SQLITE_CONSTRAINT",
  "SQLITE_CONSTRAINT_CHECK",
  "SQLITE_CONSTRAINT_FOREIGNKEY",
  "SQLITE_CONSTRAINT_NOTNULL",
  "SQLITE_CONSTRAINT_PRIMARYKEY",
  "SQLITE_CONSTRAINT_TRIGGER",
  "SQLITE_CONSTRAINT_UNIQUE",
  "SQLITE_IOERR",
  "SQLITE_IOERR_READ",
  "SQLITE_IOERR_WRITE",
  "SQLITE_IOERR_FSYNC",
  "SQLITE_MISMATCH",
  "SQLITE_RANGE",
  "SQLITE_SCHEMA",
  "SQLITE_PERM",
  "SQLITE_ABORT",
  "SQLITE_INTERRUPT",
]);

function safeCode(error: object): string | undefined {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" &&
    (operatingSystemCodes.has(code) || sqliteCodes.has(code))
    ? code
    : undefined;
}

/** Never stringify arbitrary exceptions, including their messages or stacks. */
export function localException(error: unknown): {
  errorClass: string;
  code?: string;
  sqliteResult?: number;
} {
  if (!(error instanceof Error)) return { errorClass: "NonErrorThrown" };
  const ownCode = safeCode(error);
  let code = ownCode;
  let cause: unknown = error.cause;
  for (let depth = 0; !code && depth < 2 && cause instanceof Error; depth++) {
    code = safeCode(cause);
    cause = cause.cause;
  }
  return {
    errorClass:
      error instanceof LocalFailure
        ? "LocalFailure"
        : ownCode && sqliteCodes.has(ownCode)
          ? "SqliteError"
          : error instanceof SyntaxError
            ? "SyntaxError"
            : error instanceof TypeError
              ? "TypeError"
              : error instanceof RangeError
                ? "RangeError"
                : error instanceof DOMException && error.name === "AbortError"
                  ? "AbortError"
                  : error instanceof DOMException &&
                      error.name === "TimeoutError"
                    ? "TimeoutError"
                    : "Error",
    ...(code ? { code } : {}),
    ...(ownCode === "ERR_SQLITE_ERROR" &&
    "errcode" in error &&
    typeof error.errcode === "number" &&
    Number.isInteger(error.errcode) &&
    error.errcode > 0 &&
    error.errcode <= 65535
      ? { sqliteResult: error.errcode }
      : {}),
  };
}

export function noteLocalFailure(operation: string, error: unknown): void {
  console.warn("Trainer operation failed", {
    operation,
    ...localException(error),
    ...(error instanceof LocalFailure
      ? { reason: error.code, rule: error.rule }
      : {}),
  });
}

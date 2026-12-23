export type GarminFailureClass =
  "auth" | "rate-limit" | "network" | "timeout" | "protocol" | "connector";

export class GarminSafeFailure extends Error {
  constructor(
    message: string,
    readonly failureClass?: GarminFailureClass,
  ) {
    super(message);
  }
}

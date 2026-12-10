import { noteLocalFailure } from "./local-failure";

export function acceptFailure(reason: string, error: unknown): void {
  noteLocalFailure(`Accepted failure: ${reason}`, error);
}

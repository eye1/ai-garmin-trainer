export function liveTitleAttempts(): Set<string> {
  const owner = process as typeof process & {
    __trainerTitleAttemptsV1?: Set<string>;
  };
  return (owner.__trainerTitleAttemptsV1 ??= new Set());
}

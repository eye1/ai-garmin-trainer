export function isFinalSynthesis(options: {
  tools?: Record<string, unknown>;
}): boolean {
  return options.tools === undefined;
}

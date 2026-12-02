import { createHash } from "node:crypto";

const FIRST = 10_000_000_000n;
const SPAN = 90_000_000_000n;
const PREFIX = "demo-";

export function garminIdFor(fixtureId: string): string {
  const digest = createHash("sha256")
    .update(`outbeat-demo-activity:${fixtureId}`)
    .digest();
  return String((digest.readBigUInt64BE(0) % SPAN) + FIRST);
}

export function garminIds(fixtureIds: readonly string[]) {
  const ids = new Map<string, string>();
  const owner = new Map<string, string>();
  for (const fixtureId of fixtureIds) {
    const id = garminIdFor(fixtureId);
    const other = owner.get(id);
    if (other !== undefined) return { ids, collision: [other, fixtureId] };
    owner.set(id, fixtureId);
    ids.set(fixtureId, id);
  }
  return { ids, collision: null };
}

export function referencedFixture(value: string): string | null {
  return value.startsWith(PREFIX) ? value.slice(PREFIX.length) : null;
}

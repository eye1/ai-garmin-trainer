// Synthetic, Garmin-like numeric activity ids. They derive from the fixture id
// only, so they are stable across builds and never a real Garmin id.
import { createHash } from "node:crypto";

const FIRST = 10_000_000_000n;
const SPAN = 90_000_000_000n; // Eleven digits: 10000000000 to 99999999999.
const PREFIX = "demo-";

/** The displayed and stored activity id for one fixture id. */
export function garminIdFor(fixtureId: string): string {
  const digest = createHash("sha256")
    .update(`outbeat-demo-activity:${fixtureId}`)
    .digest();
  return String((digest.readBigUInt64BE(0) % SPAN) + FIRST);
}

/** Fixture id to numeric id, plus the first colliding pair when two ids collide. */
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

/**
 * The symbolic reference a chat script may use for an activity:
 * `demo-<fixture id>`. Anything else is not a reference.
 */
export function referencedFixture(value: string): string | null {
  return value.startsWith(PREFIX) ? value.slice(PREFIX.length) : null;
}

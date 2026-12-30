import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testTempDirectory } from "./temp-directory";

const timezone = process.env.TZ;

beforeEach(() => {
  vi.resetModules();
  process.env.DATABASE_PATH = join(
    testTempDirectory("activity-local-day-"),
    "test.sqlite",
  );
});
afterEach(async () => {
  const { getDatabase } = await import("../src/lib/db/connection");
  getDatabase().close();
  if (timezone === undefined) delete process.env.TZ;
  else process.env.TZ = timezone;
});

const cases = [
  "Europe/Zagreb",
  "America/New_York",
  "Asia/Tokyo",
  "UTC",
].flatMap((zone) => ["00:30", "20:30"].map((time) => ({ zone, time })));

describe("activity calendar day", () => {
  it.each(cases)(
    "is Garmin's own day for a $time start in $zone",
    async ({ zone, time }) => {
      process.env.TZ = zone;
      const { normalizeActivity } = await import("../src/lib/garmin/normalize");
      const storage = await import("./storage-fixture");
      const { GET } = await import("../src/app/api/activities/route");
      const { runReadOnlySql } = await import("../src/lib/ai/sql-analysis");
      const { ANALYTICAL_SCHEMA } =
        await import("../src/lib/ai/analytics/schema");

      storage.upsertActivities([
        normalizeActivity({
          activityId: "1",
          activityType: "running",
          startTimeLocal: `2026-07-01T${time}:00`,
        }),
      ]);
      const health = storage
        .getDatabase()
        .prepare(
          "insert into daily_health (date, steps, availability) values (?, ?, 'complete')",
        );
      health.run("2026-06-30", 30);
      health.run("2026-07-01", 1);
      health.run("2026-07-02", 2);

      const list = async (query: string) =>
        (await (
          await GET(new Request(`http://localhost/api/activities?q=${query}`))
        ).json()) as { activities: { date: string; label: string }[] };
      expect((await list("")).activities).toMatchObject([
        { date: "2026-07-01", label: "running on 2026-07-01" },
      ]);
      expect((await list("2026-07-01")).activities).toHaveLength(1);
      expect((await list("2026-06-30")).activities).toHaveLength(0);
      expect((await list("2026-07-02")).activities).toHaveLength(0);

      const lookup = storage.verifyActivityReference({ date: "2026-07-01" });
      expect(lookup).toMatchObject({
        outcome: "found",
        matches: [{ date: "2026-07-01" }],
        importedCoverage: {
          earliestDate: "2026-07-01",
          latestDate: "2026-07-01",
        },
      });
      expect(storage.importSummary().latestActivityDate).toBe("2026-07-01");

      const joined = runReadOnlySql({
        resultName: "same_day_health",
        sql: `select daily_health.steps from activity join daily_health on ${ANALYTICAL_SCHEMA.daily_health.joins![0]}`,
      });
      expect(joined.rows).toEqual([{ steps: 1 }]);
    },
  );

  it("corrects a wrong stored day when the activity is read again", async () => {
    const { normalizeActivity } = await import("../src/lib/garmin/normalize");
    const storage = await import("./storage-fixture");
    const travelled = normalizeActivity({
      activityId: "1",
      activityType: "running",
      startTimeLocal: "2026-07-01T00:30:00",
    });
    storage.upsertActivities([travelled]);
    storage
      .getDatabase()
      .prepare("update activity set local_date='2026-06-30'")
      .run();

    storage.upsertActivities([travelled]);
    expect(storage.getActivityByGarminId("1")?.localDate).toBe("2026-07-01");
  });

  it.each(["07/01/2026 10:00", "2026-13-01T10:00:00", "2026-02-30T10:00:00"])(
    "rejects a start without a real leading date: %s",
    async (startTimeLocal) => {
      const { normalizeActivity } = await import("../src/lib/garmin/normalize");
      expect(() =>
        normalizeActivity({
          activityId: "1",
          activityType: "running",
          startTimeLocal,
        }),
      ).toThrow("Malformed Garmin activity payload");
    },
  );
});

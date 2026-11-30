// Inserts a validated demo dataset with prepared statements shaped like the
// repositories' own rows. No fixture value is concatenated into SQL.
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { FixtureError, type LoadedDataset } from "./load";
import type { ActivityFixture, StreamFixture } from "./schema";

/** The one chat catalog entry the demo settings define; also the saved explicit choice. */
export const DEMO_ENTRY_ID = "entry_demo_scripted";

/** Fixture IDs become synthetic Garmin IDs; no real identifier is ever derived. */
const garminIdFor = (fixtureId: string) => `demo-${fixtureId}`;

const STREAM_COLUMN_SQL: Record<string, string> = {
  elapsedSec: "elapsed_sec",
  distanceMeters: "distance_meters",
  heartRate: "heart_rate",
  speedMps: "speed_mps",
  altitudeMeters: "altitude_meters",
  gradePct: "grade_pct",
  lat: "lat",
  lon: "lon",
  cadence: "cadence",
  powerWatts: "power_watts",
  temperatureC: "temperature_c",
};

export const storedTime = (ms: number) =>
  new Date(ms).toISOString().replace("T", " ").replace(".000Z", "");

function insertActivity(
  db: Database.Database,
  a: ActivityFixture,
  time: number,
) {
  const garminId = garminIdFor(a.id);
  db.prepare(
    `insert into activity (id, garmin_id, name, sport, started_at, duration_sec, distance_meters, calories,
       avg_heart_rate, max_heart_rate, steps, elevation_gain_meters, elevation_loss_meters, training_effect,
       anaerobic_training_effect, training_effect_label, training_load, moderate_intensity_minutes,
       vigorous_intensity_minutes, total_intensity_minutes, source_updated_at)
     values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    `garmin-${garminId}`,
    garminId,
    a.name,
    a.sport,
    a.startedAt,
    a.durationSec ?? null,
    a.distanceMeters ?? null,
    a.calories ?? null,
    a.avgHeartRate ?? null,
    a.maxHeartRate ?? null,
    a.steps ?? null,
    a.elevationGainMeters ?? null,
    a.elevationLossMeters ?? null,
    a.trainingEffect ?? null,
    a.anaerobicTrainingEffect ?? null,
    a.trainingEffectLabel ?? null,
    a.trainingLoad ?? null,
    a.moderateIntensityMinutes ?? null,
    a.vigorousIntensityMinutes ?? null,
    a.totalIntensityMinutes ?? null,
    time,
  );
  return garminId;
}

function insertStream(
  folder: string,
  db: Database.Database,
  garminId: string,
  activity: ActivityFixture,
  stream: StreamFixture,
) {
  const columns = stream.columns.map((column) => STREAM_COLUMN_SQL[column]!);
  const insert = db.prepare(
    `insert into activity_stream_point (garmin_id, timestamp, ${columns.join(", ")})
     values (?, ?, ${columns.map(() => "?").join(", ")})`,
  );
  const elapsedIndex = stream.columns.indexOf("elapsedSec");
  let previous = -1;
  stream.rows.forEach((row, index) => {
    const elapsed = row[elapsedIndex];
    if (
      elapsed === null ||
      !Number.isInteger(elapsed) ||
      elapsed < 0 ||
      elapsed <= previous
    )
      throw new FixtureError(
        `${folder}/streams/${activity.id}.json`,
        `rows[${index}]`,
        "elapsedSec must be a whole number that strictly increases",
      );
    previous = elapsed;
    // The stored clock is the activity start plus elapsed seconds, as the importer writes it.
    insert.run(
      garminId,
      storedTime(activity.startedAt + elapsed * 1000),
      ...row,
    );
  });
  const has = (name: string) =>
    stream.columns.includes(name as never) &&
    stream.rows.some(
      (row) => row[stream.columns.indexOf(name as never)] !== null,
    );
  db.prepare(
    `insert into activity_detail_availability (garmin_id, fetched_at, source, status, has_session, has_laps,
       has_streams, has_gps, has_elevation, has_heart_rate, has_grade, has_power, has_recovery, record_count, lap_count)
     values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    garminId,
    activity.startedAt + (activity.durationSec ?? 0) * 1000,
    "garmin_official_fit",
    "available",
    1,
    activity.laps?.length ? 1 : 0,
    1,
    has("lat") && has("lon") ? 1 : 0,
    has("altitudeMeters") ? 1 : 0,
    has("heartRate") ? 1 : 0,
    has("gradePct") ? 1 : 0,
    has("powerWatts") ? 1 : 0,
    0,
    stream.rows.length,
    activity.laps?.length ?? 0,
  );
}

function insertLaps(
  folder: string,
  db: Database.Database,
  garminId: string,
  a: ActivityFixture,
  time: number,
) {
  const lap = db.prepare(
    `insert into activity_lap (garmin_id, lap_number, start_time, duration_sec, distance_meters, avg_speed_mps,
       avg_heart_rate, max_heart_rate, elevation_gain_meters, elevation_loss_meters)
     values (?,?,?,?,?,?,?,?,?,?)`,
  );
  const numbers = new Set<number>();
  for (const [index, row] of (a.laps ?? []).entries()) {
    if (numbers.has(row.lapNumber))
      throw new FixtureError(
        `${folder}/activities/${a.id}.json`,
        `laps[${index}].lapNumber`,
        "duplicate lap number",
      );
    numbers.add(row.lapNumber);
    lap.run(
      garminId,
      row.lapNumber,
      row.startTime === undefined
        ? null
        : new Date(row.startTime).toISOString(),
      row.durationSec,
      row.distanceMeters,
      row.avgSpeedMps ?? null,
      row.avgHeartRate ?? null,
      row.maxHeartRate ?? null,
      row.elevationGainMeters ?? null,
      row.elevationLossMeters ?? null,
    );
  }
  const zone = db.prepare(
    `insert into activity_hr_zone_time (garmin_id, zone, fetched_at, source, status, seconds, source_lower_bpm, source_total_seconds)
     values (?,?,?,'garmin_official_fit','available',?,?,?)`,
  );
  const zones = a.heartRateZones ?? [];
  const total = zones.reduce((sum, row) => sum + row.seconds, 0);
  const seen = new Set<number>();
  for (const [index, row] of zones.entries()) {
    if (seen.has(row.zone))
      throw new FixtureError(
        `${folder}/activities/${a.id}.json`,
        `heartRateZones[${index}].zone`,
        "duplicate zone",
      );
    seen.add(row.zone);
    zone.run(
      garminId,
      row.zone,
      time,
      row.seconds,
      row.lowerBpm ?? null,
      total,
    );
  }
}

function insertSnow(
  db: Database.Database,
  garminId: string,
  a: ActivityFixture,
  time: number,
) {
  const snow = a.snow;
  if (!snow) return;
  const summary = db.prepare(
    `insert into activity_split_summary (garmin_id, split_type, split_count, duration_sec, distance_meters,
       max_speed_mps, max_distance_meters, fetched_at) values (?,?,?,?,?,?,?,?)`,
  );
  for (const row of snow.summaries)
    summary.run(
      garminId,
      row.splitType,
      row.splitCount,
      row.durationSec,
      row.distanceMeters,
      row.maxSpeedMps ?? null,
      row.maxDistanceMeters ?? null,
      time,
    );
  const split = db.prepare(
    `insert into activity_snow_split (garmin_id, split_key, message_index, source_order, split_type, start_time,
       end_time, timer_seconds, distance_meters, avg_speed_mps, max_speed_mps, ascent_meters, descent_meters, fetched_at)
     values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  snow.splits.forEach((row, index) =>
    split.run(
      garminId,
      row.key,
      row.messageIndex,
      index,
      row.type,
      new Date(row.startTime).toISOString(),
      row.endTime === undefined ? null : new Date(row.endTime).toISOString(),
      row.timerSeconds,
      row.distanceMeters,
      row.avgSpeedMps ?? null,
      row.maxSpeedMps ?? null,
      row.ascentMeters ?? null,
      row.descentMeters ?? null,
      time,
    ),
  );
  const cover = db.prepare(
    "insert into garmin_data_coverage values ('snow_run_lift_splits','activity',?, 'populated', null, ?)",
  );
  cover.run(garminId, time);
}

export function insertDataset(
  db: Database.Database,
  loaded: LoadedDataset,
  time: number,
) {
  const insertAll = db.transaction(() => {
    db.prepare(
      `insert into trainer_profile (id, goals_json, sports_json, preferences_json, constraints_json, updated_at)
       values ('default', ?, ?, ?, ?, ?)`,
    ).run(
      JSON.stringify(loaded.profile.goals),
      JSON.stringify(loaded.profile.sports),
      JSON.stringify(loaded.profile.preferences),
      JSON.stringify(loaded.profile.constraints),
      loaded.profile.updatedAt,
    );

    // The app never selects a model implicitly, so a ready demo saves the choice
    // exactly as the Trainer selector does (version 1, selected, entry id).
    db.prepare(
      "insert into app_metadata (key, value, updated_at) values ('ai.chat_model.choice', ?, ?)",
    ).run(
      JSON.stringify({
        version: 1,
        status: "selected",
        entryId: DEMO_ENTRY_ID,
      }),
      time,
    );

    const ids = new Set<string>();
    for (const activity of loaded.activities) {
      if (ids.has(activity.id))
        throw new FixtureError(
          `${loaded.folder}/activities/${activity.id}.json`,
          "id",
          "duplicate activity id",
        );
      ids.add(activity.id);
      const garminId = insertActivity(db, activity, time);
      if (activity.stream)
        insertStream(loaded.folder, db, garminId, activity, activity.stream);
      insertLaps(loaded.folder, db, garminId, activity, time);
      insertSnow(db, garminId, activity, time);
    }

    const health = db.prepare(
      `insert into daily_health (date, sleep_minutes, sleep_score, sleep_deep_minutes, sleep_light_minutes,
         sleep_rem_minutes, sleep_awake_minutes, sleep_nap_minutes, resting_heart_rate, hrv_status, hrv_ms,
         stress_avg, steps, calories, active_calories, resting_calories, total_calories, intensity_minutes,
         body_battery_avg, body_battery_morning, body_battery_evening, availability)
       values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    const sleepDetail = db.prepare(
      `insert into daily_sleep_detail (date, awake_count, overall_score, overall_qualifier, fetched_at) values (?,?,?,?,?)`,
    );
    const sleepPart = db.prepare(
      "insert into daily_sleep_score_component (date, component, value, qualifier) values (?,?,?,?)",
    );
    const hrv = db.prepare(
      `insert into daily_hrv_detail (date, weekly_avg_ms, baseline_balanced_low_ms, baseline_balanced_upper_ms, feedback_code, fetched_at)
       values (?,?,?,?,?,?)`,
    );
    const stress = db.prepare(
      `insert into daily_stress (date, total_seconds, rest_seconds, low_seconds, medium_seconds, high_seconds,
         activity_seconds, uncategorized_seconds, fetched_at) values (?,?,?,?,?,?,?,?,?)`,
    );
    const battery = db.prepare(
      `insert into daily_body_battery (date, charged, drained, latest_level, end_of_day_level, fetched_at) values (?,?,?,?,?,?)`,
    );
    const vo2 = db.prepare(
      `insert into vo2_max_reading (date, branch, vo2_max, sport, sub_sport, fetched_at) values (?,?,?,?,?,?)`,
    );
    const cover = db.prepare(
      "insert into garmin_data_coverage values (?, 'date', ?, 'populated', null, ?)",
    );
    for (const d of loaded.healthDays) {
      health.run(
        d.day,
        d.sleepMinutes ?? null,
        d.sleepScore ?? null,
        d.sleepDeepMinutes ?? null,
        d.sleepLightMinutes ?? null,
        d.sleepRemMinutes ?? null,
        d.sleepAwakeMinutes ?? null,
        d.sleepNapMinutes ?? null,
        d.restingHeartRate ?? null,
        d.hrvStatus ?? null,
        d.hrvMs ?? null,
        d.stressAvg ?? null,
        d.steps ?? null,
        d.calories ?? null,
        d.activeCalories ?? null,
        d.restingCalories ?? null,
        d.totalCalories ?? null,
        d.intensityMinutes ?? null,
        d.bodyBatteryAvg ?? null,
        d.bodyBatteryMorning ?? null,
        d.bodyBatteryEvening ?? null,
        d.availability,
      );
      if (d.sleepDetail) {
        sleepDetail.run(
          d.day,
          d.sleepDetail.awakeCount ?? null,
          d.sleepDetail.overallScore ?? null,
          d.sleepDetail.overallQualifier ?? null,
          time,
        );
        for (const part of d.sleepDetail.components ?? [])
          sleepPart.run(
            d.day,
            part.component,
            part.value ?? null,
            part.qualifier ?? null,
          );
        cover.run("sleep", d.day, time);
      }
      if (d.hrvDetail) {
        hrv.run(
          d.day,
          d.hrvDetail.weeklyAvgMs,
          d.hrvDetail.baselineBalancedLowMs ?? null,
          d.hrvDetail.baselineBalancedUpperMs ?? null,
          d.hrvDetail.feedbackCode ?? "BALANCED",
          time,
        );
        cover.run("hrv", d.day, time);
      }
      if (d.stress) {
        stress.run(
          d.day,
          d.stress.totalSeconds,
          d.stress.restSeconds ?? null,
          d.stress.lowSeconds ?? null,
          d.stress.mediumSeconds ?? null,
          d.stress.highSeconds ?? null,
          d.stress.activitySeconds ?? null,
          d.stress.uncategorizedSeconds ?? null,
          time,
        );
        cover.run("stress", d.day, time);
      }
      if (d.bodyBattery) {
        battery.run(
          d.day,
          d.bodyBattery.charged ?? null,
          d.bodyBattery.drained ?? null,
          d.bodyBattery.latestLevel ?? null,
          d.bodyBattery.endOfDayLevel ?? null,
          time,
        );
        cover.run("body_battery", d.day, time);
      }
      for (const reading of d.vo2Max ?? [])
        vo2.run(
          d.day,
          reading.branch,
          reading.vo2Max,
          reading.sport ?? null,
          reading.subSport ?? null,
          time,
        );
      if (d.vo2Max?.length) cover.run("vo2_max", d.day, time);
    }

    if (loaded.generalPlan)
      db.prepare(
        `insert into training_plan (id, title, content_markdown, revised_at, updated_at) values ('default', ?, ?, ?, ?)`,
      ).run(
        loaded.generalPlan.title,
        loaded.generalPlan.contentMarkdown,
        loaded.generalPlan.revisedAt,
        loaded.generalPlan.revisedAt,
      );

    insertWeekly(db, loaded);
    insertConversations(db, loaded);
    insertMemory(db, loaded);
    insertSummary(db, loaded);
  });
  insertAll();
}

function insertWeekly(db: Database.Database, loaded: LoadedDataset) {
  const timeZone = loaded.dataset.timeZone;
  const artifact = db.prepare(
    "insert into weekly_artifact (week_start, document_json) values (?, ?)",
  );
  const kpi = db.prepare(
    "insert into weekly_kpi (week_start, state_json) values (?, ?)",
  );
  const track = db.prepare(
    "insert or ignore into weekly_kpi_track (concept_id, track_key, signature) values (?,?,?)",
  );
  for (const plan of loaded.weeklyPlans) {
    artifact.run(
      plan.week,
      JSON.stringify({
        weekStart: plan.week,
        timeZone,
        revision: `demo-${plan.week}`,
        original: plan.original ?? plan.latest ?? null,
        latest: plan.latest ?? plan.original ?? null,
        review: plan.review ?? null,
      }),
    );
    if (!plan.kpis) continue;
    for (const set of plan.kpis.sets)
      for (const item of set.items)
        for (const t of item.tracks)
          track.run(
            item.conceptId,
            t.key,
            JSON.stringify([t.kind, t.unit, t.meaning]),
          );
    kpi.run(plan.week, JSON.stringify({ ...plan.kpis, timeZone }));
  }
}

function insertConversations(db: Database.Database, loaded: LoadedDataset) {
  const conversation = db.prepare(
    "insert into conversation (id, title, manual_title, created_at, updated_at) values (?,?,?,?,?)",
  );
  const message = db.prepare(
    "insert into message (id, conversation_id, role, content, grounding_json, created_at) values (?,?,?,?,null,?)",
  );
  for (const chat of loaded.conversations) {
    let last = chat.createdAt;
    const ids = new Set<string>();
    for (const [index, turn] of chat.messages.entries()) {
      if (ids.has(turn.id))
        throw new FixtureError(
          `${loaded.folder}/conversations/${chat.id}.json`,
          `messages[${index}].id`,
          "duplicate message id",
        );
      ids.add(turn.id);
      // The app orders by time, then id: equal times would reorder a reply.
      if (index > 0 && turn.at <= last)
        throw new FixtureError(
          `${loaded.folder}/conversations/${chat.id}.json`,
          `messages[${index}].at`,
          "messages must be in strictly increasing time order",
        );
      last = turn.at;
    }
    conversation.run(
      chat.id,
      chat.title,
      chat.manualTitle === false ? 0 : 1,
      chat.createdAt,
      last,
    );
    for (const turn of chat.messages)
      message.run(
        `${chat.id}-${turn.id}`,
        chat.id,
        turn.role,
        turn.content,
        turn.at,
      );
  }
}

const embeddingModel = "demo-fixture";
function insertMemory(db: Database.Database, loaded: LoadedDataset) {
  const insert = db.prepare(
    `insert into semantic_memory (id, user_id, kind, text, status, embedding_json, embedding_model,
       source_conversation_id, source_message_ids_json, source, created_at, updated_at, expires_at)
     values (?, 'local-default', ?, ?, 'active', ?, ?, ?, '[]', ?, ?, ?, ?)`,
  );
  for (const item of loaded.memories) {
    // A fixed, derived vector keeps rows well-formed; demo memory is shown, not searched.
    const digest = createHash("sha256").update(item.text).digest();
    const vector = Array.from(
      digest.subarray(0, 8),
      (byte) => (byte + 1) / 256,
    );
    insert.run(
      item.id,
      item.kind,
      item.text,
      JSON.stringify(vector),
      embeddingModel,
      item.sourceConversation ?? null,
      item.source,
      item.createdAt,
      item.createdAt,
      item.expiresAt ?? null,
    );
  }
}

function insertSummary(db: Database.Database, loaded: LoadedDataset) {
  if (!loaded.summary) return;
  const row = db.prepare("select * from summary_state where id=1").get() as {
    revision: number;
    frontier: number;
    privacy_generation: number;
  };
  const revision = row.revision + 1;
  const payload = JSON.stringify({ version: 2, text: loaded.summary.text });
  // Same checksum recipe the app verifies on read (summary-storage `hash`).
  const checksum = createHash("sha256")
    .update(
      JSON.stringify([revision, row.frontier, row.privacy_generation, payload]),
    )
    .digest("hex");
  db.prepare(
    "update summary_state set revision=?, payload=?, checksum=?, published_at=? where id=1",
  ).run(revision, payload, checksum, loaded.summary.publishedAt);
  const preference = db.prepare(
    "insert into summary_preference (id, text) values (?, ?)",
  );
  for (const [index, text] of (loaded.summary.preferences ?? []).entries())
    preference.run(`manual_demo_${index + 1}`, text);
}

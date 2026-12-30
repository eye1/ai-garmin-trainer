import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const activity = sqliteTable("activity", {
  id: text("id").primaryKey(),
  garminId: text("garmin_id").notNull().unique(),
  name: text("name"),
  sport: text("sport").notNull(),
  startedAt: integer("started_at", { mode: "timestamp" }).notNull(),
  localDate: text("local_date"),
  durationSec: integer("duration_sec"),
  distanceMeters: real("distance_meters"),
  calories: integer("calories"),
  avgHeartRate: integer("avg_heart_rate"),
  maxHeartRate: integer("max_heart_rate"),
  steps: integer("steps"),
  elevationGainMeters: real("elevation_gain_meters"),
  elevationLossMeters: real("elevation_loss_meters"),
  trainingEffect: real("training_effect"),
  anaerobicTrainingEffect: real("anaerobic_training_effect"),
  trainingEffectLabel: text("training_effect_label"),
  trainingLoad: real("training_load"),
  moderateIntensityMinutes: real("moderate_intensity_minutes"),
  vigorousIntensityMinutes: real("vigorous_intensity_minutes"),
  totalIntensityMinutes: real("total_intensity_minutes"),
  sourceUpdatedAt: integer("source_updated_at", { mode: "timestamp" }),
});

export const dailyHealth = sqliteTable("daily_health", {
  date: text("date").primaryKey(),
  sleepMinutes: integer("sleep_minutes"),
  sleepScore: integer("sleep_score"),
  sleepDeepMinutes: integer("sleep_deep_minutes"),
  sleepLightMinutes: integer("sleep_light_minutes"),
  sleepRemMinutes: integer("sleep_rem_minutes"),
  sleepAwakeMinutes: integer("sleep_awake_minutes"),
  sleepNapMinutes: integer("sleep_nap_minutes"),
  restingHeartRate: integer("resting_heart_rate"),
  hrvStatus: text("hrv_status"),
  hrvMs: real("hrv_ms"),
  stressAvg: integer("stress_avg"),
  steps: integer("steps"),
  calories: integer("calories"),
  activeCalories: integer("active_calories"),
  restingCalories: integer("resting_calories"),
  totalCalories: integer("total_calories"),
  intensityMinutes: integer("intensity_minutes"),
  bodyBatteryAvg: integer("body_battery_avg"),
  bodyBatteryMorning: integer("body_battery_morning"),
  bodyBatteryEvening: integer("body_battery_evening"),
  availability: text("availability").notNull().default("partial"),
});

export const activityDetailAvailability = sqliteTable(
  "activity_detail_availability",
  {
    garminId: text("garmin_id").primaryKey(),
    fetchedAt: integer("fetched_at", { mode: "timestamp" }),
    source: text("source").notNull(),
    status: text("status").notNull(),
    hasSession: integer("has_session", { mode: "boolean" })
      .notNull()
      .default(false),
    hasLaps: integer("has_laps", { mode: "boolean" }).notNull().default(false),
    hasStreams: integer("has_streams", { mode: "boolean" })
      .notNull()
      .default(false),
    hasGps: integer("has_gps", { mode: "boolean" }).notNull().default(false),
    hasElevation: integer("has_elevation", { mode: "boolean" })
      .notNull()
      .default(false),
    hasHeartRate: integer("has_heart_rate", { mode: "boolean" })
      .notNull()
      .default(false),
    hasGrade: integer("has_grade", { mode: "boolean" })
      .notNull()
      .default(false),
    hasPower: integer("has_power", { mode: "boolean" })
      .notNull()
      .default(false),
    hasRecovery: integer("has_recovery", { mode: "boolean" })
      .notNull()
      .default(false),
    recordCount: integer("record_count").notNull().default(0),
    lapCount: integer("lap_count").notNull().default(0),
    unavailableReason: text("unavailable_reason"),
    sessionJson: text("session_json"),
    derivedJson: text("derived_json"),
  },
);

export const activityStreamPoint = sqliteTable("activity_stream_point", {
  garminId: text("garmin_id").notNull(),
  elapsedSec: integer("elapsed_sec").notNull(),
  timestamp: text("timestamp"),
  distanceMeters: real("distance_meters"),
  heartRate: integer("heart_rate"),
  speedMps: real("speed_mps"),
  altitudeMeters: real("altitude_meters"),
  gradePct: real("grade_pct"),
  lat: real("lat"),
  lon: real("lon"),
  cadence: real("cadence"),
  powerWatts: real("power_watts"),
  temperatureC: real("temperature_c"),
});

export const conversation = sqliteTable("conversation", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  manualTitle: integer("manual_title", { mode: "boolean" })
    .notNull()
    .default(false),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

export const message = sqliteTable("message", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  role: text("role").notNull(),
  content: text("content").notNull(),
  groundingJson: text("grounding_json"),
  createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
});

export const trainerProfile = sqliteTable("trainer_profile", {
  id: text("id").primaryKey().default("default"),
  goalsJson: text("goals_json").notNull().default("[]"),
  sportsJson: text("sports_json").notNull().default("[]"),
  preferencesJson: text("preferences_json").notNull().default("{}"),
  constraintsJson: text("constraints_json").notNull().default("[]"),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
});

import { SNOW_ACTIVITY_SPORTS } from "@/lib/garmin/extra-types";
import type { ActivitySupplement } from "@/lib/local-data/supplement-contracts";
import type { ActivityDashboardPayload, ActivityListItem } from "./contracts";
import {
  activityNumberLabel,
  averageSpeedLabel,
  distanceLabel,
  durationLabel,
  finiteNumberUnitLabel,
  metersLabel,
  paceLabel,
  primaryBenefitLabel,
  weightedIntensityMinutes,
} from "./activity-labels";
import { finiteNumberLabel, numberLabel } from "./formatting";

function isFiniteMetric(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function activityListSummary(activity: ActivityListItem): string {
  const duration = durationLabel(activity.durationSec);
  if (activity.sport === "strength_training") {
    return isFiniteMetric(activity.calories)
      ? `${numberLabel(activity.calories)} kcal · ${duration}`
      : duration;
  }

  const snowDistance = activity.snowRunDistanceMeters;
  const distance =
    activity.sport === "resort_skiing" ||
    activity.sport === "resort_snowboarding"
      ? isFiniteMetric(snowDistance) && snowDistance >= 0
        ? distanceLabel(snowDistance)
        : "—"
      : distanceLabel(activity.distanceMeters);
  return `${distance} · ${duration}`;
}

const FOOT_SPORTS: ReadonlySet<string> = new Set([
  "running",
  "trail_running",
  "treadmill_running",
  "track_running",
  "street_running",
  "indoor_running",
  "virtual_run",
  "ultra_run",
  "obstacle_run",
  "walking",
  "casual_walking",
  "speed_walking",
  "indoor_walking",
  "hiking",
]);
const CYCLING_SPORTS: ReadonlySet<string> = new Set([
  "cycling",
  "road_biking",
  "mountain_biking",
  "gravel_cycling",
  "indoor_cycling",
  "virtual_ride",
  "cyclocross",
  "track_cycling",
  "bmx",
  "recumbent_cycling",
  "e_bike_fitness",
  "e_bike_mountain",
  "hand_cycling",
  "indoor_hand_cycling",
]);

type SummaryField = {
  label: string;
  value: string;
  available: boolean;
  detail?: string;
};

function cadenceField(
  { listCadence, fitCadence }: ActivitySupplement,
  sport: string | null | undefined,
): SummaryField {
  const spm = isFiniteMetric(listCadence.avgSpm) ? listCadence.avgSpm : null;
  const cpm = isFiniteMetric(fitCadence.avgCpm) ? fitCadence.avgCpm : null;
  const foot = !!sport && FOOT_SPORTS.has(sport);
  const cycling = !!sport && CYCLING_SPORTS.has(sport);
  const cadence = (value: string, detail?: string): SummaryField => ({
    label: "Cadence",
    value,
    available: true,
    ...(detail ? { detail } : {}),
  });
  if (cycling && cpm !== null)
    return cadence(`${activityNumberLabel(cpm, 1)} rpm`);
  const fitRate =
    cpm === null || cycling
      ? undefined
      : `${activityNumberLabel(cpm, 1)} ${foot ? "strides/min" : "cycles/min"}`;
  if (spm !== null)
    return cadence(`${activityNumberLabel(spm, 1)} steps/min`, fitRate);
  if (cpm === null)
    return { label: "Cadence", value: "Unavailable", available: false };
  return foot
    ? cadence(
        `≈ ${activityNumberLabel(Math.round(cpm * 2))} steps/min`,
        fitRate,
      )
    : cadence(`${activityNumberLabel(cpm, 1)} cycles/min`);
}

function supplementSummary(
  supplement: ActivitySupplement | undefined,
  sport: string | null | undefined,
): SummaryField[] {
  if (!supplement) return [];
  const fields: SummaryField[] = [
    {
      label: "Body Battery change",
      value: isFiniteMetric(supplement.bodyBatteryDelta)
        ? `${supplement.bodyBatteryDelta > 0 ? "+" : supplement.bodyBatteryDelta < 0 ? "−" : ""}${activityNumberLabel(Math.abs(supplement.bodyBatteryDelta))} points`
        : "Unavailable",
      available: isFiniteMetric(supplement.bodyBatteryDelta),
    },
    cadenceField(supplement, sport),
    {
      label: "Stride length",
      value: isFiniteMetric(supplement.listCadence.strideLengthCm)
        ? `${activityNumberLabel(supplement.listCadence.strideLengthCm, 1)} cm`
        : "Unavailable",
      available: isFiniteMetric(supplement.listCadence.strideLengthCm),
    },
    {
      label: "Step length",
      value: isFiniteMetric(supplement.fitCadence.stepLengthM)
        ? `${activityNumberLabel(supplement.fitCadence.stepLengthM, 2)} m`
        : "Unavailable",
      available: isFiniteMetric(supplement.fitCadence.stepLengthM),
    },
  ];
  return fields;
}

export const isSnowSport = (sport: string | null | undefined) =>
  SNOW_ACTIVITY_SPORTS.some((snowSport) => snowSport === sport);

function hidesRedundantSnowLaps(
  supplement: ActivitySupplement | undefined,
  sport: string | null | undefined,
) {
  return isSnowSport(sport) && (supplement?.snowRuns.entries.length ?? 0) > 0;
}

export function activityPresentation(dashboard: ActivityDashboardPayload) {
  const { activity, charts, detail, route, heartRateZones, laps, supplement } =
    dashboard;
  const strength = activity.sport === "strength_training";
  const field = (
    label: string,
    value: string,
    available: boolean,
  ): SummaryField => ({
    label,
    value,
    available,
  });
  const visibleFields = (fields: ReturnType<typeof field>[]) =>
    fields.filter((item) => !strength || item.available);
  const summary = visibleFields([
    field(
      "Duration",
      durationLabel(activity.durationSec),
      isFiniteMetric(activity.durationSec),
    ),
    field(
      "Distance",
      distanceLabel(activity.distanceMeters),
      isFiniteMetric(activity.distanceMeters) && activity.distanceMeters !== 0,
    ),
    field(
      "Elevation gain",
      metersLabel(activity.elevationGainMeters),
      isFiniteMetric(activity.elevationGainMeters),
    ),
    field(
      "Elevation loss",
      metersLabel(activity.elevationLossMeters),
      isFiniteMetric(activity.elevationLossMeters),
    ),
    field(
      "Calories",
      numberLabel(activity.calories),
      isFiniteMetric(activity.calories),
    ),
    field(
      "Avg HR",
      `${numberLabel(activity.avgHeartRate)} bpm`,
      isFiniteMetric(activity.avgHeartRate),
    ),
    field(
      "Max HR",
      `${numberLabel(activity.maxHeartRate)} bpm`,
      isFiniteMetric(activity.maxHeartRate),
    ),
    field("Steps", numberLabel(activity.steps), isFiniteMetric(activity.steps)),
    ...supplementSummary(supplement, activity.sport).filter(
      (item) => item.available,
    ),
  ]);
  const weightedTotal = weightedIntensityMinutes(
    activity.moderateIntensityMinutes,
    activity.vigorousIntensityMinutes,
  );
  const intensity = visibleFields([
    field(
      "Total",
      finiteNumberUnitLabel(weightedTotal, "min", 0),
      isFiniteMetric(weightedTotal),
    ),
    field(
      "Moderate",
      finiteNumberUnitLabel(activity.moderateIntensityMinutes, "min", 0),
      isFiniteMetric(activity.moderateIntensityMinutes),
    ),
    field(
      "Vigorous",
      finiteNumberUnitLabel(activity.vigorousIntensityMinutes, "min", 0),
      isFiniteMetric(activity.vigorousIntensityMinutes),
    ),
  ]);
  const benefit = primaryBenefitLabel(activity.trainingEffectLabel);
  const trainingEffect = visibleFields([
    field(
      "Aerobic",
      finiteNumberLabel(activity.trainingEffect, 1),
      isFiniteMetric(activity.trainingEffect),
    ),
    field(
      "Anaerobic",
      finiteNumberLabel(activity.anaerobicTrainingEffect, 1),
      isFiniteMetric(activity.anaerobicTrainingEffect),
    ),
    field(
      "Primary Benefit",
      benefit,
      (activity.trainingEffectLabel ?? "").split(/[_\s]+/).some(Boolean),
    ),
    field(
      "Exercise Load",
      finiteNumberLabel(activity.trainingLoad, 0),
      isFiniteMetric(activity.trainingLoad),
    ),
  ]);
  const showIntensity = intensity.some((item) => item.available);
  const showTrainingEffect = trainingEffect.some((item) => item.available);
  const chartable = (key: "heartRate" | "altitudeMeters" | "speedKmh") =>
    charts.points.filter((point) => isFiniteMetric(point[key])).length >= 2;
  const heartRate =
    !strength || (detail.hasHeartRate && chartable("heartRate"));
  const elevation =
    !strength || (detail.hasElevation && chartable("altitudeMeters"));
  const speed =
    !strength ||
    (charts.speed?.status === "available" &&
      chartable("speedKmh") &&
      charts.points.some(
        (point) => isFiniteMetric(point.speedKmh) && point.speedKmh !== 0,
      ));
  const showRoute =
    !strength ||
    (route.status === "available" &&
      route.bounds !== null &&
      route.points.length >= 2);
  const zones =
    !strength ||
    (heartRateZones.status === "available" &&
      heartRateZones.buckets.some(
        (bucket) =>
          isFiniteMetric(bucket.seconds) && isFiniteMetric(bucket.percent),
      ));

  const lapRows = laps.map((lap) => {
    const pace = paceLabel(lap.durationSec, lap.distanceMeters);
    const speedLabel = averageSpeedLabel(lap.avgSpeedMps);
    const gain = isFiniteMetric(lap.elevationGainMeters);
    const loss = isFiniteMetric(lap.elevationLossMeters);
    return {
      lapNumber: lap.lapNumber,
      cells: [
        !strength || isFiniteMetric(lap.durationSec)
          ? durationLabel(lap.durationSec)
          : null,
        !strength ||
        (isFiniteMetric(lap.distanceMeters) && lap.distanceMeters !== 0)
          ? distanceLabel(lap.distanceMeters)
          : null,
        !strength ||
        (isFiniteMetric(lap.durationSec) &&
          isFiniteMetric(lap.distanceMeters) &&
          pace !== "Unavailable")
          ? pace
          : null,
        !strength ||
        (isFiniteMetric(lap.avgSpeedMps) && speedLabel !== "Unavailable")
          ? speedLabel
          : null,
        !strength || isFiniteMetric(lap.avgHeartRate)
          ? `${numberLabel(lap.avgHeartRate)} bpm`
          : null,
        !strength
          ? `${metersLabel(lap.elevationGainMeters)} / ${metersLabel(lap.elevationLossMeters)}`
          : gain || loss
            ? `${gain ? metersLabel(lap.elevationGainMeters) : "—"} / ${loss ? metersLabel(lap.elevationLossMeters) : "—"}`
            : null,
      ],
    };
  });
  const lapColumns = [
    "Duration",
    "Distance",
    "Pace",
    "Avg Speed",
    "Avg HR",
    "Elev +/−",
  ]
    .map((label, index) => ({ label, index }))
    .filter(
      ({ index }) =>
        !strength ||
        (lapRows.some((row) => row.cells[index] !== null) &&
          (index !== 3 ||
            laps.some(
              (lap) => isFiniteMetric(lap.avgSpeedMps) && lap.avgSpeedMps > 0,
            ))),
    );
  const zonesByLap = new Map(
    (supplement?.lapZones ?? []).map((zone) => [zone.lapNumber, zone]),
  );
  const showLapZones = lapRows.some((row) => zonesByLap.has(row.lapNumber));
  const visibleLaps = lapRows
    .filter(
      (row) =>
        !strength ||
        lapColumns.some(({ index }) => row.cells[index] !== null) ||
        zonesByLap.has(row.lapNumber),
    )
    .map((row) => ({ ...row, zones: zonesByLap.get(row.lapNumber) }));
  return {
    strength,
    showLapDetails:
      laps.length >= 2 &&
      visibleLaps.length > 0 &&
      !hidesRedundantSnowLaps(supplement, activity.sport),
    summary,
    intensity: showIntensity ? intensity : [],
    trainingEffect: showTrainingEffect ? trainingEffect : [],
    heartRate,
    elevation,
    speed,
    showRoute,
    zones,
    lapColumns,
    showLapZones,
    visibleLaps,
  };
}

type TerrainAnalysis = NonNullable<ActivityDashboardPayload["terrainSections"]>;

export function activityChartIntervals(
  charts:
    | Pick<
        ActivityDashboardPayload["charts"],
        "timeScaleStatus" | "sourcePointCount"
      >
    | undefined,
  terrainInputPoints: TerrainAnalysis["inputPoints"] | undefined,
  selectedSection:
    | Pick<
        TerrainAnalysis["sections"][number],
        | "startStoredElapsedSec"
        | "endStoredElapsedSec"
        | "startTimeSec"
        | "endTimeSec"
      >
    | undefined,
) {
  const derivedTime = charts?.timeScaleStatus === "timestamp_derived";
  const aligned =
    !derivedTime || charts?.sourcePointCount === terrainInputPoints;
  const storedElapsedInterval = selectedSection
    ? {
        start: selectedSection.startStoredElapsedSec,
        end: selectedSection.endStoredElapsedSec,
      }
    : null;
  const chartInterval = derivedTime
    ? aligned &&
      selectedSection &&
      selectedSection.startTimeSec !== null &&
      selectedSection.endTimeSec !== null
      ? { start: selectedSection.startTimeSec, end: selectedSection.endTimeSec }
      : null
    : storedElapsedInterval;
  return { aligned, chartInterval, storedElapsedInterval };
}

export type ActivityChartSample = {
  owner: "heartRate" | "altitudeMeters" | "speedKmh";
  sourceElapsedSec: number;
};

export function activityMapSampleSec(
  { detail, charts }: Pick<ActivityDashboardPayload, "detail" | "charts">,
  presentation: Pick<
    ReturnType<typeof activityPresentation>,
    "heartRate" | "elevation" | "speed"
  >,
  sample: ActivityChartSample,
) {
  const visible =
    (sample.owner === "heartRate" &&
      presentation.heartRate &&
      detail.hasHeartRate) ||
    (sample.owner === "altitudeMeters" &&
      presentation.elevation &&
      detail.hasElevation) ||
    (sample.owner === "speedKmh" &&
      presentation.speed &&
      charts.speed?.status === "available");
  return visible ? sample.sourceElapsedSec : null;
}

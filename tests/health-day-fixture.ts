import type { HealthDashboardDay } from "../src/app/dashboard/contracts";

export function healthDay(
  date: string,
  overrides: Partial<HealthDashboardDay> = {},
): HealthDashboardDay {
  return {
    date,
    sleepMinutes: 444,
    sleepScore: 86,
    sleepDeepMinutes: 74,
    sleepLightMinutes: 244,
    sleepRemMinutes: 96,
    sleepAwakeMinutes: 30,
    sleepNapMinutes: 0,
    restingHeartRate: 52,
    hrvStatus: "Balanced",
    hrvMs: 41.2,
    stressAvg: 38,
    steps: 8412,
    calories: 2310,
    activeCalories: 710,
    restingCalories: 1600,
    totalCalories: 2310,
    intensityMinutes: 38,
    bodyBatteryAvg: 74,
    bodyBatteryMorning: 88,
    bodyBatteryEvening: 42,
    availability: "complete",
    ...overrides,
  };
}

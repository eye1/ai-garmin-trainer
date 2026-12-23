import { expect, it } from "vitest";
import {
  averageSpeedLabel,
  distanceLabel,
  durationDetailLabel,
  durationLabel,
  finiteNumberUnitLabel,
  gradeReadoutLabel,
  metersLabel,
  paceLabel,
  primaryBenefitLabel,
  speedKmhLabel,
  weightedIntensityMinutes,
} from "../src/app/dashboard/activity-labels";

it.each([
  ["duration missing", durationLabel(null), "Unavailable"],
  ["duration under a minute", durationLabel(59), "0m"],
  ["duration hours", durationLabel(3690), "1h 01m"],
  ["detail seconds", durationDetailLabel(12.6), "13s"],
  ["detail minutes", durationDetailLabel(65), "1m 05s"],
  ["detail hours", durationDetailLabel(3690), "1h 01m"],
  ["distance", distanceLabel(4555), "4.56 km"],
  ["distance missing", distanceLabel(null), "Unavailable"],
  ["elevation", metersLabel(12.5), "13 m"],
  ["elevation missing", metersLabel(null), "Unavailable"],
  ["pace at rounding boundary", paceLabel(299.8, 1000), "5:00/km"],
  ["pace below a second", paceLabel(0.1, 1000), "0:01/km"],
  ["pace missing", paceLabel(null, 1000), "Unavailable"],
  ["pace with no distance", paceLabel(90, 0), "Unavailable"],
  ["pace with no motion", paceLabel(0, 1000), "Unavailable"],
  ["chart speed", speedKmhLabel(10.27), "10.3 km/h"],
  ["average speed", averageSpeedLabel(2), "7.2 km/h"],
  ["average speed zero", averageSpeedLabel(0), "0 km/h"],
  ["average speed negative", averageSpeedLabel(-1), "Unavailable"],
  ["average speed invalid", averageSpeedLabel(Infinity), "Unavailable"],
  [
    "benefit",
    primaryBenefitLabel(" tempo__AEROBIC\tBASE "),
    "Tempo Aerobic Base",
  ],
  [
    "benefit already readable",
    primaryBenefitLabel("Aerobic Base"),
    "Aerobic Base",
  ],
  [
    "benefit unknown key",
    primaryBenefitLabel("NEW_TRAINING_BENEFIT"),
    "New Training Benefit",
  ],
  ["benefit separators", primaryBenefitLabel(" _ \t_"), "Unavailable"],
  ["benefit whitespace", primaryBenefitLabel(" \t\n "), "Unavailable"],
  ["benefit empty", primaryBenefitLabel(""), "Unavailable"],
  ["benefit null", primaryBenefitLabel(null), "Unavailable"],
  ["benefit missing", primaryBenefitLabel(undefined), "Unavailable"],
  ["grade rising", gradeReadoutLabel(2.16), "Grade +2.2%"],
  ["grade falling", gradeReadoutLabel(-2.16), "Grade -2.2%"],
  ["grade flat", gradeReadoutLabel(0), "Grade 0.0%"],
  ["grade missing", gradeReadoutLabel(undefined), "Grade unavailable"],
  ["unit precision", finiteNumberUnitLabel(1, "min", 1), "1.0 min"],
  ["unit missing", finiteNumberUnitLabel(NaN, "min"), "Unavailable"],
])("formats %s", (_label, actual, text) => {
  expect(actual).toBe(text);
});

it.each([
  [12, 4, 20],
  [0, 0, 0],
  [null, 4, null],
  [12, undefined, null],
  [12, Infinity, null],
])(
  "weights intensity with moderate %s and vigorous %s",
  (moderate, vigorous, total) => {
    expect(weightedIntensityMinutes(moderate, vigorous)).toBe(total);
  },
);

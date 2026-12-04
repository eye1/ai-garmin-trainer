use super::exact_keys;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SupplementAction {
    HealthHrv,
    HealthSleep,
    HealthStress,
    HealthBattery,
    HealthVo2,
    ActivitySummary,
    ActivityLaps,
    ActivityLapsEnd,
    ActivitySnow,
    CaptureWide,
    CaptureNarrow,
}

pub(super) fn safe_result(action: &SupplementAction, value: &Value, ordinary: bool) -> bool {
    !ordinary
        && match action {
            SupplementAction::CaptureWide | SupplementAction::CaptureNarrow => {
                exact_keys(value, &["ok", "boundary"])
                    && value["boundary"] == "sanitized actual additional-Garmin evidence subtree"
            }
            _ => {
                exact_keys(value, &["ok", "action", "trustedInput"])
                    && value["trustedInput"] == false
                    && serde_json::to_value(action)
                        .map(|expected| value["action"] == expected)
                        .unwrap_or(false)
            }
        }
}

#[cfg(test)]
mod tests {
    use crate::dev_bridge::{self as bridge, Command, SupplementAction};
    use serde_json::json;

    #[test]
    fn debug_supplement_commands_stay_closed_debug_only_and_never_reach_ordinary() {
        for action in [
            "health-hrv",
            "health-sleep",
            "health-stress",
            "health-battery",
            "health-vo2",
            "activity-summary",
            "activity-laps",
            "activity-laps-end",
            "activity-snow",
            "capture-wide",
            "capture-narrow",
        ] {
            let command: Command =
                serde_json::from_value(json!({"type":"supplement","action":action})).unwrap();
            assert!(command.valid());
            let result = if action.starts_with("capture") {
                json!({"ok":true,"boundary":"sanitized actual additional-Garmin evidence subtree"})
            } else {
                json!({"ok":true,"action":action,"trustedInput":false})
            };
            assert!(bridge::safe_result(&command, &result, false));
            assert!(!bridge::safe_result(&command, &result, true));
            let mut leaked = result.clone();
            leaked["value"] = json!("private");
            assert!(!bridge::safe_result(&command, &leaked, false));
        }
        for bad in [
            json!({"type":"supplement","action":"eval"}),
            json!({"type":"supplement","action":"health-hrv","date":"2026-01-01"}),
            json!({"type":"supplement","action":"capture-wide","width":800}),
        ] {
            assert!(serde_json::from_value::<Command>(bad).is_err());
        }
        let capture = Command::Supplement {
            action: SupplementAction::CaptureNarrow,
        };
        assert!(capture.is_capture());
        let select = Command::Supplement {
            action: SupplementAction::HealthStress,
        };
        assert!(!select.is_capture());
        let echo = json!({"ok":true,"action":"health-hrv","trustedInput":false});
        assert!(!bridge::safe_result(&select, &echo, false));
    }
}

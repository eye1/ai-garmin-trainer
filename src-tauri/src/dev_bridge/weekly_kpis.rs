use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    [
        "observe",
        "current",
        "progress",
        "previous",
        "next",
        "notes",
        "middle",
        "bottom",
        "frame",
        "oneMonth",
        "threeMonths",
        "twelveMonths",
        "refresh",
        "compareOpen",
        "compareRun",
        "compareClear",
        "compareDetails",
        "compareChart",
    ]
    .contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "ready",
        "storageErrorVisible",
        "progress",
        "aboveHundred",
        "unknown",
        "gaps",
        "contained",
        "allCharts",
        "chartsSized",
        "rangeCorrect",
        "continuity",
        "comparisonVisible",
        "comparisonOriginal",
        "comparisonExpected",
        "comparisonDetails",
        "notesCorrect",
        "bottomVisible",
    ];
    let geometry = [
        "viewportHeight",
        "paneHeight",
        "paneScrollHeight",
        "paneScrollTop",
        "lastChartBottom",
        "paneBottom",
    ];
    let mut keys = vec!["ok", "action", "trustedInput"];
    keys.extend(booleans);
    keys.extend(geometry);
    ordinary
        && exact_keys(value, &keys)
        && value["action"].as_str() == Some(action)
        && value["trustedInput"] == false
        && booleans.iter().all(|key| value[*key].is_boolean())
        && geometry.iter().all(|key| {
            value[*key]
                .as_f64()
                .is_some_and(|v| v.is_finite() && (-100000.0..=100000.0).contains(&v))
        })
}

#[cfg(test)]
mod tests {
    use crate::dev_bridge::{
        self as bridge,
        tests::{config, safe_result},
        Command,
    };
    use serde_json::json;

    #[test]
    fn weekly_kpis_are_closed_ordinary_boolean_only() {
        for action in [
            "observe",
            "current",
            "progress",
            "previous",
            "next",
            "notes",
            "middle",
            "bottom",
            "frame",
            "oneMonth",
            "threeMonths",
            "twelveMonths",
            "refresh",
            "compareOpen",
            "compareRun",
            "compareClear",
            "compareDetails",
            "compareChart",
        ] {
            let command = Command::WeeklyKpis {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"ready":true,"storageErrorVisible":false,"progress":false,"aboveHundred":true,"unknown":true,"gaps":false,"contained":true,"allCharts":true,"chartsSized":true,"rangeCorrect":true,"continuity":true,"comparisonVisible":true,"comparisonOriginal":true,"comparisonExpected":true,"comparisonDetails":false,"notesCorrect":true,"bottomVisible":false,"viewportHeight":600,"paneHeight":400,"paneScrollHeight":2000,"paneScrollTop":0,"lastChartBottom":2000,"paneBottom":600});
            assert!(bridge::safe_result(&command, &result, true));
            let mut invalid_storage_error = result.clone();
            invalid_storage_error["storageErrorVisible"] = json!("private failure content");
            assert!(!bridge::safe_result(&command, &invalid_storage_error, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("private", json!("secret")),
                ("ready", json!("secret")),
                ("continuity", json!("private chart text")),
                ("comparisonExpected", json!("private comparison text")),
                ("action", json!("settings")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        for action in [
            "save",
            "original",
            "latest",
            "settings",
            "arbitrary-week",
            "measurement",
            "reload",
        ] {
            assert!(!Command::WeeklyKpis {
                action: action.into()
            }
            .valid());
        }
        assert!(serde_json::from_value::<Command>(
            json!({"type":"weeklyKpis","action":"current","selector":"body"})
        )
        .is_err());
    }
}

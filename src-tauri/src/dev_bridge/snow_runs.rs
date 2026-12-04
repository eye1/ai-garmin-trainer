use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    [
        "observe",
        "populated",
        "unknown",
        "unsupported",
        "preserved",
        "unproven",
        "navigation",
        "search",
        "clearSearch",
        "page",
        "start",
        "end",
        "collapse",
        "expand",
        "laps",
        "times",
    ]
    .contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "choicesReady",
        "ready",
        "contained",
        "scrollable",
        "edgeReached",
        "headerVisible",
    ];
    let mut keys = vec!["ok", "action", "trustedInput"];
    keys.extend(booleans);
    ordinary
        && exact_keys(value, &keys)
        && value["action"].as_str() == Some(action)
        && value["trustedInput"] == false
        && booleans.iter().all(|key| value[*key].is_boolean())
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
    fn snow_runs_are_closed_ordinary_boolean_only() {
        for action in [
            "observe",
            "populated",
            "unknown",
            "unsupported",
            "preserved",
            "unproven",
            "navigation",
            "search",
            "clearSearch",
            "page",
            "start",
            "end",
            "collapse",
            "expand",
            "laps",
            "times",
        ] {
            let command = Command::SnowRuns {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"choicesReady":true,"ready":true,"contained":true,"scrollable":false,"edgeReached":true,"headerVisible":true});
            assert!(bridge::safe_result(&command, &result, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("private", json!("secret")),
                ("ready", json!("secret")),
                ("action", json!("stale")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::SnowRuns {
            action: "eval".into()
        }
        .valid());
        assert!(serde_json::from_value::<Command>(
            json!({"type":"snowRuns","action":"populated","selector":"body"})
        )
        .is_err());
        assert!(Command::CaptureView {
            view: "snowRuns".into(),
            preset: "narrow".into()
        }
        .valid());
    }
}

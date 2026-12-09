use super::exact_keys;
use serde_json::Value;

pub(super) fn trim_action(action: &str) -> bool {
    [
        "trim-observe",
        "trim-select",
        "trim-charts",
        "trim-route",
        "trim-zones",
    ]
    .contains(&action)
}

pub(super) fn valid(action: &str) -> bool {
    [
        "observe", "strength", "gravel", "hiking", "list", "collapse", "expand",
    ]
    .contains(&action)
        || trim_action(action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = ["choicesReady", "ready", "contained"];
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
    fn activity_labels_are_closed_ordinary_boolean_only() {
        for action in [
            "observe",
            "strength",
            "gravel",
            "hiking",
            "list",
            "collapse",
            "expand",
            "trim-observe",
            "trim-select",
            "trim-charts",
            "trim-route",
            "trim-zones",
        ] {
            let command = Command::ActivityLabels {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"choicesReady":true,"ready":true,"contained":true});
            assert!(bridge::safe_result(&command, &result, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("private", json!("secret")),
                ("ready", json!("secret")),
                ("action", json!("settings")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::ActivityLabels {
            action: "arbitrary".into()
        }
        .valid());
        assert!(serde_json::from_value::<Command>(
            json!({"type":"activityLabels","action":"strength","selector":"body"})
        )
        .is_err());
        assert!(Command::CaptureView {
            view: "activityLabels".into(),
            preset: "narrow".into()
        }
        .valid());
        let capture = Command::CaptureView {
            view: "trimmedActivity".into(),
            preset: "wide".into(),
        };
        assert!(capture.valid());
        assert!(!config().permits(&capture));
    }
}

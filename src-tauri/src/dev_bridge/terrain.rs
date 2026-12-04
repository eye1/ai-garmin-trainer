use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    [
        "observe",
        "supported",
        "partial",
        "capped",
        "toggle",
        "start",
        "end",
        "collapse",
        "expand",
        "tune",
        "reset",
    ]
    .contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let geometry = ["viewportWidth", "contentWidth", "tableWidth", "gapPixels"];
    let booleans = [
        "gridValues",
        "tuningDefault",
        "tuned",
        "tuningVisible",
        "singleLine",
        "gapVisible",
        "edgeReached",
        "choicesReady",
        "ready",
        "selected",
        "highlighted",
        "compact",
        "partial",
        "capped",
        "contained",
        "paragraphVisible",
        "headerVisible",
    ];
    let mut keys = vec!["ok", "action", "trustedInput"];
    keys.extend(booleans);
    keys.extend(geometry);
    ordinary
        && exact_keys(value, &keys)
        && value["action"].as_str() == Some(action)
        && value["trustedInput"] == false
        && booleans.iter().all(|key| value[*key].is_boolean())
        && geometry
            .iter()
            .all(|key| value[*key].as_u64().is_some_and(|n| n <= 100_000))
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
    fn terrain_is_finite_ordinary_only_and_never_returns_values() {
        for action in [
            "observe",
            "supported",
            "partial",
            "capped",
            "toggle",
            "start",
            "end",
            "collapse",
            "expand",
            "tune",
            "reset",
        ] {
            let command = Command::Terrain {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let value = json!({"ok":true,"action":action,"trustedInput":false,"choicesReady":true,"ready":true,"selected":false,"highlighted":false,"compact":true,"partial":false,"capped":false,"contained":true,"paragraphVisible":true,"headerVisible":true,"gridValues":true,"tuningDefault":true,"tuned":false,"tuningVisible":true,"singleLine":true,"gapVisible":true,"edgeReached":true,"viewportWidth":1024,"contentWidth":900,"tableWidth":900,"gapPixels":12});
            assert!(bridge::safe_result(&command, &value, true));
            assert!(!safe_result(&command, &value));
            for (key, changed) in [
                ("private", json!("raw")),
                ("ready", json!("private")),
                ("contentWidth", json!("private")),
                ("viewportWidth", json!(100001)),
                ("tableWidth", json!(-1)),
                ("gapPixels", json!(1.5)),
                ("gridValues", json!("private")),
                ("tuned", json!("650 m")),
                ("action", json!("settings")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = value.clone();
                invalid[key] = changed;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::Terrain {
            action: "arbitrary".into()
        }
        .valid());
        for payload in [
            json!({"type":"terrain","action":"supported","id":"private"}),
            json!({"type":"terrain","action":"tune","value":650}),
        ] {
            assert!(serde_json::from_value::<Command>(payload).is_err());
        }
        for preset in ["wide", "medium", "narrow"] {
            assert!(Command::CaptureView {
                view: "terrain".into(),
                preset: preset.into()
            }
            .valid());
        }
        assert!(!Command::CaptureView {
            view: "trainer".into(),
            preset: "medium".into()
        }
        .valid());
    }
}

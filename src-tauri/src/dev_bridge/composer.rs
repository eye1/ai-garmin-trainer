use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    [
        "observe",
        "draft",
        "choose",
        "keys",
        "preview-stream",
        "preview-reset",
    ]
    .contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "modelReady",
        "catalogKnown",
        "unavailableChoice",
        "noEligibleChoices",
        "singleControl",
        "footerOrder",
        "fitsViewport",
        "draftMatches",
        "textareaStable",
        "savedChoice",
        "unselectedChoice",
        "keysNoSend",
        "streamingPreview",
        "footerAligned",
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
    fn composer_is_finite_ordinary_only_and_results_never_return_values() {
        for action in [
            "observe",
            "draft",
            "choose",
            "keys",
            "preview-stream",
            "preview-reset",
        ] {
            let command = Command::Composer {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let value = json!({"ok":true,"action":action,"trustedInput":false,
                "modelReady":true,"catalogKnown":true,"unavailableChoice":false,"noEligibleChoices":false,
                "singleControl":true,"footerOrder":true,"fitsViewport":true,
                "draftMatches":true,"textareaStable":true,"savedChoice":false,"unselectedChoice":true,"keysNoSend":true,"streamingPreview":false,"footerAligned":true});
            assert!(bridge::safe_result(&command, &value, true));
            assert!(!safe_result(&command, &value));
            for (key, changed) in [
                ("private", json!("copied value")),
                ("action", json!("send")),
                ("trustedInput", json!(true)),
                ("draftMatches", json!("private draft")),
                ("unavailableChoice", json!("private model")),
                ("catalogKnown", json!(null)),
                ("noEligibleChoices", json!("private catalog")),
            ] {
                let mut invalid = value.clone();
                invalid[key] = changed;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        for action in ["send", "login", "select", "cancel", "eval"] {
            assert!(!Command::Composer {
                action: action.into()
            }
            .valid());
        }
        for value in [
            json!({"type":"composer","action":"draft","value":"private"}),
            json!({"type":"composer","action":"choose","modelId":"entry_private"}),
            json!({"type":"composer","action":"keys","key":"Enter"}),
            json!({"type":"composer","action":"observe","selector":"body"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        assert!(Command::CaptureView {
            view: "composer".into(),
            preset: "narrow".into()
        }
        .valid());
    }
}

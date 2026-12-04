use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    ["observe", "generate-title", "memory-retry"].contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "titleAction",
        "titleRunning",
        "titleFailed",
        "authoredExcerpt",
        "noticeVisible",
        "noticeRetryEnabled",
        "attention",
        "contained",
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
    fn title_memory_header_is_closed_ordinary_boolean_only() {
        for action in ["observe", "generate-title", "memory-retry"] {
            let command = Command::TitleMemory {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"titleAction":true,"titleRunning":false,"titleFailed":false,"authoredExcerpt":true,"noticeVisible":true,"noticeRetryEnabled":true,"attention":true,"contained":true});
            assert!(bridge::safe_result(&command, &result, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("title", json!("private")),
                ("noticeVisible", json!("text")),
                ("action", json!("rename")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::TitleMemory {
            action: "rename".into()
        }
        .valid());
        assert!(serde_json::from_value::<Command>(
            json!({"type":"titleMemory","action":"generate-title","conversationId":"x"})
        )
        .is_err());
        assert!(Command::CaptureView {
            view: "chat-header".into(),
            preset: "narrow".into()
        }
        .valid());
        assert!(!Command::CaptureView {
            view: "chat-header".into(),
            preset: "wide-short".into()
        }
        .valid());
    }
}

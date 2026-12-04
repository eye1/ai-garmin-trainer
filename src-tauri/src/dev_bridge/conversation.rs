use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    [
        "observe",
        "open-history",
        "collapse-history",
        "new",
        "menu-new",
        "rename-new",
        "title-first",
        "title-second",
        "save-title",
        "menu-first",
        "menu-second",
        "choose-first",
        "choose-second",
        "delete-first",
        "delete-second",
    ]
    .contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "selectionReady",
        "historyVisible",
        "historyExpanded",
        "historyFitsViewport",
        "historyToggleVisible",
        "menuReady",
        "renameReady",
        "renameDraftReady",
        "empty",
        "firstPresent",
        "secondPresent",
        "firstSelected",
        "secondSelected",
        "newSelected",
        "transcriptEmpty",
    ];
    let mut keys = vec!["ok", "action", "trustedInput"];
    keys.extend(booleans);
    keys.push("historyGeometry");
    let geometry = &value["historyGeometry"];
    ordinary
        && exact_keys(value, &keys)
        && value["action"].as_str() == Some(action)
        && value["trustedInput"] == false
        && booleans.iter().all(|key| value[*key].is_boolean())
        && exact_keys(geometry, &["left", "right", "width"])
        && ["left", "right", "width"].iter().all(|key| {
            geometry[*key]
                .as_f64()
                .map(|n| (-4096.0..=4096.0).contains(&n))
                .unwrap_or(false)
        })
}

pub(super) fn safe_refusal(value: &Value) -> bool {
    [
        "admission",
        "history-toggle",
        "history-opening",
        "creating",
        "created",
        "menu",
        "rename",
        "saving",
    ]
    .iter()
    .any(|stage| value["error"] == format!("Conversation action failed at {stage}"))
}

#[cfg(test)]
mod tests {
    use crate::dev_bridge::{self as bridge, tests::config, Command};
    use serde_json::json;

    #[test]
    fn finite_conversation_contract_rejects_private_fields_and_debug_mode() {
        for action in [
            "observe",
            "open-history",
            "collapse-history",
            "new",
            "menu-new",
            "rename-new",
            "title-first",
            "title-second",
            "save-title",
            "menu-first",
            "menu-second",
            "choose-first",
            "choose-second",
            "delete-first",
            "delete-second",
        ] {
            let command = Command::Conversation {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let value = json!({"ok":true,"action":action,"trustedInput":false,"selectionReady":true,"historyVisible":true,"historyExpanded":true,"historyFitsViewport":true,"historyToggleVisible":true,"historyGeometry":{"left":0,"right":300,"width":300},"menuReady":false,"renameReady":false,"renameDraftReady":false,"empty":false,"firstPresent":true,"secondPresent":true,"firstSelected":true,"secondSelected":false,"newSelected":false,"transcriptEmpty":true});
            assert!(bridge::safe_result(&command, &value, true));
            assert!(!bridge::safe_result(&command, &value, false));
            assert!(bridge::safe_result(
                &command,
                &json!({"ok":false,"error":"Conversation action failed at saving"}),
                true
            ));
            assert!(!bridge::safe_result(
                &command,
                &json!({"ok":false,"error":"private arbitrary detail"}),
                true
            ));
            let mut private = value.clone();
            private["conversationId"] = json!("private-id");
            assert!(!bridge::safe_result(&command, &private, true));
            let mut wrong = value.clone();
            wrong["action"] = json!("delete-all");
            assert!(!bridge::safe_result(&command, &wrong, true));
        }
        assert!(!Command::Conversation {
            action: "delete-all".into()
        }
        .valid());
        assert!(serde_json::from_value::<Command>(
            json!({"type":"conversation","action":"choose-first","id":"private"})
        )
        .is_err());
    }
}

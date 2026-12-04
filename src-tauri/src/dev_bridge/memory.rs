use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(action: &str) -> bool {
    [
        "failure-show",
        "failure-hide",
        "summary-edit",
        "summary-show",
        "summary-hide",
        "summary-collapsed",
        "summary-expanded",
        "native-copy",
        "editor-check",
        "observe",
        "open",
        "close",
        "reload",
        "add",
        "edit",
        "draft",
        "draft-update",
        "save",
        "forget",
        "clear",
        "disable",
        "enable",
        "retry",
        "rebuild-preflight",
        "back",
        "manage",
        "earlier-sources",
        "older-records",
        "item-details",
        "cancel-edit",
        "confirm",
        "cancel-confirm",
        "history-effects",
        "history-select",
        "history-legacy",
        "fixture-densify-ready",
        "fixture-densify-unavailable",
        "densify-model-alternative",
        "fixture-densify-busy",
        "fixture-densify-review",
        "fixture-densify-no-reduction",
        "fixture-densify-accepted",
        "fixture-densify-discarded",
        "densify",
        "densify-cancel",
        "densify-accept",
        "densify-discard",
        "fixture-ordinary",
        "fixture-ordinary-failed",
        "fixture-ordinary-interrupted",
        "fixture-populated",
        "fixture-empty",
        "fixture-error",
        "fixture-off",
        "fixture-history",
        "fixture-running",
        "fixture-progressive",
        "fixture-complete",
        "fixture-interrupted",
        "fixture-failed",
        "fixture-cancelled",
        "fixture-unknown",
        "fixture-reset",
    ]
    .contains(&action)
}

pub(super) fn safe_result(action: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "visible",
        "loaded",
        "hasManual",
        "updatedManual",
        "off",
        "statusNoticeVisible",
        "editing",
        "rebuildVisible",
        "rebuildStartDisabled",
        "rebuildCancelDisabled",
        "presentationFixture",
        "progressiveComplete",
        "confirmationVisible",
    ];
    let mut keys = vec!["ok", "action", "trustedInput"];
    keys.extend(booleans);
    ordinary
        && exact_keys(value, &keys)
        && value["action"].as_str() == Some(action)
        && value["trustedInput"] == false
        && booleans.iter().all(|key| value[*key].is_boolean())
}

pub(super) fn safe_refusal(value: &Value) -> bool {
    [
        "idle",
        "action",
        "history-navigation",
        "inspection",
        "anchor",
        "canonical-copy",
        "private-ancestor",
        "ready-before-control",
        "canonical-control-lookup",
        "canonical-control-target",
        "canonical-control-click",
        "post-action-observation",
    ]
    .iter()
    .any(|stage| value["error"] == format!("Memory action failed at {stage}"))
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
    fn memory_controls_are_finite_ordinary_only_and_never_accept_or_return_content() {
        for action in [
            "failure-show",
            "failure-hide",
            "summary-edit",
            "summary-show",
            "summary-hide",
            "summary-collapsed",
            "summary-expanded",
            "native-copy",
            "editor-check",
            "observe",
            "open",
            "close",
            "reload",
            "add",
            "edit",
            "draft",
            "draft-update",
            "save",
            "forget",
            "clear",
            "disable",
            "enable",
            "retry",
            "rebuild-preflight",
            "back",
            "manage",
            "earlier-sources",
            "older-records",
            "item-details",
            "cancel-edit",
            "confirm",
            "cancel-confirm",
            "history-effects",
            "history-select",
            "history-legacy",
            "fixture-densify-ready",
            "fixture-densify-unavailable",
            "densify-model-alternative",
            "fixture-densify-busy",
            "fixture-densify-review",
            "fixture-densify-no-reduction",
            "fixture-densify-accepted",
            "fixture-densify-discarded",
            "densify",
            "densify-cancel",
            "densify-accept",
            "densify-discard",
            "fixture-ordinary",
            "fixture-ordinary-failed",
            "fixture-ordinary-interrupted",
            "fixture-populated",
            "fixture-empty",
            "fixture-error",
            "fixture-off",
            "fixture-history",
            "fixture-running",
            "fixture-progressive",
            "fixture-complete",
            "fixture-interrupted",
            "fixture-failed",
            "fixture-cancelled",
            "fixture-unknown",
            "fixture-reset",
        ] {
            let command = Command::Memory {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let value = json!({"ok":true,"action":action,"trustedInput":false,"visible":true,"loaded":true,"hasManual":false,"updatedManual":false,"off":false,"statusNoticeVisible":false,"editing":false,"rebuildVisible":true,"rebuildStartDisabled":true,"rebuildCancelDisabled":true,"presentationFixture":false,"progressiveComplete":false,"confirmationVisible":false});
            assert!(bridge::safe_result(&command, &value, true));
            assert!(!safe_result(&command, &value));
            for (key, changed) in [
                ("text", json!("private")),
                ("hasManual", json!("private")),
                ("action", json!("import")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = value.clone();
                invalid[key] = changed;
                assert!(!bridge::safe_result(&command, &invalid, true));
            }
        }
        let diagnostic = Command::Memory {
            action: "observe".into(),
        };
        assert!(bridge::safe_result(
            &diagnostic,
            &json!({"ok":false,"error":"Memory action failed at history-navigation"}),
            true
        ));
        for stage in [
            "ready-before-control",
            "canonical-control-lookup",
            "canonical-control-target",
            "canonical-control-click",
            "post-action-observation",
        ] {
            assert!(bridge::safe_result(
                &diagnostic,
                &json!({"ok":false,"error":format!("Memory action failed at {stage}")}),
                true
            ));
        }
        assert!(!bridge::safe_result(
            &diagnostic,
            &json!({"ok":false,"error":"Memory action failed at private-content"}),
            true
        ));
        for action in [
            "export",
            "import",
            "select",
            "eval",
            "login",
            "rebuild-start",
            "rebuild-cancel",
        ] {
            assert!(!Command::Memory {
                action: action.into()
            }
            .valid());
        }
        for value in [
            json!({"type":"memory","action":"draft","text":"private"}),
            json!({"type":"memory","action":"forget","id":"private"}),
            json!({"type":"memory","action":"observe","selector":"body"}),
            json!({"type":"memory","action":"native-copy","key":"a"}),
            json!({"type":"memory","action":"native-copy","clipboard":true}),
            json!({"type":"memory","action":"editor-check","height":600}),
            json!({"type":"memory","action":"failure-show","text":"private"}),
            json!({"type":"memory","action":"failure-hide","selector":"body"}),
            json!({"type":"memory","action":"densify-model-alternative","model":"private"}),
            json!({"type":"memory","action":"fixture-densify-unavailable","options":[]}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        assert!(Command::CaptureView {
            view: "memory".into(),
            preset: "narrow".into()
        }
        .valid());
    }
}

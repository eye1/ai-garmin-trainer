use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(key: &str) -> bool {
    ["Enter", "Space"].contains(&key)
}

pub(super) fn safe_capture_result(value: &Value, ordinary: bool) -> bool {
    !ordinary
        && exact_keys(value, &["ok", "boundary"])
        && value["boundary"] == "sanitized actual synthetic LLM disclosure subtree"
}

pub(super) fn safe_key_result(value: &Value, ordinary: bool) -> bool {
    !ordinary
        && exact_keys(value, &["ok", "readyForNativeKey"])
        && value["readyForNativeKey"] == true
}

#[cfg(test)]
mod tests {
    use crate::dev_bridge::{self as bridge, safe_debug_observation, Command};
    use serde_json::json;

    #[test]
    fn debug_observations_are_closed_bounded_and_unavailable_to_ordinary() {
        assert!(safe_debug_observation(&json!({"available":false})));
        assert!(!safe_debug_observation(
            &json!({"available":false,"private":"copied text"})
        ));
        let mut observation = json!({"ok":true,"dashboard":true,"hydrated":true,"navigation":[],"headings":[],"profileReady":false,"profileSaved":false,"view":"Trainer","llmDebug":{"available":false}});
        assert!(bridge::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        assert!(!bridge::safe_result(
            &Command::Observe {},
            &observation,
            true
        ));
        observation["llmDebug"] = json!({"available":true,"open":false,"summaryVisible":true,"nativeMarker":true,"focused":false,"focusVisible":false,"focusMatches":false,"documentFocused":false,"nativeKeyReceived":false,"warningVisible":false,"innerOpen":[false,false],"previewsVisible":[false,false],"bodiesVisible":[false,false]});
        assert!(bridge::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        observation["llmDebug"]["innerOpen"] = json!(["private text"]);
        assert!(!bridge::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        assert!(!bridge::safe_result(
            &Command::DebugKey {
                key: "Enter".into()
            },
            &json!({"ok":true,"readyForNativeKey":true}),
            true
        ));
    }
}

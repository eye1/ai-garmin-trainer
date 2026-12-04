use serde_json::Value;

pub(super) fn exact_keys(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .map(|o| o.len() == keys.len() && keys.iter().all(|key| o.contains_key(*key)))
        .unwrap_or(false)
}

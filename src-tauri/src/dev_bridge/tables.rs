use super::exact_keys;
use serde_json::Value;

pub(super) fn valid(surface: &str, edge: &str) -> bool {
    ["plan", "review", "chat", "chat-simple"].contains(&surface) && ["start", "end"].contains(&edge)
}

pub(super) fn safe_result(surface: &str, edge: &str, value: &Value, ordinary: bool) -> bool {
    let booleans = [
        "compact",
        "proseWrapped",
        "contained",
        "scrollable",
        "edgeReached",
        "allCells",
        "headerVisible",
    ];
    let mut keys = vec!["ok", "surface", "edge", "trustedInput"];
    keys.extend(booleans);
    ordinary
        && exact_keys(value, &keys)
        && value["surface"].as_str() == Some(surface)
        && value["edge"].as_str() == Some(edge)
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
    fn synthetic_tables_are_finite_ordinary_only_and_boolean_results() {
        for surface in ["plan", "review", "chat", "chat-simple"] {
            for edge in ["start", "end"] {
                let command = Command::Tables {
                    surface: surface.into(),
                    edge: edge.into(),
                };
                assert!(command.valid());
                assert!(!config().permits(&command));
                let value = json!({"ok":true,"surface":surface,"edge":edge,"trustedInput":false,
                    "compact":true,"proseWrapped":true,"contained":true,"scrollable":true,"edgeReached":true,"allCells":true,"headerVisible":true});
                assert!(bridge::safe_result(&command, &value, true));
                assert!(!safe_result(&command, &value));
                for (key, changed) in [
                    ("private", json!("copied document")),
                    ("compact", json!("secret")),
                    ("surface", json!("settings")),
                    ("edge", json!("arbitrary")),
                    ("trustedInput", json!(true)),
                ] {
                    let mut invalid = value.clone();
                    invalid[key] = changed;
                    assert!(!bridge::safe_result(&command, &invalid, true));
                }
            }
        }
        for (surface, edge) in [("settings", "start"), ("plan", "arbitrary")] {
            assert!(!Command::Tables {
                surface: surface.into(),
                edge: edge.into()
            }
            .valid());
        }
        assert!(serde_json::from_value::<Command>(
            json!({"type":"tables","surface":"plan","edge":"start","selector":"body"})
        )
        .is_err());
    }
}

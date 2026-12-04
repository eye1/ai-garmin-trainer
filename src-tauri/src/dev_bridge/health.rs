use super::exact_keys;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HealthAction {
    Daily,
    Weekly,
    Monthly,
    Previous,
    Next,
    Latest,
    RememberRange,
    AssertRange,
    Calories,
    Sleep,
    CaptureWide,
    CaptureNarrow,
}

pub(super) fn safe_result(action: &HealthAction, value: &Value, ordinary: bool) -> bool {
    !ordinary
        && match action {
            HealthAction::RememberRange => {
                exact_keys(value, &["ok", "remembered"]) && value["remembered"] == true
            }
            HealthAction::AssertRange => {
                exact_keys(value, &["ok", "matches"]) && value["matches"] == true
            }
            HealthAction::CaptureWide | HealthAction::CaptureNarrow => {
                value["boundary"] == "geometry-preserving masked actual Daily Health comparison"
                    && match value.get("maskedText") {
                        Some(styles) => {
                            exact_keys(value, &["ok", "boundary", "maskedText"])
                                && safe_health_masked_text(styles)
                        }
                        None => exact_keys(value, &["ok", "boundary"]),
                    }
            }
            _ => {
                exact_keys(value, &["ok", "action", "trustedInput"])
                    && value["trustedInput"] == false
                    && serde_json::to_value(action)
                        .map(|expected| value["action"] == expected)
                        .unwrap_or(false)
            }
        }
}

fn health_css_number(value: &str) -> Option<f64> {
    if value.len() > 16
        || !value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'.' | b'-'))
    {
        return None;
    }
    value.parse().ok()
}
fn health_rgb_tail(value: &str) -> Option<&str> {
    let (function, rest) = value.split_once('(')?;
    let (channels, tail) = rest.split_once(')')?;
    let count = match function {
        "rgb" => 3,
        "rgba" => 4,
        _ => return None,
    };
    let mut channels = channels.split(',');
    let valid = (0..count).all(|index| {
        let max = if index == 3 { 1.0 } else { 255.0 };
        channels
            .next()
            .and_then(|value| health_css_number(value.trim_ascii()))
            .is_some_and(|number| (0.0..=max).contains(&number))
    });
    (valid && channels.next().is_none()).then_some(tail)
}
fn safe_health_text_shadow(mut value: &str) -> bool {
    if matches!(value, "none" | "") {
        return true;
    }
    if value.len() > 256 {
        return false;
    }
    loop {
        let Some(tail) = health_rgb_tail(value).and_then(|tail| tail.strip_prefix(' ')) else {
            return false;
        };
        let (lengths, next) = tail
            .split_once(", ")
            .map_or((tail, None), |(lengths, next)| (lengths, Some(next)));
        let mut lengths = lengths.split_ascii_whitespace();
        if !(2..=3).contains(&lengths.clone().count())
            || !lengths.all(|length| {
                length
                    .strip_suffix("px")
                    .and_then(health_css_number)
                    .is_some()
            })
        {
            return false;
        }
        let Some(next) = next else { return true };
        value = next;
    }
}
fn safe_health_masked_text(value: &Value) -> bool {
    let Some(entries) = value.as_array() else {
        return false;
    };
    let mut boxes = ["status", "help"].into_iter();
    entries.iter().all(|entry| {
        exact_keys(entry, &["box", "color", "textShadow"])
            && boxes.any(|label| entry["box"] == label)
            && entry["color"].as_str().is_some_and(|color| {
                color.is_empty() || (color.len() <= 96 && health_rgb_tail(color) == Some(""))
            })
            && entry["textShadow"]
                .as_str()
                .is_some_and(safe_health_text_shadow)
    })
}

#[cfg(test)]
mod tests {
    use crate::dev_bridge::{self as bridge, tests::safe_result, Command, HealthAction};
    use serde_json::json;

    #[test]
    fn debug_health_shapes_stay_closed_and_never_expand_ordinary_results() {
        let capture = Command::Health {
            action: HealthAction::CaptureWide,
        };
        assert!(capture.is_capture());
        assert!(bridge::safe_result(
            &capture,
            &json!({"ok":true,"boundary":"geometry-preserving masked actual Daily Health comparison"}),
            false
        ));
        assert!(!bridge::safe_result(
            &capture,
            &json!({"ok":true,"boundary":"geometry-preserving masked actual Daily Health comparison"}),
            true
        ));
        assert!(bridge::safe_result(
            &Command::Health {
                action: HealthAction::AssertRange
            },
            &json!({"ok":false,"matches":false}),
            false
        ));
        assert!(!safe_result(
            &Command::Health {
                action: HealthAction::RememberRange
            },
            &json!({"ok":true,"remembered":true,"dates":"private"})
        ));
        let mut observation = json!({"ok":true,"dashboard":true,"hydrated":true,"navigation":[],"headings":[],"profileReady":false,"profileSaved":false,"view":"Health","healthMode":"daily","healthReady":true,"healthMissingRecord":true,"healthPartialRecord":true,"healthPreviousEnabled":true,"healthNextEnabled":false,"healthLatestEnabled":false});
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
        for key in ["healthReady", "healthMissingRecord", "healthPartialRecord"] {
            let mut private = observation.clone();
            private[key] = json!("private");
            assert!(!safe_result(&Command::Observe {}, &private));
        }
        observation["sourceDates"] = json!(["private"]);
        assert!(!safe_result(&Command::Observe {}, &observation));
        assert!(!safe_result(
            &Command::Settings {
                action: crate::setup_smoke::Action::Observe
            },
            &json!({"ok":true,"ready":true})
        ));
    }

    #[test]
    fn health_mask_telemetry_admits_only_fixed_boxes_and_bounded_css() {
        let capture = Command::Health {
            action: HealthAction::CaptureNarrow,
        };
        let mut result = json!({
            "ok": true,
            "boundary": "geometry-preserving masked actual Daily Health comparison",
            "maskedText": [
                {"box":"status","color":"rgba(0, 0, 0, 0)","textShadow":"none"},
                {"box":"help","color":"rgba(0, 0, 0, 0)","textShadow":"none"},
            ],
        });
        assert!(safe_result(&capture, &result));
        assert!(!bridge::safe_result(&capture, &result, true));
        assert!(!safe_result(
            &Command::Health {
                action: HealthAction::Daily
            },
            &result
        ));
        let status = result["maskedText"][0].clone();
        let keys = ["box", "color", "textShadow"];
        for (key, bad) in keys.into_iter().zip([
            json!("private status"),
            json!("rgb(42, 0, private)"),
            json!("rgb(0, 0, 0) 0px 1px, private shadow"),
        ]) {
            let mut invalid = result.clone();
            invalid["maskedText"][0][key] = bad;
            assert!(!safe_result(&capture, &invalid));
        }
        let mut extra = result.clone();
        extra["maskedText"][0]["text"] = json!("private");
        assert!(!safe_result(&capture, &extra));
        result["maskedText"] = json!([status, status]);
        assert!(!safe_result(&capture, &result));
        result["maskedText"] = json!([status]);
        assert!(safe_result(&capture, &result));
        result["maskedText"][0]["color"] = json!("rgb(12, 34, 56)");
        result["maskedText"][0]["textShadow"] =
            json!("rgb(255, 0, 0) 1px 2px 0px, rgba(0, 0, 0, 0.25) 0px -2px 2px");
        assert!(safe_result(&capture, &result));
        result["maskedText"][0]["textShadow"] = json!("");
        assert!(safe_result(&capture, &result));
    }
}

//! Closed commands for the native-admitted, keyless demo renderer only.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Panel {
    Sleep,
    Progress,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Table {
    ChatAnswer,
    WeeklyPoints,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Axis {
    Row,
    Column,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Region {
    Chat,
    Activity,
    Plan,
    Health,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Step {
    Snapshot {},
    Viewport { width: u16, height: u16 },
    Panel { view: Panel },
    PanelState { view: Panel },
    ActivityFind { id: String },
    ActivityListed {},
    ActivitySelect {},
    ActivityState { id: String },
    Terrain { section: u8 },
    Table { table: Table, axis: Axis, index: u8 },
    Scroll { region: Region, position: f64 },
    ChatText { text: String },
    ChatSubmit {},
    ChatState {},
}

impl Step {
    pub fn valid(&self) -> bool {
        match self {
            Self::Viewport { width, height } => {
                (420..=1440).contains(width) && (600..=960).contains(height)
            }
            Self::ActivityFind { id } | Self::ActivityState { id } => {
                let mut bytes = id.bytes();
                let initial = bytes.next();
                id.len() <= 59
                    && initial.is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                    && bytes.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            }
            Self::Terrain { section } | Self::Table { index: section, .. } => {
                (1..=100).contains(section)
            }
            Self::Scroll { position, .. } => (0.0..=1.0).contains(position),
            Self::ChatText { text } => text.encode_utf16().count() <= 512,
            _ => true,
        }
    }

    pub fn safe_result(&self, value: &Value) -> bool {
        let count = value.as_object().map(|object| object.len());
        match self {
            Self::ActivityListed {}
            | Self::ActivityState { .. }
            | Self::ChatState {}
            | Self::PanelState { .. } => count == Some(2) && value["ready"].is_boolean(),
            _ => count == Some(1),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn commands_are_finite_and_payloads_are_bounded() {
        for valid in [
            json!({"action":"snapshot"}),
            json!({"action":"viewport", "width":1280, "height":850}),
            json!({"action":"activity-find", "id":"alpine-hike"}),
            json!({"action":"terrain", "section":1}),
            json!({"action":"table", "table":"chat-answer", "axis":"column", "index":2}),
            json!({"action":"scroll", "region":"plan", "position":1}),
            json!({"action":"chat-text", "text":"How was my invented hike?"}),
            json!({"action":"chat-submit"}),
        ] {
            assert!(serde_json::from_value::<Step>(valid).unwrap().valid());
        }
        for refused in [
            json!({"action":"snapshot", "path":"/tmp/some-image"}),
            json!({"action":"viewport", "width":2000, "height":850}),
            json!({"action":"activity-find", "id":"../other"}),
            json!({"action":"terrain", "section":0}),
            json!({"action":"table", "table":"arbitrary", "axis":"column", "index":2}),
            json!({"action":"scroll", "region":"plan", "position":1.001}),
            json!({"action":"chat-text", "text":"🏔".repeat(257)}),
            json!({"action":"chat-submit", "text":"unknown field"}),
            json!({"action":"unknown"}),
        ] {
            assert!(!serde_json::from_value::<Step>(refused).is_ok_and(|step| step.valid()));
        }
        assert!(Step::ChatState {}.safe_result(&json!({"ok":true,"ready":false})));
        assert!(!Step::ChatState {}.safe_result(&json!({"ok":true,"ready":"text"})));
        assert!(!Step::Snapshot {}.safe_result(&json!({"ok":true,"capture":"untrusted"})));
    }
}

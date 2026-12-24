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
pub enum Tab {
    Current,
    Next,
    General,
    History,
    Progress,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HealthPeriod {
    Daily,
    Weekly,
    Monthly,
}

#[derive(Deserialize, Serialize)]
pub enum ProgressPeriod {
    #[serde(rename = "1m")]
    OneMonth,
    #[serde(rename = "2m")]
    TwoMonths,
    #[serde(rename = "3m")]
    ThreeMonths,
    #[serde(rename = "6m")]
    SixMonths,
    #[serde(rename = "12m")]
    TwelveMonths,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Chart {
    Achievement,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Widget {
    HeartRate,
    Elevation,
    Speed,
    Route,
    Zones,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RouteMetric {
    Grade,
    HrZone,
    Speed,
    Plain,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MapControl {
    TwoD,
    ThreeD,
    Rotate,
    North,
    Fit,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MapExpect {
    Mapbox,
    Fallback,
    Standard,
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
#[serde(rename_all = "kebab-case")]
pub enum ParallelChat {
    Select,
    New,
    Cancel,
    Expand,
    Collapse,
    Held,
    Mixed,
    CollapsedUnread,
    Cancelled,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Step {
    Snapshot {},
    Viewport {
        width: u16,
        height: u16,
    },
    Panel {
        view: Panel,
    },
    PanelState {
        view: Panel,
    },
    PlanTab {
        tab: Tab,
    },
    PlanState {
        tab: Tab,
    },
    HistoryWeek {
        index: u8,
    },
    HistoryWeekState {},
    HealthPeriod {
        period: HealthPeriod,
    },
    HealthPeriodState {
        period: HealthPeriod,
    },
    ProgressPeriod {
        period: ProgressPeriod,
    },
    ProgressPeriodState {
        period: ProgressPeriod,
    },
    ActivitySearch {
        text: String,
    },
    ActivitySearchState {},
    ActivityFind {
        id: String,
    },
    ActivityListed {},
    ActivitySelect {},
    ActivityState {
        id: String,
    },
    ActivityTidy {},
    CellMark {
        row: u8,
        column: u8,
    },
    TotalMark {},
    Readout {
        chart: Chart,
        point: u8,
    },
    ReadoutState {},
    ReadoutClear {},
    Presentation {
        zone: String,
        label: String,
    },
    Terrain {
        section: u8,
    },
    Enlarge {
        widget: Widget,
    },
    EnlargeState {
        widget: Widget,
    },
    EnlargeClose {},
    RouteMetric {
        metric: RouteMetric,
    },
    RouteMetricState {
        metric: RouteMetric,
    },
    MapControl {
        control: MapControl,
    },
    MapState {
        expect: MapExpect,
    },
    Table {
        table: Table,
        axis: Axis,
        index: u8,
    },
    Scroll {
        region: Region,
        position: f64,
    },
    ChatText {
        text: String,
    },
    ChatSubmit {},
    ChatPendingState {},
    ChatState {},
    ParallelChat {
        operation: ParallelChat,
        #[serde(skip_serializing_if = "Option::is_none")]
        slot: Option<u8>,
    },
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
            Self::HistoryWeek { index } => (1..=12).contains(index),
            Self::CellMark { row, column } => (1..=100).contains(row) && (1..=100).contains(column),
            Self::Readout { point, .. } => (1..=100).contains(point),
            Self::ActivitySearch { text } => text.encode_utf16().count() <= 100,
            Self::Presentation { zone, label } => {
                let word = |c: u8| c.is_ascii_alphanumeric();
                (1..=64).contains(&zone.len())
                    && zone.bytes().all(|c| word(c) || b"_+-/".contains(&c))
                    && (1..=40).contains(&label.len())
                    && label.bytes().next().is_some_and(word)
                    && label.bytes().all(|c| word(c) || b" ._-".contains(&c))
            }
            Self::Scroll { position, .. } => (0.0..=1.0).contains(position),
            Self::ChatText { text } => text.encode_utf16().count() <= 512,
            Self::ParallelChat { operation, slot } => match operation {
                ParallelChat::Select => slot.is_some_and(|slot| (1..=7).contains(&slot)),
                _ => slot.is_none(),
            },
            _ => true,
        }
    }

    pub fn safe_result(&self, value: &Value) -> bool {
        let count = value.as_object().map(|object| object.len());
        match self {
            Self::ActivityListed {}
            | Self::ActivityState { .. }
            | Self::ActivitySearchState {}
            | Self::ChatState {}
            | Self::ChatPendingState {}
            | Self::PanelState { .. }
            | Self::PlanState { .. }
            | Self::HistoryWeekState {}
            | Self::HealthPeriodState { .. }
            | Self::ProgressPeriodState { .. }
            | Self::EnlargeState { .. }
            | Self::RouteMetricState { .. }
            | Self::MapState { .. }
            | Self::ReadoutState {}
            | Self::ParallelChat { .. } => count == Some(2) && value["ready"].is_boolean(),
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
            json!({"action":"enlarge", "widget":"route"}),
            json!({"action":"enlarge-state", "widget":"zones"}),
            json!({"action":"enlarge-close"}),
            json!({"action":"route-metric", "metric":"hr-zone"}),
            json!({"action":"route-metric-state", "metric":"plain"}),
            json!({"action":"map-control", "control":"two-d"}),
            json!({"action":"map-control", "control":"three-d"}),
            json!({"action":"map-control", "control":"rotate"}),
            json!({"action":"map-control", "control":"north"}),
            json!({"action":"map-control", "control":"fit"}),
            json!({"action":"map-state", "expect":"fallback"}),
            json!({"action":"table", "table":"chat-answer", "axis":"column", "index":2}),
            json!({"action":"scroll", "region":"plan", "position":1}),
            json!({"action":"chat-text", "text":"How was my invented hike?"}),
            json!({"action":"chat-submit"}),
            json!({"action":"plan-tab", "tab":"history"}),
            json!({"action":"history-week", "index":12}),
            json!({"action":"health-period", "period":"monthly"}),
            json!({"action":"progress-period", "period":"12m"}),
            json!({"action":"activity-search", "text":"snow"}),
            json!({"action":"activity-find", "id":"14600839259"}),
            json!({"action":"activity-tidy"}),
            json!({"action":"cell-mark", "row":2, "column":3}),
            json!({"action":"total-mark"}),
            json!({"action":"readout", "chart":"achievement", "point":7}),
            json!({"action":"readout-clear"}),
            json!({"action":"chat-pending-state"}),
            json!({"action":"parallel-chat", "operation":"select", "slot":7}),
            json!({"action":"parallel-chat", "operation":"mixed"}),
            json!({"action":"presentation", "zone":"Europe/Rome", "label":"Outbeat coach"}),
        ] {
            assert!(serde_json::from_value::<Step>(valid).unwrap().valid());
        }
        for refused in [
            json!({"action":"snapshot", "path":"/tmp/some-image"}),
            json!({"action":"viewport", "width":2000, "height":850}),
            json!({"action":"activity-find", "id":"../other"}),
            json!({"action":"terrain", "section":0}),
            json!({"action":"enlarge", "widget":"arbitrary"}),
            json!({"action":"enlarge", "widget":"route", "selector":".x"}),
            json!({"action":"enlarge-close", "extra":1}),
            json!({"action":"route-metric", "metric":"power"}),
            json!({"action":"route-metric", "metric":"grade", "selector":".x"}),
            json!({"action":"route-metric-state"}),
            json!({"action":"map-control", "control":"terrain"}),
            json!({"action":"map-control", "control":"satellite"}),
            json!({"action":"map-control", "control":"two-d", "token":"pk.x"}),
            json!({"action":"map-control", "control":"rotate", "degrees":90}),
            json!({"action":"map-state", "expect":"token"}),
            json!({"action":"table", "table":"arbitrary", "axis":"column", "index":2}),
            json!({"action":"scroll", "region":"plan", "position":1.001}),
            json!({"action":"chat-text", "text":"🏔".repeat(257)}),
            json!({"action":"chat-submit", "text":"unknown field"}),
            json!({"action":"parallel-chat", "operation":"select"}),
            json!({"action":"parallel-chat", "operation":"select", "slot":8}),
            json!({"action":"parallel-chat", "operation":"cancel", "slot":1}),
            json!({"action":"parallel-chat", "operation":"delete", "selector":"button"}),
            json!({"action":"unknown"}),
            json!({"action":"plan-tab", "tab":"settings"}),
            json!({"action":"plan-tab", "tab":"history", "extra":1}),
            json!({"action":"history-week", "index":0}),
            json!({"action":"history-week", "index":13}),
            json!({"action":"health-period", "period":"yearly"}),
            json!({"action":"progress-period", "period":"24m"}),
            json!({"action":"activity-search", "text":"x".repeat(101)}),
            json!({"action":"cell-mark", "row":0, "column":1}),
            json!({"action":"cell-mark", "row":1, "column":101}),
            json!({"action":"readout", "chart":"arbitrary", "point":1}),
            json!({"action":"readout", "chart":"achievement", "point":101}),
            json!({"action":"total-mark", "selector":"tfoot"}),
            json!({"action":"presentation", "zone":"../../etc", "label":"Outbeat coach"}),
            json!({"action":"presentation", "zone":"UTC", "label":"<b>coach</b>"}),
            json!({"action":"presentation", "zone":"UTC", "label":""}),
        ] {
            assert!(!serde_json::from_value::<Step>(refused).is_ok_and(|step| step.valid()));
        }
        for ready in [
            Step::ReadoutState {},
            Step::EnlargeState {
                widget: Widget::Route,
            },
            Step::RouteMetricState {
                metric: RouteMetric::Speed,
            },
            Step::MapState {
                expect: MapExpect::Mapbox,
            },
            Step::ChatPendingState {},
            Step::ParallelChat {
                operation: ParallelChat::Held,
                slot: None,
            },
            Step::HistoryWeekState {},
            Step::ActivitySearchState {},
        ] {
            assert!(ready.safe_result(&json!({"ok":true,"ready":true})));
            assert!(!ready.safe_result(&json!({"ok":true,"ready":true,"text":"leak"})));
        }
        let rotate = Step::MapControl {
            control: MapControl::Rotate,
        };
        assert!(rotate.safe_result(&json!({"ok":true})));
        assert!(!rotate.safe_result(&json!({"ok":true,"bearing":22})));
        assert!(!Step::TotalMark {}.safe_result(&json!({"ok":true,"ready":true})));
        assert!(!Step::RouteMetric {
            metric: RouteMetric::Grade
        }
        .safe_result(&json!({"ok":true,"ready":true})));
        assert!(Step::ChatState {}.safe_result(&json!({"ok":true,"ready":false})));
        assert!(!Step::ChatState {}.safe_result(&json!({"ok":true,"ready":"text"})));
        assert!(!Step::Snapshot {}.safe_result(&json!({"ok":true,"capture":"untrusted"})));
    }
}

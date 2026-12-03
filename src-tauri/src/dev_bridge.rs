use crate::isolated_run::Admission;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
#[path = "dev_capture.rs"]
pub(crate) mod capture;
#[path = "demo_scene.rs"]
mod demo_scene;
#[cfg(debug_assertions)]
#[path = "dev_input.rs"]
mod input;
#[path = "memory_edit_probe.rs"]
mod memory_edit_probe;
const LIMIT: usize = 16 * 1024;
#[derive(Clone)]
pub struct Config {
    pub run_id: String,
    pub token: String,
    pub root: std::path::PathBuf,
    pub source: String,
    pub port: u16,
    pub ordinary: Option<Arc<Admission>>,
}
impl Config {
    fn boot(&self) -> Option<&str> {
        self.ordinary.as_ref().map(|a| a.boot.as_str())
    }
    fn verify(&self) -> bool {
        self.ordinary
            .as_ref()
            .map(|a| a.verify().is_ok())
            .unwrap_or(true)
    }
    pub(crate) fn permits(&self, command: &Command) -> bool {
        match command {
            Command::Capture {} => self.ordinary.is_none(),
            Command::Demo { .. } => {
                cfg!(target_os = "macos")
                    && self.ordinary.as_ref().is_some_and(|run| {
                        run.descriptor.demo_replay_port.is_some() && run.verify_settings().is_ok()
                    })
            }
            Command::HistorySettings { .. } | Command::Sync { .. } => self
                .ordinary
                .as_ref()
                .map(|run| run.descriptor.history_setup.is_some())
                .unwrap_or(false),
            #[cfg(debug_assertions)]
            Command::CaptureDebug {}
            | Command::DebugKey { .. }
            | Command::Settings { .. }
            | Command::Health { .. }
            | Command::Supplement { .. } => self.ordinary.is_none(),
            Command::Click { target }
                if ["LLM debug traces", "First LLM trace"].contains(&target.as_str()) =>
            {
                self.ordinary.is_none()
            }
            Command::PresentNaming {} | Command::WindowGeometry { .. } | Command::About { .. } => {
                self.ordinary.is_some() && cfg!(target_os = "macos")
            }
            Command::SetViewport { .. }
            | Command::CaptureView { .. }
            | Command::InspectView { .. }
            | Command::Composer { .. }
            | Command::Conversation { .. }
            | Command::Memory { .. }
            | Command::Tables { .. }
            | Command::Terrain { .. }
            | Command::SnowRuns { .. }
            | Command::ActivityLabels { .. }
            | Command::TitleMemory { .. }
            | Command::WeeklyKpis { .. } => self.ordinary.is_some(),
            Command::Input { value, .. } | Command::Assert { value, .. }
                if self.ordinary.is_some() =>
            {
                value == &format!("T0231-smoke-{}", self.run_id)
            }
            _ => true,
        }
    }
}
#[cfg(debug_assertions)]
impl From<crate::smoke_config::Config> for Config {
    fn from(value: crate::smoke_config::Config) -> Self {
        Self {
            run_id: value.run_id,
            token: value.token,
            root: value.root,
            source: value.source,
            port: value.port,
            ordinary: None,
        }
    }
}
#[cfg(debug_assertions)]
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
#[cfg(debug_assertions)]
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SupplementAction {
    HealthHrv,
    HealthSleep,
    HealthStress,
    HealthBattery,
    HealthVo2,
    ActivitySummary,
    ActivityLaps,
    ActivityLapsEnd,
    ActivitySnow,
    CaptureWide,
    CaptureNarrow,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GeometryAction {
    Observe,
    Arrange,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncAction {
    Details,
    Observe,
    Start,
    Cancel,
    Continue,
    Refresh,
}
#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Observe {},
    About {
        action: crate::about_smoke::Action,
    },
    Sync {
        action: SyncAction,
    },
    HistorySettings {
        action: crate::history_setup::Action,
    },
    Click {
        target: String,
    },
    Input {
        target: String,
        value: String,
    },
    Assert {
        target: String,
        value: String,
    },
    Capture {},
    Demo {
        step: demo_scene::Step,
    },
    PresentNaming {},
    WindowGeometry {
        action: GeometryAction,
    },
    SetViewport {
        preset: String,
    },
    CaptureView {
        view: String,
        preset: String,
    },
    InspectView {
        view: String,
        preset: String,
    },
    Composer {
        action: String,
    },
    Conversation {
        action: String,
    },
    Memory {
        action: String,
    },
    Tables {
        surface: String,
        edge: String,
    },
    Terrain {
        action: String,
    },
    SnowRuns {
        action: String,
    },
    ActivityLabels {
        action: String,
    },
    TitleMemory {
        action: String,
    },
    WeeklyKpis {
        action: String,
    },
    #[cfg(debug_assertions)]
    Settings {
        action: crate::setup_smoke::Action,
    },
    #[cfg(debug_assertions)]
    Health {
        action: HealthAction,
    },
    #[cfg(debug_assertions)]
    Supplement {
        action: SupplementAction,
    },
    #[cfg(debug_assertions)]
    CaptureDebug {},
    #[cfg(debug_assertions)]
    DebugKey {
        key: String,
    },
}
impl Command {
    fn is_capture(&self) -> bool {
        match self {
            Self::Capture {}
            | Self::CaptureView { .. }
            | Self::Demo {
                step: demo_scene::Step::Snapshot {},
            } => true,
            #[cfg(debug_assertions)]
            Self::CaptureDebug {}
            | Self::Health {
                action: HealthAction::CaptureWide | HealthAction::CaptureNarrow,
            }
            | Self::Supplement {
                action: SupplementAction::CaptureWide | SupplementAction::CaptureNarrow,
            } => true,
            _ => false,
        }
    }
    fn is_assertion(&self) -> bool {
        match self {
            Self::Assert { .. } => true,
            #[cfg(debug_assertions)]
            Self::Health {
                action: HealthAction::AssertRange,
            } => true,
            _ => false,
        }
    }
    fn unmasked_demo_snapshot(&self) -> bool {
        matches!(
            self,
            Self::Demo {
                step: demo_scene::Step::Snapshot {}
            }
        )
    }
    fn boundary(&self, ordinary: bool) -> &'static str {
        if self.unmasked_demo_snapshot() {
            return "unmasked admitted demo own-WebView";
        }
        #[cfg(debug_assertions)]
        match self {
            Self::CaptureDebug {} => return "sanitized actual synthetic LLM disclosure subtree",
            Self::Health {
                action: HealthAction::CaptureWide | HealthAction::CaptureNarrow,
            } => return "geometry-preserving masked actual Daily Health comparison",
            Self::Supplement { .. } => {
                return "sanitized actual additional-Garmin evidence subtree";
            }
            _ => (),
        }
        if ordinary {
            "geometry-preserving redacted own-WebView"
        } else {
            "sanitized actual Profile Goals subtree"
        }
    }
    fn valid(&self) -> bool {
        match self {
            Self::Observe {}
            | Self::Capture {}
            | Self::PresentNaming {}
            | Self::WindowGeometry { .. }
            | Self::About { .. }
            | Self::Sync { .. }
            | Self::HistorySettings { .. } => true,
            Self::Demo { step } => step.valid(),
            Self::SetViewport { preset } => {
                ["wide", "medium", "narrow", "wide-short", "narrow-short"]
                    .contains(&preset.as_str())
            }
            Self::CaptureView { view, preset } | Self::InspectView { view, preset } => {
                [
                    "trainer",
                    "sync",
                    "profile",
                    "composer",
                    "conversation",
                    "ordinary-chat",
                    "chat-header",
                    "memory",
                    "tables",
                    "terrain",
                    "snowRuns",
                    "activityLabels",
                    "weeklyKpis",
                ]
                .contains(&view.as_str())
                    && (["wide", "narrow"].contains(&preset.as_str())
                        || (view == "terrain" && preset == "medium")
                        || (view == "trainer" && preset == "native")
                        || (["weeklyKpis", "composer", "ordinary-chat"].contains(&view.as_str())
                            && ["wide-short", "narrow-short"].contains(&preset.as_str())))
            }
            Self::WeeklyKpis { action } => [
                "observe",
                "current",
                "progress",
                "previous",
                "next",
                "notes",
                "middle",
                "bottom",
                "frame",
                "oneMonth",
                "threeMonths",
                "twelveMonths",
                "refresh",
            ]
            .contains(&action.as_str()),
            Self::ActivityLabels { action } => [
                "observe", "strength", "gravel", "hiking", "list", "collapse", "expand",
            ]
            .contains(&action.as_str()),
            Self::TitleMemory { action } => {
                ["observe", "generate-title", "memory-retry"].contains(&action.as_str())
            }
            Self::SnowRuns { action } => [
                "observe",
                "populated",
                "unknown",
                "unsupported",
                "preserved",
                "unproven",
                "navigation",
                "search",
                "clearSearch",
                "page",
                "start",
                "end",
                "collapse",
                "expand",
                "laps",
                "times",
            ]
            .contains(&action.as_str()),
            Self::Terrain { action } => [
                "observe",
                "supported",
                "partial",
                "capped",
                "toggle",
                "start",
                "end",
                "collapse",
                "expand",
                "tune",
                "reset",
            ]
            .contains(&action.as_str()),
            Self::Composer { action } => [
                "observe",
                "draft",
                "choose",
                "keys",
                "preview-stream",
                "preview-reset",
            ]
            .contains(&action.as_str()),
            Self::Conversation { action } => [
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
            .contains(&action.as_str()),
            Self::Memory { action } => [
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
            .contains(&action.as_str()),
            Self::Tables { surface, edge } => {
                ["plan", "review", "chat", "chat-simple"].contains(&surface.as_str())
                    && ["start", "end"].contains(&edge.as_str())
            }
            #[cfg(debug_assertions)]
            Self::CaptureDebug {}
            | Self::Settings { .. }
            | Self::Health { .. }
            | Self::Supplement { .. } => true,
            #[cfg(debug_assertions)]
            Self::DebugKey { key } => ["Enter", "Space"].contains(&key.as_str()),
            Self::Click { target } => {
                [
                    "Activities",
                    "Health",
                    "Plan",
                    "Sync",
                    "Profile & data",
                    "Back to chat",
                    "Close Profile & data",
                    "Save Profile",
                    "Reload saved Profile",
                ]
                .contains(&target.as_str())
                    || (cfg!(debug_assertions)
                        && ["LLM debug traces", "First LLM trace"].contains(&target.as_str()))
            }
            Self::Input { target, value } | Self::Assert { target, value } => {
                target == "Goals"
                    && value.starts_with("T0231-smoke-")
                    && value.len() <= 100
                    && value
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            }
        }
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    request_id: String,
    expected_run_id: String,
    #[serde(default)]
    expected_boot: Option<String>,
    command: Command,
}
type Pending = Option<(String, mpsc::SyncSender<Value>)>;
pub struct Bridge {
    pub config: Config,
    pub origin: Mutex<Option<String>>,
    pending: Mutex<Pending>,
    seen: Mutex<HashSet<String>>,
}
#[tauri::command]
pub fn smoke_result(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<Bridge>>,
    run_id: String,
    request_id: String,
    result: Value,
    boot: Option<String>,
) -> Result<(), String> {
    let origin = state.origin.lock().map_err(|_| "Identity unavailable")?;
    if window.label() != "trainer"
        || window
            .url()
            .ok()
            .map(|u| u.origin().ascii_serialization())
            .as_ref()
            != origin.as_ref()
        || run_id != state.config.run_id
        || boot.as_deref() != state.config.boot()
        || !state.config.verify()
        || serde_json::to_vec(&result)
            .map_err(|_| "Invalid result")?
            .len()
            > LIMIT
    {
        return Err("Wrong renderer/result identity or bound".into());
    }
    state.complete(&request_id, result)
}
impl Bridge {
    fn complete(&self, request_id: &str, result: Value) -> Result<(), String> {
        let mut pending = self.pending.lock().map_err(|_| "Pending unavailable")?;
        if pending.as_ref().map(|(id, _)| id.as_str()) != Some(request_id) {
            return Err("Unknown/late/duplicate result".into());
        }
        pending
            .take()
            .ok_or("No pending result")?
            .1
            .try_send(result)
            .map_err(|_| "Expired result".into())
    }
}
pub fn start(app: &tauri::AppHandle, config: Config) -> Result<(), String> {
    if !config.verify() {
        return Err("Run authority changed".into());
    }
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, config.port))
        .map_err(|_| "Smoke endpoint occupied; no fallback")?;
    let state = Arc::new(Bridge {
        config,
        origin: Mutex::new(None),
        pending: Mutex::new(None),
        seen: Mutex::new(HashSet::new()),
    });
    app.manage(state.clone());
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
            let (status, result) = match read_request(&mut stream, &state.config) {
                Ok((path, body)) => handle(&app, &state, &path, &body),
                Err(error) => (403, json!({"ok":false,"error":error})),
            };
            let body = serde_json::to_vec(&result).unwrap_or_default();
            let header=format!("HTTP/1.1 {status} Result\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len());
            let _ = stream
                .write_all(header.as_bytes())
                .and_then(|_| stream.write_all(&body));
        }
    });
    Ok(())
}
fn read_request(stream: &mut TcpStream, config: &Config) -> Result<(String, Vec<u8>), String> {
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut data = Vec::new();
    loop {
        stream
            .set_read_timeout(Some(
                deadline
                    .checked_duration_since(Instant::now())
                    .ok_or("Read deadline")?,
            ))
            .map_err(|_| "Deadline unavailable")?;
        if data.len() >= LIMIT {
            return Err("Input bound".into());
        }
        let mut byte = [0];
        if stream.read(&mut byte).map_err(|_| "Read deadline")? == 0 {
            return Err("Incomplete header".into());
        }
        data.push(byte[0]);
        if data.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let text = std::str::from_utf8(&data).map_err(|_| "Invalid headers")?;
    let mut lines = text.split("\r\n");
    let first = lines.next().ok_or("Missing method")?;
    let mut headers = HashMap::new();
    for line in lines.filter(|l| !l.is_empty()) {
        let (key, value) = line.split_once(':').ok_or("Malformed header")?;
        if headers
            .insert(key.to_ascii_lowercase(), value.trim())
            .is_some()
        {
            return Err("Duplicate header".into());
        }
    }
    authorize(&headers, config)?;
    let path = match first {
        "GET /identity HTTP/1.1" => "/identity",
        "POST /command HTTP/1.1" => "/command",
        _ => return Err("Unknown route".into()),
    };
    let length: usize = headers
        .get("content-length")
        .unwrap_or(&"0")
        .parse()
        .map_err(|_| "Invalid length")?;
    if length > LIMIT - data.len()
        || headers.contains_key("transfer-encoding")
        || (path == "/command" && headers.get("content-type") != Some(&"application/json"))
        || (path == "/identity" && length != 0)
    {
        return Err("Invalid framing/size/type".into());
    }
    let mut body = vec![0; length];
    let mut offset = 0;
    while offset < length {
        stream
            .set_read_timeout(Some(
                deadline
                    .checked_duration_since(Instant::now())
                    .ok_or("Body deadline")?,
            ))
            .map_err(|_| "Deadline")?;
        let n = stream
            .read(&mut body[offset..])
            .map_err(|_| "Body deadline")?;
        if n == 0 {
            return Err("Incomplete body".into());
        }
        offset += n
    }
    Ok((path.into(), body))
}
fn authorize(headers: &HashMap<String, &str>, config: &Config) -> Result<(), String> {
    if headers.get("host").copied() != Some(format!("127.0.0.1:{}", config.port).as_str())
        || headers.get("authorization").copied()
            != Some(format!("Bearer {}", config.token).as_str())
        || headers.get("x-smoke-run").copied() != Some(config.run_id.as_str())
        || headers.contains_key("origin")
        || headers.contains_key("sec-fetch-site")
    {
        return Err("Host/origin/capability/run refused".into());
    }
    Ok(())
}
pub(crate) const DIAGNOSTIC: &str = "JSON.stringify({ready:document.readyState,bootstrap:typeof window.__trainerSmoke==='function',ipc:!!window.__TAURI_INTERNALS__,dashboard:!!document.querySelector('[aria-label=\"AI trainer dashboard\"]'),ordinaryContext:!!window.__trainerOrdinaryIsolated,maskActive:!!document.getElementById('trainer-smoke-sanitizer'),width:window.innerWidth,height:window.innerHeight})";
fn diagnostic_result(bytes: &[u8]) -> Value {
    #[derive(Deserialize, Serialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Diagnostic {
        ready: String,
        bootstrap: bool,
        ipc: bool,
        dashboard: bool,
        ordinary_context: bool,
        mask_active: bool,
        width: u32,
        height: u32,
    }
    match serde_json::from_slice::<Diagnostic>(bytes) {
        Ok(value)
            if ["loading", "interactive", "complete"].contains(&value.ready.as_str())
                && value.width <= 8192
                && value.height <= 8192 =>
        {
            serde_json::to_value(value).unwrap_or(json!({"evaluationFailed":true}))
        }
        _ => json!({"evaluationFailed":true}),
    }
}
#[cfg(target_os = "macos")]
fn renderer_diagnostic(app: &tauri::AppHandle) -> Value {
    use objc2::{class, msg_send, runtime::AnyObject};
    let Some(window) = app.get_webview_window("trainer") else {
        return json!({"window":false});
    };
    let (tx, rx) = mpsc::sync_channel(1);
    let script = std::ffi::CString::new(DIAGNOSTIC).expect("Fixed script without NUL");
    let queued = window.with_webview(move |webview| {
        let completion =
            block2::RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                // SAFETY: fixed native-owned script returns an NSString of bounded booleans;
                // WebKit invokes this callback with live objects on its main thread.
                let diagnostic = unsafe {
                    if !error.is_null() || result.is_null() {
                        json!({"evaluationFailed":true})
                    } else {
                        let bytes: *const std::ffi::c_char = msg_send![result, UTF8String];
                        if bytes.is_null() {
                            json!({"evaluationFailed":true})
                        } else {
                            let text = std::ffi::CStr::from_ptr(bytes).to_bytes();
                            if text.len() > 512 {
                                json!({"evaluationFailed":true})
                            } else {
                                diagnostic_result(text)
                            }
                        }
                    }
                };
                let _ = tx.try_send(diagnostic);
            });
        // SAFETY: this is Tauri's own WKWebView and a fixed internal diagnostic, never wire code.
        unsafe {
            let view = webview.inner().cast::<AnyObject>();
            let string: *mut AnyObject =
                msg_send![class!(NSString),stringWithUTF8String:script.as_ptr()];
            let _: () = msg_send![view,evaluateJavaScript:string,completionHandler:&*completion];
        }
    });
    if queued.is_err() {
        return json!({"window":false});
    }
    let mut diagnostic = rx
        .recv_timeout(Duration::from_secs(1))
        .unwrap_or(json!({"evaluationDeadline":true}));
    if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
        let logical = size.to_logical::<f64>(scale);
        if logical.width.is_finite()
            && logical.height.is_finite()
            && (0.0..=8192.0).contains(&logical.width)
            && (0.0..=8192.0).contains(&logical.height)
        {
            diagnostic["nativeWidth"] = json!(logical.width);
            diagnostic["nativeHeight"] = json!(logical.height);
        }
    }
    diagnostic
}
#[cfg(windows)]
fn renderer_diagnostic(app: &tauri::AppHandle) -> Value {
    let Some(window) = app.get_webview_window("trainer") else {
        return json!({"window":false});
    };
    let mut diagnostic = match crate::windows_webview::diagnostic(&window) {
        Ok(bytes) => diagnostic_result(&bytes),
        Err(_) => json!({"evaluationFailed":true}),
    };
    if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
        let logical = size.to_logical::<f64>(scale);
        if logical.width.is_finite()
            && logical.height.is_finite()
            && (0.0..=8192.0).contains(&logical.width)
            && (0.0..=8192.0).contains(&logical.height)
        {
            diagnostic["nativeWidth"] = json!(logical.width);
            diagnostic["nativeHeight"] = json!(logical.height);
        }
    }
    diagnostic
}
fn viewport_dimensions(preset: &str) -> Option<(u32, u32)> {
    let width = match preset {
        "wide" | "wide-short" => 1280,
        "medium" => 1024,
        "narrow" | "narrow-short" => 420,
        _ => return None,
    };
    let height = if preset.ends_with("-short") { 600 } else { 850 };
    Some((width, height))
}
fn viewport_size(diagnostic: &Value, preset: &str) -> Option<tauri::LogicalSize<f64>> {
    let (width, height) = viewport_dimensions(preset)?;
    sized_viewport(diagnostic, f64::from(width), f64::from(height))
}
fn sized_viewport(diagnostic: &Value, width: f64, height: f64) -> Option<tauri::LogicalSize<f64>> {
    let dx = diagnostic["nativeWidth"].as_f64()? - diagnostic["width"].as_f64()?;
    let dy = diagnostic["nativeHeight"].as_f64()? - diagnostic["height"].as_f64()?;
    if !(0.0..=64.0).contains(&dx) || !(0.0..=64.0).contains(&dy) {
        return None;
    }
    Some(tauri::LogicalSize::new(width + dx, height + dy))
}
fn exact_keys(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .map(|o| o.len() == keys.len() && keys.iter().all(|key| o.contains_key(*key)))
        .unwrap_or(false)
}
#[cfg(debug_assertions)]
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
#[cfg(debug_assertions)]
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
#[cfg(debug_assertions)]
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
#[cfg(debug_assertions)]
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
fn safe_debug_observation(value: &Value) -> bool {
    if value["available"] == false {
        return exact_keys(value, &["available"]);
    }
    let booleans = [
        "available",
        "open",
        "summaryVisible",
        "nativeMarker",
        "focused",
        "focusVisible",
        "focusMatches",
        "documentFocused",
        "nativeKeyReceived",
        "warningVisible",
    ];
    let arrays = ["innerOpen", "previewsVisible", "bodiesVisible"];
    let mut keys = booleans.to_vec();
    keys.extend(arrays);
    exact_keys(value, &keys)
        && value["available"] == true
        && booleans.iter().all(|key| value[*key].is_boolean())
        && arrays.iter().all(|key| {
            value[*key]
                .as_array()
                .map(|items| items.len() <= 128 && items.iter().all(Value::is_boolean))
                .unwrap_or(false)
        })
        && arrays.iter().all(|key| {
            value[*key].as_array().map(Vec::len) == value["innerOpen"].as_array().map(Vec::len)
        })
}
fn safe_result(command: &Command, value: &Value, ordinary: bool) -> bool {
    if value["ok"] == false {
        return (exact_keys(value, &["ok", "error"])
            && (value["error"] == "Rendered command refused or failed"
                || (matches!(
                    command,
                    Command::Memory { .. }
                        | Command::CaptureView { .. }
                        | Command::InspectView { .. }
                ) && [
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
                .any(|stage| value["error"] == format!("Memory action failed at {stage}")))
                || (matches!(command, Command::Conversation { .. })
                    && [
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
                    .any(|stage| {
                        value["error"] == format!("Conversation action failed at {stage}")
                    }))))
            || (command.is_assertion()
                && exact_keys(value, &["ok", "matches"])
                && value["matches"] == false);
    }
    if value["ok"] != true {
        return false;
    }
    match command {
        Command::Observe {} => {
            let strings = |key: &str, choices: &[&str], max: usize| {
                value[key]
                    .as_array()
                    .map(|a| {
                        a.len() <= max
                            && a.iter()
                                .all(|v| v.as_str().map(|s| choices.contains(&s)).unwrap_or(false))
                    })
                    .unwrap_or(false)
            };
            let mut keys = vec![
                "ok",
                "dashboard",
                "hydrated",
                "navigation",
                "headings",
                "profileReady",
                "profileSaved",
                "view",
            ];
            if let Some(ready) = value.get("tablesReady") {
                if !ordinary || !ready.is_boolean() {
                    return false;
                }
                keys.push("tablesReady");
            }
            if let Some(debug) = value.get("llmDebug") {
                if ordinary || !safe_debug_observation(debug) {
                    return false;
                }
                keys.push("llmDebug");
            }
            if let Some(mode) = value.get("healthMode") {
                let health = [
                    "healthMode",
                    "healthReady",
                    "healthMissingRecord",
                    "healthPartialRecord",
                    "healthPreviousEnabled",
                    "healthNextEnabled",
                    "healthLatestEnabled",
                ];
                if ordinary
                    || !(mode.is_null()
                        || mode
                            .as_str()
                            .map(|s| ["daily", "weekly", "monthly"].contains(&s))
                            .unwrap_or(false))
                    || !health[1..].iter().all(|key| value[*key].is_boolean())
                {
                    return false;
                }
                keys.extend(health);
            }
            exact_keys(value, &keys)
                && ["dashboard", "hydrated", "profileReady", "profileSaved"]
                    .iter()
                    .all(|k| value[*k].is_boolean())
                && strings(
                    "navigation",
                    &[
                        "Activities",
                        "Health",
                        "Plan",
                        "Sync",
                        "Profile & data",
                        "Back to chat",
                    ],
                    9,
                )
                && strings(
                    "headings",
                    &[
                        "Outbeat",
                        "Activities",
                        "Daily health",
                        "Health",
                        "Plan",
                        "Sync",
                        "Profile & data",
                    ],
                    9,
                )
                && value["view"]
                    .as_str()
                    .map(|v| {
                        [
                            "Trainer",
                            "Memory",
                            "Activities",
                            "Health",
                            "Plan",
                            "Sync",
                            "Profile & data",
                        ]
                        .contains(&v)
                    })
                    .unwrap_or(false)
        }
        Command::About { .. } | Command::HistorySettings { .. } => false,
        Command::Sync { .. } => {
            let keys = [
                "ok",
                "running",
                "paused",
                "completed",
                "failed",
                "startEnabled",
                "cancelEnabled",
                "progressStarted",
            ];
            exact_keys(value, &keys) && keys.iter().all(|key| value[*key].is_boolean())
        }
        Command::Click { target } => {
            exact_keys(value, &["ok", "action", "trustedInput"])
                && value["action"].as_str() == Some(target)
                && value["trustedInput"] == false
        }
        Command::Input { .. } => {
            exact_keys(value, &["ok", "action", "trustedInput"])
                && value["action"] == "Goals input"
                && value["trustedInput"] == false
        }
        Command::Assert { .. } => exact_keys(value, &["ok", "matches"]) && value["matches"] == true,
        Command::Capture {} => {
            exact_keys(value, &["ok", "boundary"])
                && value["boundary"] == "sanitized actual Profile Goals subtree"
        }
        #[cfg(debug_assertions)]
        Command::CaptureDebug {} => {
            !ordinary
                && exact_keys(value, &["ok", "boundary"])
                && value["boundary"] == "sanitized actual synthetic LLM disclosure subtree"
        }
        #[cfg(debug_assertions)]
        Command::DebugKey { .. } => {
            !ordinary
                && exact_keys(value, &["ok", "readyForNativeKey"])
                && value["readyForNativeKey"] == true
        }
        #[cfg(debug_assertions)]
        Command::Settings { .. } => false,
        #[cfg(debug_assertions)]
        Command::Health { action } => {
            !ordinary
                && match action {
                    HealthAction::RememberRange => {
                        exact_keys(value, &["ok", "remembered"]) && value["remembered"] == true
                    }
                    HealthAction::AssertRange => {
                        exact_keys(value, &["ok", "matches"]) && value["matches"] == true
                    }
                    HealthAction::CaptureWide | HealthAction::CaptureNarrow => {
                        value["boundary"]
                            == "geometry-preserving masked actual Daily Health comparison"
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
        #[cfg(debug_assertions)]
        Command::Supplement { action } => {
            !ordinary
                && match action {
                    SupplementAction::CaptureWide | SupplementAction::CaptureNarrow => {
                        exact_keys(value, &["ok", "boundary"])
                            && value["boundary"]
                                == "sanitized actual additional-Garmin evidence subtree"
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
        Command::Conversation { action } => {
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
        Command::Memory { action } => {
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
        Command::Tables { surface, edge } => {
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
        Command::Composer { action } => {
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
        Command::WeeklyKpis { action } => {
            let booleans = [
                "ready",
                "storageErrorVisible",
                "progress",
                "aboveHundred",
                "unknown",
                "gaps",
                "contained",
                "allCharts",
                "chartsSized",
                "rangeCorrect",
                "continuity",
                "notesCorrect",
                "bottomVisible",
            ];
            let geometry = [
                "viewportHeight",
                "paneHeight",
                "paneScrollHeight",
                "paneScrollTop",
                "lastChartBottom",
                "paneBottom",
            ];
            let mut keys = vec!["ok", "action", "trustedInput"];
            keys.extend(booleans);
            keys.extend(geometry);
            ordinary
                && exact_keys(value, &keys)
                && value["action"].as_str() == Some(action)
                && value["trustedInput"] == false
                && booleans.iter().all(|key| value[*key].is_boolean())
                && geometry.iter().all(|key| {
                    value[*key]
                        .as_f64()
                        .is_some_and(|v| v.is_finite() && (-100000.0..=100000.0).contains(&v))
                })
        }
        Command::TitleMemory { action } => {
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
        Command::ActivityLabels { action } => {
            let booleans = ["choicesReady", "ready", "contained"];
            let mut keys = vec!["ok", "action", "trustedInput"];
            keys.extend(booleans);
            ordinary
                && exact_keys(value, &keys)
                && value["action"].as_str() == Some(action)
                && value["trustedInput"] == false
                && booleans.iter().all(|key| value[*key].is_boolean())
        }
        Command::SnowRuns { action } => {
            let booleans = [
                "choicesReady",
                "ready",
                "contained",
                "scrollable",
                "edgeReached",
                "headerVisible",
            ];
            let mut keys = vec!["ok", "action", "trustedInput"];
            keys.extend(booleans);
            ordinary
                && exact_keys(value, &keys)
                && value["action"].as_str() == Some(action)
                && value["trustedInput"] == false
                && booleans.iter().all(|key| value[*key].is_boolean())
        }
        Command::Terrain { action } => {
            let geometry = ["viewportWidth", "contentWidth", "tableWidth", "gapPixels"];
            let booleans = [
                "gridValues",
                "tuningDefault",
                "tuned",
                "tuningVisible",
                "singleLine",
                "gapVisible",
                "edgeReached",
                "choicesReady",
                "ready",
                "selected",
                "highlighted",
                "compact",
                "partial",
                "capped",
                "contained",
                "paragraphVisible",
                "headerVisible",
            ];
            let mut keys = vec!["ok", "action", "trustedInput"];
            keys.extend(booleans);
            keys.extend(geometry);
            ordinary
                && exact_keys(value, &keys)
                && value["action"].as_str() == Some(action)
                && value["trustedInput"] == false
                && booleans.iter().all(|key| value[*key].is_boolean())
                && geometry
                    .iter()
                    .all(|key| value[*key].as_u64().is_some_and(|n| n <= 100_000))
        }
        Command::WindowGeometry { .. } => false,
        Command::PresentNaming {} => ordinary && exact_keys(value, &["ok"]),
        Command::Demo { step } => ordinary && step.safe_result(value),
        Command::SetViewport { preset } => {
            exact_keys(value, &["ok", "preset"]) && value["preset"].as_str() == Some(preset)
        }
        Command::CaptureView { view, preset } | Command::InspectView { view, preset } => {
            exact_keys(value, &["ok", "view", "preset", "boundary"])
                && value["view"].as_str() == Some(view)
                && value["preset"].as_str() == Some(preset)
                && value["boundary"] == "geometry-preserving redacted own-WebView"
        }
    }
}
fn runtime_ready(app: &tauri::AppHandle) -> bool {
    let runtime = app.state::<crate::Runtime>();
    let ready = !runtime.quitting.load(std::sync::atomic::Ordering::SeqCst)
        && runtime
            .service
            .try_lock()
            .map(|service| service.is_some())
            .unwrap_or(false);
    ready
}
fn handle(app: &tauri::AppHandle, state: &Arc<Bridge>, path: &str, body: &[u8]) -> (u16, Value) {
    if !state.config.verify() {
        return (403, json!({"ok":false,"error":"Run authority changed"}));
    }
    if path == "/identity" {
        return (
            200,
            json!({"schemaVersion":1,"runId":state.config.run_id,"source":state.config.source,"appIdentity":app.config().identifier,"pid":std::process::id(),"backendPid":app.state::<crate::Runtime>().service.try_lock().ok().and_then(|guard| guard.as_ref().map(|service| service.pid())),"origin":*state.origin.lock().unwrap(),"database":state.config.root.join("trainer.sqlite"),"buildMode":if cfg!(debug_assertions){"debug"}else{"release"},"artifactKind":if state.config.ordinary.is_some(){"ordinary"}else{"debug"},"launchMode":"isolated","controlContract":crate::isolated_run::CONTRACT,"boot":state.config.boot(),"artifactInventoryHash":state.config.ordinary.as_ref().map(|a| &a.descriptor.artifact_inventory_hash),"buildSourceFingerprint":state.config.ordinary.as_ref().map(|a| &a.descriptor.build_source_fingerprint),"buildContext":state.config.ordinary.as_ref().map(|a| &a.descriptor.build_context),"runtimeReady":runtime_ready(app),"providerSourceUnchanged":app.try_state::<std::sync::Arc<crate::isolated_run::Admission>>().map(|run| run.provider_source_unchanged()).unwrap_or(false),"rendererDiagnostic":renderer_diagnostic(app)}),
        );
    }
    let request: Request = match serde_json::from_slice(body) {
        Ok(r) => r,
        Err(_) => return (400, json!({"ok":false,"error":"Malformed closed command"})),
    };
    if !request.command.valid()
        || !state.config.permits(&request.command)
        || request.expected_boot.as_deref() != state.config.boot()
        || request.expected_run_id != state.config.run_id
        || uuid::Uuid::parse_str(&request.request_id).is_err()
    {
        return (
            400,
            json!({"ok":false,"error":"Invalid command/run/request"}),
        );
    }
    let mut seen = state.seen.lock().unwrap();
    if seen.len() >= 4096 || !seen.insert(request.request_id.clone()) {
        return (
            409,
            json!({"ok":false,"error":"Duplicate/run request limit"}),
        );
    }
    drop(seen);
    if let Command::About { action } = request.command {
        let result = crate::about_smoke::execute(app, action, &request.request_id);
        return match result {
            Ok(value) => (200, json!({"requestId":request.request_id,"result":value})),
            Err(error) => (
                409,
                json!({"requestId":request.request_id,"result":{"ok":false,"error":error}}),
            ),
        };
    }
    if let Command::HistorySettings { action } = request.command {
        let result = crate::history_setup::execute(app, action);
        let (status, value) = match result {
            Ok(value) => (if value["ok"] == true { 200 } else { 409 }, value),
            Err(error) => (409, json!({"ok":false,"error":error})),
        };
        return (
            status,
            json!({"requestId":request.request_id,"result":value}),
        );
    }
    #[cfg(debug_assertions)]
    if let Command::Settings { action } = request.command {
        let Some(config) = app.try_state::<crate::smoke_config::Config>() else {
            return (
                403,
                json!({"ok":false,"error":"No admitted debug Settings owner"}),
            );
        };
        if state.config.ordinary.is_some()
            || config.run_id != state.config.run_id
            || config.root != state.config.root
        {
            return (
                403,
                json!({"ok":false,"error":"Wrong debug Settings owner"}),
            );
        }
        let result = crate::setup_smoke::execute(app, &config, action);
        let (status, result) = match result {
            Ok(value) => (if value["ok"] == true { 200 } else { 409 }, value),
            Err(error) => (409, json!({"ok":false,"error":error})),
        };
        return (
            status,
            json!({"requestId":request.request_id,"result":result}),
        );
    }
    let Some(window) = app.get_webview_window("trainer") else {
        return (503, json!({"ok":false,"error":"Renderer unavailable"}));
    };
    #[cfg(target_os = "macos")]
    if matches!(request.command, Command::PresentNaming {}) {
        let (tx, rx) = mpsc::sync_channel(1);
        let handle = app.clone();
        if app
            .run_on_main_thread(move || {
                let result = handle
                    .set_activation_policy(tauri::ActivationPolicy::Regular)
                    .and_then(|()| window.show())
                    .and_then(|()| window.set_focus());
                let _ = tx.send(result.is_ok());
            })
            .is_err()
        {
            return (
                409,
                json!({"ok":false,"error":"Owned presentation unavailable"}),
            );
        }
        return match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(true) => (
                200,
                json!({"requestId":request.request_id,"result":{"ok":true}}),
            ),
            _ => (
                409,
                json!({"ok":false,"error":"Owned presentation incomplete; effect unknown"}),
            ),
        };
    }
    #[cfg(target_os = "macos")]
    if let Command::WindowGeometry { action } = &request.command {
        let arrange = matches!(action, GeometryAction::Arrange);
        let (tx, rx) = mpsc::sync_channel(1);
        let handle = app.clone();
        if app
            .run_on_main_thread(move || {
                let _ = tx.send(crate::window_geometry::smoke(&handle, arrange));
            })
            .is_err()
        {
            return (
                409,
                json!({"ok":false,"error":"Owned geometry dispatch unavailable"}),
            );
        }
        return match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(result)) => (200, json!({"requestId":request.request_id,"result":result})),
            _ => (
                409,
                json!({"ok":false,"error":"Owned geometry incomplete; effect unknown"}),
            ),
        };
    }
    let requested_size = match &request.command {
        Command::SetViewport { preset } => Some(viewport_size(&renderer_diagnostic(app), preset)),
        Command::Demo {
            step: demo_scene::Step::Viewport { width, height },
        } => Some(sized_viewport(
            &renderer_diagnostic(app),
            f64::from(*width),
            f64::from(*height),
        )),
        _ => None,
    };
    if let Some(size) = requested_size {
        let Some(size) = size else {
            return (
                409,
                json!({"ok":false,"error":"Bounded native viewport insets unavailable"}),
            );
        };
        #[cfg(target_os = "macos")]
        crate::window_geometry::suspend(app);
        #[cfg(target_os = "macos")]
        if let Command::SetViewport { preset } = &request.command {
            let Ok(previous) = window.inner_size() else {
                return (
                    409,
                    json!({"ok":false,"error":"Owned viewport unavailable"}),
                );
            };
            let ready = window
                .set_size(size)
                .map_err(|_| "Viewport unavailable".to_owned())
                .and_then(|()| capture::wait_for_viewport(&window, viewport_dimensions(preset)));
            let error = match ready {
                Ok(()) => {
                    return (
                        200,
                        json!({"requestId":request.request_id,"result":{"ok":true,"preset":preset}}),
                    )
                }
                Err(error) => error,
            };
            let _ = window.eval("window.__trainerSmokeRestore && window.__trainerSmokeRestore()");
            let error = if window.set_size(previous).is_ok() {
                error
            } else {
                "Capture viewport restoration refused".into()
            };
            return (
                409,
                json!({"requestId":request.request_id,"result":{"ok":false,"error":error}}),
            );
        }
        if window.set_size(size).is_err() {
            return (409, json!({"ok":false,"error":"Viewport unavailable"}));
        }
    }
    #[cfg(debug_assertions)]
    let capture_resize = if matches!(
        &request.command,
        Command::Health {
            action: HealthAction::CaptureWide | HealthAction::CaptureNarrow,
        } | Command::Supplement {
            action: SupplementAction::CaptureWide | SupplementAction::CaptureNarrow,
        }
    ) {
        let width = if matches!(
            request.command,
            Command::Health {
                action: HealthAction::CaptureWide
            } | Command::Supplement {
                action: SupplementAction::CaptureWide
            }
        ) {
            1280
        } else {
            420
        };
        Some((width, 900))
    } else {
        None
    };
    #[cfg(not(debug_assertions))]
    let capture_resize = None;
    let capturing = request.command.is_capture();
    let inspecting = matches!(request.command, Command::InspectView { .. });
    let masked = capturing && !request.command.unmasked_demo_snapshot();
    let mut previous = None;
    let ready = (|| {
        if let Some(size) = capture_resize {
            previous = Some(
                window
                    .inner_size()
                    .map_err(|_| "Owned viewport unavailable")?,
            );
            #[cfg(target_os = "macos")]
            crate::window_geometry::suspend(app);
            capture::resize_and_wait(
                &window,
                size,
                "Owned viewport resize failed; effect unknown",
            )?;
        } else if masked || inspecting {
            let target = match &request.command {
                Command::CaptureView { preset, .. } | Command::InspectView { preset, .. } => {
                    viewport_dimensions(preset)
                }
                _ => None,
            };
            capture::wait_for_viewport(&window, target)?;
        }
        Ok::<(), String>(())
    })();
    if let Err(error) = ready {
        let _ = window.eval("window.__trainerSmokeRestore && window.__trainerSmokeRestore()");
        if let Some(size) = previous {
            if window.set_size(size).is_err() {
                return (
                    409,
                    json!({"requestId":request.request_id,"result":{"ok":false,"error":"Capture viewport restoration refused"}}),
                );
            }
        }
        return (
            409,
            json!({"requestId":request.request_id,"result":{"ok":false,"error":error}}),
        );
    }
    let (tx, rx) = mpsc::sync_channel(1);
    *state.pending.lock().unwrap() = Some((request.request_id.clone(), tx));
    let script = format!(
        "window.__trainerSmoke && window.__trainerSmoke({})",
        serde_json::to_string(&request).unwrap()
    );
    let result = if window.eval(&script).is_err() {
        Err("Renderer unavailable")
    } else {
        rx.recv_timeout(Duration::from_secs(5))
            .map_err(|_| "Renderer deadline: effect unknown; inspect before further mutation")
    };
    state.pending.lock().unwrap().take();
    let result = result.and_then(|value| {
        if safe_result(&request.command, &value, state.config.ordinary.is_some()) {
            Ok(value)
        } else {
            Err("Closed renderer result schema refused")
        }
    });
    let mut captured = None;
    let mut response = match result {
        Err(error) => (
            504,
            json!({"requestId":request.request_id,"result":{"ok":false,"error":error}}),
        ),
        Ok(mut result) => {
            if matches!(&request.command, Command::Memory { action } if action == "native-copy") {
                result = if result["ok"] == true
                    && result["editing"] == true
                    && result["loaded"] == true
                    && state.config.ordinary.is_some()
                {
                    match memory_edit_probe::copy_authored_summary(&window, &state.config.run_id) {
                        Ok(()) => {
                            json!({"ok":true,"nativeResponder":true,"exactAuthoredCopy":true,"hardwareInput":false})
                        }
                        Err(error) => json!({"ok":false,"error":error}),
                    }
                } else {
                    json!({"ok":false,"error":"Authored editor admission refused; no native copy dispatched"})
                };
            }
            #[cfg(debug_assertions)]
            if let Command::DebugKey { key } = &request.command {
                result = if result["ok"] == true && result["readyForNativeKey"] == true {
                    match input::disclosure_key(&window, key) {
                        Ok(()) => json!({"ok":true,"nativeLocalEvent":true,"hardwareInput":false}),
                        Err(error) => json!({"ok":false,"error":error}),
                    }
                } else {
                    json!({"ok":false,"error":"Disclosure focus refused; no key dispatched"})
                };
            }
            if result["ok"] == true && capturing {
                let boundary = request.command.boundary(state.config.ordinary.is_some());
                let png = if request.command.unmasked_demo_snapshot()
                    && renderer_diagnostic(app)["maskActive"] != false
                {
                    Err("Unmasked demo requires a mask-free renderer".into())
                } else if masked {
                    capture::masked_png(&window)
                } else {
                    capture::png(&window)
                };
                result = match png {
                    Ok(bytes) => {
                        captured = Some(bytes);
                        let mut capture_result = json!({"ok":true,"boundary":boundary});
                        if let Some(styles) = result.get("maskedText") {
                            capture_result["maskedText"] = styles.clone();
                        }
                        capture_result
                    }
                    Err(error) => json!({"ok":false,"error":error}),
                };
            }
            (
                if result["ok"] == true { 200 } else { 409 },
                json!({"requestId":request.request_id,"result":result}),
            )
        }
    };
    if capturing || inspecting {
        let restored = window
            .eval("window.__trainerSmokeRestore && window.__trainerSmokeRestore()")
            .is_ok()
            && renderer_diagnostic(app)["maskActive"] == false;
        let publication = if !restored {
            Err("Capture mask restoration unconfirmed".to_owned())
        } else if let Some(bytes) = captured {
            capture::publish(
                &state.config.root.join("screenshots"),
                &request.request_id,
                &bytes,
            )
            .map(Some)
        } else {
            Ok(None)
        };
        match publication {
            Ok(Some(path)) => response.1["result"]["capture"] = json!(path),
            Ok(None) => {}
            Err(error) => {
                response = (
                    409,
                    json!({"requestId":request.request_id,"result":{"ok":false,"error":error}}),
                )
            }
        }
    }
    response
}
#[cfg(test)]
mod tests {
    #[test]
    fn about_actions_are_closed_and_never_accept_renderer_callbacks() {
        for action in [
            "open",
            "observe",
            "capture",
            "close",
            "escape",
            "repository",
            "licence",
        ] {
            let command: super::Command =
                serde_json::from_value(serde_json::json!({"type":"about","action":action}))
                    .unwrap();
            assert!(command.valid());
            assert!(!super::safe_result(
                &command,
                &serde_json::json!({"ok":true}),
                true
            ));
        }
        for value in [
            serde_json::json!({"type":"about","action":"eval"}),
            serde_json::json!({"type":"about","action":"open","url":"https://evil.invalid"}),
            serde_json::json!({"type":"about","action":"capture","path":"/tmp/other"}),
        ] {
            assert!(serde_json::from_value::<super::Command>(value).is_err());
        }
    }
    use super::*;
    fn safe_result(command: &Command, value: &Value) -> bool {
        super::safe_result(command, value, false)
    }
    #[test]
    fn geometry_is_finite_ordinary_only_and_has_no_caller_dimensions() {
        let debug = Config {
            run_id: "test".into(),
            token: "test".into(),
            root: "/missing".into(),
            source: "test".into(),
            port: 1,
            ordinary: None,
        };
        for action in ["observe", "arrange"] {
            let command: Command =
                serde_json::from_value(json!({"type":"windowGeometry","action":action})).unwrap();
            assert!(command.valid());
            assert!(!debug.permits(&command));
        }
        for value in [
            json!({"type":"windowGeometry","action":"resize"}),
            json!({"type":"windowGeometry","action":"arrange","width":900}),
            json!({"type":"windowGeometry","action":"observe","path":"private"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        let native: Command = serde_json::from_value(
            json!({"type":"captureView","view":"trainer","preset":"native"}),
        )
        .unwrap();
        assert!(native.valid());
        let foreign: Command = serde_json::from_value(
            json!({"type":"captureView","view":"profile","preset":"native"}),
        )
        .unwrap();
        assert!(!foreign.valid());
    }
    #[test]
    fn sync_and_history_results_do_not_accept_private_or_generic_controls() {
        let baseline = Config {
            run_id: uuid::Uuid::new_v4().to_string(),
            token: "a".repeat(64),
            root: std::path::PathBuf::from("/nonexistent-test-only"),
            source: "b".repeat(64),
            port: 12345,
            ordinary: None,
        };
        assert!(!baseline.permits(&Command::Sync {
            action: SyncAction::Start
        }));
        assert!(!baseline.permits(&Command::HistorySettings {
            action: crate::history_setup::Action::Open
        }));
        for value in [
            json!({"type":"sync","action":"auth"}),
            json!({"type":"sync","action":"start","budget":9999}),
            json!({"type":"historySettings","action":"input"}),
            json!({"type":"historySettings","action":"legacyLimit","value":"2020-01-01"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        let cmd = Command::Sync {
            action: SyncAction::Observe,
        };
        let mut result = json!({"ok":true,"running":false,"paused":false,"completed":false,"failed":false,"startEnabled":true,"cancelEnabled":false,"progressStarted":false});
        assert!(super::safe_result(&cmd, &result, true));
        result["rawProgress"] = json!("copied private payload");
        assert!(!super::safe_result(&cmd, &result, true));
        assert!(!super::safe_result(
            &Command::HistorySettings {
                action: crate::history_setup::Action::Observe
            },
            &json!({"ok":true}),
            true
        ));
    }
    #[test]
    fn closed_commands_reject_privileges_and_private_targets() {
        for value in [
            json!({"type":"eval","code":"1"}),
            json!({"type":"capture","path":"/tmp/x"}),
            json!({"type":"observe","selector":"body"}),
            json!({"type":"settings","action":"auth"}),
            json!({"type":"settings","action":"connect","value":"secret"}),
            json!({"type":"settings","action":"captureIntro","selector":"body"}),
            json!({"type":"settings","action":"captureIntro","value":"secret"}),
            json!({"type":"health","action":"eval"}),
            json!({"type":"health","action":"capture-wide","width":800}),
            json!({"type":"health","action":"remember-range","date":"2026-01-01"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err())
        }
        for target in [
            "Password",
            "Email",
            "Garmin sign-in",
            "Delete Garmin",
            "Verify connector",
            "Force refresh detail",
            "Trainer model",
            "Data & settings",
            "Close settings",
        ] {
            assert!(!Command::Click {
                target: target.into()
            }
            .valid())
        }
        for action in [
            "daily",
            "weekly",
            "monthly",
            "previous",
            "next",
            "latest",
            "remember-range",
            "assert-range",
            "calories",
            "sleep",
            "capture-wide",
            "capture-narrow",
        ] {
            assert!(
                serde_json::from_value::<Command>(json!({"type":"health", "action":action}))
                    .unwrap()
                    .valid()
            );
        }
        for target in [
            "Profile & data",
            "Close Profile & data",
            "LLM debug traces",
            "First LLM trace",
        ] {
            assert!(Command::Click {
                target: target.into()
            }
            .valid());
        }
        for key in ["Enter", "Space"] {
            assert!(Command::DebugKey { key: key.into() }.valid());
        }
        for key in ["Tab", "Escape", "a", "Meta+Q"] {
            assert!(!Command::DebugKey { key: key.into() }.valid());
        }
        for value in [
            json!({"type":"debugKey","key":"Enter","target":"Password"}),
            json!({"type":"captureDebug","selector":"body"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        assert!(!Command::Input {
            target: "Goals".into(),
            value: "private text".into()
        }
        .valid());
    }
    #[test]
    fn debug_observations_are_closed_bounded_and_unavailable_to_ordinary() {
        assert!(safe_debug_observation(&json!({"available":false})));
        assert!(!safe_debug_observation(
            &json!({"available":false,"private":"copied text"})
        ));
        let mut observation = json!({"ok":true,"dashboard":true,"hydrated":true,"navigation":[],"headings":[],"profileReady":false,"profileSaved":false,"view":"Trainer","llmDebug":{"available":false}});
        assert!(super::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        assert!(!super::safe_result(
            &Command::Observe {},
            &observation,
            true
        ));
        observation["llmDebug"] = json!({"available":true,"open":false,"summaryVisible":true,"nativeMarker":true,"focused":false,"focusVisible":false,"focusMatches":false,"documentFocused":false,"nativeKeyReceived":false,"warningVisible":false,"innerOpen":[false,false],"previewsVisible":[false,false],"bodiesVisible":[false,false]});
        assert!(super::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        observation["llmDebug"]["innerOpen"] = json!(["private text"]);
        assert!(!super::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        assert!(!super::safe_result(
            &Command::DebugKey {
                key: "Enter".into()
            },
            &json!({"ok":true,"readyForNativeKey":true}),
            true
        ));
    }
    #[test]
    fn debug_supplement_commands_stay_closed_debug_only_and_never_reach_ordinary() {
        for action in [
            "health-hrv",
            "health-sleep",
            "health-stress",
            "health-battery",
            "health-vo2",
            "activity-summary",
            "activity-laps",
            "activity-laps-end",
            "activity-snow",
            "capture-wide",
            "capture-narrow",
        ] {
            let command: Command =
                serde_json::from_value(json!({"type":"supplement","action":action})).unwrap();
            assert!(command.valid());
            let result = if action.starts_with("capture") {
                json!({"ok":true,"boundary":"sanitized actual additional-Garmin evidence subtree"})
            } else {
                json!({"ok":true,"action":action,"trustedInput":false})
            };
            assert!(super::safe_result(&command, &result, false));
            assert!(!super::safe_result(&command, &result, true));
            let mut leaked = result.clone();
            leaked["value"] = json!("private");
            assert!(!super::safe_result(&command, &leaked, false));
        }
        for bad in [
            json!({"type":"supplement","action":"eval"}),
            json!({"type":"supplement","action":"health-hrv","date":"2026-01-01"}),
            json!({"type":"supplement","action":"capture-wide","width":800}),
        ] {
            assert!(serde_json::from_value::<Command>(bad).is_err());
        }
        let capture = Command::Supplement {
            action: SupplementAction::CaptureNarrow,
        };
        assert!(capture.is_capture());
        let select = Command::Supplement {
            action: SupplementAction::HealthStress,
        };
        assert!(!select.is_capture());
        let echo = json!({"ok":true,"action":"health-hrv","trustedInput":false});
        assert!(!super::safe_result(&select, &echo, false));
    }
    #[test]
    fn debug_health_shapes_stay_closed_and_never_expand_ordinary_results() {
        let capture = Command::Health {
            action: HealthAction::CaptureWide,
        };
        assert!(capture.is_capture());
        assert!(super::safe_result(
            &capture,
            &json!({"ok":true,"boundary":"geometry-preserving masked actual Daily Health comparison"}),
            false
        ));
        assert!(!super::safe_result(
            &capture,
            &json!({"ok":true,"boundary":"geometry-preserving masked actual Daily Health comparison"}),
            true
        ));
        assert!(super::safe_result(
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
        assert!(super::safe_result(
            &Command::Observe {},
            &observation,
            false
        ));
        assert!(!super::safe_result(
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
        assert!(!super::safe_result(&capture, &result, true));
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
    #[test]
    fn viewport_preserves_exact_client_size_and_bounds_native_insets() {
        let current = json!({"width":1280,"height":818,"nativeWidth":1280.0,"nativeHeight":850.0});
        let wide = viewport_size(&current, "wide").unwrap();
        assert_eq!((wide.width, wide.height), (1280.0, 882.0));
        let medium = viewport_size(&current, "medium").unwrap();
        assert_eq!((medium.width, medium.height), (1024.0, 882.0));
        let narrow = viewport_size(&current, "narrow").unwrap();
        assert_eq!((narrow.width, narrow.height), (420.0, 882.0));
        let short = viewport_size(&current, "narrow-short").unwrap();
        assert_eq!((short.width, short.height), (420.0, 632.0));
        assert!(Command::CaptureView {
            view: "weeklyKpis".into(),
            preset: "wide-short".into()
        }
        .valid());
        for view in ["composer", "ordinary-chat"] {
            for preset in ["wide-short", "narrow-short"] {
                assert!(Command::CaptureView {
                    view: view.into(),
                    preset: preset.into(),
                }
                .valid());
            }
        }
        assert!(!Command::CaptureView {
            view: "trainer".into(),
            preset: "wide-short".into()
        }
        .valid());
        assert!(viewport_size(&current, "arbitrary").is_none());
        assert!(viewport_size(
            &json!({"width":1280,"height":100,"nativeWidth":1280.0,"nativeHeight":850.0}),
            "wide"
        )
        .is_none());
    }
    #[test]
    fn fixed_diagnostics_never_forward_arbitrary_renderer_json() {
        let value = json!({"ready":"complete","bootstrap":true,"ipc":true,"dashboard":true,"ordinaryContext":true,"maskActive":false,"width":1280,"height":850});
        assert_eq!(
            diagnostic_result(&serde_json::to_vec(&value).unwrap()),
            value
        );
        for changed in [
            json!({"private":"secret"}),
            json!({"ready":"copied text","bootstrap":true,"ipc":true,"dashboard":true,"ordinaryContext":true,"width":1280,"height":850}),
            json!({"ready":"complete","bootstrap":true,"ipc":true,"dashboard":true,"ordinaryContext":true,"width":99999,"height":850}),
        ] {
            assert_eq!(
                diagnostic_result(&serde_json::to_vec(&changed).unwrap()),
                json!({"evaluationFailed":true})
            );
        }
    }
    #[test]
    fn results_are_closed_and_command_bound_not_arbitrary_renderer_json() {
        let observe = Command::Observe {};
        let valid = json!({"ok":true,"dashboard":true,"hydrated":true,"navigation":["Sync"],"headings":["Sync"],"profileReady":false,"profileSaved":false,"view":"Sync"});
        assert!(safe_result(&observe, &valid));
        for changed in [
            json!({"ok":true,"private":"copied text"}),
            json!({"ok":false,"error":"private exception"}),
            json!({"ok":true,"action":"Garmin sign-in","trustedInput":false}),
        ] {
            assert!(!safe_result(&observe, &changed));
        }
        let mut copied_heading = valid.clone();
        copied_heading["headings"] = json!(["copied private heading"]);
        assert!(!safe_result(&observe, &copied_heading));
        let mut extra = valid;
        extra["private"] = json!("secret");
        assert!(!safe_result(&observe, &extra));
        assert!(safe_result(
            &Command::Assert {
                target: "Goals".into(),
                value: "T0231-smoke-unit".into()
            },
            &json!({"ok":false,"matches":false})
        ));
        assert!(!safe_result(
            &Command::Input {
                target: "Goals".into(),
                value: "T0231-smoke-unit".into()
            },
            &json!({"ok":true,"action":"Goals input","trustedInput":true})
        ));
    }
    #[test]
    fn naming_presentation_is_closed_and_denied_to_debug_runs() {
        let command: Command = serde_json::from_value(json!({"type":"presentNaming"})).unwrap();
        assert!(command.valid());
        assert!(!config().permits(&command));
        for value in [
            json!({"type":"presentNaming","pid":123}),
            json!({"type":"presentNaming","path":"/tmp/app"}),
            json!({"type":"presentNaming","value":"private"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        assert!(super::safe_result(&command, &json!({"ok":true}), true));
        assert!(!super::safe_result(&command, &json!({"ok":true}), false));
        assert!(!super::safe_result(
            &command,
            &json!({"ok":true,"title":"private"}),
            true
        ));
    }
    #[test]
    fn inspect_view_keeps_finite_capture_checks_without_png_production() {
        let inspect = Command::InspectView {
            view: "trainer".into(),
            preset: "wide".into(),
        };
        assert!(inspect.valid());
        assert!(!inspect.is_capture());
        assert!(!config().permits(&inspect));
        let result = json!({"ok":true,"view":"trainer","preset":"wide","boundary":"geometry-preserving redacted own-WebView"});
        assert!(super::safe_result(&inspect, &result, true));
        assert!(!super::safe_result(
            &inspect,
            &json!({"ok":true,"capture":"/tmp/untrusted.png"}),
            true
        ));
        for value in [
            json!({"type":"inspectView","view":"trainer","preset":"wide","selector":"body"}),
            json!({"type":"inspectView","view":"trainer","preset":"wide","path":"/tmp/image"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        assert!(!Command::InspectView {
            view: "setup".into(),
            preset: "wide".into()
        }
        .valid());
        assert!(!Command::InspectView {
            view: "trainer".into(),
            preset: "arbitrary".into()
        }
        .valid());
    }
    #[test]
    fn fixed_capture_presets_are_mode_scoped_and_not_generic_geometry() {
        let config = config();
        for value in [
            json!({"type":"setViewport","width":400}),
            json!({"type":"captureView","view":"trainer","preset":"wide","selector":"body"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        for command in [
            Command::SetViewport {
                preset: "wide".into(),
            },
            Command::CaptureView {
                view: "profile".into(),
                preset: "narrow".into(),
            },
        ] {
            assert!(command.valid());
            assert!(!config.permits(&command));
        }
        assert!(!Command::CaptureView {
            view: "setup".into(),
            preset: "wide".into()
        }
        .valid());
        assert!(!Command::SetViewport {
            preset: "arbitrary".into()
        }
        .valid());
    }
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
            assert!(super::safe_result(&command, &value, true));
            assert!(!safe_result(&command, &value));
            for (key, changed) in [
                ("text", json!("private")),
                ("hasManual", json!("private")),
                ("action", json!("import")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = value.clone();
                invalid[key] = changed;
                assert!(!super::safe_result(&command, &invalid, true));
            }
        }
        let diagnostic = Command::Memory {
            action: "observe".into(),
        };
        assert!(super::safe_result(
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
            assert!(super::safe_result(
                &diagnostic,
                &json!({"ok":false,"error":format!("Memory action failed at {stage}")}),
                true
            ));
        }
        assert!(!super::safe_result(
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
    #[test]
    fn authored_chat_capture_is_finite_and_ordinary_only() {
        let command = Command::CaptureView {
            view: "ordinary-chat".into(),
            preset: "wide".into(),
        };
        assert!(command.valid());
        for value in [
            json!({"type":"captureView","view":"ordinary-chat","preset":"wide","selector":"body"}),
            json!({"type":"captureView","view":"ordinary-chat","preset":"wide","answer":"private"}),
        ] {
            assert!(serde_json::from_value::<Command>(value).is_err());
        }
        assert!(!Command::CaptureView {
            view: "ordinary-chat-private".into(),
            preset: "wide".into()
        }
        .valid());
    }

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
            assert!(super::safe_result(&command, &value, true));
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
                assert!(!super::safe_result(&command, &invalid, true));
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
    #[test]
    fn terrain_is_finite_ordinary_only_and_never_returns_values() {
        for action in [
            "observe",
            "supported",
            "partial",
            "capped",
            "toggle",
            "start",
            "end",
            "collapse",
            "expand",
            "tune",
            "reset",
        ] {
            let command = Command::Terrain {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let value = json!({"ok":true,"action":action,"trustedInput":false,"choicesReady":true,"ready":true,"selected":false,"highlighted":false,"compact":true,"partial":false,"capped":false,"contained":true,"paragraphVisible":true,"headerVisible":true,"gridValues":true,"tuningDefault":true,"tuned":false,"tuningVisible":true,"singleLine":true,"gapVisible":true,"edgeReached":true,"viewportWidth":1024,"contentWidth":900,"tableWidth":900,"gapPixels":12});
            assert!(super::safe_result(&command, &value, true));
            assert!(!safe_result(&command, &value));
            for (key, changed) in [
                ("private", json!("raw")),
                ("ready", json!("private")),
                ("contentWidth", json!("private")),
                ("viewportWidth", json!(100001)),
                ("tableWidth", json!(-1)),
                ("gapPixels", json!(1.5)),
                ("gridValues", json!("private")),
                ("tuned", json!("650 m")),
                ("action", json!("settings")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = value.clone();
                invalid[key] = changed;
                assert!(!super::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::Terrain {
            action: "arbitrary".into()
        }
        .valid());
        for payload in [
            json!({"type":"terrain","action":"supported","id":"private"}),
            json!({"type":"terrain","action":"tune","value":650}),
        ] {
            assert!(serde_json::from_value::<Command>(payload).is_err());
        }
        for preset in ["wide", "medium", "narrow"] {
            assert!(Command::CaptureView {
                view: "terrain".into(),
                preset: preset.into()
            }
            .valid());
        }
        assert!(!Command::CaptureView {
            view: "trainer".into(),
            preset: "medium".into()
        }
        .valid());
    }
    #[test]
    fn weekly_kpis_are_closed_ordinary_boolean_only() {
        for action in [
            "observe",
            "current",
            "progress",
            "previous",
            "next",
            "notes",
            "middle",
            "bottom",
            "frame",
            "oneMonth",
            "threeMonths",
            "twelveMonths",
            "refresh",
        ] {
            let command = Command::WeeklyKpis {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"ready":true,"storageErrorVisible":false,"progress":false,"aboveHundred":true,"unknown":true,"gaps":false,"contained":true,"allCharts":true,"chartsSized":true,"rangeCorrect":true,"continuity":true,"notesCorrect":true,"bottomVisible":false,"viewportHeight":600,"paneHeight":400,"paneScrollHeight":2000,"paneScrollTop":0,"lastChartBottom":2000,"paneBottom":600});
            assert!(super::safe_result(&command, &result, true));
            let mut invalid_storage_error = result.clone();
            invalid_storage_error["storageErrorVisible"] = json!("private failure content");
            assert!(!super::safe_result(&command, &invalid_storage_error, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("private", json!("secret")),
                ("ready", json!("secret")),
                ("continuity", json!("private chart text")),
                ("action", json!("settings")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!super::safe_result(&command, &invalid, true));
            }
        }
        for action in [
            "save",
            "original",
            "latest",
            "settings",
            "arbitrary-week",
            "measurement",
            "reload",
        ] {
            assert!(!Command::WeeklyKpis {
                action: action.into()
            }
            .valid());
        }
        assert!(serde_json::from_value::<Command>(
            json!({"type":"weeklyKpis","action":"current","selector":"body"})
        )
        .is_err());
    }
    #[test]
    fn snow_runs_are_closed_ordinary_boolean_only() {
        for action in [
            "observe",
            "populated",
            "unknown",
            "unsupported",
            "preserved",
            "unproven",
            "navigation",
            "search",
            "clearSearch",
            "page",
            "start",
            "end",
            "collapse",
            "expand",
            "laps",
            "times",
        ] {
            let command = Command::SnowRuns {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"choicesReady":true,"ready":true,"contained":true,"scrollable":false,"edgeReached":true,"headerVisible":true});
            assert!(super::safe_result(&command, &result, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("private", json!("secret")),
                ("ready", json!("secret")),
                ("action", json!("stale")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!super::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::SnowRuns {
            action: "eval".into()
        }
        .valid());
        assert!(serde_json::from_value::<Command>(
            json!({"type":"snowRuns","action":"populated","selector":"body"})
        )
        .is_err());
        assert!(Command::CaptureView {
            view: "snowRuns".into(),
            preset: "narrow".into()
        }
        .valid());
    }
    #[test]
    fn activity_labels_are_closed_ordinary_boolean_only() {
        for action in [
            "observe", "strength", "gravel", "hiking", "list", "collapse", "expand",
        ] {
            let command = Command::ActivityLabels {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"choicesReady":true,"ready":true,"contained":true});
            assert!(super::safe_result(&command, &result, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("private", json!("secret")),
                ("ready", json!("secret")),
                ("action", json!("settings")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!super::safe_result(&command, &invalid, true));
            }
        }
        assert!(!Command::ActivityLabels {
            action: "arbitrary".into()
        }
        .valid());
        assert!(serde_json::from_value::<Command>(
            json!({"type":"activityLabels","action":"strength","selector":"body"})
        )
        .is_err());
        assert!(Command::CaptureView {
            view: "activityLabels".into(),
            preset: "narrow".into()
        }
        .valid());
    }
    #[test]
    fn title_memory_header_is_closed_ordinary_boolean_only() {
        for action in ["observe", "generate-title", "memory-retry"] {
            let command = Command::TitleMemory {
                action: action.into(),
            };
            assert!(command.valid());
            assert!(!config().permits(&command));
            let result = json!({"ok":true,"action":action,"trustedInput":false,"titleAction":true,"titleRunning":false,"titleFailed":false,"authoredExcerpt":true,"noticeVisible":true,"noticeRetryEnabled":true,"attention":true,"contained":true});
            assert!(super::safe_result(&command, &result, true));
            assert!(!safe_result(&command, &result));
            for (key, value) in [
                ("title", json!("private")),
                ("noticeVisible", json!("text")),
                ("action", json!("rename")),
                ("trustedInput", json!(true)),
            ] {
                let mut invalid = result.clone();
                invalid[key] = value;
                assert!(!super::safe_result(&command, &invalid, true));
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
                assert!(super::safe_result(&command, &value, true));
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
                    assert!(!super::safe_result(&command, &invalid, true));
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
    fn config() -> Config {
        Config {
            run_id: uuid::Uuid::new_v4().to_string(),
            token: "a".repeat(64),
            source: "b".repeat(64),
            root: "/unused".into(),
            port: 19321,
            ordinary: None,
        }
    }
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
            assert!(super::safe_result(&command, &value, true));
            assert!(!super::safe_result(&command, &value, false));
            assert!(super::safe_result(
                &command,
                &json!({"ok":false,"error":"Conversation action failed at saving"}),
                true
            ));
            assert!(!super::safe_result(
                &command,
                &json!({"ok":false,"error":"private arbitrary detail"}),
                true
            ));
            let mut private = value.clone();
            private["conversationId"] = json!("private-id");
            assert!(!super::safe_result(&command, &private, true));
            let mut wrong = value.clone();
            wrong["action"] = json!("delete-all");
            assert!(!super::safe_result(&command, &wrong, true));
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
    #[test]
    fn late_duplicate_and_unknown_results_cannot_satisfy_a_new_request() {
        let bridge = Bridge {
            config: config(),
            origin: Mutex::new(None),
            pending: Mutex::new(None),
            seen: Mutex::new(HashSet::new()),
        };
        let (tx, rx) = mpsc::sync_channel(1);
        *bridge.pending.lock().unwrap() = Some(("current".into(), tx));
        assert!(bridge.complete("expired", json!({"ok":true})).is_err());
        assert!(rx.try_recv().is_err());
        bridge.complete("current", json!({"ok":false})).unwrap();
        assert_eq!(rx.recv().unwrap()["ok"], false);
        assert!(bridge.complete("current", json!({"ok":true})).is_err());
        let (tx, rx) = mpsc::sync_channel(1);
        *bridge.pending.lock().unwrap() = Some(("next".into(), tx));
        drop(rx);
        assert!(bridge.complete("next", json!({"ok":true})).is_err());
    }
    #[test]
    fn parser_rejects_duplicate_chunked_oversized_and_browser_requests() {
        for suffix in [
            "Host: duplicate\r\n",
            "Transfer-Encoding: chunked\r\n",
            "Content-Length: 999999\r\n",
            "Origin: null\r\n",
            "Sec-Fetch-Site: same-origin\r\n",
        ] {
            let config = config();
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let request=format!("GET /identity HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nX-Smoke-Run: {}\r\n{suffix}\r\n",config.port,config.token,config.run_id);
            let client = std::thread::spawn(move || {
                let mut socket = TcpStream::connect(address).unwrap();
                socket.write_all(request.as_bytes()).unwrap();
            });
            let (mut socket, _) = listener.accept().unwrap();
            assert!(read_request(&mut socket, &config).is_err());
            client.join().unwrap();
        }
    }
    #[test]
    fn strict_auth_and_origin() {
        let config = Config {
            run_id: uuid::Uuid::new_v4().to_string(),
            token: "a".repeat(64),
            source: "b".repeat(64),
            root: "/unused".into(),
            port: 19321,
            ordinary: None,
        };
        let host = format!("127.0.0.1:{}", config.port);
        let token = format!("Bearer {}", config.token);
        let mut headers = HashMap::from([
            ("host".into(), host.as_str()),
            ("authorization".into(), token.as_str()),
            ("x-smoke-run".into(), config.run_id.as_str()),
        ]);
        assert!(authorize(&headers, &config).is_ok());
        headers.insert("origin".into(), "null");
        assert!(authorize(&headers, &config).is_err());
        headers.remove("origin");
        headers.insert("x-smoke-run".into(), "other");
        assert!(authorize(&headers, &config).is_err());
    }
}

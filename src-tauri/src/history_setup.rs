use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{Manager, WebviewWindow};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Open,
    Observe,
    CreateNew,
    UseExisting,
    Next,
    Finish,
    Save,
    DismissRestart,
    Automatic,
    LegacyLimit,
    HistoryRequired,
    Capture,
    SummaryOn,
    SummaryOff,
    AutoSyncOn,
    AutoSyncOff,
    BindSummary,
    CancelDraft,
    CaptureSummaryWide,
    CaptureSummaryNarrow,
    CaptureHistoryWide,
    CaptureHistoryNarrow,
    GarminFixtureKey,
    CaptureGarmin,
    ObserveStartup,
    CaptureStartupError,
    OpenStartupSettings,
    Close,
}
impl Action {
    pub fn admitted(&self, garmin_startup: bool) -> bool {
        match self {
            Self::GarminFixtureKey
            | Self::CaptureGarmin
            | Self::ObserveStartup
            | Self::CaptureStartupError
            | Self::OpenStartupSettings => garmin_startup,
            Self::Open
            | Self::Observe
            | Self::UseExisting
            | Self::Next
            | Self::Finish
            | Self::Save
            | Self::DismissRestart => true,
            _ => !garmin_startup,
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Observation {
    ok: bool,
    ready: bool,
    form_valid: bool,
    first_run: bool,
    data_step: bool,
    review_step: bool,
    automatic_history: bool,
    legacy_limit: bool,
    saved_for_next_launch: bool,
    save_submitted: bool,
    save_requested: bool,
    history_validation_blocked: bool,
    history_bad_input: bool,
    history_value_missing: bool,
    other_validation_blocked: bool,
    document_visible: bool,
    form_connected: bool,
    save_rejected: bool,
    settings_unavailable: bool,
    command_permission_denied: bool,
    command_arguments_invalid: bool,
    private_controls_absent: bool,
    summary_on: bool,
    summary_off: bool,
    auto_sync_on: bool,
    auto_sync_off: bool,
    summary_scalar: bool,
    summary_bound: bool,
    history_date_visible: bool,
    history_date_required: bool,
    technical_controls_absent: bool,
    garmin_step: bool,
    garmin_required: bool,
    garmin_focused: bool,
    garmin_waiting_for_key: bool,
    garmin_warning: bool,
}
pub fn document(url: &tauri::Url) -> bool {
    url.scheme() == "tauri"
        && url.host_str() == Some("localhost")
        && matches!(url.path(), "" | "/" | "/index.html")
        && url.query().is_none()
        && url.fragment().is_none()
}
#[cfg(target_os = "macos")]
fn evaluate(window: &WebviewWindow, action: &Action) -> Result<Observation, String> {
    use objc2::{class, msg_send, runtime::AnyObject};
    use std::sync::mpsc;
    let (tx, rx) = mpsc::sync_channel(1);
    let pending = serde_json::to_string(&Observation {
        ok: true,
        ..Default::default()
    })
    .map_err(|_| "Readiness encoding")?;
    let script = format!("JSON.stringify(window.__trainerHistorySetup ? window.__trainerHistorySetup({}) : {pending})", serde_json::to_string(action).map_err(|_| "Action encoding")?);
    let script = std::ffi::CString::new(script).map_err(|_| "Action encoding")?;
    window
        .with_webview(move |webview| {
            let completion =
                block2::RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                    // SAFETY: fixed native script returns a bounded JSON NSString of booleans only.
                    let value = unsafe {
                        if !error.is_null() || result.is_null() {
                            Err("History setup evaluation refused".into())
                        } else {
                            let bytes: *const std::ffi::c_char = msg_send![result, UTF8String];
                            if bytes.is_null() {
                                Err("History setup result missing".into())
                            } else {
                                let bytes = std::ffi::CStr::from_ptr(bytes).to_bytes();
                                if bytes.len() > 2048 {
                                    Err("History setup result bound".into())
                                } else {
                                    serde_json::from_slice::<Observation>(bytes)
                                        .map_err(|_| "History setup result schema".into())
                                }
                            }
                        }
                    };
                    let _ = tx.try_send(value);
                });
            // SAFETY: the admitted app-owned local WKWebView, on its main thread.
            unsafe {
                let view = webview.inner().cast::<AnyObject>();
                let text: *mut AnyObject =
                    msg_send![class!(NSString), stringWithUTF8String:script.as_ptr()];
                let _: () =
                    msg_send![view, evaluateJavaScript:text, completionHandler:&*completion];
            }
        })
        .map_err(|_| "History setup WebView unavailable")?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "History setup deadline: effect unknown; no mutation retry")?
}
#[cfg(not(target_os = "macos"))]
fn evaluate(_: &WebviewWindow, _: &Action) -> Result<Observation, String> {
    Err("macOS required".into())
}

fn pending_document() -> Result<Value, String> {
    let mut value = serde_json::to_value(Observation {
        ok: true,
        ..Default::default()
    })
    .map_err(|_| "Readiness encoding")?;
    value["windowReady"] = json!(false);
    value["windowVisible"] = json!(false);
    value["setupFailure"] = Value::Null;
    Ok(value)
}

fn visible(app: &tauri::AppHandle, label: &str) -> bool {
    app.get_webview_window(label)
        .is_some_and(|window| window.is_visible().unwrap_or(false))
}

fn startup_window(app: &tauri::AppHandle) -> Result<WebviewWindow, String> {
    let window = app
        .get_webview_window("startup")
        .ok_or("Startup window unavailable")?;
    let url = window.url().map_err(|_| "Startup document unavailable")?;
    if !crate::startup::local_document(&url, "/startup.html") || !visible(app, "startup") {
        return Err("Visible local startup document required".into());
    }
    Ok(window)
}

fn capture_startup(
    app: &tauri::AppHandle,
    run: &crate::isolated_run::Admission,
    id: &str,
) -> Result<std::path::PathBuf, String> {
    run.verify()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    let window = loop {
        match startup_window(app) {
            Ok(window) => break window,
            Err(error) if std::time::Instant::now() >= deadline => return Err(error),
            Err(_) => std::thread::sleep(Duration::from_millis(25)),
        }
    };
    crate::dev_bridge::capture::wait_for_viewport(&window, None)?;
    let bytes = crate::dev_bridge::capture::masked_png(&window)?;
    crate::dev_bridge::capture::publish(&run.descriptor.root.join("screenshots"), id, &bytes)
}

#[cfg(target_os = "macos")]
pub fn capture_startup_progress(
    app: &tauri::AppHandle,
    run: &crate::isolated_run::Admission,
) -> Result<(), String> {
    capture_startup(app, run, &run.boot).map(|_| ())
}

pub fn execute(app: &tauri::AppHandle, action: Action) -> Result<Value, String> {
    let run = app
        .try_state::<std::sync::Arc<crate::isolated_run::Admission>>()
        .ok_or("No ordinary admission")?;
    if run.descriptor.history_setup.is_none() {
        return Err("History setup scope required".into());
    }
    run.verify()?;
    if !action.admitted(run.descriptor.garmin_startup()) {
        return Err("History action is outside this authored scope".into());
    }
    if matches!(
        action,
        Action::ObserveStartup | Action::CaptureStartupError | Action::OpenStartupSettings
    ) {
        use crate::startup::Stage;
        let stage = *app
            .state::<crate::Runtime>()
            .startup
            .lock()
            .map_err(|_| "Startup status unavailable")?;
        if matches!(action, Action::ObserveStartup) {
            return Ok(
                json!({"ok":true, "startupVisible":visible(app, "startup"), "settingsVisible":visible(app, "setup"), "trainerVisible":visible(app, "trainer"), "error":matches!(stage, Stage::Error(_))}),
            );
        }
        if !matches!(stage, Stage::Error(_)) {
            return Err("Startup error required".into());
        }
        if matches!(action, Action::CaptureStartupError) {
            let path = capture_startup(app, &run, &uuid::Uuid::new_v4().to_string())?;
            return Ok(
                json!({"ok":true, "capture":path, "boundary":"local startup error document; only fixed native copy, no settings or key fields"}),
            );
        }
        startup_window(app)?
            .eval("document.getElementById('open-settings').click()")
            .map_err(|_| "Startup Settings action unavailable")?;
        return Ok(json!({"ok":true}));
    }
    let Some(window) = app.get_webview_window("setup") else {
        return if matches!(action, Action::Observe) {
            pending_document()
        } else {
            Err("Owned Settings unavailable".into())
        };
    };
    let url = window.url().map_err(|_| "Settings document unavailable")?;
    if matches!(action, Action::Observe) && url.as_str() == "about:blank" {
        return pending_document();
    }
    if window.label() != "setup" || !document(&url) {
        return Err("Wrong history setup document".into());
    }
    if matches!(action, Action::Open) {
        window.show().map_err(|_| "Settings unavailable")?;
        return Ok(json!({"ok":true}));
    }
    if matches!(action, Action::Close) {
        window.hide().map_err(|_| "Settings hide refused")?;
        return Ok(json!({"ok":true}));
    }
    let visible = window
        .is_visible()
        .map_err(|_| "Settings visibility unavailable")?;
    if !matches!(action, Action::Observe) && !visible {
        return Err("Owned Settings window is not visible; no mutation dispatched".into());
    }
    if matches!(action, Action::CreateNew)
        && !matches!(
            run.descriptor.history_setup,
            Some(crate::isolated_run::HistorySetup::CreateNew)
        )
        || matches!(action, Action::UseExisting)
            && !matches!(
                run.descriptor.history_setup,
                Some(
                    crate::isolated_run::HistorySetup::UseExisting
                        | crate::isolated_run::HistorySetup::GarminStartup
                )
            )
    {
        return Err("Wrong first-run selection scope".into());
    }
    if matches!(
        action,
        Action::Capture
            | Action::CaptureSummaryWide
            | Action::CaptureSummaryNarrow
            | Action::CaptureHistoryWide
            | Action::CaptureHistoryNarrow
            | Action::CaptureGarmin
    ) {
        let capture = &window;
        let resize = if matches!(action, Action::Capture | Action::CaptureGarmin) {
            None
        } else {
            let previous = window
                .inner_size()
                .map_err(|_| "Summary viewport unavailable")?;
            let width = if matches!(
                action,
                Action::CaptureSummaryWide | Action::CaptureHistoryWide
            ) {
                1000
            } else {
                420
            };
            Some((previous, (width, 1000)))
        };
        let result = (|| {
            if let Some((_, target)) = resize {
                crate::dev_bridge::capture::resize_and_wait(
                    capture,
                    target,
                    "Summary viewport refused",
                )?;
            } else {
                crate::dev_bridge::capture::wait_for_viewport(capture, None)?;
            }
            if !evaluate(capture, &action)?.ok {
                return Err("History setup sanitizer refused".into());
            }
            crate::dev_bridge::capture::masked_png(capture)
        })();
        let mask_restored =
            capture.eval("window.__trainerHistoryRestore && window.__trainerHistoryRestore()");
        let restored = resize
            .map(|(size, _)| capture.set_size(size))
            .transpose()
            .map_err(|_| "Summary viewport restoration refused");
        let bytes = result?;
        mask_restored.map_err(|_| "History setup mask restoration refused")?;
        restored?;
        let path = crate::dev_bridge::capture::publish(
            &run.descriptor.root.join("screenshots"),
            &uuid::Uuid::new_v4().to_string(),
            &bytes,
        )?;
        return Ok(
            json!({"ok":true,"capture":path,"boundary":"geometry-preserving redacted ordinary history setup; synthetic DOM input, private fields hidden"}),
        );
    }
    let mut value = serde_json::to_value(evaluate(&window, &action)?)
        .map_err(|_| "History setup encoding".to_owned())?;
    let runtime = app.state::<crate::Runtime>();
    let failure = *runtime
        .setup_failure
        .lock()
        .map_err(|_| "Setup outcome unavailable")?;
    value["setupFailure"] = json!(failure.filter(|message| message.len() <= 512));
    value["windowReady"] = json!(true);
    value["windowVisible"] = json!(visible);
    value["ready"] = json!(value["ready"] == true && visible);
    Ok(value)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pending_readiness_is_not_mutation_or_foreign_document_authority() {
        let pending = pending_document().unwrap();
        assert_eq!(pending["ok"], true);
        assert_eq!(pending["ready"], false);
        assert_eq!(pending["windowReady"], false);
        assert!(pending["setupFailure"].is_null());
        assert!(!document(&"about:blank".parse().unwrap()));
    }
    #[test]
    fn presentation_observations_remain_boolean_only_and_bounded() {
        let value = serde_json::to_value(Observation::default()).unwrap();
        assert!(serde_json::from_value::<Observation>(value.clone()).is_ok());
        assert!(serde_json::to_vec(&value).unwrap().len() < 1024);
        for key in [
            "historyDateVisible",
            "historyDateRequired",
            "technicalControlsAbsent",
            "garminRequired",
            "garminWarning",
        ] {
            let mut invalid = value.clone();
            invalid[key] = json!("private text");
            assert!(serde_json::from_value::<Observation>(invalid).is_err());
        }
        let mut extra = value;
        extra["private"] = json!(true);
        assert!(serde_json::from_value::<Observation>(extra).is_err());
    }
    #[test]
    fn actions_results_and_local_document_are_closed() {
        for action in [
            Action::GarminFixtureKey,
            Action::CaptureGarmin,
            Action::ObserveStartup,
            Action::CaptureStartupError,
            Action::OpenStartupSettings,
        ] {
            assert!(action.admitted(true));
            assert!(!action.admitted(false));
        }
        assert!(!Action::CreateNew.admitted(true));
        assert!(serde_json::from_value::<Action>(json!({"garminFixtureKey":"private"})).is_err());
        for action in ["input", "auth", "mfa", "adopt", "picker", "eval"] {
            assert!(serde_json::from_value::<Action>(json!(action)).is_err());
        }
        assert!(serde_json::from_value::<Action>(json!("dismissRestart")).is_ok());
        for action in [
            "summaryOn",
            "summaryOff",
            "bindSummary",
            "cancelDraft",
            "captureSummaryWide",
            "captureSummaryNarrow",
            "historyRequired",
            "captureHistoryWide",
            "captureHistoryNarrow",
        ] {
            assert!(serde_json::from_value::<Action>(json!(action)).is_ok());
            assert!(serde_json::from_value::<Action>(
                json!({"action":action,"value":"unapproved"})
            )
            .is_err());
        }
        assert!(serde_json::from_value::<Action>(
            json!({"action":"dismissRestart","value":"private"})
        )
        .is_err());
        assert!(document(&"tauri://localhost/index.html".parse().unwrap()));
        for path in [
            "tauri://localhost/private",
            "tauri://localhost/?input=x",
            "https://localhost/",
        ] {
            assert!(!document(&path.parse().unwrap()));
        }
        assert!(
            serde_json::from_value::<Observation>(json!({"ok":true,"private":"copied text"}))
                .is_err()
        );
    }
}

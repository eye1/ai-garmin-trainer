#![cfg_attr(
    any(not(debug_assertions), all(test, windows)),
    windows_subsystem = "windows"
)]
mod about;
#[cfg(any(debug_assertions, not(feature = "release-probe")))]
mod about_smoke;
mod chat_catalog;
mod chatgpt;
#[cfg(any(debug_assertions, not(feature = "release-probe")))]
mod dev_bridge;
mod garmin_key_check;
#[cfg(any(debug_assertions, not(feature = "release-probe")))]
mod history_setup;
mod isolated_run;
mod live_settings;
mod onboarding;
mod private_fs;
mod private_store;
mod process_tree;
mod settings;
#[cfg(debug_assertions)]
mod setup_smoke;
#[cfg(any(debug_assertions, feature = "release-probe"))]
mod smoke_config;
mod startup;
mod supervisor;
mod system_open;
#[cfg(target_os = "macos")]
mod window_geometry;
#[cfg(windows)]
mod windows_webview;

use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Runtime {
    service: Mutex<Option<supervisor::Service>>,
    quitting: AtomicBool,
    shutdown_complete: AtomicBool,
    startup: Mutex<startup::Stage>,
    require_garmin: AtomicBool,
    status: Mutex<String>,
    settings_write: Mutex<()>,
    live_unknown: AtomicBool,
    setup_failure: Mutex<Option<&'static str>>,
    chatgpt: Mutex<Option<std::sync::Arc<chatgpt::Owner>>>,
    chatgpt_context: std::sync::Arc<std::sync::atomic::AtomicU64>,
    chatgpt_control: Mutex<()>,
    onboarding: Mutex<Option<onboarding::State>>,
    onboarding_id: Mutex<String>,
    onboarding_cancel: AtomicBool,
    private_root: std::sync::OnceLock<PathBuf>,
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
        run.verify()?;
        return Ok(run.settings());
    }
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if let Some(config) = app.try_state::<smoke_config::Config>() {
        return Ok(config.settings());
    }
    Ok(settings::selected(&app.path().app_config_dir().map_err(
        |_| "Outbeat couldn't find its settings folder. Quit and reopen Outbeat.",
    )?))
}

fn chatgpt_owner(app: &tauri::AppHandle) -> Result<std::sync::Arc<chatgpt::Owner>, &'static str> {
    if cfg!(any(debug_assertions, feature = "release-probe")) {
        return Err("ChatGPT credentials are unavailable in debug/test builds. Use the ordinary app's retained connection for separately arranged private verification.");
    }
    let runtime = app.state::<Runtime>();
    let mut owner = runtime
        .chatgpt
        .lock()
        .map_err(|_| "Outbeat couldn't start its ChatGPT connection. Quit and reopen Outbeat.")?;
    if owner.is_none() {
        if runtime.quitting.load(Ordering::SeqCst) {
            return Err("Outbeat is quitting.");
        }
        let path = settings_path(app)?;
        *owner = Some(chatgpt::Owner::start(
            path.parent()
                .ok_or("Outbeat couldn't open the folder for its saved connections. Quit and reopen Outbeat.")?,
            &resources(app)?,
        )?);
    }
    owner
        .clone()
        .ok_or("Outbeat couldn't start its ChatGPT connection. Quit and reopen Outbeat.")
}
fn notify_model_settings(app: &tauri::AppHandle) {
    if let Some(trainer) = app.get_webview_window("trainer") {
        let _ = trainer.eval("window.dispatchEvent(new Event('trainer-live-settings-applied'));");
    }
}
const CHATGPT_ACTIVATION_UNKNOWN: &str =
    "Your ChatGPT connection is saved, but Trainer may not be using it yet. Quit and reopen Outbeat.";

fn apply_chatgpt_connections(app: &tauri::AppHandle, owner: &chatgpt::Owner) -> String {
    let runtime = app.state::<Runtime>();
    let Ok(mut service) = runtime.service.try_lock() else {
        return CHATGPT_ACTIVATION_UNKNOWN.into();
    };
    match service.as_mut() {
        Some(service) => if service.update_chatgpt(&owner.metadata()).is_ok() {
            notify_model_settings(app);
            "Connection change saved. Save settings to keep any model changes.".into()
        } else {
            CHATGPT_ACTIVATION_UNKNOWN.into()
        },
        None => "Connection change saved. Outbeat will use it the next time it opens. Save settings to keep any model changes.".into(),
    }
}
#[tauri::command]
async fn chatgpt_connections(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    switching: Option<bool>,
) -> Result<serde_json::Value, String> {
    setup_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        if app
            .try_state::<std::sync::Arc<isolated_run::Admission>>()
            .is_some()
        {
            return Ok(serde_json::json!([]));
        }
        #[cfg(any(debug_assertions, feature = "release-probe"))]
        if let Some(config) = app.try_state::<smoke_config::Config>() {
            #[cfg(debug_assertions)]
            {
                return setup_smoke::chatgpt_metadata(&config)
                    .map(|value| value.unwrap_or_else(|| serde_json::json!([])));
            }
            #[cfg(not(debug_assertions))]
            {
                let _ = config;
                return Ok(serde_json::json!([]));
            }
        }
        let owner = chatgpt_owner(&app).map_err(str::to_owned)?;
        if switching == Some(true) {
            owner.switch_choices().map_err(str::to_owned)
        } else {
            Ok(owner.metadata())
        }
    })
    .await
    .map_err(|_| "Outbeat couldn't check your ChatGPT connection. Reopen Settings.".to_string())?
}
#[tauri::command]
fn chatgpt_context(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<u64, String> {
    setup_only(&window)?;
    Ok(app
        .state::<Runtime>()
        .chatgpt_context
        .load(Ordering::SeqCst))
}
#[tauri::command]
async fn chatgpt_connect(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    registration_id: Option<String>,
    new_account: bool,
    consent: bool,
    context: u64,
) -> Result<serde_json::Value, String> {
    private_setup_only(&window)?;
    if new_account != registration_id.is_none() {
        return Err("Choose a saved ChatGPT connection or a new account.".into());
    }
    if !window.is_visible().unwrap_or(false) {
        return Err("Open Settings before signing in.".into());
    }
    let (owner, epoch, reserved) = {
        let runtime = app.state::<Runtime>();
        let _control = runtime
            .chatgpt_control
            .lock()
            .map_err(|_| "Outbeat couldn't use the ChatGPT connection. Quit and reopen Outbeat.")?;
        if runtime.quitting.load(Ordering::SeqCst)
            || runtime.chatgpt_context.load(Ordering::SeqCst) != context
            || context > 9_007_199_254_740_989
        {
            return Err(
                "The ChatGPT connection changed. Reopen Settings before signing in.".into(),
            );
        }
        let owner = chatgpt_owner(&app).map_err(str::to_owned)?;
        let epoch = owner.reserve_sign_in().map_err(str::to_owned)?;
        runtime.chatgpt_context.store(context + 1, Ordering::SeqCst);
        (owner, epoch, context + 1)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<Runtime>();
        if runtime.quitting.load(Ordering::SeqCst) {
            owner.stop();
        }
        let result = owner
            .sign_in(
                registration_id,
                consent,
                epoch,
                Some((&runtime.chatgpt_context, reserved)),
            )
            .map_err(str::to_owned)?;
        let message = if runtime.chatgpt_context.load(Ordering::SeqCst) != reserved
            || runtime.quitting.load(Ordering::SeqCst)
        {
            "The connection finished after Settings closed. Reopen Settings to see whether it was saved."
                .into()
        } else {
            apply_chatgpt_connections(&app, &owner)
        };
        Ok(serde_json::json!({"registrationId":result.registration_id,"message":message}))
    })
    .await
    .map_err(|_| "ChatGPT sign-in was interrupted. Reopen Settings to check the saved connection.".to_string())?
}
#[tauri::command]
async fn chatgpt_action(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    action: String,
    registration_id: Option<String>,
    context: u64,
) -> Result<serde_json::Value, String> {
    private_setup_only(&window)?;
    if action == "cancel" {
        let runtime = app.state::<Runtime>();
        let _control = runtime
            .chatgpt_control
            .lock()
            .map_err(|_| "Outbeat couldn't use the ChatGPT connection. Quit and reopen Outbeat.")?;
        if !chatgpt::cancel_ui_generation(&runtime.chatgpt_context, context) {
            return Ok("That sign-in had already ended. Nothing newer was cancelled.".into());
        }
        if let Ok(owner) = runtime.chatgpt.lock() {
            if let Some(owner) = owner.as_ref() {
                owner.cancel();
            }
        }
        return Ok("Sign-in cancelled. Your saved connections are kept.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<Runtime>();
        let context_current = || !runtime.quitting.load(Ordering::SeqCst) && runtime.chatgpt_context.load(Ordering::SeqCst) == context;
        if !context_current() {
            return Err(if action == "models" { chatgpt::MODELS_CONTEXT_CHANGED } else { "The ChatGPT connection changed. Reopen Settings before trying again." }.into());
        }
        if action == "usage" {
            system_open::usage_page().map_err(|_| "Usage settings could not open.".to_string())?;
            return Ok("Opened ChatGPT usage settings.".into());
        }
        if !["models","disclose","disconnect","activate"].contains(&action.as_str()) { return Err("Unsupported ChatGPT action.".into()); }
        let owner = chatgpt_owner(&app).map_err(str::to_owned)?;
        let scope = Some((&*runtime.chatgpt_context,context));
        let id = registration_id.ok_or("Choose a saved ChatGPT connection.")?;
        match action.as_str() {
            "activate" => {
                owner.activate(&id,scope).map_err(str::to_owned)?;
                return Ok(format!("This account is now in use. Your other saved connections are kept. {}", apply_chatgpt_connections(&app, &owner)).into());
            }
            "models" => {
                let discovery = owner.discover_models(&id, scope).map_err(str::to_owned)?;
                if !context_current() {
                    return Err(chatgpt::MODELS_CONTEXT_CHANGED.into());
                }
                let activation = apply_chatgpt_connections(&app, &owner);
                return Ok(serde_json::json!({
                    "discovery": discovery,
                    "activationNotice": (activation == CHATGPT_ACTIVATION_UNKNOWN).then_some(activation),
                }));
            }
            "disclose" => owner.disclose(&id,scope).map_err(str::to_owned)?,
            "disconnect" => {
                let mut activation = String::new();
                let confirmed = owner.disconnect(&id, || { if runtime.chatgpt_context.load(Ordering::SeqCst) == context && !runtime.quitting.load(Ordering::SeqCst) { activation = apply_chatgpt_connections(&app, &owner); } else { activation = "Settings closed before the connection could take effect. Reopen Settings to check it.".into(); } },scope).map_err(str::to_owned)?;
                return Ok(format!("Disconnected on this computer. {} {activation}", if confirmed { "ChatGPT confirmed the sign-in was removed." } else { "ChatGPT didn't confirm the sign-in was removed. Check your connected apps in ChatGPT settings." }).into());
            },
            _ => return Err("Unsupported ChatGPT action.".into()),
        }
        if !context_current() { return Ok("The connection change was saved, but Settings closed before it took effect. Reopen Settings to check it.".into()); }
        Ok(apply_chatgpt_connections(&app, &owner).into())
    }).await.map_err(|_| "The ChatGPT action was interrupted. Reopen Settings to check the saved connection.".to_string())?
}
fn resources(app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    if cfg!(debug_assertions) {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"))
    } else {
        Ok(app
            .path()
            .resource_dir()
            .map_err(|_| "Outbeat couldn't find the files it needs. Reinstall Outbeat.")?
            .join("resources"))
    }
}
fn setup_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "setup" {
        Ok(())
    } else {
        Err("Local settings window only.".into())
    }
}

fn private_setup_only(window: &tauri::WebviewWindow) -> Result<(), String> {
    setup_only(window)?;
    if window
        .app_handle()
        .try_state::<std::sync::Arc<isolated_run::Admission>>()
        .is_some()
    {
        return Err("Private authentication, adoption, dialogs and first-run mutation are unavailable in isolated ordinary runs.".into());
    }
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if window
        .app_handle()
        .try_state::<smoke_config::Config>()
        .is_some()
    {
        return Err("Private authentication, adoption, dialogs and first-run mutation are unavailable in admitted smoke.".into());
    }
    Ok(())
}

fn stop_runtime(app: &tauri::AppHandle) {
    let runtime = app.state::<Runtime>();
    runtime.quitting.store(true, Ordering::SeqCst);
    if let Ok(owner) = runtime.chatgpt.lock() {
        if let Some(owner) = owner.as_ref() {
            owner.stop();
        }
    }
    {
        let _control = runtime.chatgpt_control.lock().ok();
        runtime.chatgpt_context.fetch_add(2, Ordering::SeqCst);
    }
    if let Ok(mut guard) = runtime.service.lock() {
        if guard.is_some() {
            eprintln!("desktop: stopping owned backend");
        }
        guard.take();
    };
}

fn status(app: &tauri::AppHandle, message: &str) {
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if app.try_state::<smoke_config::Config>().is_some() {
        eprintln!("isolated startup: {message}");
    }
    if let Ok(mut saved) = app.state::<Runtime>().status.lock() {
        *saved = message.to_owned();
    }
    let _ = app.emit_to("setup", "desktop-status", message);
}

#[cfg(windows)]
fn window_hresult(error: &(dyn std::error::Error + 'static)) -> Option<i32> {
    let mut current = Some(error);
    for _ in 0..12 {
        let error = current?;
        if let Some(error) = error.downcast_ref::<windows::core::Error>() {
            return Some(error.code().0);
        }
        current = error.source();
    }
    None
}

fn launch(
    app: &tauri::AppHandle,
    checked_revision: Option<&str>,
    keep_setup: bool,
) -> Result<String, &'static str> {
    let runtime = app.state::<Runtime>();
    let mut guard = runtime.service.lock().map_err(|_| {
        "Outbeat couldn't take control of its local service. Quit and reopen Outbeat."
    })?;
    if runtime.quitting.load(Ordering::SeqCst) {
        return Err("Outbeat is quitting.");
    }
    if guard.is_some() {
        return Ok("Outbeat is already running. Quit and reopen it before changing this.".into());
    }
    startup::set(app, startup::Stage::StartingOutbeat);
    let _write = runtime
        .settings_write
        .lock()
        .map_err(|_| "Outbeat couldn't get access to its settings. Quit and reopen Outbeat.")?;
    if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
        run.verify_settings()?;
    }
    let path = settings_path(app)?;
    let startup_revision = settings::revision(&path)?;
    if checked_revision.is_some_and(|checked| checked != startup_revision) {
        return Err("Settings changed while Outbeat was starting. Quit and reopen to use the saved settings.");
    }
    let mut snapshot = if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>()
    {
        run.provider_activation(&path)?
    } else {
        settings::activation(&path)?
    };
    drop(_write);
    #[allow(unused_mut)]
    let mut subscription_allowed = app
        .try_state::<std::sync::Arc<isolated_run::Admission>>()
        .is_none();
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if app.try_state::<smoke_config::Config>().is_some() {
        subscription_allowed = false;
    }
    let subscription = if subscription_allowed {
        chatgpt_owner(app).ok()
    } else {
        None
    };
    if let Some(chatgpt) = subscription {
        let activation: serde_json::Value = serde_json::from_slice(&snapshot).map_err(|_| {
            "Outbeat couldn't prepare the ChatGPT connection for startup. Quit and reopen Outbeat."
        })?;
        let frame =
            serde_json::json!({"version":4,"activation":activation,"chatgpt":chatgpt.descriptor()});
        snapshot.fill(0);
        snapshot = serde_json::to_vec(&frame).map_err(|_| {
            "Outbeat couldn't prepare the ChatGPT connection for startup. Quit and reopen Outbeat."
        })?;
        snapshot.push(b'\n');
    }
    let diagnostics = diagnostics_directory(app).ok();
    let cancel = if checked_revision.is_none() {
        &runtime.onboarding_cancel
    } else {
        &runtime.quitting
    };
    let result = supervisor::Service::start(
        &resources(app)?,
        &mut snapshot,
        &runtime.quitting,
        cancel,
        diagnostics.as_deref(),
        &|active| {
            startup::set(
                app,
                if active {
                    startup::Stage::UpgradingData
                } else {
                    startup::Stage::StartingOutbeat
                },
            );
            let _ = app.emit_to("setup", "desktop-upgrading", active);
        },
    );
    snapshot.fill(0);
    let mut service = result?;
    if runtime.quitting.load(Ordering::SeqCst) || cancel.load(Ordering::SeqCst) {
        return Err("Startup was cancelled. Quit and reopen Outbeat to try again.");
    }
    startup::set(app, startup::Stage::Opening);
    service.live.startup_revision = startup_revision.clone();
    service.live.revision = startup_revision;
    let origin = format!("http://127.0.0.1:{}", service.port);
    let url = origin.parse().map_err(|_| {
        "Outbeat couldn't use the address for its local service. Quit and reopen Outbeat."
    })?;
    let expected = origin.clone();
    let title = "Outbeat";
    #[allow(unused_mut)]
    let mut window = WebviewWindowBuilder::new(app, "trainer", WebviewUrl::External(url));
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if let Some(config) = app.try_state::<smoke_config::Config>() {
        window = window
            .focused(false)
            .incognito(true)
            .data_directory(config.root.join("profile"));
    }
    if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
        run.verify()?;
        window = window
            .focused(false)
            .incognito(true)
            .data_directory(run.descriptor.root.join("profile"));
    }
    #[cfg(any(debug_assertions, not(feature = "release-probe")))]
    if let Some(bridge) = app.try_state::<std::sync::Arc<dev_bridge::Bridge>>() {
        *bridge
            .origin
            .lock()
            .map_err(|_| "Smoke origin unavailable")? = Some(origin.clone());
        let (identifier, permission) = if bridge.config.ordinary.is_some() {
            ("isolated-ordinary-result", "allow-isolated-result")
        } else {
            #[cfg(debug_assertions)]
            {
                ("isolated-debug-result", "allow-smoke-result")
            }
            #[cfg(not(debug_assertions))]
            {
                return Err("Ordinary controller requires native isolated admission");
            }
        };
        app.add_capability(serde_json::json!({"identifier":identifier, "windows":["trainer"], "local":false, "remote":{"urls":[format!("{origin}/*")]}, "permissions":[permission]}).to_string()).map_err(|_| "Isolated result capability unavailable")?;
        if let Some(run) = &bridge.config.ordinary {
            window = window.initialization_script(format!(
                "globalThis.__trainerOrdinaryIsolated = Object.freeze({});",
                serde_json::json!({"runId": bridge.config.run_id, "demo": run.descriptor.demo_replay_port.is_some()})
            ));
        }
        window = window
            .initialization_script(include_str!("../debug/capture-mask.js"))
            .initialization_script(include_str!("../debug/smoke.js"));
    }
    #[cfg(all(feature = "release-probe", not(debug_assertions)))]
    let probe_app = app.clone();
    let trainer = window
        .title(title)
        .visible(false)
        .inner_size(1280.0, 850.0)
        .on_navigation(move |url| {
            #[cfg(all(feature = "release-probe", not(debug_assertions)))]
            if url.scheme() == "trainer-release-probe" {
                if let Some(config) = probe_app.try_state::<smoke_config::Config>() {
                    let denied = matches!(url.host_str(), Some("not-found" | "permission-refused"));
                    let report = serde_json::json!({"runId":config.run_id,"releaseMode":true,"debugCommandDenied":denied,"denialKind":url.host_str(),"instrumentation":"launch-only; not ordinary artifact launch"});
                    use std::io::Write;
                    if let Ok(mut file) = private_fs::create_private_file(&config.root.join("release-denial.json")) {
                        let _=file.write_all(report.to_string().as_bytes());
                    }
                    probe_app.exit(if denied{0}else{1});
                }
                return false;
            }
            url.origin().ascii_serialization() == expected
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|_error| {
            #[cfg(windows)]
            if app.try_state::<std::sync::Arc<isolated_run::Admission>>().is_some() {
                if let Some(code) = window_hresult(&_error) {
                    eprintln!("Isolated desktop window hresult: {code}");
                }
            }
            "Outbeat couldn't create the main window. Quit and reopen Outbeat."
        })?;
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if handle.state::<Runtime>().quitting.load(Ordering::SeqCst) {
            return;
        }
        #[cfg(target_os = "macos")]
        window_geometry::install(&handle);
        if trainer.show().is_ok() {
            if let Some(window) = handle.get_webview_window("startup") {
                let _ = window.hide();
            }
            if keep_setup {
                let _ = startup::show_settings(&handle);
            } else {
                if !startup::isolated(&handle) {
                    let _ = trainer.set_focus();
                }
                if let Some(window) = handle.get_webview_window("setup") {
                    let _ = window.hide();
                }
            }
        } else {
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(mut service) = handle.state::<Runtime>().service.lock() {
                    service.take();
                }
                let _ = trainer.destroy();
                startup::error(
                    &handle,
                    "Outbeat couldn't show the main window. Quit and reopen Outbeat.",
                );
            });
        }
    })
    .map_err(|_| "Outbeat couldn't show the main window. Quit and reopen Outbeat.")?;
    *guard = Some(service);
    Ok("Outbeat is ready.".into())
}

fn settings_closed(app: &tauri::AppHandle) {
    {
        let runtime = app.state::<Runtime>();
        let _control = runtime.chatgpt_control.lock().ok();
        runtime.chatgpt_context.fetch_add(2, Ordering::SeqCst);
        if matches!(
            runtime.onboarding.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ) {
            runtime.onboarding_cancel.store(true, Ordering::SeqCst);
        }
        if let Ok(owner) = runtime.chatgpt.lock() {
            if let Some(owner) = owner.as_ref() {
                owner.cancel();
            }
        };
    }
    let _ = app.emit_to("setup", "desktop-settings-closed", ());
}
fn settings_close_admitted(label: &str, trainer_present: bool) -> Result<(), &'static str> {
    if label != "setup" {
        return Err("Local settings window only.");
    }
    if !trainer_present {
        return Err("Settings stays open without Trainer; use the window close button.");
    }
    Ok(())
}
#[tauri::command]
fn settings_close(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    settings_close_admitted(window.label(), app.get_webview_window("trainer").is_some())?;
    settings_closed(&app);
    window
        .hide()
        .map_err(|_| "Settings could not close.".into())
}

fn diagnostics_directory(app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    let path = app
        .state::<Runtime>()
        .private_root
        .get()
        .ok_or("Diagnostics unavailable.")?
        .join("diagnostics");
    let dir = private_fs::walk(&path, true).map_err(|_| "Diagnostics folder unavailable.")?;
    if !private_fs::meta(&dir)
        .map(|meta| meta.private_dir())
        .unwrap_or(false)
        || !private_fs::same_object(&path, &dir)
    {
        return Err("Diagnostics folder is not private; nothing was changed.");
    }
    Ok(path)
}

#[tauri::command]
fn reveal_diagnostics(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<String, String> {
    setup_only(&window)?;
    let path = diagnostics_directory(&app).map_err(str::to_owned)?;
    #[allow(unused_mut)]
    let mut isolated = app
        .try_state::<std::sync::Arc<isolated_run::Admission>>()
        .is_some();
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    {
        isolated = isolated || app.try_state::<smoke_config::Config>().is_some();
    }
    if isolated {
        return Ok("Diagnostics folder ready (not opened in an isolated run).".into());
    }
    system_open::folder(&path)
        .map(|_| "Opened the diagnostics folder.".into())
        .map_err(|_| "Diagnostics folder could not open.".into())
}

#[tauri::command]
fn open_garmin_key_page(window: tauri::WebviewWindow) -> Result<(), String> {
    private_setup_only(&window)?;
    system_open::garmin_key_page().map_err(|_| "Garmin key page could not open.".to_string())
}

#[tauri::command]
fn setup_status(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<String, String> {
    if window.label() != "setup" {
        return Err("Setup window only.".into());
    }
    let runtime = app.state::<Runtime>();
    let saved = runtime
        .status
        .lock()
        .map_err(|_| "Status unavailable.".to_string())?;
    Ok(saved.clone())
}

#[tauri::command]
fn setup_requires_garmin(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<bool, String> {
    setup_only(&window)?;
    Ok(app.state::<Runtime>().require_garmin.load(Ordering::SeqCst))
}

#[tauri::command]
async fn read_settings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<settings::Snapshot, String> {
    setup_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<Runtime>();
        let mut service = runtime.service.try_lock().ok();
        let running = service.as_ref().map(|guard| guard.is_some()).unwrap_or(true);
        let _write = runtime
            .settings_write
            .lock()
            .map_err(|_| "Outbeat couldn't get access to its settings. Quit and reopen Outbeat.")?;
        let path = settings_path(&app)?;
        let mut snapshot = settings::snapshot(&path, running)?;
        if let Some(service) = service.as_mut().and_then(|guard| guard.as_mut()) {
            if service.reconcile_live() {
                runtime.live_unknown.store(false, Ordering::SeqCst);
                let pending = service.live.pending_fields(&snapshot.fields) || settings::load(&path).map(|saved| service.live.pending_garmin(&saved)).unwrap_or(false);
                snapshot.activation = if service.live.revision != snapshot.revision {
                    "The saved changes haven't taken effect. Quit and reopen Outbeat to apply them."
                } else if pending {
                    "Some saved changes apply only after you quit and reopen Outbeat."
                } else {
                    "Your saved settings are in use."
                }.into();
            }
        } else if service.is_some() {
            snapshot.activation = "Outbeat's local service isn't running. Quit and reopen to apply the saved settings.".into();
        }
        Ok(snapshot)
    })
    .await
    .map_err(|_| "Outbeat was interrupted while reading settings. Reopen Settings.".to_string())?
    .map_err(str::to_owned)
}
#[tauri::command]
async fn save_settings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    input: settings::SaveInput,
) -> Result<settings::SaveResult, String> {
    setup_only(&window)?;
    if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
        if run.descriptor.history_setup.is_some() && !run.accepts_history_settings(&input) {
            let refusal = "Keyless Settings scope permits unchanged run-local settings, a fixed optional limit, existing-installation Auto-sync On/Off, or summary On/Off with Luna/6000 only.";
            if let Ok(mut failure) = app.state::<Runtime>().setup_failure.lock() {
                *failure = Some(refusal);
            }
            return Err(refusal.into());
        }
    }
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if let Some(config) = app.try_state::<smoke_config::Config>() {
        if !config.accepts_save(&input) {
            return Err(
                "Smoke Save permits only exact keyless run-local settings and catalog defaults."
                    .into(),
            );
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<Runtime>();
        let result = (|| -> Result<settings::SaveResult, &'static str> {
        let onboarding = runtime
            .onboarding
            .try_lock()
            .map_err(|_| "Setup is still working. Wait for it to finish, or cancel it.")?;
        if onboarding
            .as_ref()
            .map(|state| state.eligible)
            .unwrap_or(false)
        {
            return Err(
                "Finish setup first with Finish and open Trainer.",
            );
        }
        runtime.onboarding_cancel.store(false, Ordering::SeqCst);
        let _write = runtime.settings_write.lock().map_err(|_| "Outbeat couldn't get access to its settings. Quit and reopen Outbeat.")?;
        if runtime.quitting.load(Ordering::SeqCst) { return Err("Outbeat is quitting."); }
        if runtime.live_unknown.load(Ordering::SeqCst) {
            let reconciled = runtime.service.try_lock().ok().and_then(|mut guard| guard.as_mut().map(|owned| owned.reconcile_live())).unwrap_or(false);
            if !reconciled { return Err("Outbeat still can't tell which changes took effect. Reopen Settings or quit and reopen Outbeat before saving again."); }
            runtime.live_unknown.store(false, Ordering::SeqCst);
        }
        let (fields, _) = settings::validate(&resources(&app)?, &input.fields)?;
        if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
            run.confine(&fields)?;
        }
        let path = settings_path(&app)?;
        settings::check_revision(&path, &input.expected_revision)?;
        let garmin_warning = garmin_key_check::before_commit(&app, &input.garmin_key, false)?;
        if runtime.quitting.load(Ordering::SeqCst) || runtime.onboarding_cancel.load(Ordering::SeqCst) { return Err("Save cancelled; no new settings were saved."); }
        let mut service = runtime.service.try_lock().ok();
        let committed = settings::save_confirmed(&path, settings::SaveInput { fields, ..input })?;
        let mut restart_required = false;
        let result = (|| {
            let path = settings_path(&app)?;
            let revision = settings::revision(&path)?;
            let saved = settings::load(&path)?;
            if settings::revision(&path)? != revision || saved.fields != committed.fields { return Err("Committed authority changed during projection."); }
            restart_required = committed.durable && (live_settings::restart_delta(
                &committed.previous_fields,
                &saved.fields,
                service.as_ref().and_then(|guard| guard.as_ref()).map(|owned| &owned.live.startup_fields),
            ) || (committed.garmin_changed && service.as_ref().and_then(|guard| guard.as_ref()).map(|owned| owned.live.pending_garmin(&saved)).unwrap_or(true)));
            if runtime.quitting.load(Ordering::SeqCst) { return Ok(vec![(" Settings were saved, but changes didn't take effect because Outbeat is quitting.", true)]); }
            let Some(owned) = service.as_mut().and_then(|guard| guard.as_mut()) else {
                if runtime.require_garmin.load(Ordering::SeqCst) && committed.durable && committed.garmin_changed && saved.garmin_api_key.is_some() {
                    return Ok(vec![(" Quit and reopen Outbeat to start.", false)]);
                }
                return Ok(vec![(" Settings were saved, but Outbeat was busy or its local service wasn't running. Quit and reopen to apply the changes.", true)]);
            };
            let subscription_warning = if saved.chat_catalog.as_ref().map(|catalog| catalog.entries.iter().any(|entry| entry.provider == "chatgpt")).unwrap_or(false) {
                let owner = runtime.chatgpt.lock().ok().and_then(|owner| owner.clone());
                if owner.map(|owner| owned.update_chatgpt(&owner.metadata()).is_ok()).unwrap_or(false) { "" } else { " Outbeat couldn't confirm ChatGPT is ready. Quit and reopen Outbeat before using a ChatGPT model. Outbeat didn't switch providers." }
            } else { "" };
            let pending = if owned.live.pending_restart(&saved) { " Quit and reopen Outbeat to apply your other changes." } else { "" };
            let (outcome, applied) = match owned.apply_live(&saved, &revision) {
                Ok(()) => {
                    runtime.live_unknown.store(false, Ordering::SeqCst);
                    notify_model_settings(&app);
                    (" Changes that don't need a restart apply to new work.", true)
                },
                Err(live_settings::Failure::Unapplied) => (" Settings were saved but didn't take effect. Reopen Settings to check, or quit and reopen Outbeat to apply them.", false),
                Err(live_settings::Failure::Unknown) => {
                    runtime.live_unknown.store(true, Ordering::SeqCst);
                    (" Settings were saved, but Outbeat couldn't tell which changes took effect. Reopen Settings before saving again.", false)
                },
            };
            Ok::<Vec<(&'static str, bool)>, &'static str>(vec![(outcome, !applied), (pending, !restart_required), (subscription_warning, true)])
        })();
        let mut suffixes = result.unwrap_or_else(|_| vec![(" Outbeat couldn't confirm which saved changes took effect. Reopen Settings before making more changes.", true)]);
        if let Some(warning) = garmin_warning { suffixes.push((warning, true)); }
        Ok(settings::save_result(committed.message, committed.durable, restart_required, &suffixes))
        })();
        if let Ok(mut failure) = runtime.setup_failure.lock() {
            *failure = result.as_ref().err().copied();
        }
        result
    })
    .await
    .map_err(|_| "Outbeat was interrupted while saving. Reopen Settings to check what was saved.".to_string())?
    .map_err(str::to_owned)
}
#[tauri::command]
fn read_onboarding(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<onboarding::Snapshot, String> {
    setup_only(&window)?;
    let runtime = app.state::<Runtime>();
    let state = runtime
        .onboarding
        .try_lock()
        .map_err(|_| "Setup is still working. Wait for it to finish.")?;
    let mut snapshot = state
        .as_ref()
        .ok_or("Outbeat lost track of setup. Quit and reopen Outbeat.")?
        .snapshot();
    snapshot.requires_garmin = startup::garmin_required(&app);
    Ok(snapshot)
}
#[tauri::command]
fn cancel_onboarding(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    id: String,
) -> Result<(), String> {
    setup_only(&window)?;
    let runtime = app.state::<Runtime>();
    if *runtime.onboarding_id.lock().map_err(|_| {
        "Outbeat couldn't identify this setup session. Quit and reopen before trying again."
    })? != id
    {
        return Err(
            "This setup request is out of date. Reopen Outbeat before trying again.".into(),
        );
    }
    runtime.onboarding_cancel.store(true, Ordering::SeqCst);
    Ok(())
}
#[tauri::command]
async fn finish_onboarding(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    input: onboarding::FinishInput,
) -> Result<onboarding::FinishResult, String> {
    setup_only(&window)?;
    if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
        if !run.accepts_finish(&input) {
            return Err("First-run history selection/configuration scope refused.".into());
        }
    } else {
        private_setup_only(&window)?;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runtime = app.state::<Runtime>();
        let mut guard = runtime.onboarding.try_lock().map_err(|_| "Setup is still working. Wait for it to finish.".to_owned())?;
        let state = guard.as_mut().ok_or("Outbeat lost track of setup. Quit and reopen Outbeat.")?;
        if !state.eligible || state.id != input.id || runtime.quitting.load(Ordering::SeqCst) { return Err("Outbeat can't finish this setup session. Existing settings weren't replaced. Quit and reopen Outbeat.".into()); }
        if runtime.service.try_lock().map(|service| service.is_some()).unwrap_or(true) { return Err("Outbeat is already open or starting, so setup can't change its settings. Quit and reopen before continuing.".into()); }
        runtime.onboarding_cancel.store(false, Ordering::SeqCst);
        let result = (|| -> Result<onboarding::FinishResult, &'static str> {
            let write = runtime.settings_write.try_lock().map_err(|_| "Outbeat is still working on your settings. Wait for it to finish.")?;
            let path = settings_path(&app)?;
            let mut message = String::new();
            if !state.settings_committed {
                if !matches!(std::fs::symlink_metadata(&path), Err(e) if e.kind() == std::io::ErrorKind::NotFound) { return Err("Outbeat found settings saved during setup and didn't replace them. Quit and reopen to use them."); }
                let fresh = matches!(input.selection, onboarding::Selection::CreateNew);
                let mut frame = settings::preview(&input.settings)?;
                let validated = onboarding::bundled(&resources(&app)?, if fresh {"--validate-new-activation"} else {"--validate-existing-activation"}, &mut frame, 128 * 1024, &runtime.onboarding_cancel, &runtime.quitting)?;
                #[derive(serde::Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Validated { ok: bool, fields: std::collections::BTreeMap<String, String> }
                let validated: Validated = serde_json::from_slice(&validated).map_err(|_| "Outbeat couldn't understand the result of the settings check. Quit and reopen Outbeat.")?;
                if !validated.ok { return Err("Outbeat couldn't use the setup settings. Review your choices before trying Finish again."); }
                let target = PathBuf::from(validated.fields.get("DATABASE_PATH").ok_or("Select a database.")?);
                if let Some(db) = &state.database { db.verify(&target)?; }
                let warning = garmin_key_check::before_commit(&app, &input.settings.garmin_key, startup::garmin_required(&app))?;
                if runtime.quitting.load(Ordering::SeqCst) || runtime.onboarding_cancel.load(Ordering::SeqCst) { return Err("Setup cancelled; no new settings were saved."); }
                if fresh {
                    if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
                        run.initialize_created_database(|| {
                            onboarding::initialize(&resources(&app)?, &target, &state.root, &mut state.database, &runtime.onboarding_cancel, &runtime.quitting)?;
                            state.database.as_ref().ok_or("Created database identity unavailable.")
                        })?;
                    } else {
                        onboarding::initialize(&resources(&app)?, &target, &state.root, &mut state.database, &runtime.onboarding_cancel, &runtime.quitting)?;
                    }
                }
                if runtime.onboarding_cancel.load(Ordering::SeqCst) || runtime.quitting.load(Ordering::SeqCst) { return Err("Setup was cancelled. Anything already saved is kept. Use Finish to continue setup when you're ready."); }
                let fields = onboarding::validate(&resources(&app)?, &validated.fields, &runtime.onboarding_cancel, &runtime.quitting)?;
                if runtime.quitting.load(Ordering::SeqCst) || runtime.onboarding_cancel.load(Ordering::SeqCst) { return Err("Setup cancelled; no new settings were saved."); }
                message = settings::save_new(&path, settings::SaveInput { fields, ..input.settings })?;
                state.settings_committed = true;
                state.garmin_warning = warning;
                state.saved_settings = Some(onboarding::OwnedSettings::capture(&path)?);
            }
            state.saved_settings.as_ref().ok_or("Outbeat saved settings but couldn't verify the file. Keep it, then quit and reopen Outbeat.")?.verify(&path)?;
            drop(write);
            if runtime.onboarding_cancel.load(Ordering::SeqCst) { return Err("Setup was cancelled after saving your settings. Finish will use only those saved settings."); }
            let ready = launch(&app, None, state.garmin_warning.is_some()).inspect_err(|message| {
                if !runtime.onboarding_cancel.load(Ordering::SeqCst) && !runtime.quitting.load(Ordering::SeqCst) {
                    startup::error(&app, message);
                }
            })?;
            state.eligible = false;
            Ok(onboarding::FinishResult { message: format!("{ready} {message}{}", state.garmin_warning.unwrap_or_default()), warning: state.garmin_warning.map(str::trim) })
        })();
        if let Ok(mut failure) = runtime.setup_failure.lock() { *failure = result.as_ref().err().copied(); }
        result.map_err(|error| {
            let saved = match (state.database.is_some(), state.settings_committed) {
                (true, true) => " Your new database and settings were saved and won't be replaced.",
                (true, false) => " Your new database was saved, but your settings weren't. Outbeat won't replace the database.",
                (false, true) => " Your settings were saved and won't be replaced.",
                (false, false) => "",
            };
            format!("{error}{saved}")
        })
    }).await.map_err(|_| "Outbeat couldn't confirm what setup saved. Quit and reopen to check before trying again.".to_owned())?
}

#[tauri::command]
async fn choose_path(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    kind: String,
) -> Result<Option<String>, String> {
    private_setup_only(&window)?;
    if !["path", "directory"].contains(&kind.as_str()) {
        return Err("Unsupported selection.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let picker = app
            .dialog()
            .file()
            .set_title("Choose your database. Nothing is moved.");
        let selected = if kind == "directory" {
            picker.blocking_pick_folder()
        } else {
            picker.blocking_pick_file()
        };
        selected
            .map(|file| {
                file.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
                    .map_err(|_| "Select a local path, not a URL.".to_string())
            })
            .transpose()
    })
    .await
    .map_err(|_| {
        "Outbeat couldn't finish choosing the location. Use Choose… to try again.".to_string()
    })?
}
fn main() {
    let intent = isolated_run::intent(&std::env::args_os().skip(1).collect::<Vec<_>>());
    let ordinary = match intent.and_then(|path| {
        path.map(|path| isolated_run::Admission::load(&path).map(std::sync::Arc::new))
            .transpose()
    }) {
        Ok(run) => run,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    };
    if let Some(run) = &ordinary {
        #[cfg(unix)]
        // SAFETY: This runs at isolated-host startup; 0o077 is a valid Unix permission mask and no pointer is passed.
        unsafe {
            libc::umask(0o077);
        }
        let tmp = run.descriptor.root.join("tmp");
        #[cfg(windows)]
        {
            std::env::set_var("TEMP", &tmp);
            std::env::set_var("TMP", &tmp);
        }
        std::env::set_var("TMPDIR", tmp);
    }
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    #[allow(unused_mut)]
    let mut isolated = ordinary.is_some();
    if let Some(run) = &ordinary {
        context.config_mut().identifier = run.identifier();
        context.config_mut().app.windows.clear();
    }
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    let smoke = match smoke_config::Config::load() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("Smoke admission refused: {error}");
            std::process::exit(1);
        }
    };
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if let Some(config) = &smoke {
        if Some(config.source.as_str()) != option_env!("TRAINER_BUILD_SOURCE") {
            eprintln!("Smoke build/source mismatch");
            std::process::exit(1);
        }
        isolated = true;
        context.config_mut().identifier = config.identifier();
        context.config_mut().app.windows.clear();
    }
    #[cfg(all(feature = "release-probe", not(debug_assertions)))]
    if !isolated {
        eprintln!("Release probe requires explicit isolated config");
        std::process::exit(1);
    }
    let mut builder = tauri::Builder::default();
    #[cfg(all(feature = "release-probe", not(debug_assertions)))]
    {
        builder = builder.on_page_load(|webview, payload| {
        if payload.event()==tauri::webview::PageLoadEvent::Finished && webview.label()=="trainer" {
            let _=webview.eval("window.__TAURI_INTERNALS__.invoke('smoke_result',{}).then(()=>{location.href='trainer-release-probe://unexpected'}).catch(error=>{location.href=String(error).includes('not found')?'trainer-release-probe://not-found':String(error).includes('not allowed')?'trainer-release-probe://permission-refused':'trainer-release-probe://unexpected'})");
        }
    });
    }
    #[cfg(target_os = "macos")]
    if isolated {
        builder = builder.activate_ignoring_other_apps(false);
    }
    if !isolated {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            let window = ["startup", "trainer", "setup"]
                .into_iter()
                .filter_map(|label| app.get_webview_window(label))
                .find(|window| window.is_visible().unwrap_or(false))
                .or_else(|| app.get_webview_window("setup"));
            if let Some(window) = window {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }));
    }
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(Runtime::default());
    #[cfg(any(debug_assertions, not(feature = "release-probe")))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        about::about_metadata,
        about::about_link,
        about::about_close,
        setup_status,
        read_onboarding,
        finish_onboarding,
        cancel_onboarding,
        read_settings,
        save_settings,
        settings_close,
        choose_path,
        open_garmin_key_page,
        reveal_diagnostics,
        chatgpt_connections,
        chatgpt_connect,
        chatgpt_action,
        chatgpt_context,
        setup_requires_garmin,
        startup::startup_status,
        startup::startup_open_settings,
        startup::startup_quit,
        dev_bridge::smoke_result
    ]);
    #[cfg(all(not(debug_assertions), feature = "release-probe"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        about::about_metadata,
        about::about_link,
        about::about_close,
        setup_status,
        read_onboarding,
        finish_onboarding,
        cancel_onboarding,
        read_settings,
        save_settings,
        settings_close,
        choose_path,
        open_garmin_key_page,
        reveal_diagnostics,
        chatgpt_connections,
        chatgpt_connect,
        chatgpt_action,
        chatgpt_context,
        setup_requires_garmin,
        startup::startup_status,
        startup::startup_open_settings,
        startup::startup_quit
    ]);
    let app = builder.on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if window.label() == "setup" {
                    api.prevent_close();
                    settings_closed(app);
                    if app.get_webview_window("trainer").is_some() { let _ = window.hide(); }
                    else { app.exit(0); }
                } else if window.label() == "startup" {
                    api.prevent_close();
                    app.exit(0);
                } else if window.label() == "trainer" {
                    let runtime = app.state::<Runtime>();
                    let running = runtime.service.try_lock().map(|guard| guard.is_some()).unwrap_or(true);
                    if running { api.prevent_close(); app.exit(0); }
                }
            }
        })
        .setup(move |app| {
            #[cfg(any(debug_assertions, feature = "release-probe"))]
            if let Some(config) = smoke {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                #[cfg(debug_assertions)]
                dev_bridge::start(app.handle(), config.clone().into())?;
                app.manage(config);
            }
            if let Some(run) = ordinary {
                #[cfg(target_os = "macos")]
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                app.manage(run.clone());
                #[cfg(not(feature = "release-probe"))]
                dev_bridge::start(app.handle(), dev_bridge::Config {
                    run_id: run.descriptor.run_id.clone(), token: run.descriptor.capability.clone(), root: run.descriptor.root.clone(),
                    source: run.descriptor.source_fingerprint.clone(), port: run.descriptor.control_port, ordinary: Some(run.clone()),
                })?;
                let mut setup = WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                    .title("Outbeat — isolated Settings").inner_size(900.0, 820.0)
                    .visible(false).focused(false).incognito(true).data_directory(run.descriptor.root.join("setup-profile"))
                    .on_navigation(|url| startup::local_document(url, "/index.html"))
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
                #[cfg(any(debug_assertions, not(feature = "release-probe")))]
                if run.descriptor.history_setup.is_some() {
                    setup = setup.initialization_script(include_str!("../debug/capture-mask.js"))
                        .initialization_script(include_str!("../debug/history-setup.js"))
                        .on_navigation(|url| startup::local_document(url, "/index.html") && history_setup::document(url));
                }
                setup.build()?;
            }
            let settings = settings_path(app.handle());
            #[cfg(target_os = "macos")]
            if let Ok(path) = &settings { window_geometry::initialize(app.handle(), path); }
            let root = if let Some(run) = app.try_state::<std::sync::Arc<isolated_run::Admission>>() {
                if run.descriptor.history_setup.is_some() { run.descriptor.root.clone() }
                else { run.descriptor.root.join("app-data") }
            } else { app.path().app_data_dir()?.join("private") };
            let _ = app.state::<Runtime>().private_root.set(root.clone());
            let state = onboarding::State::new(settings.as_deref().ok(), root);
            let eligible = state.eligible;
            *app.state::<Runtime>().onboarding_id.lock().map_err(|_| std::io::Error::other("Setup identity unavailable"))? = state.id.clone();
            *app.state::<Runtime>().onboarding.lock().map_err(|_| std::io::Error::other("Setup state unavailable"))? = Some(state);
            if !isolated {
                WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                    .title("Outbeat — Settings").inner_size(900.0, 820.0)
                    .visible(false)
                    .on_navigation(|url| startup::local_document(url, "/index.html"))
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                    .build()?;
            }
            startup::build_window(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                let app_menu = tauri::menu::SubmenuBuilder::new(app, "Outbeat")
                    .text("about", "About").separator()
                    .text("configuration", "Settings…").separator().quit_with_text("Quit").build()?;
                let edit_menu = tauri::menu::SubmenuBuilder::new(app, "Edit")
                    .undo().redo().separator().cut().copy().paste().select_all().build()?;
                let menu = tauri::menu::MenuBuilder::new(app).item(&app_menu).item(&edit_menu).build()?;
                app.set_menu(menu)?;
            }
            #[cfg(windows)]
            {
                let file_menu = tauri::menu::SubmenuBuilder::new(app, "File")
                    .text("configuration", "Settings…").separator().quit().build()?;
                let menu = tauri::menu::MenuBuilder::new(app).item(&file_menu).build()?;
                app.set_menu(menu)?;
            }
            app.on_menu_event(|app, event| {
                if event.id().as_ref() == "about" && about::show(app).is_err() {
                    eprintln!("About window could not open.");
                }
                if event.id().as_ref() == "configuration" {
                    let _ = startup::show_settings(app);
                }
            });
            let signal_handle = app.handle().clone();
            ctrlc::set_handler(move || signal_handle.exit(0))?;
            if app.try_state::<std::sync::Arc<isolated_run::Admission>>().is_some() {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    isolated_run::wait_for_owner_loss(&mut std::io::stdin());
                    handle.state::<Runtime>().onboarding_cancel.store(true, Ordering::SeqCst);
                    handle.exit(0);
                });
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || startup::open(&handle, settings, eligible));
            let handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_millis(250));
                let runtime = handle.state::<Runtime>();
                if runtime.quitting.load(Ordering::SeqCst) { break; }
                #[cfg(target_os = "macos")]
                {
                    let app = handle.clone();
                    let _ = handle.run_on_main_thread(move || window_geometry::tick(&app, false));
                }
                if let Ok(mut guard) = runtime.service.try_lock() {
                    if guard.as_mut().map(|service| service.exited()).unwrap_or(false) {
                        guard.take();
                        drop(guard);
                        startup::error(&handle, "The local service stopped. Work in progress may have been interrupted, but saved chats and sync progress are kept. Quit and reopen Outbeat.");
                        if let Some(window) = handle.get_webview_window("trainer") { let _ = window.destroy(); }
                    }
                };
            });
            Ok(())
        })
        .build(context)
        .expect("Native desktop initialization failed");
    app.run(|handle, event| {
        if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
            let runtime = handle.state::<Runtime>();
            if !runtime.shutdown_complete.load(Ordering::SeqCst) {
                api.prevent_exit();
                if !runtime.quitting.swap(true, Ordering::SeqCst) {
                    #[cfg(target_os = "macos")]
                    window_geometry::tick(handle, true);
                    let handle = handle.clone();
                    std::thread::spawn(move || {
                        stop_runtime(&handle);
                        handle
                            .state::<Runtime>()
                            .shutdown_complete
                            .store(true, Ordering::SeqCst);
                        handle.exit(code.unwrap_or(0));
                    });
                }
            }
        } else if let tauri::RunEvent::Exit = event {
            stop_runtime(handle);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn settings_close_is_setup_only_and_never_applies_without_trainer() {
        assert!(settings_close_admitted("setup", true).is_ok());
        for label in ["trainer", "about", "setup-other", ""] {
            assert_eq!(
                settings_close_admitted(label, true),
                Err("Local settings window only.")
            );
        }
        assert_eq!(
            settings_close_admitted("setup", false),
            Err("Settings stays open without Trainer; use the window close button.")
        );
    }
}

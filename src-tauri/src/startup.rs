use crate::{isolated_run, settings, Runtime};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{atomic::Ordering, Arc},
};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

#[derive(Clone, Copy, Default, Serialize)]
#[serde(tag = "stage", content = "message", rename_all = "kebab-case")]
pub enum Stage {
    #[default]
    CheckingSettings,
    StartingOutbeat,
    UpgradingData,
    Opening,
    Error(&'static str),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Launch {
    FirstRun,
    Recovery(&'static str),
    RequireGarmin,
    Start,
}

pub fn decision(
    eligible: bool,
    saved_key: Result<&str, &'static str>,
    isolated_keyless: bool,
) -> Launch {
    if eligible {
        return Launch::FirstRun;
    }
    match saved_key {
        Err(message) => Launch::Recovery(message),
        Ok("configured") => Launch::Start,
        Ok("not configured" | "reconnect-required") if isolated_keyless => Launch::Start,
        Ok(_) => Launch::RequireGarmin,
    }
}

pub fn isolated(app: &tauri::AppHandle) -> bool {
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if app.try_state::<crate::smoke_config::Config>().is_some() {
        return true;
    }
    app.try_state::<Arc<isolated_run::Admission>>().is_some()
}

pub fn garmin_required(app: &tauri::AppHandle) -> bool {
    if let Some(run) = app.try_state::<Arc<isolated_run::Admission>>() {
        return run.descriptor.garmin_startup();
    }
    !isolated(app)
}

pub fn local_document(url: &tauri::Url, page: &str) -> bool {
    ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost")))
        && (url.path() == page || (page == "/index.html" && matches!(url.path(), "" | "/")))
        && url.query().is_none()
        && url.fragment().is_none()
}

pub fn build_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let mut window =
        WebviewWindowBuilder::new(app, "startup", WebviewUrl::App("startup.html".into()))
            .title("Outbeat")
            .inner_size(440.0, 300.0)
            .center()
            .resizable(false)
            .visible(false)
            .on_navigation(|url| local_document(url, "/startup.html"))
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    if let Some(run) = app.try_state::<Arc<isolated_run::Admission>>() {
        window = window
            .focused(false)
            .incognito(true)
            .data_directory(run.descriptor.root.join("setup-profile"));
    }
    #[cfg(any(debug_assertions, feature = "release-probe"))]
    if let Some(config) = app.try_state::<crate::smoke_config::Config>() {
        window = window
            .focused(false)
            .incognito(true)
            .data_directory(config.root.join("profile"));
    }
    window.build()?;
    Ok(())
}

fn show(app: &tauri::AppHandle, label: &str) -> Result<(), &'static str> {
    if app.state::<Runtime>().quitting.load(Ordering::SeqCst) {
        return Err("App is quitting.");
    }
    let window = app.get_webview_window(label).ok_or("Window unavailable.")?;
    window.show().map_err(|_| "Window could not open.")?;
    if !isolated(app) {
        let _ = window.set_focus();
    }
    Ok(())
}

pub fn show_settings(app: &tauri::AppHandle) -> Result<(), &'static str> {
    show(app, "setup")?;
    let _ = app.emit_to("setup", "desktop-settings-opened", ());
    Ok(())
}

pub fn error(app: &tauri::AppHandle, message: &'static str) {
    crate::status(app, message);
    set(app, Stage::Error(message));
    let _ = show(app, "startup");
}

pub fn open(app: &tauri::AppHandle, path: Result<PathBuf, &'static str>, eligible: bool) {
    let ordinary = app.try_state::<Arc<isolated_run::Admission>>();
    if eligible {
        if garmin_required(app) {
            let _ = show_settings(app);
        }
        return;
    }
    let saved = path
        .and_then(|path| settings::snapshot(&path, false))
        .and_then(|snapshot| {
            snapshot
                .saved
                .then_some(snapshot)
                .ok_or("Saved settings are unavailable. Reopen Outbeat to check them again.")
        });
    match decision(
        false,
        saved
            .as_ref()
            .map(|view| view.garmin)
            .map_err(|error| *error),
        !garmin_required(app),
    ) {
        Launch::FirstRun => unreachable!(),
        Launch::Recovery(message) => {
            crate::status(app, message);
            if let Some(run) = ordinary {
                if !run.refusal_only() || message != settings::UNSUPPORTED_V1 {
                    eprintln!("Isolated runtime startup refused: {message}");
                    app.exit(1);
                }
            } else {
                let _ = show_settings(app);
            }
        }
        Launch::RequireGarmin => {
            app.state::<Runtime>()
                .require_garmin
                .store(true, Ordering::SeqCst);
            let _ = app.emit_to("setup", "desktop-requires-garmin", ());
            let _ = show_settings(app);
        }
        Launch::Start => {
            let _ = show(app, "startup");
            #[cfg(all(
                target_os = "macos",
                any(debug_assertions, not(feature = "release-probe"))
            ))]
            if let Some(run) = ordinary
                .as_ref()
                .filter(|run| run.descriptor.garmin_startup())
            {
                set(app, Stage::StartingOutbeat);
                if crate::history_setup::capture_startup_progress(app, run).is_err() {
                    eprintln!("Isolated startup progress capture refused.");
                    app.exit(1);
                    return;
                }
            }
            let revision = saved.as_ref().ok().map(|view| view.revision.as_str());
            match crate::launch(app, revision, false) {
                Ok(message) => crate::status(app, &message),
                Err(message)
                    if ordinary
                        .as_ref()
                        .is_some_and(|run| !run.descriptor.garmin_startup()) =>
                {
                    error(app, message);
                    eprintln!("Isolated runtime startup refused: {message}");
                    app.exit(1);
                }
                Err(message) => error(app, message),
            }
        }
    }
}

pub fn set(app: &tauri::AppHandle, stage: Stage) {
    if let Ok(mut saved) = app.state::<crate::Runtime>().startup.lock() {
        *saved = stage;
        let _ = app.emit_to("startup", "startup-stage", stage);
    }
}

fn startup_only(window: &tauri::WebviewWindow) -> Result<(), &'static str> {
    if window.label() != "startup" {
        return Err("Local startup window only.");
    }
    Ok(())
}

#[tauri::command]
pub fn startup_status(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Stage, &'static str> {
    startup_only(&window)?;
    app.state::<crate::Runtime>()
        .startup
        .lock()
        .map(|stage| *stage)
        .map_err(|_| "Startup status unavailable.")
}

#[tauri::command]
pub fn startup_open_settings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), &'static str> {
    startup_only(&window)?;
    if !matches!(startup_status(app.clone(), window)?, Stage::Error(_)) {
        return Err("Startup is still in progress.");
    }
    show_settings(&app)
}

#[tauri::command]
pub fn startup_quit(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), &'static str> {
    startup_only(&window)?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_document_admits_the_embedded_app_entry_only() {
        for entry in [
            "tauri://localhost",
            "tauri://localhost/",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "http://tauri.localhost/index.html",
        ] {
            assert!(
                local_document(&entry.parse().unwrap(), "/index.html"),
                "{entry}"
            );
        }
        for entry in [
            "tauri://localhost?other",
            "tauri://localhost#other",
            "tauri://localhost/startup.html",
            "tauri://other/index.html",
            "https://example.invalid/index.html",
        ] {
            assert!(
                !local_document(&entry.parse().unwrap(), "/index.html"),
                "{entry}"
            );
        }
        assert!(!local_document(
            &"tauri://localhost".parse().unwrap(),
            "/startup.html"
        ));
    }

    #[test]
    fn settings_route_before_backend_admission() {
        assert_eq!(
            decision(true, Ok("not configured"), false),
            Launch::FirstRun
        );
        assert_eq!(
            decision(false, Err("unsafe"), true),
            Launch::Recovery("unsafe")
        );
        assert_eq!(decision(false, Ok("configured"), false), Launch::Start);
        assert_eq!(
            decision(false, Ok("not configured"), false),
            Launch::RequireGarmin
        );
        assert_eq!(decision(false, Ok("not configured"), true), Launch::Start);
        assert_eq!(
            decision(false, Ok("reconnect-required"), false),
            Launch::RequireGarmin
        );
        assert_eq!(
            decision(false, Ok("reconnect-required"), true),
            Launch::Start
        );
    }
}

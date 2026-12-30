use crate::{isolated_run, onboarding, settings, Runtime};
use serde::Deserialize;
use std::sync::{atomic::Ordering, Arc};
use tauri::Manager;

pub const WARNING: &str =
    " Garmin couldn't check the key. It was saved; use Sync → Verify connection later.";
const REFUSED_WARNING: &str = " Garmin did not accept this key. Check it and its end date in Garmin Connect. If a new key gets the same response, the problem may be on Garmin’s side.";
const REJECTED: &str = "Garmin rejected the Personal API key or it has expired. Check it privately in Settings or create a new key in Garmin Connect.";

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Outcome {
    Verified,
    KeyRejected,
    KeyRefused,
    Inconclusive,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResultFrame {
    ok: bool,
    state: Outcome,
}

fn interpret(bytes: &[u8]) -> Result<Option<&'static str>, &'static str> {
    let invalid =
        "Outbeat couldn't read the result of the Garmin key check. Quit and reopen Outbeat before trying again.";
    match serde_json::from_slice::<ResultFrame>(bytes).map_err(|_| invalid)? {
        ResultFrame {
            ok: true,
            state: Outcome::Verified,
        } => Ok(None),
        ResultFrame {
            ok: false,
            state: Outcome::Inconclusive,
        } => Ok(Some(WARNING)),
        ResultFrame {
            ok: false,
            state: Outcome::KeyRejected,
        } => Err(REJECTED),
        ResultFrame {
            ok: false,
            state: Outcome::KeyRefused,
        } => Ok(Some(REFUSED_WARNING)),
        _ => Err(invalid),
    }
}

pub fn before_commit(
    app: &tauri::AppHandle,
    update: &settings::KeyUpdate,
    required: bool,
) -> Result<Option<&'static str>, &'static str> {
    let settings::KeyUpdate::Replace { value } = update else {
        return if required {
            Err("Enter your Garmin Personal API key before finishing setup.")
        } else {
            Ok(None)
        };
    };
    if !settings::valid_garmin_key(value) {
        return Err("Paste only the Garmin Personal API key, without spaces or placeholder text.");
    }
    let ordinary = app.try_state::<Arc<isolated_run::Admission>>();
    let fixture = if let Some(run) = &ordinary {
        run.verify_settings()?;
        Some(
            run.descriptor
                .garmin_fixture
                .as_ref()
                .ok_or("Isolated Garmin key checks require an owned fixture.")?,
        )
    } else if crate::startup::isolated(app) {
        return Err("Isolated Garmin key checks require an owned fixture.");
    } else {
        None
    };
    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct CheckFrame<'a> {
        garmin_key: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        garmin_fixture: Option<FixtureFrame<'a>>,
    }
    #[derive(serde::Serialize)]
    struct FixtureFrame<'a> {
        origin: String,
        capability: &'a str,
    }
    let resources = crate::resources(app)?;
    let mut frame = serde_json::to_vec(&CheckFrame {
        garmin_key: value,
        garmin_fixture: fixture.map(|fixture| FixtureFrame {
            origin: format!("http://127.0.0.1:{}", fixture.port),
            capability: &fixture.capability,
        }),
    })
    .map_err(|_| "Outbeat couldn't prepare the Garmin key for checking. Reopen Settings and paste the key again.")?;
    frame.push(b'\n');
    let runtime = app.state::<Runtime>();
    let result = onboarding::bundled(
        &resources,
        "--check-garmin-key",
        &mut frame,
        256,
        &runtime.onboarding_cancel,
        &runtime.quitting,
    );
    frame.fill(0);
    if runtime.onboarding_cancel.load(Ordering::SeqCst) || runtime.quitting.load(Ordering::SeqCst) {
        return Err("Garmin key check cancelled. No new settings were saved.");
    }
    match result {
        Ok(bytes) => interpret(&bytes),
        Err(onboarding::BUNDLED_TIMEOUT) => Ok(Some(WARNING)),
        Err(message) => Err(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_valid_check_frame_can_admit_the_key() {
        assert_eq!(interpret(br#"{"ok":true,"state":"verified"}"#), Ok(None));
        assert_eq!(
            interpret(br#"{"ok":false,"state":"inconclusive"}"#),
            Ok(Some(WARNING))
        );
        assert_eq!(
            interpret(br#"{"ok":false,"state":"key-rejected"}"#),
            Err(REJECTED)
        );
        assert_eq!(
            interpret(br#"{"ok":false,"state":"key-refused"}"#),
            Ok(Some(REFUSED_WARNING))
        );
        for malformed in [
            br#"{"ok":false,"state":"verified"}"#.as_slice(),
            br#"{"ok":true,"state":"inconclusive"}"#,
            br#"{"ok":true,"state":"verified","detail":"private"}"#,
        ] {
            assert!(interpret(malformed).is_err());
        }
    }
}

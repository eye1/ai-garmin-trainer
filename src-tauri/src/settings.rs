use crate::{
    chat_catalog::{self, Catalog},
    private_store,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const SLOTS: [&str; 4] = [
    "OPENAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "OPENROUTER_API_KEY",
    "ANTHROPIC_API_KEY",
];
pub const MAPBOX_SLOT: &str = "MAPBOX_ACCESS_TOKEN";
pub fn known_slot(slot: &str) -> bool {
    SLOTS.contains(&slot) || slot == MAPBOX_SLOT
}
fn valid_slot_value(slot: &str, value: &str) -> bool {
    valid_secret(value)
        && (slot != MAPBOX_SLOT
            || (value.starts_with("pk.")
                && value.len() <= 4096
                && value.bytes().all(|b| b.is_ascii_graphic())))
}
pub const MAPBOX_TOKEN_REFUSED: &str =
    "Enter a Mapbox public token starting with pk.; secret tokens are not accepted.";
pub const UNSUPPORTED_V1: &str = "This version of Outbeat can't open your old settings. Your files are unchanged. Open Outbeat 0.2.0 or earlier once to update the settings.";
const RETIRED_GARMIN_FIELDS: [&str; 6] = [
    "GARMIN_MCP_TOKEN_DIR",
    "GARMIN_MCP_COMMAND",
    "GARMIN_FIT_BASELINE_COMMAND",
    "GARMIN_FIT_SPEED_COMMAND",
    "GARMIN_FIT_DISTANCE_COMMAND",
    "GARMIN_FIT_ALTITUDE_COMMAND",
];
const RETIRED_MEMORY_FIELDS: [&str; 8] = [
    "MEMORY_ENABLED",
    "MEMORY_EMBEDDING_PROVIDER",
    "MEMORY_EMBEDDING_MODEL",
    "MEMORY_EMBEDDING_BASE_URL",
    "MEMORY_EMBEDDING_DIMS",
    "MEMORY_TIMEOUT_MS",
    "MEMORY_EXTRACTION_MODE",
    "MEMORY_EXTRACTION_TIMEOUT_MS",
];
fn retired_field(key: &str) -> bool {
    RETIRED_GARMIN_FIELDS.contains(&key) || RETIRED_MEMORY_FIELDS.contains(&key)
}
fn refuse_retired_edits(fields: &BTreeMap<String, String>) -> Result<(), &'static str> {
    if fields
        .keys()
        .any(|key| RETIRED_GARMIN_FIELDS.contains(&key.as_str()))
    {
        return Err("Old Garmin settings can't be changed. Reopen Settings.");
    }
    if fields
        .keys()
        .any(|key| RETIRED_MEMORY_FIELDS.contains(&key.as_str()))
    {
        return Err("Old memory settings can't be changed. Reopen Settings.");
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SelectionCompatibility {
    pub database: Option<String>,
    pub catalog: Catalog,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub version: u8,
    pub fields: BTreeMap<String, String>,
    pub keys: BTreeMap<String, String>,
    #[serde(
        rename = "chatCatalog",
        skip_serializing_if = "Option::is_none",
        default
    )]
    pub chat_catalog: Option<Catalog>,
    #[serde(
        rename = "selectionCompatibility",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub selection_compatibility: Option<SelectionCompatibility>,
    #[serde(
        rename = "garminApiKey",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub garmin_api_key: Option<String>,
}
#[derive(Deserialize, Default)]
#[serde(tag = "intent", rename_all = "lowercase", deny_unknown_fields)]
pub enum KeyUpdate {
    #[default]
    Unchanged,
    Replace {
        value: String,
    },
    Clear,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SaveInput {
    pub fields: BTreeMap<String, String>,
    pub keys: BTreeMap<String, KeyUpdate>,
    #[serde(rename = "chatCatalog")]
    pub chat_catalog: Catalog,
    #[serde(rename = "expectedRevision")]
    pub expected_revision: String,
    #[serde(rename = "garminKey", default)]
    pub garmin_key: KeyUpdate,
}
#[derive(Serialize)]
pub struct Snapshot {
    pub fields: BTreeMap<String, String>,
    pub keys: BTreeMap<String, &'static str>,
    pub garmin: &'static str,
    pub saved: bool,
    pub running: bool,
    pub storage: &'static str,
    #[serde(rename = "chatCatalog")]
    pub chat_catalog: Catalog,
    pub revision: String,
    pub activation: String,
}
pub fn selected(directory: &Path) -> PathBuf {
    for name in ["settings-v3.json", "settings-v2.json", "settings-v1.json"] {
        let path = directory.join(name);
        if !matches!(fs::symlink_metadata(&path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
        {
            return path;
        }
    }
    directory.join("settings-v3.json")
}
pub fn private_file(path: &Path) -> Result<(), &'static str> {
    let meta =
        crate::private_fs::path_meta(path).map_err(|_| "Outbeat couldn't find or read the settings file. If you moved it, put it back and reopen Outbeat.")?;
    if !path.is_absolute()
        || !meta.private_file()
        || meta.len > 128 * 1024
        || !crate::private_fs::canonical(path)
    {
        return Err("Outbeat can't use this settings file safely. Restore a backup only your account can access, not a shortcut or link.");
    }
    Ok(())
}
fn valid_secret(value: &str) -> bool {
    let lower = value.trim().to_ascii_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| c == '-' || c == '_' || c.is_whitespace())
        .collect();
    !lower.is_empty()
        && value.len() <= 16384
        && !value.chars().any(char::is_control)
        && lower != "..."
        && !(lower.starts_with('<') && lower.ends_with('>'))
        && !words
            .first()
            .map(|word| {
                [
                    "replace",
                    "your",
                    "example",
                    "placeholder",
                    "changeme",
                    "todo",
                ]
                .contains(word)
            })
            .unwrap_or(false)
        && !words
            .iter()
            .any(|word| ["replace", "placeholder", "changeme"].contains(word))
}
pub fn valid_garmin_key(value: &str) -> bool {
    (8..=4096).contains(&value.len())
        && value.bytes().all(|b| b.is_ascii_graphic())
        && valid_secret(value)
}
fn reconnect_required(settings: &Settings) -> bool {
    settings.garmin_api_key.is_none()
        && settings
            .fields
            .get("GARMIN_MCP_TOKEN_DIR")
            .map(|value| !value.is_empty())
            .unwrap_or(false)
}
pub fn garmin_status(settings: &Settings) -> &'static str {
    if settings.garmin_api_key.is_some() {
        "configured"
    } else if reconnect_required(settings) {
        "reconnect-required"
    } else {
        "not configured"
    }
}
fn apply_garmin(next: &mut Settings, update: KeyUpdate) -> Result<(), &'static str> {
    match update {
        KeyUpdate::Unchanged => Ok(()),
        KeyUpdate::Clear => {
            next.garmin_api_key = None;
            Ok(())
        }
        KeyUpdate::Replace { value } => {
            if !valid_garmin_key(&value) {
                return Err("Enter a valid Garmin Personal API key or choose unchanged/clear.");
            }
            next.garmin_api_key = Some(value);
            Ok(())
        }
    }
}
fn decode(bytes: &[u8]) -> Result<Settings, &'static str> {
    let settings: Settings = serde_json::from_slice(bytes)
        .map_err(|_| "Outbeat couldn't read the saved settings. Keep the original file and try the Outbeat version that last saved it.")?;
    match settings.version {
        2 | 3 => (),
        1 => return Err(UNSUPPORTED_V1),
        _ => {
            return Err(
                "This version of Outbeat doesn't recognize the saved settings format. Keep the file and use the version that last saved it.",
            )
        }
    }
    let catalog: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../ui/settings-fields.json"))
            .map_err(|_| "Outbeat couldn't check the list of settings. Quit and reopen Outbeat.")?;
    if settings.fields.iter().any(|(key, value)| {
        (!catalog
            .iter()
            .any(|field| field["key"].as_str() == Some(key))
            && !retired_field(key))
            || value.len() > 2048
            || value.chars().any(char::is_control)
    }) {
        return Err("The file contains settings this version doesn't recognize. Keep it and use the Outbeat version that last saved it.");
    }
    if settings
        .fields
        .get("GARMIN_AUTO_SYNC")
        .is_some_and(|value| value != "true" && value != "false")
    {
        return Err(
            "Outbeat couldn't read the saved automatic sync setting. Keep your settings file and try the version that last saved it.",
        );
    }
    if let Some(prior) = &settings.selection_compatibility {
        if settings.version != 3
            || prior
                .database
                .as_ref()
                .map(|v| v.len() > 2048 || v.chars().any(char::is_control))
                .unwrap_or(false)
        {
            return Err("Outbeat couldn't use the saved database or model selection. Keep the settings file and try the version that last saved it.");
        }
        prior.catalog.validate()?;
    }
    if settings.version == 3 {
        settings
            .chat_catalog
            .as_ref()
            .ok_or("The saved model list is missing. Keep your settings file and try the Outbeat version that last saved it.")?
            .validate()?;
    } else if settings.chat_catalog.is_some() {
        return Err("This older settings file contains an unexpected model list. Keep the file and try the Outbeat version that last saved it.");
    }
    if settings
        .garmin_api_key
        .as_ref()
        .map(|key| settings.version != 3 || !valid_garmin_key(key))
        .unwrap_or(false)
    {
        return Err("Outbeat couldn't use the saved Garmin key. Keep your settings file and try the version that last saved it.");
    }
    if settings
        .keys
        .iter()
        .any(|(slot, value)| !known_slot(slot) || !valid_slot_value(slot, value))
    {
        return Err("Outbeat couldn't use the saved provider keys. Keep your settings file and try the version that last saved it.");
    }
    Ok(settings)
}
pub fn load(path: &Path) -> Result<Settings, &'static str> {
    let settings = decode(&private_store::read(path)?)?;
    if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
        if ["settings-v1.json", "settings-v2.json", "settings-v3.json"].contains(&name)
            && name != format!("settings-v{}.json", settings.version)
        {
            return Err("The settings file name doesn't match its format. Keep the original and restore a matching backup before reopening Outbeat.");
        }
    }
    Ok(settings)
}
pub fn revision(path: &Path) -> Result<String, &'static str> {
    match crate::private_fs::path_meta(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok("absent".into()),
        Err(_) => Err("Outbeat couldn't check which settings were saved. Reopen Settings before saving again."),
        Ok(m) => {
            private_file(path)?;
            Ok(m.revision())
        }
    }
}
pub fn check_revision(path: &Path, expected: &str) -> Result<(), &'static str> {
    if revision(path)? != expected {
        return Err("Settings changed while you were editing. Reopen Settings before saving again; your edits weren't saved.");
    }
    Ok(())
}
pub fn snapshot(path: &Path, running: bool) -> Result<Snapshot, &'static str> {
    let saved =
        !matches!(fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    let before = revision(path)?;
    let settings = if saved {
        load(path)?
    } else {
        Settings::default()
    };
    let chat_catalog = if saved {
        settings
            .chat_catalog
            .clone()
            .unwrap_or_else(|| chat_catalog::legacy(&settings.fields, &settings.keys))
    } else {
        Catalog::default()
    };
    chat_catalog.validate()?;
    check_revision(path, &before)?;
    Ok(Snapshot {
        chat_catalog,
        revision: before,
        activation:
            "Outbeat couldn't tell which settings took effect. Reopen Settings to check; nothing will be saved again automatically.".into(),
        keys: SLOTS
            .iter()
            .chain([&MAPBOX_SLOT])
            .map(|slot| {
                (
                    slot.to_string(),
                    if settings.keys.contains_key(*slot) {
                        "configured"
                    } else {
                        "not configured"
                    },
                )
            })
            .collect(),
        garmin: garmin_status(&settings),
        fields: settings
            .fields
            .into_iter()
            .filter(|(key, _)| !RETIRED_MEMORY_FIELDS.contains(&key.as_str()))
            .collect(),
        saved,
        running,
        storage: if !saved {
            "new-private-file"
        } else if settings.version == 2 {
            "catalog-migration-required"
        } else {
            "private-file"
        },
    })
}
fn apply(next: &mut Settings, updates: BTreeMap<String, KeyUpdate>) -> Result<(), &'static str> {
    for (slot, update) in updates {
        if !known_slot(&slot) {
            return Err("Unknown provider slot.");
        }
        match update {
            KeyUpdate::Unchanged => (),
            KeyUpdate::Clear => {
                next.keys.remove(&slot);
            }
            KeyUpdate::Replace { value } => {
                if slot == MAPBOX_SLOT && !valid_slot_value(&slot, &value) {
                    return Err(MAPBOX_TOKEN_REFUSED);
                }
                if !valid_secret(&value) {
                    return Err("Enter a valid replacement key or choose unchanged/clear.");
                }
                next.keys.insert(slot, value);
            }
        }
    }
    Ok(())
}
fn encode(settings: &Settings) -> Result<Vec<u8>, &'static str> {
    let bytes = serde_json::to_vec(settings).map_err(|_| {
        "Outbeat couldn't prepare your settings to save. Reopen Settings and review your changes."
    })?;
    decode(&bytes)?;
    Ok(bytes)
}
pub const DURABILITY_UNCERTAIN: &str = " Outbeat couldn't confirm the settings were saved safely. Quit and reopen to check before trying again. Older settings files were kept.";
fn message(durable: bool, fresh: bool) -> String {
    let state = if fresh {
        "Setup saved."
    } else {
        "Settings saved."
    };
    format!("{state}{}", if durable { "" } else { DURABILITY_UNCERTAIN })
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResult {
    pub message: String,
    pub restart_required: bool,
    pub warning: Option<String>,
}
pub fn save_result(
    committed: String,
    durable: bool,
    restart_required: bool,
    suffixes: &[(&'static str, bool)],
) -> SaveResult {
    let mut message = committed;
    let mut warnings = Vec::new();
    if !durable {
        warnings.push(DURABILITY_UNCERTAIN.trim());
    }
    for (suffix, warn) in suffixes {
        message.push_str(suffix);
        if *warn && !suffix.trim().is_empty() {
            warnings.push(suffix.trim());
        }
    }
    SaveResult {
        message,
        restart_required,
        warning: (!warnings.is_empty()).then(|| warnings.join(" ")),
    }
}
pub struct SavedCommit {
    pub message: String,
    pub previous_fields: BTreeMap<String, String>,
    pub fields: BTreeMap<String, String>,
    pub durable: bool,
    pub garmin_changed: bool,
}
pub fn garmin_fingerprint(key: Option<&str>) -> Option<String> {
    use sha2::{Digest, Sha256};
    key.map(|key| {
        let bytes = Sha256::digest(key.as_bytes());
        std::fmt::from_fn(|f| bytes.iter().try_for_each(|byte| write!(f, "{byte:02x}"))).to_string()
    })
}
#[cfg(test)]
pub fn save(path: &Path, input: SaveInput) -> Result<String, &'static str> {
    save_confirmed(path, input).map(|saved| saved.message)
}
pub fn save_confirmed(path: &Path, input: SaveInput) -> Result<SavedCommit, &'static str> {
    save_inner(path, input, false)
}
pub fn save_new(path: &Path, input: SaveInput) -> Result<String, &'static str> {
    save_inner(path, input, true).map(|saved| saved.message)
}
fn save_inner(path: &Path, input: SaveInput, fresh: bool) -> Result<SavedCommit, &'static str> {
    check_revision(path, &input.expected_revision)?;
    input.chat_catalog.validate()?;
    refuse_retired_edits(&input.fields)?;
    let exists =
        !matches!(fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    if fresh && exists {
        return Err(
            "Outbeat found saved settings and didn't replace them. Quit and reopen to use them.",
        );
    }
    let previous = if exists {
        Some(private_store::read(path)?)
    } else {
        None
    };
    let mut next = if let Some(bytes) = &previous {
        decode(bytes)?
    } else {
        Settings {
            version: 2,
            ..Default::default()
        }
    };
    let migrating = exists && next.version == 2;
    if next.selection_compatibility.is_none() {
        if exists && next.version == 3 {
            let archive = path.with_file_name("settings-v3-before-single-choice.json");
            let original = previous
                .as_deref()
                .ok_or("Outbeat couldn't read the old settings to keep a copy. Quit and reopen before saving again.")?;
            if archive.exists() {
                if private_store::read(&archive)? != original {
                    return Err("The settings backup and the original differ. Keep both files and get help before saving again.");
                }
            } else if !private_store::publish(&archive, original, None)? {
                return Err(
                    "Outbeat couldn't confirm that the backup of your old settings was saved. Quit and reopen before saving again.",
                );
            }
        }
        next.selection_compatibility = Some(SelectionCompatibility {
            database: next.fields.get("DATABASE_PATH").cloned(),
            catalog: if exists {
                next.chat_catalog
                    .clone()
                    .unwrap_or_else(|| chat_catalog::legacy(&next.fields, &next.keys))
            } else {
                Catalog::default()
            },
        });
    }
    let previous_fields = next.fields.clone();
    let previous_garmin = garmin_fingerprint(next.garmin_api_key.as_deref());
    next.version = 3;
    let retained: Vec<(String, String)> = previous_fields
        .iter()
        .filter(|(key, _)| retired_field(key))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    next.fields = input.fields;
    next.fields.extend(retained);
    let mut catalog = input.chat_catalog;
    catalog.default_entry_id = None;
    next.chat_catalog = Some(catalog);
    apply(&mut next, input.keys)?;
    apply_garmin(&mut next, input.garmin_key)?;
    let bytes = encode(&next)?;
    check_revision(path, &input.expected_revision)?;
    let target = if migrating {
        path.with_file_name("settings-v3.json")
    } else {
        path.to_path_buf()
    };
    let durable = private_store::publish(
        &target,
        &bytes,
        if migrating { None } else { previous.as_deref() },
    )?;
    Ok(SavedCommit {
        message: format!(
            "{}{}",
            message(durable, fresh),
            if migrating {
                " Your model list was moved to the new format. Your earlier settings file is kept."
            } else {
                ""
            }
        ),
        garmin_changed: previous_garmin != garmin_fingerprint(next.garmin_api_key.as_deref()),
        previous_fields,
        fields: next.fields,
        durable,
    })
}
fn frame(settings: &Settings) -> Result<Vec<u8>, &'static str> {
    let fields: BTreeMap<&String, &String> = settings
        .fields
        .iter()
        .filter(|(key, _)| !retired_field(key))
        .collect();
    let value = if let Some(catalog) = &settings.chat_catalog {
        catalog.validate()?;
        if let Some(prior) = &settings.selection_compatibility {
            let mut value = serde_json::json!({"version":3,"fields":fields,"secrets":settings.keys,"chatCatalog":catalog,"selectionCompatibility":prior});
            if let Some(key) = &settings.garmin_api_key {
                value["garminKey"] = serde_json::Value::String(key.clone());
            }
            value
        } else {
            serde_json::json!({"version":2,"fields":fields,"secrets":settings.keys,"chatCatalog":catalog})
        }
    } else {
        serde_json::json!({"version":1,"fields":fields,"secrets":settings.keys})
    };
    let mut bytes = serde_json::to_vec(&value)
        .map_err(|_| "Outbeat couldn't prepare the settings to start. Quit and reopen Outbeat.")?;
    if bytes.len() >= 128 * 1024 {
        return Err(
            "The startup settings are too large. Open Settings and shorten unusually long entries.",
        );
    }
    bytes.push(b'\n');
    Ok(bytes)
}
pub fn preview(input: &SaveInput) -> Result<Vec<u8>, &'static str> {
    refuse_retired_edits(&input.fields)?;
    let mut next = Settings {
        version: 3,
        fields: input.fields.clone(),
        keys: BTreeMap::new(),
        chat_catalog: Some(input.chat_catalog.clone()),
        selection_compatibility: None,
        garmin_api_key: None,
    };
    for (slot, update) in &input.keys {
        if !known_slot(slot) {
            return Err("Unknown provider slot.");
        }
        if let KeyUpdate::Replace { value } = update {
            if slot == MAPBOX_SLOT && !valid_slot_value(slot, value) {
                return Err(MAPBOX_TOKEN_REFUSED);
            }
            if !valid_secret(value) {
                return Err(
                    "Paste only the provider key, without spaces, line breaks or placeholder text.",
                );
            }
            next.keys.insert(slot.clone(), value.clone());
        }
    }
    if let KeyUpdate::Replace { value } = &input.garmin_key {
        if !valid_garmin_key(value) {
            return Err("Enter a valid Garmin Personal API key.");
        }
    }
    frame(&next)
}
pub fn activation(path: &Path) -> Result<Vec<u8>, &'static str> {
    frame(&load(path)?)
}

#[cfg(any(windows, test))]
fn validation_diagnostic(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    let object = value.as_object()?;
    if object.len() != 3
        || value["ok"] != false
        || !object.contains_key("stage")
        || !object.contains_key("code")
    {
        return None;
    }
    let stage = match value["stage"].as_str()? {
        "fields" => "fields",
        "database" => "database",
        _ => return None,
    };
    let code = [
        "SQLITE_BUSY",
        "SQLITE_LOCKED",
        "SQLITE_CANTOPEN",
        "SQLITE_CORRUPT",
        "SQLITE_NOTADB",
        "SQLITE_READONLY",
        "SQLITE_ERROR",
        "SQLITE_IOERR",
        "MODULE_NOT_FOUND",
        "ERR_DLOPEN_FAILED",
        "canonical-path",
        "database-file",
        "database-schema",
        "database-integrity",
        "database-compatibility",
        "database-control",
        "unavailable",
    ]
    .into_iter()
    .find(|known| value["code"].as_str() == Some(*known))
    .unwrap_or("unavailable");
    Some((stage, code))
}

fn validation_diagnostic_code(bytes: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    value["code"].as_str().map(str::to_owned)
}

#[cfg(any(windows, test))]
fn validation_loader_diagnostic(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    let text = String::from_utf8_lossy(bytes);
    let code = [
        "MODULE_NOT_FOUND",
        "ERR_MODULE_NOT_FOUND",
        "ERR_DLOPEN_FAILED",
        "ERR_REQUIRE_ESM",
        "EINVAL",
        "EBADF",
        "EPIPE",
        "ENOENT",
        "ENOTDIR",
        "ENOTSOCK",
        "EPERM",
        "EACCES",
        "ERR_INVALID_HANDLE_TYPE",
        "ERR_INVALID_FD_TYPE",
        "ERR_INVALID_ARG_VALUE",
        "ERR_INVALID_ARG_TYPE",
        "ERR_UNSUPPORTED_ESM_URL_SCHEME",
        "ERR_UNKNOWN_FILE_EXTENSION",
    ]
    .into_iter()
    .find(|code| text.contains(*code))
    .or_else(|| {
        [
            ("SyntaxError:", "NODE_SYNTAX_ERROR"),
            ("TypeError:", "NODE_TYPE_ERROR"),
            ("RangeError:", "NODE_RANGE_ERROR"),
            ("Assertion failed", "NODE_ASSERTION"),
            ("bad option:", "NODE_BAD_OPTION"),
        ]
        .into_iter()
        .find(|(marker, _)| text.contains(marker))
        .map(|(_, code)| code)
    })?;
    let specifier = text
        .split_once("Cannot find module '")
        .and_then(|(_, tail)| tail.split('\'').next())
        .unwrap_or("");
    let module = [
        "next",
        "better-sqlite3",
        "@next/env",
        "@resvg/resvg-wasm",
        "react",
        "react-dom",
        "react-is",
        "styled-jsx",
        "bindings",
        "file-uri-to-path",
        "@swc/helpers",
        "postcss",
        "caniuse-lite",
        "baseline-browser-mapping",
        "@opentelemetry/api",
        "scheduler",
        "client-only",
        "server-only",
    ]
    .into_iter()
    .find(|module| specifier == *module || specifier.starts_with(&format!("{module}/")))
    .unwrap_or("unavailable");
    Some((code, module))
}

pub fn database_refusal(code: &str) -> Option<&'static str> {
    Some(match code {
        "upgrade-in-use" | "SQLITE_BUSY" | "SQLITE_LOCKED" => "Another Outbeat window or tool is using your data. Quit it, then reopen Outbeat.",
        "upgrade-backup" => "Outbeat couldn't make a verified backup, so your data wasn't changed. Free disk space or check the backups folder beside your database, then reopen.",
        "upgrade-backup-folder" => "Outbeat can't use the backups folder beside your database, so your data wasn't changed. Its permissions are too open to other accounts, or it isn't a normal folder. Rename that folder so Outbeat can make a new one, then reopen.",
        "upgrade-failed" => "The upgrade didn't finish, so your data wasn't changed. A backup is in the backups folder beside your database. If the disk is full, free space, then reopen.",
        "database-newer" => "A newer Outbeat has opened this data. Install that version to use it. Nothing was changed.",
        "database-damaged" | "database-integrity" | "SQLITE_CORRUPT" | "SQLITE_NOTADB" => "Your database didn't pass its check. Nothing was changed.",
        "database-unsupported" => "This database is older than Outbeat can upgrade, or isn't Outbeat data. Nothing was changed.",
        _ => return None,
    })
}

pub fn validate(
    resources: &Path,
    fields: &BTreeMap<String, String>,
) -> Result<(BTreeMap<String, String>, bool), &'static str> {
    let mut input = serde_json::to_vec(fields)
        .map_err(|_| "Outbeat couldn't use these settings. Review your changes.")?;
    if input.len() > 96 * 1024 {
        return Err("Your settings are too large to save. Shorten unusually long entries.");
    }
    input.push(b'\n');
    let runtime = crate::process_tree::runtime_directory(resources);
    let mut command = Command::new(crate::process_tree::node(resources));
    command
        .arg(runtime.join("runtime.cjs"))
        .arg("--validate-settings")
        .current_dir(runtime)
        .env_clear()
        .env("NODE_ENV", "production")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    crate::process_tree::system_environment(&mut command);
    let mut child = crate::process_tree::Tree::spawn(&mut command).map_err(|_| {
        "Outbeat couldn't run a file it needs to check settings. Reinstall Outbeat."
    })?;
    let stdout = child.stdout.take().ok_or(
        "Outbeat couldn't read the result of its settings check. Quit and reopen Outbeat.",
    )?;
    let stderr = child.stderr.take().ok_or(
        "Outbeat couldn't read the result of its settings check. Quit and reopen Outbeat.",
    )?;
    let error_reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stderr.take(64 * 1024 + 1).read_to_end(&mut bytes);
        bytes
    });
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take(128 * 1024 + 1).read_to_end(&mut bytes);
        (result, bytes)
    });
    let result = (|| {
        child
            .stdin
            .take()
            .ok_or("Outbeat couldn't send settings for checking. Quit and reopen Outbeat before retrying.")?
            .write_all(&input)
            .map_err(|_| "The settings check was interrupted. Quit and reopen Outbeat before retrying.")?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(exit) = child.try_wait().map_err(|_| {
                "The settings check was interrupted. Quit and reopen Outbeat before retrying."
            })? {
                if !exit.success() {
                    #[cfg(windows)]
                    if let Some(code) = exit.code() {
                        eprintln!("Desktop settings child exit: {code}");
                    }
                    return Err("Some settings couldn't be used. Check the database location, dates, service addresses and advanced settings.");
                }
                break;
            }
            if Instant::now() >= deadline {
                return Err("Checking settings took too long. Your settings are unchanged. Quit and reopen Outbeat before trying again.");
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        Ok(())
    })();
    if result.is_err() {
        child.kill();
    }
    let _ = child.wait();
    let (read, bytes) = reader.join().map_err(|_| {
        "The settings check stopped before Outbeat could read its result. Quit and reopen Outbeat."
    })?;
    let mut error_bytes = error_reader.join().map_err(|_| {
        "The settings check stopped before Outbeat could read its result. Quit and reopen Outbeat."
    })?;
    #[cfg(windows)]
    if result.is_err() {
        eprintln!(
            "Desktop settings transport bytes: {} {}",
            bytes.len(),
            error_bytes.len()
        );
        let value = serde_json::from_slice::<serde_json::Value>(&bytes).ok();
        let kind = match value.as_ref() {
            Some(value) if value["ok"] == false => "validation-refusal",
            Some(value) if value["ok"] == true => "unexpected-success",
            Some(value) if value["type"] == "failed" => "backend-failure",
            Some(value) if value["type"] == "ready" => "unexpected-ready",
            Some(_) => "other-json",
            None => "non-json",
        };
        eprintln!("Desktop settings stdout kind: {kind}");
        if let Some((stage, code)) = validation_diagnostic(&bytes) {
            eprintln!("Desktop settings validation: {stage} {code}");
        }
        if error_bytes.len() <= 64 * 1024 {
            if let Some((code, module)) = validation_loader_diagnostic(&error_bytes) {
                eprintln!("Desktop settings loader: {code} {module}");
            }
        }
    }
    error_bytes.fill(0);
    if let Err(error) = result {
        return Err(validation_diagnostic_code(&bytes)
            .and_then(|code| database_refusal(&code))
            .unwrap_or(error));
    }
    read.map_err(|_| {
        "Outbeat couldn't read the result of its settings check. Quit and reopen Outbeat."
    })?;
    if bytes.len() > 128 * 1024 {
        return Err("The settings check returned too much information. Reopen Settings and shorten unusually long entries.");
    }
    #[derive(Deserialize)]
    struct Validated {
        ok: bool,
        fields: BTreeMap<String, String>,
        #[serde(default)]
        upgrade: bool,
    }
    let result: Validated = serde_json::from_slice(&bytes).map_err(|_| {
        "Outbeat couldn't understand the result of its settings check. Quit and reopen Outbeat."
    })?;
    if !result.ok {
        return Err(
            "Outbeat couldn't use the settings it checked. Open Settings and review your changes.",
        );
    }
    Ok((result.fields, result.upgrade))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn garmin_fingerprint_keeps_lowercase_sha256_hex() {
        assert_eq!(garmin_fingerprint(None), None);
        assert_eq!(
            garmin_fingerprint(Some("abc")).as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
    }

    #[test]
    fn auto_sync_legacy_absence_and_explicit_off_roundtrip_but_invalid_refuses() {
        let mut settings = Settings {
            version: 2,
            ..Default::default()
        };
        assert!(!decode(&serde_json::to_vec(&settings).unwrap())
            .unwrap()
            .fields
            .contains_key("GARMIN_AUTO_SYNC"));
        for value in ["true", "false"] {
            settings
                .fields
                .insert("GARMIN_AUTO_SYNC".into(), value.into());
            assert_eq!(
                decode(&serde_json::to_vec(&settings).unwrap())
                    .unwrap()
                    .fields["GARMIN_AUTO_SYNC"],
                value
            );
        }
        for value in ["", "yes", "FALSE"] {
            settings
                .fields
                .insert("GARMIN_AUTO_SYNC".into(), value.into());
            assert!(decode(&serde_json::to_vec(&settings).unwrap()).is_err());
        }
    }
    #[test]
    fn validation_failure_metadata_never_forwards_unknown_text_paths_or_fields() {
        assert_eq!(
            validation_diagnostic(br#"{"ok":false,"stage":"database","code":"SQLITE_CANTOPEN"}"#),
            Some(("database", "SQLITE_CANTOPEN"))
        );
        assert_eq!(
            validation_diagnostic(br#"{"ok":false,"stage":"fields","code":"private-key-path"}"#),
            Some(("fields", "unavailable"))
        );
        assert!(validation_diagnostic(
            br#"{"ok":false,"stage":"private-key","code":"unavailable"}"#
        )
        .is_none());
        assert!(validation_diagnostic(
            br#"{"ok":false,"stage":"database","code":"unavailable","path":"private-key"}"#
        )
        .is_none());
        assert!(validation_diagnostic(br#"{"ok":true,"fields":{}}"#).is_none());
    }
    #[test]
    fn loader_diagnostics_discard_raw_paths_and_unknown_module_names() {
        assert_eq!(validation_loader_diagnostic(b"Error: Cannot find module 'styled-jsx/package.json'\ncode: 'MODULE_NOT_FOUND'\nprivate-path-key"), Some(("MODULE_NOT_FOUND", "styled-jsx")));
        assert_eq!(
            validation_loader_diagnostic(
                b"Error: Cannot find module '../private-key'\ncode: 'MODULE_NOT_FOUND'"
            ),
            Some(("MODULE_NOT_FOUND", "unavailable"))
        );
        assert_eq!(
            validation_loader_diagnostic(
                b"Error: invalid argument\ncode: 'EINVAL'\nprivate-path-key"
            ),
            Some(("EINVAL", "unavailable"))
        );
        assert_eq!(
            validation_loader_diagnostic(b"\xff\x1b[32mEINVAL\x1b[0m private-path-key"),
            Some(("EINVAL", "unavailable"))
        );
        assert_eq!(
            validation_loader_diagnostic(b"TypeError: private-path-key"),
            Some(("NODE_TYPE_ERROR", "unavailable"))
        );
        assert!(validation_loader_diagnostic(b"private-path-key").is_none());
    }
    fn root() -> PathBuf {
        crate::private_fs::testing::private_root("trainer-settings")
    }
    fn replacement() -> BTreeMap<String, KeyUpdate> {
        BTreeMap::from([(
            "OPENAI_API_KEY".into(),
            KeyUpdate::Replace {
                value: "synthetic-provider-secret".into(),
            },
        )])
    }
    fn input(
        path: &Path,
        fields: BTreeMap<String, String>,
        keys: BTreeMap<String, KeyUpdate>,
    ) -> SaveInput {
        SaveInput {
            fields,
            keys,
            chat_catalog: snapshot(path, false).unwrap().chat_catalog,
            expected_revision: revision(path).unwrap(),
            garmin_key: Default::default(),
        }
    }
    fn garmin(path: &Path, update: KeyUpdate) -> SaveInput {
        SaveInput {
            garmin_key: update,
            ..input(path, BTreeMap::new(), BTreeMap::new())
        }
    }
    const GARMIN_KEY: &str = "synthetic-garmin-personal-key";
    #[test]
    fn garmin_key_unchanged_replace_clear_is_status_only_and_never_a_chat_slot() {
        let root = root();
        let path = selected(&root);
        save_new(&path, input(&path, BTreeMap::new(), BTreeMap::new())).unwrap();
        assert_eq!(snapshot(&path, false).unwrap().garmin, "not configured");
        let replaced = save_confirmed(
            &path,
            garmin(
                &path,
                KeyUpdate::Replace {
                    value: GARMIN_KEY.into(),
                },
            ),
        )
        .unwrap();
        assert!(replaced.garmin_changed);
        let read = serde_json::to_string(&snapshot(&path, true).unwrap()).unwrap();
        assert!(!read.contains(GARMIN_KEY));
        assert!(read.contains("\"garmin\":\"configured\""));
        assert!(!load(&path).unwrap().keys.contains_key("GARMIN_API_KEY"));
        let frame: serde_json::Value = serde_json::from_slice(&activation(&path).unwrap()).unwrap();
        assert_eq!(frame["garminKey"], GARMIN_KEY);
        assert_eq!(frame["secrets"], serde_json::json!({}));
        let unchanged = save_confirmed(&path, garmin(&path, KeyUpdate::Unchanged)).unwrap();
        assert!(!unchanged.garmin_changed);
        assert_eq!(
            load(&path).unwrap().garmin_api_key.as_deref(),
            Some(GARMIN_KEY)
        );
        for value in ["", "your-garmin-key", "two words", "short"] {
            let before = private_store::read(&path).unwrap();
            assert!(save(
                &path,
                garmin(
                    &path,
                    KeyUpdate::Replace {
                        value: value.into()
                    }
                )
            )
            .is_err());
            assert_eq!(private_store::read(&path).unwrap(), before);
        }
        let cleared = save_confirmed(&path, garmin(&path, KeyUpdate::Clear)).unwrap();
        assert!(cleared.garmin_changed);
        assert_eq!(snapshot(&path, false).unwrap().garmin, "not configured");
        let frame: serde_json::Value = serde_json::from_slice(&activation(&path).unwrap()).unwrap();
        assert!(frame.get("garminKey").is_none());
        let stale = garmin(
            &path,
            KeyUpdate::Replace {
                value: GARMIN_KEY.into(),
            },
        );
        save(&path, input(&path, BTreeMap::new(), BTreeMap::new())).unwrap();
        assert!(save(&path, stale).is_err());
        assert!(load(&path).unwrap().garmin_api_key.is_none());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn saved_unofficial_connection_needs_reconnect_and_its_metadata_stays_inert_and_preserved() {
        let root = root();
        let path = root.join("settings-v3.json");
        let old = Settings {
            version: 3,
            fields: BTreeMap::from([
                (
                    "GARMIN_MCP_TOKEN_DIR".into(),
                    "/private/old-token-store".into(),
                ),
                ("GARMIN_MCP_COMMAND".into(), "uvx".into()),
                ("AI_PROVIDER".into(), "ollama".into()),
            ]),
            keys: BTreeMap::new(),
            chat_catalog: Some(Catalog::default()),
            selection_compatibility: Some(SelectionCompatibility {
                database: None,
                catalog: Catalog::default(),
            }),
            garmin_api_key: None,
        };
        assert!(private_store::publish(&path, &encode(&old).unwrap(), None).unwrap());
        let snapshot = snapshot(&path, false).unwrap();
        assert_eq!(snapshot.garmin, "reconnect-required");
        assert_eq!(snapshot.storage, "private-file");
        let frame: serde_json::Value = serde_json::from_slice(&activation(&path).unwrap()).unwrap();
        assert_eq!(
            frame["fields"],
            serde_json::json!({"AI_PROVIDER": "ollama"})
        );
        let mut edit = input(&path, BTreeMap::new(), BTreeMap::new());
        edit.fields
            .insert("GARMIN_MCP_TOKEN_DIR".into(), String::new());
        assert!(save(&path, edit).is_err());
        save(
            &path,
            SaveInput {
                garmin_key: KeyUpdate::Replace {
                    value: GARMIN_KEY.into(),
                },
                ..input(
                    &path,
                    BTreeMap::from([("AI_PROVIDER".into(), "ollama".into())]),
                    BTreeMap::new(),
                )
            },
        )
        .unwrap();
        let saved = load(&path).unwrap();
        assert_eq!(
            saved.fields["GARMIN_MCP_TOKEN_DIR"],
            "/private/old-token-store"
        );
        assert_eq!(saved.fields["GARMIN_MCP_COMMAND"], "uvx");
        assert_eq!(garmin_status(&saved), "configured");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn first_run_preview_refuses_a_malformed_garmin_key_without_framing_it() {
        let root = root();
        let path = selected(&root);
        let mut input = garmin(
            &path,
            KeyUpdate::Replace {
                value: "has space".into(),
            },
        );
        assert_eq!(
            preview(&input).unwrap_err(),
            "Enter a valid Garmin Personal API key."
        );
        input.garmin_key = KeyUpdate::Replace {
            value: GARMIN_KEY.into(),
        };
        let frame = preview(&input).unwrap();
        assert!(!String::from_utf8(frame).unwrap().contains(GARMIN_KEY));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn older_formats_and_builds_cannot_carry_or_silently_drop_a_garmin_key() {
        let root = root();
        let path = root.join("settings-v2.json");
        for version in [1, 2] {
            let old = serde_json::json!({"version":version,"fields":{},"keys":{},"garminApiKey":GARMIN_KEY});
            assert!(decode(&serde_json::to_vec(&old).unwrap()).is_err());
        }
        let v3 = serde_json::json!({"version":3,"fields":{},"keys":{},"chatCatalog":Catalog::default(),"selectionCompatibility":{"database":null,"catalog":Catalog::default()},"garminApiKey":GARMIN_KEY});
        let decoded = decode(&serde_json::to_vec(&v3).unwrap()).unwrap();
        assert_eq!(decoded.garmin_api_key.as_deref(), Some(GARMIN_KEY));
        let _ = path;
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn confirmed_save_carries_private_delta_only_internally_and_refuses_stale_commit() {
        let root = root();
        let path = selected(&root);
        let before = BTreeMap::from([("SUMMARY_CHAR_LIMIT".into(), "6000".into())]);
        save_new(&path, input(&path, before.clone(), replacement())).unwrap();
        let after = BTreeMap::from([("SUMMARY_CHAR_LIMIT".into(), "7000".into())]);
        let stale = input(&path, before.clone(), BTreeMap::new());
        let committed =
            save_confirmed(&path, input(&path, after.clone(), BTreeMap::new())).unwrap();
        assert!(committed.durable);
        assert_eq!(committed.previous_fields, before);
        assert_eq!(committed.fields, after);
        let result = serde_json::to_value(SaveResult {
            message: committed.message,
            restart_required: true,
            warning: None,
        })
        .unwrap();
        assert_eq!(result.as_object().unwrap().len(), 3);
        assert_eq!(result["restartRequired"], true);
        assert!(result["warning"].is_null());
        assert!(!result.to_string().contains("7000"));
        assert!(!result.to_string().contains("synthetic-provider-secret"));
        assert!(save_confirmed(&path, stale).is_err());
        assert_eq!(load(&path).unwrap().fields, after);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn save_result_separates_fixed_warnings_without_changing_message() {
        let applied = " Changes that don't need a restart apply to new work.";
        let pending = " Quit and reopen Outbeat to apply your other changes.";
        let clean = save_result(
            "Settings saved.".into(),
            true,
            false,
            &[(applied, false), ("", true), ("", true)],
        );
        assert_eq!(clean.message, format!("Settings saved.{applied}"));
        assert_eq!(clean.warning, None);
        let warned = save_result(
            message(false, false),
            false,
            true,
            &[(applied, false), (pending, true)],
        );
        assert_eq!(
            warned.message,
            format!("Settings saved.{DURABILITY_UNCERTAIN}{applied}{pending}")
        );
        assert_eq!(
            warned.warning.as_deref(),
            Some(format!("{} {}", DURABILITY_UNCERTAIN.trim(), pending.trim()).as_str())
        );
        let value = serde_json::to_value(&warned).unwrap();
        assert_eq!(value.as_object().unwrap().len(), 3);
        assert_eq!(value["warning"], warned.warning.clone().unwrap());
        assert_eq!(value["restartRequired"], true);
    }
    #[test]
    fn first_save_is_exclusive_and_does_not_return_next_launch_instructions() {
        let root = root();
        let path = selected(&root);
        let message = save_new(&path, input(&path, BTreeMap::new(), replacement())).unwrap();
        assert_eq!(message, "Setup saved.");
        assert!(!message.contains("Quit"));
        let original = private_store::read(&path).unwrap();
        assert!(save_new(&path, input(&path, BTreeMap::new(), BTreeMap::new())).is_err());
        assert_eq!(private_store::read(&path).unwrap(), original);
        assert_eq!(load(&path).unwrap().version, 3);
        let read = serde_json::to_string(&snapshot(&path, false).unwrap()).unwrap();
        assert!(!read.contains("synthetic-provider-secret"));
        assert!(read.contains("configured"));
        assert!(String::from_utf8(activation(&path).unwrap())
            .unwrap()
            .contains("synthetic-provider-secret"));
        save(
            &path,
            input(
                &path,
                BTreeMap::new(),
                BTreeMap::from([("OPENAI_API_KEY".into(), KeyUpdate::Unchanged)]),
            ),
        )
        .unwrap();
        assert_eq!(private_store::read(&path).unwrap(), original);
        save(
            &path,
            input(
                &path,
                BTreeMap::new(),
                BTreeMap::from([("OPENAI_API_KEY".into(), KeyUpdate::Clear)]),
            ),
        )
        .unwrap();
        assert!(load(&path).unwrap().keys.is_empty());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn provider_field_intents_preserve_untouched_slots_and_refuse_key_only_stale_forms() {
        let root = root();
        let path = selected(&root);
        let originals = BTreeMap::from([
            ("OPENAI_API_KEY".into(), "synthetic-openai-original".into()),
            (
                "DEEPSEEK_API_KEY".into(),
                "synthetic-deepseek-original".into(),
            ),
            (
                "OPENROUTER_API_KEY".into(),
                "synthetic-openrouter-original".into(),
            ),
        ]);
        let create = originals
            .iter()
            .map(|(slot, value): (&String, &String)| {
                (
                    slot.clone(),
                    KeyUpdate::Replace {
                        value: value.clone(),
                    },
                )
            })
            .collect();
        save_new(&path, input(&path, BTreeMap::new(), create)).unwrap();
        let stale = input(&path, BTreeMap::new(), replacement());
        let updates = BTreeMap::from([
            ("OPENAI_API_KEY".into(), KeyUpdate::Unchanged),
            (
                "DEEPSEEK_API_KEY".into(),
                KeyUpdate::Replace {
                    value: "synthetic-new-deepseek".into(),
                },
            ),
            ("OPENROUTER_API_KEY".into(), KeyUpdate::Clear),
        ]);
        save(&path, input(&path, BTreeMap::new(), updates)).unwrap();
        let committed = private_store::read(&path).unwrap();
        assert_eq!(
            load(&path).unwrap().keys,
            BTreeMap::from([
                ("OPENAI_API_KEY".into(), "synthetic-openai-original".into()),
                ("DEEPSEEK_API_KEY".into(), "synthetic-new-deepseek".into()),
            ])
        );
        assert!(save(&path, stale).is_err());
        assert_eq!(private_store::read(&path).unwrap(), committed);
        let snapshot = serde_json::to_string(&snapshot(&path, false).unwrap()).unwrap();
        for secret in originals
            .values()
            .chain(std::iter::once(&"synthetic-new-deepseek".to_string()))
        {
            assert!(!snapshot.contains(secret));
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn retired_memory_settings_stay_private_and_unchanged() {
        let fields = BTreeMap::from([
            ("MEMORY_ENABLED".into(), "true".into()),
            ("MEMORY_EMBEDDING_PROVIDER".into(), "ollama".into()),
            ("MEMORY_EMBEDDING_MODEL".into(), "custom-embedding".into()),
            (
                "MEMORY_EMBEDDING_BASE_URL".into(),
                "http://127.0.0.1:11435".into(),
            ),
            ("MEMORY_EMBEDDING_DIMS".into(), "768".into()),
            ("MEMORY_TIMEOUT_MS".into(), "15432".into()),
            ("MEMORY_EXTRACTION_MODE".into(), "off".into()),
            ("MEMORY_EXTRACTION_TIMEOUT_MS".into(), "5432".into()),
        ]);
        assert_eq!(fields.len(), RETIRED_MEMORY_FIELDS.len());
        for (version, storage) in [(2, "catalog-migration-required"), (3, "private-file")] {
            let root = root();
            let path = root.join(format!("settings-v{version}.json"));
            let original = Settings {
                version,
                fields: fields.clone(),
                chat_catalog: (version == 3).then(Catalog::default),
                ..Default::default()
            };
            private_store::publish(&path, &encode(&original).unwrap(), None).unwrap();
            assert_eq!(load(&path).unwrap().fields, fields);
            let view = snapshot(&path, true).unwrap();
            assert_eq!(view.storage, storage);
            assert_eq!(view.garmin, "not configured");
            assert!(view.fields.is_empty());
            let frame: serde_json::Value =
                serde_json::from_slice(&activation(&path).unwrap()).unwrap();
            assert_eq!(frame["fields"], serde_json::json!({}));
            let bytes = private_store::read(&path).unwrap();
            for key in RETIRED_MEMORY_FIELDS {
                let requested = input(
                    &path,
                    BTreeMap::from([(key.into(), "different".into())]),
                    BTreeMap::new(),
                );
                assert_eq!(
                    preview(&requested).unwrap_err(),
                    "Old memory settings can't be changed. Reopen Settings."
                );
                assert_eq!(
                    save(&path, requested).unwrap_err(),
                    "Old memory settings can't be changed. Reopen Settings."
                );
            }
            assert_eq!(private_store::read(&path).unwrap(), bytes);
            save(&path, input(&path, BTreeMap::new(), replacement())).unwrap();
            let active = selected(&root);
            assert_eq!(load(&active).unwrap().fields, fields);
            let frame: serde_json::Value =
                serde_json::from_slice(&activation(&active).unwrap()).unwrap();
            assert_eq!(frame["fields"], serde_json::json!({}));
            if version == 2 {
                assert_eq!(private_store::read(&path).unwrap(), bytes);
            }
            fs::remove_dir_all(root).unwrap();
        }
    }
    #[test]
    fn saved_files_without_the_anthropic_slot_load_and_accept_it_later() {
        let root = root();
        let path = root.join("settings-v3.json");
        let old = Settings {
            version: 3,
            fields: BTreeMap::new(),
            keys: BTreeMap::from([("OPENAI_API_KEY".into(), "synthetic-openai".into())]),
            chat_catalog: Some(Catalog::default()),
            selection_compatibility: None,
            garmin_api_key: None,
        };
        private_store::publish(&path, &encode(&old).unwrap(), None).unwrap();
        let loaded = load(&path).unwrap();
        assert_eq!(loaded.keys.len(), 1);
        let snapshot = snapshot(&path, false).unwrap();
        assert_eq!(snapshot.keys["ANTHROPIC_API_KEY"], "not configured");
        let mut next = loaded;
        next.keys
            .insert("ANTHROPIC_API_KEY".into(), "synthetic-anthropic".into());
        assert!(encode(&next).is_ok());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn mapbox_token_slot_accepts_public_tokens_only_and_is_reported_without_value() {
        let root = root();
        let path = root.join("settings-v3.json");
        let old = Settings {
            version: 3,
            fields: BTreeMap::new(),
            keys: BTreeMap::from([("OPENAI_API_KEY".into(), "synthetic-openai".into())]),
            chat_catalog: Some(Catalog::default()),
            selection_compatibility: None,
            garmin_api_key: None,
        };
        private_store::publish(&path, &encode(&old).unwrap(), None).unwrap();
        assert_eq!(
            snapshot(&path, false).unwrap().keys[MAPBOX_SLOT],
            "not configured"
        );
        let mut next = old.clone();
        for refused in [
            "sk.synthetic-secret-token",
            "synthetic-without-prefix",
            "pk.synthetic with space",
        ] {
            assert_eq!(
                apply(
                    &mut next,
                    BTreeMap::from([(
                        MAPBOX_SLOT.into(),
                        KeyUpdate::Replace {
                            value: refused.into()
                        }
                    )])
                ),
                Err(MAPBOX_TOKEN_REFUSED)
            );
            next.keys.insert(MAPBOX_SLOT.into(), refused.into());
            assert!(encode(&next).is_err());
            next.keys.remove(MAPBOX_SLOT);
        }
        apply(
            &mut next,
            BTreeMap::from([(
                MAPBOX_SLOT.into(),
                KeyUpdate::Replace {
                    value: "pk.synthetic-public.token".into(),
                },
            )]),
        )
        .unwrap();
        private_store::publish(
            &path,
            &encode(&next).unwrap(),
            private_store::read(&path).ok().as_deref(),
        )
        .unwrap();
        let snapshot = snapshot(&path, false).unwrap();
        assert_eq!(snapshot.keys[MAPBOX_SLOT], "configured");
        assert!(!serde_json::to_string(&snapshot)
            .unwrap()
            .contains("pk.synthetic-public.token"));
        let frame: serde_json::Value = serde_json::from_slice(&activation(&path).unwrap()).unwrap();
        assert_eq!(
            frame["secrets"][MAPBOX_SLOT],
            serde_json::json!("pk.synthetic-public.token")
        );
        apply(
            &mut next,
            BTreeMap::from([(MAPBOX_SLOT.into(), KeyUpdate::Clear)]),
        )
        .unwrap();
        assert!(!next.keys.contains_key(MAPBOX_SLOT));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn mapbox_token_preview_refuses_secret_tokens() {
        let input = |value: &str| SaveInput {
            fields: BTreeMap::new(),
            keys: BTreeMap::from([(
                MAPBOX_SLOT.into(),
                KeyUpdate::Replace {
                    value: value.into(),
                },
            )]),
            chat_catalog: Catalog::default(),
            expected_revision: "absent".into(),
            garmin_key: KeyUpdate::Unchanged,
        };
        assert_eq!(
            preview(&input("sk.synthetic-secret")).err(),
            Some(MAPBOX_TOKEN_REFUSED)
        );
        assert!(preview(&input("pk.synthetic-public")).is_ok());
    }
    #[test]
    fn v1_settings_refuse_reads_and_writes_without_enabling_first_run() {
        let refusal = "This version of Outbeat can't open your old settings. Your files are unchanged. Open Outbeat 0.2.0 or earlier once to update the settings.";
        for keys in [
            serde_json::json!({}),
            serde_json::json!({"OPENAI_API_KEY":"OPENAI_API_KEY/00000000-0000-4000-8000-000000000001"}),
        ] {
            let root = root();
            let path = root.join("settings-v1.json");
            let bytes = serde_json::to_vec(&serde_json::json!({
                "version": 1,
                "fields": {"MEMORY_ENABLED": "true"},
                "keys": keys
            }))
            .unwrap();
            private_store::publish(&path, &bytes, None).unwrap();
            let active = selected(&root);
            assert_eq!(active, path);
            assert!(!crate::onboarding::State::new(Some(&active), root.clone()).eligible);
            assert_eq!(load(&active).err(), Some(refusal));
            assert_eq!(snapshot(&active, false).err(), Some(refusal));
            assert_eq!(activation(&active).err(), Some(refusal));
            let request = || SaveInput {
                fields: BTreeMap::new(),
                keys: replacement(),
                chat_catalog: Catalog::default(),
                expected_revision: revision(&path).unwrap(),
                garmin_key: KeyUpdate::Unchanged,
            };
            assert_eq!(save(&active, request()).err(), Some(refusal));
            assert_eq!(
                save_new(&active, request()).err(),
                Some("Outbeat found saved settings and didn't replace them. Quit and reopen to use them.")
            );
            assert_eq!(private_store::read(&path).unwrap(), bytes);
            assert!(!root.join("settings-v3.json").exists());
            fs::remove_dir_all(root).unwrap();
        }
    }
    #[test]
    fn packaged_validation_and_onboarding_identity_accept_v2_and_migrated_v3() {
        use std::sync::atomic::AtomicBool;
        let root = root();
        let database = root.join("populated-compatible.sqlite");
        let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let cancel = AtomicBool::new(false);
        let quitting = AtomicBool::new(false);
        crate::onboarding::initialize(&resources, &database, &root, &mut None, &cancel, &quitting)
            .unwrap();
        let (fields, upgrade) = validate(
            &resources,
            &BTreeMap::from([
                (
                    "DATABASE_PATH".into(),
                    database.to_string_lossy().into_owned(),
                ),
                ("AI_PROVIDER".into(), "openai".into()),
                ("AI_MODEL".into(), "custom-retained-model".into()),
                ("GARMIN_HISTORY_START_DATE".into(), "2024-01-01".into()),
            ]),
        )
        .unwrap();
        assert!(!upgrade);
        let path = root.join("settings-v2.json");
        let mut v2 = Settings {
            version: 2,
            fields: fields.clone(),
            ..Default::default()
        };
        let validate_frame = |mut bytes: Vec<u8>| {
            let result = crate::onboarding::bundled(
                &resources,
                "--validate-existing-activation",
                &mut bytes,
                128 * 1024,
                &cancel,
                &quitting,
            );
            bytes.fill(0);
            result
        };
        assert!(validate_frame(frame(&v2).unwrap()).is_err());
        apply(&mut v2, replacement()).unwrap();
        let original = encode(&v2).unwrap();
        private_store::publish(&path, &original, None).unwrap();
        let active = activation(&path).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&active).unwrap();
        assert_eq!(json["version"], 1);
        validate_frame(active).unwrap();
        save(&path, input(&path, fields.clone(), BTreeMap::new())).unwrap();
        let active = selected(&root);
        assert_eq!(active, root.join("settings-v3.json"));
        let identity = crate::onboarding::OwnedSettings::capture(&active).unwrap();
        identity.verify(&active).unwrap();
        assert_eq!(load(&active).unwrap().fields, fields);
        assert_eq!(private_store::read(&path).unwrap(), original);
        validate_frame(activation(&active).unwrap()).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn choice_compatibility_survives_save_before_read_removal_restart_and_preserves_original_v3() {
        let root = root();
        let path = root.join("settings-v3.json");
        let fields = BTreeMap::from([
            ("DATABASE_PATH".into(), "/private/original.sqlite".into()),
            ("AI_PROVIDER".into(), "ollama".into()),
        ]);
        let catalog = chat_catalog::legacy(&fields, &BTreeMap::new());
        let original = encode(&Settings {
            version: 3,
            fields: fields.clone(),
            chat_catalog: Some(catalog.clone()),
            ..Default::default()
        })
        .unwrap();
        private_store::publish(&path, &original, None).unwrap();
        let mut edit = input(&path, fields.clone(), BTreeMap::new());
        edit.chat_catalog = Catalog::default();
        save(&path, edit).unwrap();
        assert_eq!(
            private_store::read(&root.join("settings-v3-before-single-choice.json")).unwrap(),
            original
        );
        let saved = load(&path).unwrap();
        let prior = saved.selection_compatibility.unwrap();
        assert_eq!(prior.database.as_deref(), Some("/private/original.sqlite"));
        assert_eq!(prior.catalog, catalog);
        assert!(saved.chat_catalog.unwrap().entries.is_empty());
        let frame: serde_json::Value = serde_json::from_slice(&activation(&path).unwrap()).unwrap();
        assert_eq!(frame["version"], 3);
        assert_eq!(
            frame["selectionCompatibility"]["catalog"]["defaultEntryId"],
            "entry_legacy_ollama"
        );
        let mut other = input(
            &path,
            BTreeMap::from([("DATABASE_PATH".into(), "/private/different.sqlite".into())]),
            BTreeMap::new(),
        );
        other.chat_catalog = Catalog::default();
        save(&path, other).unwrap();
        assert_eq!(
            load(&path)
                .unwrap()
                .selection_compatibility
                .unwrap()
                .database,
            prior.database
        );
        assert_eq!(
            private_store::read(&root.join("settings-v3-before-single-choice.json")).unwrap(),
            original
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn failed_original_preservation_never_discards_compatibility_inputs() {
        let root = root();
        let path = root.join("settings-v3.json");
        let original = encode(&Settings {
            version: 3,
            chat_catalog: Some(Catalog::default()),
            ..Default::default()
        })
        .unwrap();
        private_store::publish(&path, &original, None).unwrap();
        private_store::publish(
            &root.join("settings-v3-before-single-choice.json"),
            b"different-original",
            None,
        )
        .unwrap();
        assert!(save(&path, input(&path, BTreeMap::new(), BTreeMap::new())).is_err());
        assert_eq!(private_store::read(&path).unwrap(), original);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn catalog_migration_preserves_original_and_stale_or_invalid_forms_never_publish() {
        let root = root();
        let old_path = root.join("settings-v2.json");
        let old = Settings {
            version: 2,
            fields: BTreeMap::from([
                ("AI_PROVIDER".into(), "openai".into()),
                ("AI_MODEL".into(), "Custom/Exact:Tag".into()),
            ]),
            keys: BTreeMap::from([("OPENAI_API_KEY".into(), "synthetic-original-key".into())]),
            chat_catalog: None,
            selection_compatibility: None,
            garmin_api_key: None,
        };
        let original = encode(&old).unwrap();
        private_store::publish(&old_path, &original, None).unwrap();
        let mut first = input(&old_path, old.fields.clone(), BTreeMap::new());
        let stale = input(&old_path, old.fields.clone(), BTreeMap::new());
        first.chat_catalog.entries[0].display_name = Some("Friendly".into());
        save(&old_path, first).unwrap();
        let active = selected(&root);
        assert_eq!(active.file_name().unwrap(), "settings-v3.json");
        assert_eq!(private_store::read(&old_path).unwrap(), original);
        let committed = private_store::read(&active).unwrap();
        assert!(save(&old_path, stale).is_err());
        let stale = input(&active, old.fields.clone(), BTreeMap::new());
        let mut edit = input(&active, old.fields.clone(), BTreeMap::new());
        edit.chat_catalog.entries[0].model_id = "Second/Exact:Tag".into();
        save(&active, edit).unwrap();
        let after_edit = private_store::read(&active).unwrap();
        assert_ne!(committed, after_edit);
        assert!(save(&active, stale).is_err());
        let mut invalid = input(&active, old.fields.clone(), replacement());
        invalid.chat_catalog.default_entry_id = Some("entry_deleted".into());
        assert!(save(&active, invalid).is_err());
        assert_eq!(private_store::read(&active).unwrap(), after_edit);
        let saved = load(&active).unwrap();
        assert_eq!(saved.fields, old.fields);
        assert_eq!(saved.keys, old.keys);
        assert_eq!(
            saved.chat_catalog.unwrap().entries[0].model_id,
            "Second/Exact:Tag"
        );
        fs::write(&active, b"corrupt-newest").unwrap();
        assert_eq!(selected(&root), active);
        assert!(snapshot(&active, false).is_err());
        assert!(activation(&active).is_err());
        assert_eq!(private_store::read(&old_path).unwrap(), original);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn malformed_unknown_and_placeholder_values_are_rejected_without_readback() {
        for input in [
            r#"{"version":3,"fields":{},"keys":{}}"#,
            r#"{"version":2,"fields":{},"keys":{"OTHER":"synthetic"}}"#,
            r#"{"version":2,"fields":{},"keys":{"OPENAI_API_KEY":"your-api-key"}}"#,
            r#"{"version":2,"fields":{},"keys":{"OPENAI_API_KEY":"bad\nkey"}}"#,
            r#"{"version":1,"fields":{},"keys":{"OPENAI_API_KEY":"raw-not-reference"}}"#,
        ] {
            assert!(decode(input.as_bytes()).is_err());
        }
    }
}

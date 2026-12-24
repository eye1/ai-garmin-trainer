use crate::private_fs::{self, FileId};
use crate::{private_store, settings};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};
pub const CONTRACT: &str = "trainer-ordinary-isolated/v2";
const DENIED: &str = "Isolated ordinary-run admission refused; no normal-state fallback.";
const V1_FIXTURE: &[u8] = br#"{"version":1,"fields":{},"keys":{}}"#;
fn refusal(stage: &'static str) -> &'static str {
    eprintln!("Isolated admission refused at {stage}");
    DENIED
}
const DIRECTORIES: [&str; 7] = [
    "config",
    "app-data",
    "profile",
    "setup-profile",
    "tmp",
    "screenshots",
    "tokens",
];

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HistorySetup {
    CreateNew,
    UseExisting,
    RefuseV1,
    GarminStartup,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Descriptor {
    schema_version: u8,
    pub run_id: String,
    pub root: PathBuf,
    pub source_fingerprint: String,
    pub build_source_fingerprint: String,
    pub build_context: String,
    pub artifact_inventory_hash: String,
    pub control_port: u16,
    pub capability: String,
    #[serde(default)]
    pub history_setup: Option<HistorySetup>,
    #[serde(default)]
    pub demo_replay_port: Option<u16>,
    #[serde(default)]
    pub garmin_fixture: Option<GarminFixture>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GarminFixture {
    pub port: u16,
    pub capability: String,
}

pub struct Admission {
    pub descriptor: Descriptor,
    pub boot: String,
    directories: Vec<private_store::PinnedDirectory>,
    database: std::sync::Mutex<Option<FileId>>,
    descriptor_capture: private_store::Capture,
    owner_capture: private_store::Capture,
    v1_capture: Option<private_store::Capture>,
}

fn hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub fn intent(args: &[std::ffi::OsString]) -> Result<Option<PathBuf>, &'static str> {
    if !args.iter().any(|arg| arg == "--isolated-smoke-run") {
        return if args
            .iter()
            .any(|arg| arg.to_string_lossy().starts_with("--isolated-smoke-run"))
        {
            Err(DENIED)
        } else {
            Ok(None)
        };
    }
    if args.len() != 2 || args[0] != "--isolated-smoke-run" {
        return Err(DENIED);
    }
    Ok(Some(PathBuf::from(&args[1])))
}

pub const AUTHORED_GARMIN_KEY: &str = "synthetic-history-personal-api-key";

impl Descriptor {
    pub fn garmin_startup(&self) -> bool {
        matches!(self.history_setup, Some(HistorySetup::GarminStartup))
    }

    fn validate(&self, path: &Path) -> Result<(), &'static str> {
        if matches!(self.history_setup, Some(HistorySetup::RefuseV1))
            && (!cfg!(target_os = "macos") || self.garmin_fixture.is_some())
        {
            return Err(DENIED);
        }
        if self.garmin_startup() && (!cfg!(target_os = "macos") || self.garmin_fixture.is_none()) {
            return Err(DENIED);
        }
        if self.demo_replay_port.is_some_and(|port| {
            port < 1024
                || port == self.control_port
                || self.history_setup.is_some()
                || self.garmin_fixture.is_some()
        }) || self
            .garmin_fixture
            .as_ref()
            .map(|fixture| {
                self.history_setup.is_none()
                    || fixture.port < 1024
                    || fixture.port == self.control_port
                    || !hex(&fixture.capability)
                    || fixture.capability == self.capability
            })
            .unwrap_or(false)
            || self.schema_version != 2
            || uuid::Uuid::parse_str(&self.run_id)
                .map(|id| id.to_string())
                .ok()
                .as_deref()
                != Some(self.run_id.as_str())
            || !hex(&self.capability)
            || !hex(&self.source_fingerprint)
            || !hex(&self.build_source_fingerprint)
            || !hex(&self.build_context)
            || !hex(&self.artifact_inventory_hash)
            || self.control_port < 1024
            || self.root.file_name().and_then(|p| p.to_str())
                != Some(format!("ordinary-{}", self.run_id).as_str())
            || path != self.root.join("launch.json")
        {
            return Err(DENIED);
        }
        Ok(())
    }
}

pub fn wait_for_owner_loss(input: &mut impl Read) {
    let mut byte = [0u8; 1];
    loop {
        match input.read(&mut byte) {
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            _ => return,
        }
    }
}

fn database_identity(path: &Path) -> Result<FileId, &'static str> {
    let meta = private_fs::path_meta(path).map_err(|_| DENIED)?;
    if !meta.private_file() || !meta.exact || meta.len == 0 || !private_fs::canonical(path) {
        return Err(DENIED);
    }
    Ok(meta.id)
}

#[cfg(unix)]
fn stdin_is_pipe() -> bool {
    let mut metadata = std::mem::MaybeUninit::<libc::stat>::uninit();
    // SAFETY: The writable MaybeUninit slot has exactly the size and alignment of libc::stat.
    if unsafe { libc::fstat(libc::STDIN_FILENO, metadata.as_mut_ptr()) } != 0 {
        return false;
    }
    // SAFETY: A successful fstat above initialized the entire stat output slot.
    unsafe { metadata.assume_init() }.st_mode & libc::S_IFMT == libc::S_IFIFO
}
#[cfg(windows)]
fn stdin_is_pipe() -> bool {
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_PIPE};
    use windows_sys::Win32::System::Console::{GetStdHandle, STD_INPUT_HANDLE};
    // SAFETY: STD_INPUT_HANDLE is a documented selector; this query takes no pointers.
    let handle = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
    // SAFETY: GetFileType inspects a borrowed OS handle and reports invalid handles as unknown.
    !handle.is_null() && unsafe { GetFileType(handle) } == FILE_TYPE_PIPE
}

pub fn private_directory(path: &Path) -> Result<(), String> {
    private_store::PinnedDirectory::open(path)
        .map(|_| ())
        .map_err(str::to_owned)
}

fn digest_hex(digest: Sha256) -> String {
    let bytes = digest.finalize();
    std::fmt::from_fn(|f| bytes.iter().try_for_each(|byte| write!(f, "{byte:02x}"))).to_string()
}

pub fn sha_file(path: &Path) -> Result<String, &'static str> {
    let mut file = File::open(path).map_err(|_| DENIED)?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buffer).map_err(|_| DENIED)?;
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    Ok(digest_hex(digest))
}

fn inventory(
    root: &Path,
    directory: &Path,
    files: &mut BTreeMap<String, String>,
    bytes: &mut u64,
) -> Result<(), &'static str> {
    for item in fs::read_dir(directory).map_err(|_| DENIED)? {
        let item = item.map_err(|_| DENIED)?;
        let path = item.path();
        let meta = private_fs::path_meta(&path).map_err(|_| DENIED)?;
        if meta.kind == private_fs::Kind::Directory {
            inventory(root, &path, files, bytes)?;
        } else if meta.kind == private_fs::Kind::File && meta.links == 1 {
            *bytes = bytes.checked_add(meta.len).ok_or(DENIED)?;
            if files.len() >= 50_000 || *bytes > 8 * 1024 * 1024 * 1024 {
                return Err(DENIED);
            }
            let relative = path
                .strip_prefix(root)
                .map_err(|_| DENIED)?
                .to_str()
                .ok_or(DENIED)?;
            if relative.contains(['\n', '\r', '\0']) {
                return Err(DENIED);
            }
            let relative = if cfg!(windows) {
                relative.replace('\\', "/")
            } else {
                relative.to_owned()
            };
            if files.insert(relative, sha_file(&path)?).is_some() {
                return Err(DENIED);
            }
        } else {
            return Err(DENIED);
        }
    }
    Ok(())
}

fn verify_build_identity(
    provenance: &serde_json::Value,
    descriptor: &Descriptor,
    compiled: [Option<&str>; 3],
) -> Result<(), &'static str> {
    if provenance["version"].as_u64() != Some(2) {
        return Err(DENIED);
    }
    for ((field, expected), compiled) in [
        ("sourceFingerprint", descriptor.source_fingerprint.as_str()),
        (
            "buildSourceFingerprint",
            descriptor.build_source_fingerprint.as_str(),
        ),
        ("buildContext", descriptor.build_context.as_str()),
    ]
    .into_iter()
    .zip(compiled)
    {
        if provenance[field].as_str() != Some(expected) || compiled != Some(expected) {
            return Err(DENIED);
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn artifact_layout(executable: &Path) -> Result<(PathBuf, String), &'static str> {
    if executable.file_name().and_then(|p| p.to_str()) != Some("garmin-trainer-desktop") {
        return Err(DENIED);
    }
    let contents = executable.parent().and_then(Path::parent).ok_or(DENIED)?;
    if executable.parent() != Some(contents.join("MacOS").as_path())
        || contents.file_name().and_then(|p| p.to_str()) != Some("Contents")
    {
        return Err(DENIED);
    }
    let bundle = contents.parent().ok_or(DENIED)?;
    if bundle.extension().and_then(|p| p.to_str()) != Some("app")
        || fs::canonicalize(bundle).ok().as_deref() != Some(bundle)
    {
        return Err(DENIED);
    }
    Ok((bundle.to_owned(), "Contents/Resources/resources".to_owned()))
}
#[cfg(windows)]
fn artifact_layout(executable: &Path) -> Result<(PathBuf, String), &'static str> {
    if executable.file_name().and_then(|p| p.to_str()) != Some("garmin-trainer-desktop.exe") {
        return Err(DENIED);
    }
    let program = executable.parent().ok_or(DENIED)?;
    if !private_fs::canonical(program) || !private_fs::canonical(executable) {
        return Err(DENIED);
    }
    let uninstaller = program.join("uninstall.exe");
    let meta = private_fs::path_meta(&uninstaller).map_err(|_| DENIED)?;
    if meta.kind != private_fs::Kind::File || meta.links != 1 || meta.len == 0 {
        return Err(DENIED);
    }
    Ok((program.to_owned(), "resources".to_owned()))
}
fn verify_artifact(descriptor: &Descriptor) -> Result<(), &'static str> {
    let executable = std::env::current_exe().map_err(|_| refusal("artifact-executable"))?;
    let (bundle, resource_prefix) =
        artifact_layout(&executable).map_err(|_| refusal("artifact-layout"))?;
    let mut files = BTreeMap::new();
    inventory(&bundle, &bundle, &mut files, &mut 0).map_err(|_| refusal("artifact-files"))?;
    let mut digest = Sha256::new();
    for (path, hash) in &files {
        digest.update(path.as_bytes());
        digest.update(b"\0");
        digest.update(hash.as_bytes());
        digest.update(b"\n");
    }
    if digest_hex(digest) != descriptor.artifact_inventory_hash {
        return Err(refusal("artifact-inventory-digest"));
    }
    let resources = bundle.join(&resource_prefix);
    let path = resources.join("provenance.json");
    if fs::metadata(&path).map_err(|_| DENIED)?.len() > 16 * 1024 * 1024 {
        return Err(DENIED);
    }
    let provenance: serde_json::Value =
        serde_json::from_slice(&fs::read(path).map_err(|_| DENIED)?).map_err(|_| DENIED)?;
    verify_build_identity(
        &provenance,
        descriptor,
        [
            option_env!("TRAINER_ORDINARY_SOURCE"),
            option_env!("TRAINER_ORDINARY_BUILD_SOURCE"),
            option_env!("TRAINER_ORDINARY_BUILD_CONTEXT"),
        ],
    )
    .map_err(|_| refusal("compiled-resource-identity"))?;
    for entry in provenance["files"]
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 50_000)
        .ok_or(DENIED)?
    {
        let path = entry["path"].as_str().ok_or(DENIED)?;
        if path.starts_with('/')
            || path
                .split('/')
                .any(|c| c.is_empty() || c == "." || c == "..")
        {
            return Err(DENIED);
        }
        if files
            .get(&format!("{resource_prefix}/{path}"))
            .map(String::as_str)
            != entry["sha256"].as_str()
        {
            return Err(DENIED);
        }
    }
    Ok(())
}

impl Admission {
    pub fn load(path: &Path) -> Result<Self, &'static str> {
        if cfg!(debug_assertions)
            || cfg!(feature = "release-probe")
            || std::env::var_os("TRAINER_SMOKE_CONFIG").is_some()
        {
            return Err(refusal("mode"));
        }
        let admission = Self::admit(path, verify_artifact)?;
        if !stdin_is_pipe() {
            return Err(refusal("owner-pipe"));
        }
        Ok(admission)
    }
    fn admit(
        path: &Path,
        artifact: impl FnOnce(&Descriptor) -> Result<(), &'static str>,
    ) -> Result<Self, &'static str> {
        let descriptor_capture =
            private_store::capture(path).map_err(|_| refusal("descriptor-file"))?;
        let bytes = &descriptor_capture.1;
        if bytes.len() > 16 * 1024 {
            return Err(DENIED);
        }
        let descriptor: Descriptor =
            serde_json::from_slice(bytes).map_err(|_| refusal("descriptor-json"))?;
        descriptor
            .validate(path)
            .map_err(|_| refusal("descriptor-fields"))?;
        let mut root = private_store::PinnedDirectory::open(&descriptor.root)
            .map_err(|_| refusal("root-directory"))?;
        root.lock_exclusive().map_err(|_| refusal("root-lease"))?;
        let owner_capture = private_store::capture(&descriptor.root.join("owner"))
            .map_err(|_| refusal("owner-file"))?;
        if private_store::capture(path)? != descriptor_capture
            || owner_capture.1 != descriptor.run_id.as_bytes()
        {
            return Err(refusal("owner-binding"));
        }
        let mut directories = vec![root];
        for name in DIRECTORIES {
            if name == "tokens" && !descriptor.root.join(name).exists() {
                continue;
            }
            directories.push(
                private_store::PinnedDirectory::open(&descriptor.root.join(name))
                    .map_err(|_| refusal(name))?,
            );
        }
        let missing_settings = Self::missing_settings_at(&descriptor.root);
        let database_path = descriptor.root.join("trainer.sqlite");
        let database = if matches!(descriptor.history_setup, Some(HistorySetup::CreateNew))
            && missing_settings
        {
            if !matches!(fs::symlink_metadata(&database_path), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
            {
                return Err(DENIED);
            }
            None
        } else {
            Some(database_identity(&database_path).map_err(|_| refusal("database-file"))?)
        };
        let v1_capture = if matches!(descriptor.history_setup, Some(HistorySetup::RefuseV1)) {
            let config = descriptor.root.join("config");
            let fixture = config.join("settings-v1.json");
            if settings::selected(&config) != fixture {
                return Err(DENIED);
            }
            let captured = private_store::capture(&fixture)?;
            if captured.1 != V1_FIXTURE {
                return Err(DENIED);
            }
            Some(captured)
        } else {
            None
        };
        artifact(&descriptor).map_err(|_| refusal("artifact"))?;
        let admission = Self {
            descriptor,
            boot: uuid::Uuid::new_v4().to_string(),
            directories,
            database: std::sync::Mutex::new(database),
            descriptor_capture,
            owner_capture,
            v1_capture,
        };
        admission
            .verify_settings()
            .map_err(|_| refusal("settings"))?;
        Ok(admission)
    }
    fn missing_settings_at(root: &Path) -> bool {
        ["settings-v1.json", "settings-v2.json", "settings-v3.json"].iter().all(|name| {
            matches!(fs::symlink_metadata(root.join("config").join(name)), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
        })
    }
    pub fn initialize_created_database<'a>(
        &self,
        initialize: impl FnOnce() -> Result<&'a crate::onboarding::OwnedDatabase, &'static str>,
    ) -> Result<(), &'static str> {
        if !matches!(self.descriptor.history_setup, Some(HistorySetup::CreateNew)) {
            return Err(DENIED);
        }
        let mut identity = self.database.lock().map_err(|_| DENIED)?;
        let owned = initialize()?;
        let path = self.descriptor.root.join("trainer.sqlite");
        owned.verify(&path)?;
        let current = database_identity(&path)?;
        if identity.map(|prior| prior != current).unwrap_or(false) {
            return Err(DENIED);
        }
        *identity = Some(current);
        Ok(())
    }
    pub fn accepts_history_settings(&self, input: &settings::SaveInput) -> bool {
        if self.descriptor.history_setup.is_none()
            || self.refusal_only()
            || self.confine(&input.fields).is_err()
            || !match &input.garmin_key {
                settings::KeyUpdate::Unchanged => true,
                settings::KeyUpdate::Replace { value } => {
                    self.descriptor.garmin_startup() && value == AUTHORED_GARMIN_KEY
                }
                settings::KeyUpdate::Clear => false,
            }
            || !input
                .keys
                .values()
                .all(|intent| matches!(intent, settings::KeyUpdate::Unchanged))
        {
            return false;
        }
        let saved = if Self::missing_settings_at(&self.descriptor.root) {
            settings::Settings::default()
        } else {
            match settings::load(&self.settings()) {
                Ok(saved) => saved,
                Err(_) => return false,
            }
        };
        if !saved.keys.is_empty() {
            return false;
        }
        let expected_catalog = if saved.version == 0 {
            crate::chat_catalog::Catalog::default()
        } else {
            saved
                .chat_catalog
                .clone()
                .unwrap_or_else(|| crate::chat_catalog::legacy(&saved.fields, &Default::default()))
        };
        if input.chat_catalog != expected_catalog {
            return false;
        }
        let Ok(catalog) = serde_json::from_str::<Vec<serde_json::Value>>(include_str!(
            "../ui/settings-fields.json"
        )) else {
            return false;
        };
        let cloud_summary = input
            .fields
            .get("SUMMARY_MODEL")
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
            == Some(
                serde_json::json!({"version":1,"entryId":"entry_summary_cloud","provider":"openai","modelId":"gpt-6-luna"}),
            )
            && expected_catalog.entries.iter().any(|entry| {
                entry.id == "entry_summary_cloud"
                    && entry.provider == "openai"
                    && entry.model_id == "gpt-6-luna"
            });
        let catalog_summary = input
            .fields
            .get("SUMMARY_MODEL")
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
            == Some(
                serde_json::json!({"version":1,"entryId":"entry_summary_local","provider":"ollama","modelId":"synthetic-memory:small"}),
            )
            && expected_catalog.entries.iter().any(|entry| {
                entry.id == "entry_summary_local"
                    && entry.provider == "ollama"
                    && entry.model_id == "synthetic-memory:small"
            });
        let summary_preset = matches!(
            self.descriptor.history_setup,
            Some(HistorySetup::UseExisting)
        ) && saved.version == 3
            && matches!(
                input.fields.get("SUMMARY_ENABLED").map(String::as_str),
                Some("true" | "false")
            )
            && (catalog_summary
                || cloud_summary
                || input.fields.get("SUMMARY_MODEL").map(String::as_str) == Some("gpt-6-luna"))
            && input.fields.get("SUMMARY_CHAR_LIMIT").map(String::as_str) == Some("6000");
        input.fields.iter().all(|(key, value)| {
            if summary_preset
                && matches!(
                    key.as_str(),
                    "SUMMARY_ENABLED" | "SUMMARY_MODEL" | "SUMMARY_CHAR_LIMIT"
                )
            {
                return true;
            }
            if key == "DATABASE_PATH" {
                return Path::new(value) == self.descriptor.root.join("trainer.sqlite");
            }
            if key == "GARMIN_HISTORY_START_DATE" {
                return value.is_empty()
                    || value == "2024-01-01"
                    || saved.fields.get(key) == Some(value);
            }
            if key == "GARMIN_AUTO_SYNC" {
                return matches!(value.as_str(), "true" | "false")
                    && (saved.fields.get(key) == Some(value)
                        || (matches!(
                            self.descriptor.history_setup,
                            Some(HistorySetup::UseExisting)
                        ) && saved.version == 3)
                        || (saved.version == 0 && value == "true"));
            }
            if let Some(expected) = saved.fields.get(key) {
                return value == expected;
            }
            catalog
                .iter()
                .find(|field| field["key"].as_str() == Some(key.as_str()))
                .map(|field| {
                    let default = field
                        .get("default")
                        .and_then(|v| v.as_str())
                        .or_else(|| {
                            field
                                .get("options")
                                .and_then(|v| v.as_array())
                                .and_then(|v| v.first())
                                .and_then(|v| v.as_str())
                        })
                        .unwrap_or("");
                    value == default
                })
                .unwrap_or(false)
        })
    }
    pub fn accepts_finish(&self, input: &crate::onboarding::FinishInput) -> bool {
        if input
            .settings
            .fields
            .get("GARMIN_HISTORY_START_DATE")
            .map(|value| !value.is_empty())
            .unwrap_or(false)
        {
            return false;
        }
        matches!(
            (&self.descriptor.history_setup, &input.selection),
            (
                Some(HistorySetup::CreateNew),
                crate::onboarding::Selection::CreateNew
            ) | (
                Some(HistorySetup::UseExisting | HistorySetup::GarminStartup),
                crate::onboarding::Selection::UseExisting
            )
        ) && self.accepts_history_settings(&input.settings)
    }
    pub fn refusal_only(&self) -> bool {
        self.v1_capture.is_some()
    }
    pub fn settings(&self) -> PathBuf {
        settings::selected(&self.descriptor.root.join("config"))
    }
    pub fn identifier(&self) -> String {
        format!(
            "com.codexa.garmin-trainer.ordinary.r{}",
            self.descriptor.run_id.replace('-', "")
        )
    }
    pub fn verify(&self) -> Result<(), &'static str> {
        for (index, directory) in self.directories.iter().enumerate() {
            let name = if index == 0 {
                "root-directory"
            } else {
                DIRECTORIES[index - 1]
            };
            directory.verify().map_err(|_| refusal(name))?;
        }
        let identity = *self.database.lock().map_err(|_| DENIED)?;
        let database_ok = match identity {
            Some(expected) => {
                database_identity(&self.descriptor.root.join("trainer.sqlite"))? == expected
            }
            None => {
                matches!(self.descriptor.history_setup, Some(HistorySetup::CreateNew))
                    && matches!(fs::symlink_metadata(self.descriptor.root.join("trainer.sqlite")), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
            }
        };
        if !database_ok
            || private_store::capture(&self.descriptor.root.join("launch.json"))?
                != self.descriptor_capture
            || private_store::capture(&self.descriptor.root.join("owner"))? != self.owner_capture
        {
            return Err(refusal("state-binding"));
        }
        if let Some(expected) = &self.v1_capture {
            let path = self.descriptor.root.join("config/settings-v1.json");
            if self.settings() != path || &private_store::capture(&path)? != expected {
                return Err(DENIED);
            }
        }
        for sidecar in ["trainer.sqlite-wal", "trainer.sqlite-shm"] {
            let path = self.descriptor.root.join(sidecar);
            match private_fs::path_meta(&path) {
                Ok(meta) if meta.private_file() && private_fs::canonical(&path) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                _ => return Err(DENIED),
            }
        }
        Ok(())
    }
    pub fn confine(&self, fields: &BTreeMap<String, String>) -> Result<(), &'static str> {
        self.verify()?;
        if fields.get("DATABASE_PATH").map(PathBuf::from)
            != Some(self.descriptor.root.join("trainer.sqlite"))
        {
            return Err(DENIED);
        }
        Ok(())
    }
    pub fn provider_activation(&self, path: &Path) -> Result<Vec<u8>, &'static str> {
        self.verify_settings()?;
        if self.refusal_only() && path != self.settings() {
            return Err(DENIED);
        }
        let activation = settings::activation(path);
        if self.refusal_only() {
            return match activation {
                Err(settings::UNSUPPORTED_V1) => Err(settings::UNSUPPORTED_V1),
                Ok(mut bytes) => {
                    bytes.fill(0);
                    Err(DENIED)
                }
                Err(_) => Err(DENIED),
            };
        }
        let frame = activation?;
        let Some(fixture) = &self.descriptor.garmin_fixture else {
            return Ok(frame);
        };
        let mut value: serde_json::Value = serde_json::from_slice(&frame).map_err(|_| DENIED)?;
        value["garminFixture"] = serde_json::json!({
            "origin": format!("http://127.0.0.1:{}", fixture.port),
            "capability": fixture.capability,
        });
        let mut bytes = serde_json::to_vec(&value).map_err(|_| DENIED)?;
        bytes.push(b'\n');
        Ok(bytes)
    }
    pub fn verify_settings(&self) -> Result<(), &'static str> {
        self.verify()?;
        if self.refusal_only()
            || (self.descriptor.history_setup.is_some()
                && Self::missing_settings_at(&self.descriptor.root))
        {
            return Ok(());
        }
        let saved = settings::load(&self.settings())?;
        if self.descriptor.demo_replay_port.is_some_and(|port| {
            saved.version != 3
                || saved.keys.keys().any(|slot| slot != settings::MAPBOX_SLOT)
                || saved.chat_catalog.as_ref().is_none_or(|catalog| {
                    catalog.entries.len() != 1 || catalog.entries[0].provider != "ollama"
                })
                || saved.fields.get("AI_PROVIDER").map(String::as_str) != Some("ollama")
                || saved.fields.get("OLLAMA_BASE_URL")
                    != Some(&format!("http://127.0.0.1:{port}/v1"))
        }) {
            return Err(DENIED);
        }
        if ![2, 3].contains(&saved.version)
            || (self.descriptor.history_setup.is_some() && !saved.keys.is_empty())
            || (saved.garmin_api_key.is_some() && self.descriptor.garmin_fixture.is_none())
            || (self.descriptor.garmin_startup()
                && saved
                    .garmin_api_key
                    .as_deref()
                    .is_some_and(|key| key != AUTHORED_GARMIN_KEY))
        {
            return Err(DENIED);
        }
        self.confine(&saved.fields)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn inventory_uses_portable_components_and_refuses_links() {
        let root = crate::private_fs::testing::private_root("ordinary-inventory");
        std::fs::create_dir(root.join("resources")).unwrap();
        std::fs::write(root.join("resources/provenance.json"), b"authored").unwrap();
        let mut files = std::collections::BTreeMap::new();
        super::inventory(&root, &root, &mut files, &mut 0).unwrap();
        assert!(files.contains_key("resources/provenance.json"));
        assert!(!files.keys().any(|path| path.contains('\\')));
        std::fs::hard_link(root.join("resources/provenance.json"), root.join("alias")).unwrap();
        assert!(super::inventory(&root, &root, &mut Default::default(), &mut 0).is_err());
        std::fs::remove_file(root.join("alias")).unwrap();
        std::fs::remove_file(root.join("resources/provenance.json")).unwrap();
        std::fs::remove_dir(root.join("resources")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn installed_layout_requires_known_binary_and_generated_uninstaller() {
        let root = crate::private_fs::testing::private_root("installed-layout");
        let exe = root.join("garmin-trainer-desktop.exe");
        std::fs::write(&exe, b"binary").unwrap();
        assert!(super::artifact_layout(&exe).is_err());
        std::fs::write(root.join("uninstall.exe"), b"generated").unwrap();
        assert_eq!(
            super::artifact_layout(&exe).unwrap(),
            (root.clone(), "resources".to_owned())
        );
        assert!(super::artifact_layout(&root.join("foreign.exe")).is_err());
        std::fs::remove_file(root.join("uninstall.exe")).unwrap();
        std::fs::remove_file(exe).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    use super::*;
    #[allow(unused_imports)]
    use crate::private_fs::testing::{make_private, make_shared, symlink};
    #[cfg(windows)]
    #[test]
    fn window_failure_diagnostic_extracts_only_typed_numeric_hresult() {
        let code = windows::core::HRESULT(0x80070057u32 as i32);
        let error = windows::core::Error::from_hresult(code);
        assert_eq!(crate::window_hresult(&error), Some(code.0));
        let private = std::io::Error::other("private path/key text");
        assert_eq!(crate::window_hresult(&private), None);
    }
    #[cfg(windows)]
    #[test]
    fn python_private_state_live_pin_and_keyless_backend_pass_without_relaxing_native_admission() {
        use std::io::BufRead;
        use std::process::{Command, Stdio};
        {
            use std::io::Read;
            let mut header = [0u8; 4096];
            fs::File::open(std::env::current_exe().unwrap())
                .unwrap()
                .read_exact(&mut header)
                .unwrap();
            assert_eq!(&header[..2], b"MZ");
            let pe = u32::from_le_bytes(header[0x3c..0x40].try_into().unwrap()) as usize;
            assert_eq!(&header[pe..pe + 4], b"PE\0\0");
            let subsystem = pe + 24 + 68;
            assert_eq!(
                u16::from_le_bytes(header[subsystem..subsystem + 2].try_into().unwrap()),
                2,
                "Windows contract must exercise an actual GUI-subsystem test executable"
            );
        }
        if std::env::var_os("TRAINER_NO_CONSOLE_CONTRACT_CHILD").is_none() {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command.args(["--exact", "isolated_run::tests::python_private_state_live_pin_and_keyless_backend_pass_without_relaxing_native_admission", "--nocapture"])
                .env("TRAINER_NO_CONSOLE_CONTRACT_CHILD", "1")
                .stdin(Stdio::piped()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
            let mut child = crate::process_tree::Tree::spawn(&mut command).unwrap();
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
            let status = loop {
                if let Some(status) = child.try_wait().unwrap() {
                    break status;
                }
                if std::time::Instant::now() >= deadline {
                    child.kill();
                    child.wait().unwrap();
                    panic!("Owned no-console backend contract exceeded deadline");
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            };
            assert!(status.success(), "Owned no-console backend contract failed");
            return;
        }
        let scripts = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("scripts/desktop");
        let producer_resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let code = r#"import contextlib,json,os,shutil,subprocess,sys,uuid
from pathlib import Path
sys.path.insert(0,sys.argv[1])
import windows_smoke_state as state
from native_smoke import readonly,fingerprint,private_json
repo=Path(sys.argv[1]).parent.parent
identity=str(uuid.uuid4())
temp=state.canonical(Path(os.environ['LOCALAPPDATA'])/'Temp')
root=state.mkdir(temp/('ordinary-'+identity))
for name in ['config','app-data','profile','setup-profile','tmp','screenshots']:
 state.mkdir(root/name)
state.write_file(root/'owner',identity.encode())
seed=subprocess.run([str(repo/'node_modules/.bin/tsx.cmd'),str(repo/'scripts/desktop/windows_smoke_seed.ts'),'2026-11-17'],cwd=repo,capture_output=True,timeout=60)
assert seed.returncode==0 and seed.stdout.startswith(b'SQLite format 3\0')
state.write_file(root/'trainer.sqlite',seed.stdout)
with contextlib.closing(readonly(root/'trainer.sqlite')) as database: fingerprint(database)
private_json(root/'config/settings-v2.json',{'version':2,'keys':{},'fields':{'DATABASE_PATH':str(root/'trainer.sqlite'),'AI_PROVIDER':'ollama'}})
state.write_file(root/'launch.json',json.dumps({'schemaVersion':2,'runId':identity,'root':str(root),'sourceFingerprint':'a'*64,'buildSourceFingerprint':'d'*64,'buildContext':'e'*64,'artifactInventoryHash':'b'*64,'controlPort':23567,'capability':'c'*64}).encode())
shutil.copytree(Path(sys.argv[2]),root/'portable resources')
pin=state.PinnedRoot(root)
print(root,flush=True)
sys.stdin.buffer.read(1)
pin.close()
"#;
        let mut child = Command::new("python")
            .args(["-c", code])
            .arg(scripts)
            .arg(producer_resources)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        std::io::BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let root = PathBuf::from(line.trim());
        let user_temp = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("Temp");
        assert!(
            root.parent()
                .and_then(|parent| fs::canonicalize(parent).ok())
                == Some(fs::canonicalize(user_temp).expect("User temp unavailable")),
            "Python fixture must be a direct child of the user's temp directory"
        );
        let resources = fs::canonicalize(root.join("portable resources")).unwrap();
        std::env::set_var("TEMP", root.join("tmp"));
        std::env::set_var("TMP", root.join("tmp"));
        let admitted = Admission::admit(&root.join("launch.json"), |_| Ok(()));
        if admitted.is_err() {
            let root_handle = crate::private_fs::walk(&root, false)
                .expect("Python fixture root failed native traversal");
            let root_meta = crate::private_fs::meta(&root_handle)
                .map_err(|error| error.raw_os_error())
                .expect("Python fixture root metadata refused (numeric OS code only)");
            assert!(
                root_meta.private_dir(),
                "Python fixture root is not private"
            );
            assert!(
                root_meta.exact,
                "Python fixture root permissions are not exact"
            );
            assert!(
                crate::private_fs::canonical(&root),
                "Python fixture root spelling is not canonical"
            );
            assert!(
                crate::private_fs::same_object(&root, &root_handle),
                "Python fixture root identity changed"
            );
            let descriptor_handle =
                crate::private_fs::open_at(&root_handle, "launch.json".as_ref())
                    .map_err(|error| error.raw_os_error())
                    .expect("Python fixture descriptor open refused (numeric OS code only)");
            let descriptor_meta = crate::private_fs::meta(&descriptor_handle)
                .map_err(|error| error.raw_os_error())
                .expect("Python fixture descriptor metadata refused (numeric OS code only)");
            assert!(
                descriptor_meta.private_file() && descriptor_meta.exact,
                "Python fixture descriptor is not an exact private file"
            );
            drop(descriptor_handle);
            drop(root_handle);
        }
        let accepted = admitted.is_ok();
        let backend = if accepted {
            crate::settings::activation(&root.join("config/settings-v2.json")).and_then(
                |mut frame| {
                    let result = crate::supervisor::Service::start(
                        &resources,
                        &mut frame,
                        &std::sync::atomic::AtomicBool::new(false),
                        &std::sync::atomic::AtomicBool::new(false),
                        None,
                        &|_| {},
                    );
                    frame.fill(0);
                    result.map(|mut service| service.stop())
                },
            )
        } else {
            Err("Private admission failed")
        };
        drop(admitted);
        drop(child.stdin.take());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if std::time::Instant::now() >= deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("Owned Python fixture did not settle");
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        };
        assert!(status.success());
        assert!(root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("ordinary-"));
        fs::remove_dir_all(root).unwrap();
        assert!(
            accepted,
            "Python-created private run refused; consult static admission stage code"
        );
        assert!(
            backend.is_ok(),
            "Python-state native keyless backend refused: {:?}",
            backend.err()
        );
    }
    #[test]
    fn demo_commands_require_native_admission_and_matching_keyless_replay() {
        let (root, path) = fixture();
        let settings = root.join("config/settings-v3.json");
        let mut launch: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let command =
            |step| serde_json::from_value(serde_json::json!({"type":"demo", "step":step})).unwrap();
        let commands = [
            command(serde_json::json!({"action":"snapshot"})),
            command(serde_json::json!({"action":"chat-text","text":"invented prompt"})),
            command(serde_json::json!({"action":"parallel-chat","operation":"held"})),
        ];
        let permits = |run: Option<Admission>| {
            let config = crate::dev_bridge::Config {
                run_id: "fixture".into(),
                token: "fixture".into(),
                root: root.clone(),
                source: "fixture".into(),
                port: 23567,
                ordinary: run.map(std::sync::Arc::new),
            };
            commands.iter().all(|command| config.permits(command))
        };
        assert!(!permits(None));
        assert!(!permits(Some(Admission::admit(&path, |_| Ok(())).unwrap())));
        launch["demoReplayPort"] = serde_json::json!(44555);
        fs::write(&path, serde_json::to_vec(&launch).unwrap()).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        let catalog = serde_json::json!({"version":1,"defaultEntryId":"entry_demo_scripted",
            "entries":[{"id":"entry_demo_scripted","provider":"ollama","modelId":"demo"}]});
        fs::remove_file(root.join("config/settings-v2.json")).unwrap();
        fs::write(&settings, serde_json::to_vec(&serde_json::json!({"version":3,"keys":{},
            "fields":{"DATABASE_PATH":root.join("trainer.sqlite"),"AI_PROVIDER":"ollama","OLLAMA_BASE_URL":"http://127.0.0.1:44555/v1"},
            "chatCatalog":catalog,"selectionCompatibility":{"database":null,"catalog":catalog}})).unwrap()).unwrap();
        make_private(&settings);
        assert_eq!(
            permits(Some(Admission::admit(&path, |_| Ok(())).unwrap())),
            cfg!(target_os = "macos")
        );
        let demo_settings = |keys: serde_json::Value| {
            fs::write(&settings, serde_json::to_vec(&serde_json::json!({"version":3,"keys":keys,
                "fields":{"DATABASE_PATH":root.join("trainer.sqlite"),"AI_PROVIDER":"ollama","OLLAMA_BASE_URL":"http://127.0.0.1:44555/v1"},
                "chatCatalog":catalog,"selectionCompatibility":{"database":null,"catalog":catalog}})).unwrap()).unwrap();
            make_private(&settings);
        };
        demo_settings(serde_json::json!({"MAPBOX_ACCESS_TOKEN":"pk.synthetic-public"}));
        assert_eq!(
            permits(Some(Admission::admit(&path, |_| Ok(())).unwrap())),
            cfg!(target_os = "macos")
        );
        demo_settings(serde_json::json!({"OPENAI_API_KEY":"synthetic-provider"}));
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        demo_settings(serde_json::json!({}));
        launch["historySetup"] = serde_json::json!("use-existing");
        fs::write(&path, serde_json::to_vec(&launch).unwrap()).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn garmin_fixture_is_history_only_closed_and_required_for_any_saved_key() {
        let (root, path) = fixture();
        let mut descriptor: Descriptor = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let good = || GarminFixture {
            port: 40000,
            capability: "f".repeat(64),
        };
        descriptor.garmin_fixture = Some(good());
        assert!(descriptor.validate(&path).is_err());
        descriptor.history_setup = Some(HistorySetup::UseExisting);
        assert!(descriptor.validate(&path).is_ok());
        for bad in [
            GarminFixture { port: 80, ..good() },
            GarminFixture {
                port: descriptor.control_port,
                ..good()
            },
            GarminFixture {
                capability: "short".into(),
                ..good()
            },
            GarminFixture {
                capability: descriptor.capability.clone(),
                ..good()
            },
        ] {
            descriptor.garmin_fixture = Some(bad);
            assert!(descriptor.validate(&path).is_err());
        }
        fs::remove_file(root.join("config").join("settings-v2.json")).unwrap();
        let settings = root.join("config").join("settings-v3.json");
        fs::write(&settings, serde_json::to_vec(&serde_json::json!({"version":3,"keys":{},"fields":{"DATABASE_PATH":root.join("trainer.sqlite")},"chatCatalog":{"version":1,"entries":[],"defaultEntryId":null},"selectionCompatibility":{"database":null,"catalog":{"version":1,"entries":[],"defaultEntryId":null}},"garminApiKey":"synthetic-history-personal-api-key"})).unwrap()).unwrap();
        make_private(&settings);
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        let mut launch: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        launch["historySetup"] = serde_json::json!("use-existing");
        launch["garminFixture"] = serde_json::json!({"port":40000,"capability":"f".repeat(64)});
        fs::write(&path, serde_json::to_vec(&launch).unwrap()).unwrap();
        let admitted = Admission::admit(&path, |_| Ok(())).unwrap();
        let frame: serde_json::Value =
            serde_json::from_slice(&admitted.provider_activation(&admitted.settings()).unwrap())
                .unwrap();
        assert_eq!(frame["garminKey"], "synthetic-history-personal-api-key");
        assert_eq!(
            frame["garminFixture"],
            serde_json::json!({"origin":"http://127.0.0.1:40000","capability":"f".repeat(64)})
        );
        drop(admitted);
        fs::remove_dir_all(root).unwrap();
    }
    fn fixture() -> (PathBuf, PathBuf) {
        let id = uuid::Uuid::new_v4().to_string();
        let root = crate::private_fs::testing::temp_root().join(format!("ordinary-{id}"));
        fs::create_dir(&root).unwrap();
        make_private(&root);
        for name in DIRECTORIES {
            fs::create_dir(root.join(name)).unwrap();
            make_private(root.join(name));
        }
        let write = |path: PathBuf, bytes: Vec<u8>| {
            fs::write(&path, bytes).unwrap();
            make_private(path);
        };
        write(root.join("owner"), id.as_bytes().to_vec());
        write(
            root.join("trainer.sqlite"),
            b"identity-only fixture; production DB validators still bind".to_vec(),
        );
        write(root.join("config").join("settings-v2.json"), serde_json::to_vec(&serde_json::json!({"version":2,"keys":{},"fields":{"DATABASE_PATH":root.join("trainer.sqlite")}})).unwrap());
        let path = root.join("launch.json");
        write(path.clone(), serde_json::to_vec(&serde_json::json!({"schemaVersion":2,"runId":id,"root":root,"sourceFingerprint":"a".repeat(64),"buildSourceFingerprint":"d".repeat(64),"buildContext":"e".repeat(64),"artifactInventoryHash":"b".repeat(64),"controlPort":23567,"capability":"c".repeat(64)})).unwrap());
        (root, path)
    }
    #[test]
    fn optional_token_directory_is_revalidated_after_admission() {
        let (root, path) = fixture();
        let admitted = Admission::admit(&path, |_| Ok(())).unwrap();
        fs::rename(root.join("tokens"), root.join("prior-tokens")).unwrap();
        fs::create_dir(root.join("tokens")).unwrap();
        make_private(root.join("tokens"));
        let refused = admitted.verify().is_err();
        drop(admitted);
        fs::remove_dir_all(root).unwrap();
        assert!(
            refused,
            "Every pinned directory, including optional tokens, must be checked"
        );
    }
    #[test]
    fn separated_build_identity_requires_exact_versioned_compiled_resource_descriptor_agreement() {
        let (root, path) = fixture();
        let bytes = fs::read(&path).unwrap();
        let descriptor: Descriptor = serde_json::from_slice(&bytes).unwrap();
        let good = serde_json::json!({"version":2,"sourceFingerprint":"a".repeat(64),"buildSourceFingerprint":"d".repeat(64),"buildContext":"e".repeat(64)});
        let compiled = [
            Some(descriptor.source_fingerprint.as_str()),
            Some(descriptor.build_source_fingerprint.as_str()),
            Some(descriptor.build_context.as_str()),
        ];
        assert!(verify_build_identity(&good, &descriptor, compiled).is_ok());
        for field in [
            "version",
            "sourceFingerprint",
            "buildSourceFingerprint",
            "buildContext",
        ] {
            let mut bad = good.clone();
            bad[field] = serde_json::json!("unsupported-or-mismatch");
            assert!(verify_build_identity(&bad, &descriptor, compiled).is_err());
            bad.as_object_mut().unwrap().remove(field);
            assert!(verify_build_identity(&bad, &descriptor, compiled).is_err());
        }
        for index in 0..3 {
            let mut bad = compiled;
            bad[index] = None;
            assert!(verify_build_identity(&good, &descriptor, bad).is_err());
            bad[index] = Some("wrong compiled identity");
            assert!(verify_build_identity(&good, &descriptor, bad).is_err());
        }
        let mut legacy: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        legacy["schemaVersion"] = serde_json::json!(1);
        fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn owner_loss_is_bounded_and_does_not_need_a_saved_pid() {
        let (mut reader, owner) = std::io::pipe().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            wait_for_owner_loss(&mut reader);
            tx.send(()).unwrap();
        });
        drop(owner);
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
        thread.join().unwrap();
        let mut unexpected_data = std::io::Cursor::new(vec![1u8; 4096]);
        wait_for_owner_loss(&mut unexpected_data);
        assert_eq!(unexpected_data.position(), 1);
    }
    #[test]
    fn missing_settings_and_fresh_database_need_exact_explicit_history_scope() {
        let (root, path) = fixture();
        fs::remove_file(root.join("config").join("settings-v2.json")).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        let mut descriptor: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        descriptor["historySetup"] = serde_json::json!("use-existing");
        fs::write(&path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        let existing = Admission::admit(&path, |_| Ok(())).unwrap();
        assert!(existing.verify_settings().is_ok());
        let newest = root.join("config").join("settings-v3.json");
        assert_eq!(existing.settings(), newest);
        let saved = serde_json::json!({"version":3,"keys":{},"fields":{"DATABASE_PATH":root.join("trainer.sqlite")},"chatCatalog":crate::chat_catalog::Catalog::default()});
        fs::write(&newest, serde_json::to_vec(&saved).unwrap()).unwrap();
        make_private(&newest);
        assert!(existing.verify_settings().is_ok());
        fs::remove_file(&newest).unwrap();
        let conflict = root.join("config").join("settings-v2.json");
        fs::write(&conflict, serde_json::to_vec(&saved).unwrap()).unwrap();
        make_private(&conflict);
        assert!(existing.verify_settings().is_err());
        fs::remove_file(conflict).unwrap();
        drop(existing);
        descriptor["historySetup"] = serde_json::json!("create-new");
        fs::write(&path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        fs::remove_file(root.join("trainer.sqlite")).unwrap();
        let fresh = Admission::admit(&path, |_| Ok(())).unwrap();
        let fields = BTreeMap::from([(
            "DATABASE_PATH".into(),
            root.join("trainer.sqlite").to_string_lossy().into_owned(),
        )]);
        let input = settings::SaveInput {
            fields,
            keys: Default::default(),
            chat_catalog: Default::default(),
            expected_revision: "missing".into(),
            garmin_key: Default::default(),
        };
        assert!(fresh.accepts_history_settings(&input));
        let mut bad = input;
        bad.fields
            .insert("GARMIN_MCP_COMMAND".into(), "/external/command".into());
        assert!(!fresh.accepts_history_settings(&bad));
        bad.fields.remove("GARMIN_MCP_COMMAND");
        bad.keys
            .insert("OPENAI_API_KEY".into(), settings::KeyUpdate::Clear);
        assert!(!fresh.accepts_history_settings(&bad));
        fs::write(root.join("trainer.sqlite"), b"unbound external publication").unwrap();
        assert!(fresh.verify().is_err());
        drop(fresh);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn summary_and_auto_sync_save_accept_only_finite_existing_presets_without_other_mutations() {
        let (root, path) = fixture();
        let mut descriptor: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        descriptor["historySetup"] = serde_json::json!("use-existing");
        fs::write(&path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        let fields = BTreeMap::from([
            (
                "DATABASE_PATH".into(),
                root.join("trainer.sqlite").to_string_lossy().into_owned(),
            ),
            ("SUMMARY_ENABLED".into(), "false".into()),
            ("SUMMARY_MODEL".into(), "unselected".into()),
            ("SUMMARY_CHAR_LIMIT".into(), "6000".into()),
            ("GARMIN_HISTORY_START_DATE".into(), "2026-09-01".into()),
        ]);
        let authored_catalog: crate::chat_catalog::Catalog = serde_json::from_value(serde_json::json!({"version":1,"entries":[{"id":"entry_summary_local","provider":"ollama","modelId":"synthetic-memory:small"},{"id":"entry_summary_cloud","provider":"openai","modelId":"gpt-6-luna"}],"defaultEntryId":null})).unwrap();
        let saved = serde_json::json!({"version":3,"fields":fields,"keys":{},"chatCatalog":authored_catalog.clone()});
        let v3 = root.join("config").join("settings-v3.json");
        fs::write(&v3, serde_json::to_vec(&saved).unwrap()).unwrap();
        make_private(&v3);
        let admission = Admission::admit(&path, |_| Ok(())).unwrap();
        let mut input = settings::SaveInput {
            fields,
            keys: Default::default(),
            chat_catalog: Default::default(),
            expected_revision: "synthetic".into(),
            garmin_key: Default::default(),
        };
        input.chat_catalog = authored_catalog;
        for enabled in ["true", "false"] {
            input
                .fields
                .insert("GARMIN_AUTO_SYNC".into(), enabled.into());
            assert!(admission.accepts_history_settings(&input));
        }
        for invalid in ["", "yes", "private-value"] {
            input
                .fields
                .insert("GARMIN_AUTO_SYNC".into(), invalid.into());
            assert!(!admission.accepts_history_settings(&input));
        }
        input.fields.remove("GARMIN_AUTO_SYNC");
        input
            .fields
            .insert("GARMIN_HISTORY_START_DATE".into(), "2020-01-01".into());
        assert!(!admission.accepts_history_settings(&input));
        input
            .fields
            .insert("GARMIN_HISTORY_START_DATE".into(), "2026-09-01".into());
        input
            .fields
            .insert("SUMMARY_MODEL".into(), "gpt-6-luna".into());
        for enabled in ["true", "false"] {
            input
                .fields
                .insert("SUMMARY_ENABLED".into(), enabled.into());
            assert!(admission.accepts_history_settings(&input));
        }
        input.fields.insert("SUMMARY_MODEL".into(), serde_json::json!({"version":1,"entryId":"entry_summary_local","provider":"ollama","modelId":"synthetic-memory:small"}).to_string());
        assert!(admission.accepts_history_settings(&input));
        let valid_choice = input.fields["SUMMARY_MODEL"].clone();
        for model in ["gpt-6-luna", "GPT-6-luna", "different"] {
            input.fields.insert("SUMMARY_MODEL".into(), serde_json::json!({"version":1,"entryId":"entry_summary_cloud","provider":"openai","modelId":model}).to_string());
            assert_eq!(
                admission.accepts_history_settings(&input),
                model == "gpt-6-luna"
            );
        }
        input.fields.insert("SUMMARY_MODEL".into(), serde_json::json!({"version":1,"entryId":"entry_summary_local","provider":"ollama","modelId":"synthetic-memory:small","extra":true}).to_string());
        assert!(!admission.accepts_history_settings(&input));
        input.fields.insert("SUMMARY_MODEL".into(), valid_choice);
        for (key, value) in [
            ("SUMMARY_MODEL", "other-model"),
            ("SUMMARY_CHAR_LIMIT", "1000"),
            ("SUMMARY_ENABLED", "unexpected"),
            ("AI_MODEL", "other-model"),
        ] {
            let previous = input.fields.insert(key.into(), value.into());
            assert!(!admission.accepts_history_settings(&input), "{key}");
            match previous {
                Some(value) => {
                    input.fields.insert(key.into(), value);
                }
                None => {
                    input.fields.remove(key);
                }
            }
        }
        input
            .keys
            .insert("OPENAI_API_KEY".into(), settings::KeyUpdate::Clear);
        assert!(!admission.accepts_history_settings(&input));
        assert_eq!(fs::read(&v3).unwrap(), serde_json::to_vec(&saved).unwrap());
    }
    #[test]
    fn native_creation_and_identity_binding_are_one_observed_transition() {
        let (root, path) = fixture();
        fs::remove_file(root.join("config").join("settings-v2.json")).unwrap();
        fs::remove_file(root.join("trainer.sqlite")).unwrap();
        let mut descriptor: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        descriptor["historySetup"] = serde_json::json!("create-new");
        fs::write(&path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        let fresh = Admission::admit(&path, |_| Ok(())).unwrap();
        let (published_tx, published_rx) = std::sync::mpsc::channel();
        let (continue_tx, continue_rx) = std::sync::mpsc::channel();
        let (verified_tx, verified_rx) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let creator_admission = &fresh;
            let creator_root = &root;
            let creator = scope.spawn(move || {
                let mut owned = None;
                creator_admission.initialize_created_database(|| {
                    fs::write(
                        creator_root.join("trainer.sqlite"),
                        b"owned native publication fixture",
                    )
                    .unwrap();
                    make_private(creator_root.join("trainer.sqlite"));
                    owned = Some(crate::onboarding::OwnedDatabase::capture_test_publication(
                        &creator_root.join("trainer.sqlite"),
                    ));
                    published_tx.send(()).unwrap();
                    continue_rx.recv().unwrap();
                    Ok(owned.as_ref().unwrap())
                })
            });
            published_rx.recv().unwrap();
            scope.spawn(|| {
                verified_tx.send(fresh.verify()).unwrap();
            });
            assert!(verified_rx
                .recv_timeout(std::time::Duration::from_millis(30))
                .is_err());
            continue_tx.send(()).unwrap();
            assert!(creator.join().unwrap().is_ok());
            assert!(verified_rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap()
                .is_ok());
        });
        drop(fresh);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn failed_or_out_of_scope_creation_never_binds_an_unowned_file() {
        let (root, path) = fixture();
        let existing = Admission::admit(&path, |_| Ok(())).unwrap();
        assert!(existing
            .initialize_created_database(|| panic!("Out-of-scope mutation"))
            .is_err());
        drop(existing);
        fs::remove_file(root.join("config").join("settings-v2.json")).unwrap();
        fs::remove_file(root.join("trainer.sqlite")).unwrap();
        let mut descriptor: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        descriptor["historySetup"] = serde_json::json!("create-new");
        fs::write(&path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        let fresh = Admission::admit(&path, |_| Ok(())).unwrap();
        assert!(fresh
            .initialize_created_database(|| {
                fs::write(
                    root.join("trainer.sqlite"),
                    b"failed or foreign publication",
                )
                .unwrap();
                Err("Native creation failed")
            })
            .is_err());
        assert!(fresh.verify().is_err());
        drop(fresh);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn argument_intent_is_exact_and_never_falls_back() {
        let args = |values: &[&str]| {
            values
                .iter()
                .map(std::ffi::OsString::from)
                .collect::<Vec<_>>()
        };
        assert!(intent(&[]).unwrap().is_none());
        for values in [
            vec!["--isolated-smoke-run"],
            vec!["--isolated-smoke-run=x"],
            vec!["--isolated-smoke-run", "/x", "extra"],
        ] {
            assert!(intent(&args(&values)).is_err());
        }
        assert_eq!(
            intent(&args(&["--isolated-smoke-run", "/x"])).unwrap(),
            Some(PathBuf::from("/x"))
        );
    }
    #[test]
    fn lifetime_lease_restart_generation_and_confinement() {
        let (root, path) = fixture();
        let first = Admission::admit(&path, |_| Ok(())).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        assert!(first
            .confine(&BTreeMap::from([(
                "DATABASE_PATH".into(),
                "/normal/trainer.sqlite".into()
            )]))
            .is_err());
        let boot = first.boot.clone();
        drop(first);
        let second = Admission::admit(&path, |_| Ok(())).unwrap();
        assert_ne!(boot, second.boot);
        drop(second);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn newest_file_backed_authority_stays_confined_without_invalid_or_legacy_fallback() {
        let (root, path) = fixture();
        let prior = fs::read(root.join("config").join("settings-v2.json")).unwrap();
        let admission = Admission::admit(&path, |_| Ok(())).unwrap();
        let next = root.join("config").join("settings-v3.json");
        let mut value = serde_json::json!({"version":3,"keys":{},"fields":{"DATABASE_PATH":root.join("trainer.sqlite")},"chatCatalog":crate::chat_catalog::Catalog::default()});
        fs::write(&next, serde_json::to_vec(&value).unwrap()).unwrap();
        make_private(&next);
        assert_eq!(admission.settings(), next);
        assert!(admission.verify_settings().is_ok());
        assert_eq!(
            fs::read(root.join("config").join("settings-v2.json")).unwrap(),
            prior
        );
        value["fields"]["DATABASE_PATH"] = serde_json::json!("/normal/trainer.sqlite");
        fs::write(&next, serde_json::to_vec(&value).unwrap()).unwrap();
        assert!(admission.verify_settings().is_err());
        fs::write(&next, b"corrupt newest authority").unwrap();
        assert_eq!(admission.settings(), next);
        assert!(admission.verify_settings().is_err());
        drop(admission);
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        assert_eq!(
            fs::read(root.join("config").join("settings-v2.json")).unwrap(),
            prior
        );
        fs::remove_file(next).unwrap();
        fs::remove_file(root.join("config").join("settings-v2.json")).unwrap();
        let legacy = root.join("config").join("settings-v1.json");
        fs::write(&legacy, serde_json::to_vec(&serde_json::json!({"version":1,"keys":{},"fields":{"DATABASE_PATH":root.join("trainer.sqlite")}})).unwrap()).unwrap();
        make_private(&legacy);
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        assert!(legacy.exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn refusal_scope_pins_only_the_authored_v1_and_grants_no_mutation() {
        let (root, path) = fixture();
        let v2 = root.join("config/settings-v2.json");
        let legacy = root.join("config/settings-v1.json");
        fs::remove_file(&v2).unwrap();
        fs::write(&legacy, V1_FIXTURE).unwrap();
        make_private(&legacy);
        assert!(Admission::admit(&path, |_| Ok(())).is_err());

        let mut descriptor: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        descriptor["historySetup"] = serde_json::json!("refuse-v1");
        fs::write(&path, serde_json::to_vec(&descriptor).unwrap()).unwrap();
        fs::write(
            &legacy,
            br#"{"version":1,"fields":{},"keys":{"OPENAI_API_KEY":"other"}}"#,
        )
        .unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        fs::write(&legacy, V1_FIXTURE).unwrap();
        let run = std::sync::Arc::new(Admission::admit(&path, |_| Ok(())).unwrap());
        assert_eq!(run.settings(), legacy);
        assert_eq!(
            run.provider_activation(&legacy).err(),
            Some(settings::UNSUPPORTED_V1)
        );
        assert!(!crate::onboarding::State::new(Some(&run.settings()), root.clone()).eligible);
        let config = crate::dev_bridge::Config {
            run_id: run.descriptor.run_id.clone(),
            token: run.descriptor.capability.clone(),
            root: root.clone(),
            source: run.descriptor.source_fingerprint.clone(),
            port: run.descriptor.control_port,
            ordinary: Some(run.clone()),
        };
        for (command, allowed) in [
            (
                serde_json::json!({"type":"historySettings","action":"open"}),
                true,
            ),
            (
                serde_json::json!({"type":"historySettings","action":"observe"}),
                true,
            ),
            (
                serde_json::json!({"type":"historySettings","action":"capture"}),
                true,
            ),
            (
                serde_json::json!({"type":"historySettings","action":"save"}),
                false,
            ),
            (
                serde_json::json!({"type":"historySettings","action":"finish"}),
                false,
            ),
            (serde_json::json!({"type":"sync","action":"observe"}), false),
            (serde_json::json!({"type":"presentNaming"}), false),
        ] {
            assert_eq!(
                config.permits(&serde_json::from_value(command).unwrap()),
                allowed
            );
        }
        fs::write(&v2, V1_FIXTURE).unwrap();
        make_private(&v2);
        assert!(run.verify().is_err());
        fs::remove_file(&v2).unwrap();
        assert!(run.verify().is_ok());
        fs::write(&v2, V1_FIXTURE).unwrap();
        make_private(&v2);
        fs::rename(&v2, &legacy).unwrap();
        assert!(run.verify().is_err());
        drop(config);
        drop(run);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn malformed_version_unknown_fields_aliases_and_linked_database_refuse() {
        let (root, path) = fixture();
        let original = fs::read(&path).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&original).unwrap();
        for (key, data) in [
            ("schemaVersion", serde_json::json!(99)),
            ("unknown", serde_json::json!(true)),
            ("controlPort", serde_json::json!(80)),
            ("sourceFingerprint", serde_json::json!("bad")),
        ] {
            let mut changed = value.clone();
            changed[key] = data;
            fs::write(&path, serde_json::to_vec(&changed).unwrap()).unwrap();
            assert!(Admission::admit(&path, |_| Ok(())).is_err());
        }
        fs::write(&path, &original).unwrap();
        fs::hard_link(root.join("trainer.sqlite"), root.join("linked.sqlite")).unwrap();
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        fs::remove_file(root.join("linked.sqlite")).unwrap();
        let alias = root.join("alias.json");
        symlink(&path, &alias).unwrap();
        assert!(Admission::admit(&alias, |_| Ok(())).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn aliases_swaps_insecure_objects_and_artifact_claims_refuse() {
        let (root, path) = fixture();
        assert!(Admission::admit(&path, |_| Err("artifact mismatch")).is_err());
        make_shared(&path);
        assert!(Admission::admit(&path, |_| Ok(())).is_err());
        make_private(&path);
        let admission = Admission::admit(&path, |_| Ok(())).unwrap();
        fs::rename(root.join("config"), root.join("old-config")).unwrap();
        fs::create_dir(root.join("config")).unwrap();
        assert!(admission.verify().is_err());
        drop(admission);
        fs::remove_dir_all(root).unwrap();
    }
}

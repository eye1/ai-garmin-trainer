use crate::private_fs::{self, FileId, Walk};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Selection {
    CreateNew,
    UseExisting,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinishInput {
    pub id: String,
    pub selection: Selection,
    pub settings: crate::settings::SaveInput,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub eligible: bool,
    pub requires_garmin: bool,
    pub database: String,
    pub database_committed: bool,
    pub settings_committed: bool,
}
#[derive(Serialize)]
pub struct FinishResult {
    pub message: String,
    pub warning: Option<&'static str>,
}

pub struct State {
    pub id: String,
    pub eligible: bool,
    pub root: PathBuf,
    pub database: Option<OwnedDatabase>,
    pub settings_committed: bool,
    pub garmin_warning: Option<&'static str>,
    pub saved_settings: Option<OwnedSettings>,
}
impl State {
    pub fn new(settings: Option<&Path>, root: PathBuf) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            eligible: settings.is_some_and(|path| matches!(fs::symlink_metadata(path), Err(e) if e.kind() == std::io::ErrorKind::NotFound)),
            root,
            database: None,
            settings_committed: false,
            garmin_warning: None,
            saved_settings: None,
        }
    }
    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            id: self.id.clone(),
            eligible: self.eligible,
            requires_garmin: true,
            database: self
                .database
                .as_ref()
                .map(|db| db.path.clone())
                .unwrap_or_else(|| self.root.join("trainer.sqlite"))
                .to_string_lossy()
                .into_owned(),
            database_committed: self.database.is_some(),
            settings_committed: self.settings_committed,
        }
    }
}
fn name(value: &OsStr) -> Result<OsString, &'static str> {
    private_fs::valid_name(value)
        .then(|| value.to_owned())
        .ok_or("Outbeat couldn't use that file name. Choose a different location on this computer.")
}
pub(crate) struct Parent {
    pub(crate) file: File,
    path: PathBuf,
}
impl Parent {
    pub(crate) fn open(path: &Path, create: bool) -> Result<Self, &'static str> {
        if !path.is_absolute()
            || path.as_os_str().len() > 4096
            || path
                .to_string_lossy()
                .chars()
                .any(|c| c.is_control() || c == '~' || c == '$')
        {
            return Err(
                "Choose an existing private folder by its full location, not a shortcut or link.",
            );
        }
        let file = private_fs::walk(path, create).map_err(|error| match error {
            Walk::Alias => "Outbeat can't use a shortcut or link. Choose the file or folder itself.",
            Walk::Create => "Outbeat couldn't create a private folder for its files. Check that you can write to the chosen location.",
            Walk::Missing => "Outbeat couldn't open the folder. Choose an existing folder you can access, not a shortcut or link.",
            Walk::Unsafe => "Outbeat can't write safely to that location. Choose a folder only your account can write to. No permissions were changed.",
        })?;
        let parent = Self {
            file,
            path: path.to_owned(),
        };
        parent.verify()?;
        Ok(parent)
    }
    pub(crate) fn verify(&self) -> Result<(), &'static str> {
        let safe = private_fs::meta(&self.file)
            .map(|meta| meta.private_dir())
            .map_err(|_| "Outbeat couldn't check the folder. Choose an existing private folder you can access.")?;
        if !safe
            || !private_fs::canonical(&self.path)
            || !private_fs::same_object(&self.path, &self.file)
        {
            return Err("The folder changed or is no longer safe to use. Your existing files are unchanged. Choose a private folder again.");
        }
        Ok(())
    }
    fn create(&self, part: &OsStr) -> Result<File, &'static str> {
        self.verify()?;
        private_fs::create_at(&self.file, part)
            .map_err(|_| "Something is already saved at that location. Nothing was replaced. Choose a new name or select the existing database.")
    }
    fn absent(&self, part: &OsStr) -> bool {
        matches!(private_fs::exists_at(&self.file, part), Ok(false))
    }
    fn identity(&self, part: &OsStr, file: &File) -> bool {
        let Ok(current) = private_fs::open_at(&self.file, part) else {
            return false;
        };
        match (private_fs::id(file), private_fs::meta(&current)) {
            (Ok(id), Ok(meta)) => id == meta.id && meta.private_file(),
            _ => false,
        }
    }
    fn remove_owned(&self, part: &OsStr, file: &File) {
        if self.identity(part, file) {
            let _ = private_fs::remove_at(&self.file, part, file);
        }
    }
}
pub struct OwnedSettings {
    id: FileId,
    bytes: Vec<u8>,
}
impl OwnedSettings {
    pub fn capture(path: &Path) -> Result<Self, &'static str> {
        let (id, bytes) = crate::private_store::capture(path)?;
        Ok(Self { id, bytes })
    }
    pub fn verify(&self, path: &Path) -> Result<(), &'static str> {
        let current = Self::capture(path)?;
        if self.id != current.id || self.bytes != current.bytes {
            return Err("The settings changed after they were saved. Keep the file, then quit and reopen Outbeat to use it.");
        }
        Ok(())
    }
}

pub struct OwnedDatabase {
    path: PathBuf,
    id: FileId,
}
impl OwnedDatabase {
    #[cfg(test)]
    pub(crate) fn capture_test_publication(path: &Path) -> Self {
        Self {
            path: path.to_owned(),
            id: private_fs::path_meta(path).unwrap().id,
        }
    }
    pub fn verify(&self, requested: &Path) -> Result<(), &'static str> {
        let meta = private_fs::path_meta(&self.path).map_err(|_| {
            "The database just created is missing. Find or restore it before trying setup again."
        })?;
        if requested != self.path
            || meta.id != self.id
            || !meta.private_file()
            || !private_fs::canonical(requested)
        {
            return Err("The database at that location isn't the one setup created. Keep it, check which database you want, then choose Use existing.");
        }
        Ok(())
    }
}
pub const BUNDLED_TIMEOUT: &str =
    "A setup check took too long. Quit and reopen Outbeat to see what was saved before trying again.";

pub fn bundled(
    resources: &Path,
    mode: &str,
    input: &mut [u8],
    limit: u64,
    cancel: &AtomicBool,
    quitting: &AtomicBool,
) -> Result<Vec<u8>, &'static str> {
    let runtime = crate::process_tree::runtime_directory(resources);
    let mut command = Command::new(crate::process_tree::node(resources));
    command
        .arg(runtime.join("runtime.cjs"))
        .arg(mode)
        .current_dir(runtime)
        .env_clear()
        .env("NODE_ENV", "production")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::process_tree::system_environment(&mut command);
    let mut child = crate::process_tree::Tree::spawn(&mut command)
        .map_err(|_| "Outbeat couldn't run a file it needs for setup. Reinstall Outbeat.")?;
    let stdout = child.stdout.take().ok_or(
        "Outbeat couldn't read the setup result. Quit and reopen to check what was saved.",
    )?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.take(limit + 1).read_to_end(&mut bytes);
        (result, bytes)
    });
    let mut stdin = child.stdin.take().ok_or(
        "Outbeat couldn't send information for setup. Quit and reopen before trying again.",
    )?;
    let mut frame = input.to_vec();
    input.fill(0);
    let sender = std::thread::spawn(move || {
        let sent = stdin.write_all(&frame);
        frame.fill(0);
        sent
    });
    let result = (|| {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if cancel.load(Ordering::SeqCst) || quitting.load(Ordering::SeqCst) {
                return Err(
                    "Setup was cancelled. Any database or settings already saved are kept.",
                );
            }
            if Instant::now() >= deadline {
                return Err(BUNDLED_TIMEOUT);
            }
            if let Some(exit) = child.try_wait().map_err(|_| {
                "Setup was interrupted. Quit and reopen Outbeat to check what was saved."
            })? {
                return Ok(exit.success());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    })();
    input.fill(0);
    if result.is_err() {
        child.kill();
    }
    let _ = child.wait();
    let sent = sender.join().map_err(|_| {
        "Outbeat couldn't send all the information for setup. Quit and reopen before trying again."
    })?;
    let (read, bytes) = reader.join().map_err(|_| "Setup stopped before Outbeat could read its result. Quit and reopen to check what was saved.")?;
    if !result? {
        return Err(refusal(&bytes));
    }
    sent.map_err(|_| {
        "Outbeat couldn't send all the information for setup. Quit and reopen before trying again."
    })?;
    read.map_err(|_| {
        "Outbeat couldn't read the setup result. Quit and reopen to check what was saved."
    })?;
    if bytes.len() as u64 > limit {
        return Err("Setup returned too much information. Quit and reopen Outbeat, then review any unusually long entries.");
    }
    Ok(bytes)
}

fn refusal(bytes: &[u8]) -> &'static str {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(bytes) else {
        return "Outbeat couldn't get a result from setup, so your entries weren't checked. Reinstall Outbeat and try again.";
    };
    let code = value["code"].as_str().unwrap_or("");
    if let Some(message) = crate::settings::database_refusal(code) {
        return message;
    }
    match code {
        "provider-key" => "Outbeat can't use that provider API key. Paste only the key itself, without spaces, line breaks or placeholder text.",
        "provider-key-missing" => "Setup needs the API key for the selected provider.",
        "garmin-key" => "Outbeat can't use that Garmin key. Paste only the key, without spaces.",
        "history-date" => "History date must be a calendar date no later than today.",
        "chat-catalog" => "Outbeat couldn't use the model list. Choose a provider and enter a model name or ID for each entry.",
        "endpoint" => "Outbeat couldn't use a service address. Use a web address without sign-in details or extra parameters. For Ollama, use its address on this computer.",
        "advanced" => "Outbeat can't use a memory setting. Restore the default and try again.",
        "canonical-path" | "database-file" => "Outbeat couldn't use that database location. Choose the file itself, not a shortcut or link.",
        "database-schema" | "database-compatibility" | "database-control" => "Outbeat can't use that database. Back it up, or create a new database instead.",
        _ => "Outbeat couldn't check the setup details. Review your keys, dates, database location and any advanced settings you changed.",
    }
}

pub fn validate(
    resources: &Path,
    fields: &BTreeMap<String, String>,
    cancel: &AtomicBool,
    quitting: &AtomicBool,
) -> Result<BTreeMap<String, String>, &'static str> {
    let mut input = serde_json::to_vec(fields)
        .map_err(|_| "Outbeat couldn't use these settings. Review your changes.")?;
    if input.len() > 96 * 1024 {
        return Err("Your settings are too large to save. Shorten unusually long entries.");
    }
    input.push(b'\n');
    let bytes = bundled(
        resources,
        "--validate-settings",
        &mut input,
        128 * 1024,
        cancel,
        quitting,
    )?;
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Validated {
        ok: bool,
        fields: BTreeMap<String, String>,
        #[serde(default, rename = "upgrade")]
        _upgrade: bool,
    }
    let result: Validated = serde_json::from_slice(&bytes).map_err(|_| {
        "Outbeat couldn't understand the result of the settings check. Quit and reopen Outbeat."
    })?;
    if !result.ok {
        return Err(
            "Outbeat couldn't use the settings it checked. Open Settings and review your changes.",
        );
    }
    Ok(result.fields)
}

pub fn initialize(
    resources: &Path,
    target: &Path,
    default_root: &Path,
    committed: &mut Option<OwnedDatabase>,
    cancel: &AtomicBool,
    quitting: &AtomicBool,
) -> Result<(), &'static str> {
    if let Some(db) = committed {
        return db.verify(target);
    }
    let parent_path = target
        .parent()
        .ok_or("Choose a private folder for the database.")?;
    let parent = Parent::open(parent_path, parent_path == default_root)?;
    let leaf = target
        .file_name()
        .ok_or("Choose a new file name for the database.")?;
    let target_name = name(leaf)?;
    let sidecars: Vec<OsString> = ["", "-wal", "-shm", "-journal"]
        .iter()
        .map(|suffix| name(format!("{}{suffix}", leaf.to_string_lossy()).as_ref()))
        .collect::<Result<_, _>>()?;
    if sidecars.iter().any(|part| !parent.absent(part)) {
        return Err("A database or one of its companion files is already there. Nothing was created. Choose Use existing or pick a new location.");
    }
    let stage_name = name(format!(".trainer-new-{}", uuid::Uuid::new_v4()).as_ref())?;
    let mut stage: Option<File> = None;
    let result = (|| {
        let mut bytes = bundled(
            resources,
            "--initialize-database",
            &mut b"{\"version\":1}\n".to_vec(),
            8 * 1024 * 1024,
            cancel,
            quitting,
        )?;
        if !bytes.starts_with(b"SQLite format 3\0") {
            return Err("Outbeat received an unexpected result while creating the database. Quit and reopen to check what was saved.");
        }
        let mut file = parent.create(&stage_name)?;
        let written = file.write_all(&bytes).and_then(|_| file.sync_all());
        bytes.fill(0);
        stage = Some(file);
        written.map_err(|_| "Outbeat couldn't write the new database. Nothing was replaced. Check free disk space and that you can write to the folder.")?;
        let fields = BTreeMap::from([(
            "DATABASE_PATH".to_owned(),
            parent_path.join(&stage_name).to_string_lossy().into_owned(),
        )]);
        validate(resources, &fields, cancel, quitting)?;
        parent.verify()?;
        if cancel.load(Ordering::SeqCst) || quitting.load(Ordering::SeqCst) {
            return Err("Setup was cancelled before the database was saved. Finish setup when you're ready.");
        }
        let file = stage.as_ref().ok_or("Outbeat couldn't get the new database ready to save. Quit and reopen before trying again.")?;
        if !parent.identity(&stage_name, file) || sidecars.iter().any(|part| !parent.absent(part)) {
            return Err("The new database or its location changed during setup, so Outbeat stopped. Check the location before trying again.");
        }
        let id = private_fs::id(file).map_err(|_| {
            "Outbeat couldn't verify the new database file. Quit and reopen before trying again."
        })?;
        if private_fs::rename_at(&parent.file, &stage_name, file, &target_name, false).is_err() {
            return Err("Outbeat couldn't put the new database in the chosen location. Nothing there was replaced. Choose a new location.");
        }
        *committed = Some(OwnedDatabase {
            path: target.to_owned(),
            id,
        });
        if !private_fs::sync_dir(&parent.file) {
            return Err("Outbeat saved the database but couldn't confirm it will still be there after quitting. Check for the file before trying setup again.");
        }
        parent.verify()?;
        committed
            .as_ref()
            .ok_or("Outbeat couldn't confirm what was saved. Quit and reopen to check before trying again.")?
            .verify(target)
    })();
    if let Some(file) = &stage {
        parent.remove_owned(&stage_name, file);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::private_fs::testing::{
        make_private, make_shared, private_dir, private_root, symlink, write_private,
    };
    fn root() -> PathBuf {
        private_root("trainer-new")
    }
    #[test]
    fn committed_settings_retry_requires_exact_identity_and_content() {
        let root = root();
        let path = root.join("settings.json");
        write_private(&path, b"non-secret settings");
        let committed = OwnedSettings::capture(&path).unwrap();
        committed.verify(&path).unwrap();
        fs::write(&path, "external change").unwrap();
        assert!(committed.verify(&path).is_err());
        fs::rename(&path, root.join("preserved")).unwrap();
        write_private(&path, b"non-secret settings");
        assert!(committed.verify(&path).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn genuine_absence_only_and_owned_identity() {
        let root = root();
        let settings = root.join("settings.json");
        assert!(State::new(Some(&settings), root.clone()).eligible);
        assert!(!State::new(None, root.clone()).eligible);
        symlink(root.join("missing"), &settings).unwrap();
        assert!(!State::new(Some(&settings), root.clone()).eligible);
        fs::remove_file(&settings).unwrap();
        fs::write(&settings, "unsupported").unwrap();
        assert!(!State::new(Some(&settings), root.clone()).eligible);
        let parent = Parent::open(&root, false).unwrap();
        let part = name("fresh ü.sqlite".as_ref()).unwrap();
        let file = parent.create(&part).unwrap();
        assert!(parent.create(&part).is_err());
        assert!(parent.identity(&part, &file));
        let owned = OwnedDatabase {
            path: root.join("fresh ü.sqlite"),
            id: private_fs::id(&file).unwrap(),
        };
        owned.verify(&owned.path).unwrap();
        let retained = private_fs::open_at(&parent.file, &part).unwrap();
        drop(file);
        fs::rename(&owned.path, root.join("retained")).unwrap();
        fs::write(&owned.path, "foreign").unwrap();
        assert!(owned.verify(&owned.path).is_err());
        parent.remove_owned(&part, &retained);
        assert_eq!(fs::read(&owned.path).unwrap(), b"foreign");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn packaged_activation_validator_runs_from_installed_resource_spelling() {
        let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let resources = fs::canonicalize(resources).unwrap();
        #[cfg(windows)]
        assert!(resources.to_string_lossy().starts_with(r"\\?\"));
        let cancel = AtomicBool::new(false);
        let quitting = AtomicBool::new(false);
        let frame = |secret: &str| {
            let mut bytes = serde_json::to_vec(&serde_json::json!({
                "version": 2,
                "fields": {"DATABASE_PATH": "/private/fresh.sqlite"},
                "secrets": {"OPENAI_API_KEY": secret},
                "chatCatalog": {"version": 1, "entries": [], "defaultEntryId": null},
            }))
            .unwrap();
            bytes.push(b'\n');
            bytes
        };
        let accepted = bundled(
            &resources,
            "--validate-new-activation",
            &mut frame("synthetic-provider-key"),
            128 * 1024,
            &cancel,
            &quitting,
        )
        .unwrap();
        let accepted: serde_json::Value = serde_json::from_slice(&accepted).unwrap();
        assert_eq!(accepted["ok"], true);
        assert!(accepted["fields"].get("OPENAI_API_KEY").is_none());
        assert_eq!(
            bundled(
                &resources,
                "--validate-new-activation",
                &mut frame("your-key"),
                128 * 1024,
                &cancel,
                &quitting,
            ),
            Err(refusal(br#"{"ok":false,"code":"provider-key"}"#))
        );
    }
    #[test]
    fn refusals_name_the_failed_check_without_echoing_input() {
        assert!(refusal(b"").contains("Reinstall Outbeat"));
        assert!(refusal(br#"{"ok":false,"code":"garmin-key"}"#).contains("Garmin key"));
        assert!(refusal(br#"{"ok":false,"code":"history-date"}"#).contains("History date"));
        let generic = refusal(br#"{"ok":false}"#);
        assert!(generic.starts_with("Outbeat couldn't check the setup details."));
        assert_eq!(refusal(br#"{"ok":false,"code":"sk-private"}"#), generic);
    }
    #[test]
    fn packaged_initializer_commits_once_retries_exact_identity_and_settles_sidecars() {
        let root = root();
        let target = root.join("fresh space ü.sqlite");
        let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let cancel = AtomicBool::new(false);
        let quitting = AtomicBool::new(false);
        let mut committed = None;
        initialize(
            &resources,
            &target,
            &root,
            &mut committed,
            &cancel,
            &quitting,
        )
        .unwrap();
        let original = fs::read(&target).unwrap();
        assert!(original.starts_with(b"SQLite format 3\0"));
        assert!(private_fs::path_meta(&target).unwrap().private_file());
        initialize(
            &resources,
            &target,
            &root,
            &mut committed,
            &cancel,
            &quitting,
        )
        .unwrap();
        assert_eq!(fs::read(&target).unwrap(), original);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        let mut another = None;
        assert!(initialize(&resources, &target, &root, &mut another, &cancel, &quitting).is_err());
        assert!(another.is_none());
        assert_eq!(fs::read(&target).unwrap(), original);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn original_file_alias_and_sidecars_are_never_replaced() {
        let root = root();
        let resources = root.join("no-resources-needed");
        let target = root.join("existing.sqlite");
        let cancel = AtomicBool::new(false);
        let quitting = AtomicBool::new(false);
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let collision = root.join(format!("existing.sqlite{suffix}"));
            fs::write(&collision, "original bytes").unwrap();
            let mut committed = None;
            assert!(initialize(
                &resources,
                &target,
                &root,
                &mut committed,
                &cancel,
                &quitting
            )
            .is_err());
            assert_eq!(fs::read(&collision).unwrap(), b"original bytes");
            assert!(committed.is_none());
            fs::remove_file(collision).unwrap();
        }
        symlink(root.join("missing"), &target).unwrap();
        assert!(initialize(&resources, &target, &root, &mut None, &cancel, &quitting).is_err());
        assert_eq!(
            private_fs::path_meta(&target).unwrap().kind,
            private_fs::Kind::Other
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn cancelled_or_failed_resources_leave_no_target_and_exclusive_publication_preserves_racer() {
        let root = root();
        let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let target = root.join("cancel.sqlite");
        let cancel = AtomicBool::new(true);
        let quitting = AtomicBool::new(false);
        let mut committed = None;
        assert!(initialize(
            &resources,
            &target,
            &root,
            &mut committed,
            &cancel,
            &quitting
        )
        .is_err());
        assert!(committed.is_none());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        cancel.store(false, Ordering::SeqCst);
        assert!(initialize(
            &root.join("missing-resources"),
            &target,
            &root,
            &mut committed,
            &cancel,
            &quitting
        )
        .is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        let parent = Parent::open(&root, false).unwrap();
        let stage = name("stage".as_ref()).unwrap();
        let destination = name("raced".as_ref()).unwrap();
        let mut file = parent.create(&stage).unwrap();
        file.write_all(b"new").unwrap();
        fs::write(root.join("raced"), "foreign").unwrap();
        assert!(private_fs::rename_at(&parent.file, &stage, &file, &destination, false).is_err());
        assert_eq!(fs::read(root.join("raced")).unwrap(), b"foreign");
        assert!(parent.identity(&stage, &file));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn aliases_unsafe_parent_and_pinned_parent_swap_fail_closed() {
        let root = root();
        let private = root.join("private");
        Parent::open(&private, true).unwrap();
        symlink(&private, root.join("alias")).unwrap();
        assert!(Parent::open(&root.join("alias"), false).is_err());
        let parent = Parent::open(&private, false).unwrap();
        fs::rename(&private, root.join("old")).unwrap();
        private_dir(&private);
        assert!(parent.verify().is_err());
        assert!(parent.create(&name("no-write".as_ref()).unwrap()).is_err());
        make_shared(&private);
        assert!(Parent::open(&private, false).is_err());
        make_private(&private);
        fs::remove_dir_all(root).unwrap();
    }
}

use crate::private_fs::FileId;
use crate::process_tree::{self, Killer, Tree};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, AtomicI32, AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const ERROR: &str =
    "Outbeat couldn't use the ChatGPT connection. Reopen Settings to check it. Outbeat didn't switch providers.";
pub const MODELS_CONTEXT_CHANGED: &str =
    "The ChatGPT connection changed while loading models. Reopen Settings before trying again.";

#[derive(Debug, PartialEq, Serialize)]
pub struct ModelDiscovery {
    pub count: usize,
    pub changed: bool,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Model {
    slug: String,
    display_name: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Registration {
    id: String,
    epoch: u64,
    issuer: String,
    subject: String,
    email: String,
    client_id: String,
    access_token: Option<String>,
    refresh_token: Option<String>,
    id_token: Option<String>,
    scopes: Vec<String>,
    expires_at: u64,
    earliest_refresh_at: u64,
    models: Vec<Model>,
    state: String,
    disclosed: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PendingAuthorization {
    client_id: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Document {
    version: u8,
    host_id: String,
    registrations: Vec<Registration>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    active_registration_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_authorization: Option<PendingAuthorization>,
}
#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum BrokerOperation {
    Credential,
    Current,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct BrokerRequest {
    operation: BrokerOperation,
    registration_id: String,
    epoch: u64,
}
struct Store {
    source_path: PathBuf,
    document: Document,
    bytes: Vec<u8>,
    file_identity: Option<FileId>,
    records: crate::private_store::PinnedDirectory,
    _owner: crate::private_store::PinnedDirectory,
}
#[derive(Debug, PartialEq)]
pub struct SignIn {
    pub registration_id: String,
}
pub struct Owner {
    store: Mutex<Store>,
    path: PathBuf,
    resources: PathBuf,
    attempt: AtomicU64,
    attempt_gate: Mutex<()>,
    auth_pid: AtomicI32,
    auth_killer: Mutex<Option<Killer>>,
    authorizing: AtomicBool,
    stopped: AtomicBool,
    requests: AtomicUsize,
    port: u16,
    capability: String,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn text(value: &str, max: usize) -> bool {
    !value.is_empty() && value.encode_utf16().count() <= max && !value.chars().any(char::is_control)
}
fn ui_current(scope: Option<(&AtomicU64, u64)>) -> bool {
    scope
        .map(|(generation, expected)| generation.load(Ordering::SeqCst) == expected)
        .unwrap_or(true)
}
pub fn cancel_ui_generation(generation: &AtomicU64, base: u64) -> bool {
    let current = generation.load(Ordering::SeqCst);
    if base > 9_007_199_254_740_989 || (current != base && current != base + 1) {
        return false;
    }
    generation
        .compare_exchange(current, base + 2, Ordering::SeqCst, Ordering::SeqCst)
        .is_ok()
}
fn plan(registration: &Registration) -> bool {
    registration.access_token.is_some()
        && ["chatgpt.tokens.use.direct", "resource.invoke"]
            .iter()
            .all(|s| registration.scopes.iter().any(|v| v == s))
}
fn uuid4(value: &str) -> bool {
    uuid::Uuid::parse_str(value)
        .map(|id| id.get_version_num() == 4 && id.to_string() == value)
        .unwrap_or(false)
}
fn active_id(document: &Document) -> Option<&str> {
    if document.version == 1 && document.registrations.len() == 1 {
        Some(document.registrations[0].id.as_str())
    } else {
        document.active_registration_id.as_deref()
    }
}
fn read_helper(stdout: impl Read, open: impl FnOnce(&str) -> bool) -> Option<Vec<u8>> {
    use std::io::BufRead;
    let mut reader = std::io::BufReader::new(stdout.take(128 * 1024 + 1));
    let mut first = Vec::new();
    reader.read_until(b'\n', &mut first).ok()?;
    if !first.starts_with(b"{\"type\":") {
        reader.read_to_end(&mut first).ok()?;
        return Some(first);
    }
    if !first.ends_with(b"\n") {
        first.fill(0);
        return None;
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Browser {
        #[serde(rename = "type")]
        kind: String,
        url: String,
    }
    let frame = serde_json::from_slice::<Browser>(&first);
    first.fill(0);
    let mut frame = frame.ok()?;
    let opened = frame.kind == "browser"
        && crate::system_open::authorization_url(&frame.url)
        && open(&frame.url);
    // SAFETY: This is an exclusive String borrow; replacing every byte with NUL preserves UTF-8.
    unsafe { frame.url.as_bytes_mut().fill(0) };
    if !opened {
        return None;
    }
    let mut rest = Vec::new();
    reader.read_to_end(&mut rest).ok()?;
    Some(rest)
}
fn present(path: &Path) -> Result<bool, &'static str> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(ERROR),
    }
}
fn valid(document: &Document) -> bool {
    let mut ids = std::collections::HashSet::new();
    let mut bindings = std::collections::HashSet::new();
    ((document.version == 1
        && document.active_registration_id.is_none()
        && document.pending_authorization.is_none())
        || (document.version == 2
            && match document.active_registration_id.as_deref() {
                Some(id) => document.registrations.iter().any(|r| r.id == id),
                None => document.registrations.is_empty(),
            }))
        && document
            .pending_authorization
            .as_ref()
            .is_none_or(|pending| {
                pending
                    .client_id
                    .as_ref()
                    .is_none_or(|client| text(client, 256) && client != "dynamic_agent_client")
            })
        && document.host_id.starts_with("urn:uuid:")
        && uuid4(&document.host_id[9..])
        && document.registrations.len() <= 16
        && document.registrations.iter().all(|r| {
            let mut models = std::collections::HashSet::new();
            r.id.starts_with("registration_")
                && uuid4(&r.id[13..])
                && ids.insert(&r.id)
                && bindings.insert((&r.issuer, &r.subject, &r.client_id))
                && r.epoch > 0
                && r.epoch <= 9_007_199_254_740_991
                && r.issuer == "https://auth.openai.com"
                && text(&r.subject, 256)
                && text(&r.email, 254)
                && text(&r.client_id, 256)
                && r.client_id != "dynamic_agent_client"
                && [&r.access_token, &r.refresh_token, &r.id_token]
                    .iter()
                    .all(|token| token.as_ref().map(|s| text(s, 16384)).unwrap_or(true))
                && r.scopes.len() <= 32
                && r.scopes.iter().all(|s| text(s, 128))
                && r.models.len() <= 256
                && r.models.iter().all(|m| {
                    text(&m.slug, 256) && text(&m.display_name, 256) && models.insert(&m.slug)
                })
                && [
                    "connected",
                    "identity-only",
                    "disconnected",
                    "reconnect-required",
                ]
                .contains(&r.state.as_str())
        })
}
impl Owner {
    pub fn start(root: &Path, resources: &Path) -> Result<Arc<Self>, &'static str> {
        let root = root.join("chatgpt-v1");
        let path = root.join("records").join("credentials-v2.json");
        let legacy = root.join("records").join("credentials-v1.json");
        let source_path = if present(&path)? {
            path.clone()
        } else if present(&legacy)? {
            legacy
        } else {
            path.clone()
        };
        if !present(&source_path)? {
            let initial = Document {
                version: 2,
                host_id: format!("urn:uuid:{}", uuid::Uuid::new_v4()),
                registrations: vec![],
                active_registration_id: None,
                pending_authorization: None,
            };
            let confirmed = crate::private_store::publish(
                &path,
                &serde_json::to_vec(&initial).map_err(|_| ERROR)?,
                None,
            )?;
            if !confirmed {
                return Err("Outbeat couldn't confirm it saved the sign-in information it needs. Quit and reopen before signing in.");
            }
        }
        let mut pinned = crate::private_store::PinnedDirectory::open(&root)?;
        pinned.lock_exclusive()?;
        let records = crate::private_store::PinnedDirectory::open(path.parent().ok_or(ERROR)?)?;
        let (identity, bytes) = crate::private_store::capture(&source_path)?;
        records.verify()?;
        let document: Document = serde_json::from_slice(&bytes).map_err(|_| ERROR)?;
        if !valid(&document) || document.version != if source_path == path { 2 } else { 1 } {
            return Err(ERROR);
        }
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|_| ERROR)?;
        listener.set_nonblocking(true).map_err(|_| ERROR)?;
        let owner = Arc::new(Self {
            store: Mutex::new(Store {
                source_path,
                document,
                bytes,
                file_identity: Some(identity),
                records,
                _owner: pinned,
            }),
            path,
            resources: resources.into(),
            attempt: AtomicU64::new(0),
            attempt_gate: Mutex::new(()),
            auth_pid: AtomicI32::new(0),
            auth_killer: Mutex::new(None),
            authorizing: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            requests: AtomicUsize::new(0),
            port: listener.local_addr().map_err(|_| ERROR)?.port(),
            capability: format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4()),
        });
        let weak = Arc::downgrade(&owner);
        std::thread::spawn(move || loop {
            let Some(owner) = weak.upgrade() else {
                break;
            };
            if owner.stopped.load(Ordering::SeqCst) {
                break;
            }
            match listener.accept() {
                Ok((socket, _)) => {
                    if owner.requests.fetch_add(1, Ordering::SeqCst) >= 8 {
                        owner.requests.fetch_sub(1, Ordering::SeqCst);
                        drop(socket);
                        continue;
                    }
                    let worker = owner.clone();
                    std::thread::spawn(move || {
                        struct Request(Arc<Owner>);
                        impl Drop for Request {
                            fn drop(&mut self) {
                                self.0.requests.fetch_sub(1, Ordering::SeqCst);
                            }
                        }
                        let request = Request(worker);
                        let _ = request.0.serve(socket);
                    });
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(_) => break,
            }
        });
        Ok(owner)
    }
    pub fn descriptor(&self) -> Value {
        json!({"version":1,"port":self.port,"capability":self.capability,"connections":self.metadata()})
    }
    pub fn metadata(&self) -> Value {
        let Ok(store) = self.store.lock() else {
            return json!([]);
        };
        let current = self.verify_store(&store).is_ok();
        let active = active_id(&store.document);
        Value::Array(store.document.registrations.iter().enumerate().filter(|(_, r)| active.map(|id| id == r.id).unwrap_or(true)).map(|(index,r)| json!({"id":r.id,"epoch":r.epoch,"label":if active.is_some() {r.email.clone()} else {format!("{} · {}",r.email,index+1)},"state":if current && active.is_some() {r.state.as_str()} else {"unavailable"},"planEnabled":current && active.is_some() && plan(r),"models":r.models,"disclosed":r.disclosed})).collect())
    }
    pub fn switch_choices(&self) -> Result<Value, &'static str> {
        let store = self.store.lock().map_err(|_| ERROR)?;
        self.verify_store(&store)?;
        Ok(Value::Array(store.document.registrations.iter().enumerate().map(|(index, r)| {
            json!({"id":r.id,"epoch":r.epoch,"label":format!("{} · {}",r.email,index+1),"state":"unavailable","planEnabled":false,"models":[],"disclosed":r.disclosed})
        }).collect()))
    }
    fn verify_store(&self, store: &Store) -> Result<(), &'static str> {
        store._owner.verify()?;
        store.records.verify()?;
        if store.source_path != self.path && present(&self.path)? {
            return Err(ERROR);
        }
        let (identity, mut current) = crate::private_store::capture(&store.source_path)?;
        let unchanged = store.file_identity == Some(identity)
            && current == store.bytes
            && valid(&store.document);
        current.fill(0);
        store.records.verify()?;
        if !unchanged {
            return Err(ERROR);
        }
        Ok(())
    }
    fn publish(&self, store: &mut Store) -> Result<(), &'static str> {
        if store.document.version == 1 {
            store.document.active_registration_id = active_id(&store.document).map(str::to_owned);
            store.document.version = 2;
        }
        if let Err(error) = self.verify_store(store) {
            store.document = serde_json::from_slice(&store.bytes).map_err(|_| ERROR)?;
            return Err(error);
        }
        if !valid(&store.document) {
            store.document = serde_json::from_slice(&store.bytes).map_err(|_| ERROR)?;
            return Err(ERROR);
        }
        let next = serde_json::to_vec(&store.document).map_err(|_| ERROR)?;
        let confirmed = match crate::private_store::publish(
            &self.path,
            &next,
            if store.source_path == self.path {
                Some(&store.bytes)
            } else {
                None
            },
        ) {
            Ok(confirmed) => confirmed,
            Err(error) => {
                store.document = serde_json::from_slice(&store.bytes).map_err(|_| ERROR)?;
                return Err(error);
            }
        };
        store.source_path = self.path.clone();
        store.bytes.fill(0);
        store.bytes = next;
        store.file_identity = None;
        if let Ok((identity, mut current)) = crate::private_store::capture(&self.path) {
            if current == store.bytes
                && store._owner.verify().is_ok()
                && store.records.verify().is_ok()
            {
                store.file_identity = Some(identity);
            }
            current.fill(0);
        }
        if !confirmed || store.file_identity.is_none() {
            return Err("Outbeat couldn't confirm the ChatGPT connection was saved safely. Reopen Settings to check before making changes.");
        }
        Ok(())
    }
    fn select_active(store: &mut Store, id: &str) -> Result<bool, &'static str> {
        if !store.document.registrations.iter().any(|r| r.id == id) {
            return Err(ERROR);
        }
        if active_id(&store.document) == Some(id) {
            return Ok(false);
        }
        if store
            .document
            .registrations
            .iter()
            .any(|r| r.epoch >= 9_007_199_254_740_991)
        {
            return Err(ERROR);
        }
        for r in &mut store.document.registrations {
            r.epoch += 1;
        }
        store.document.version = 2;
        store.document.active_registration_id = Some(id.to_owned());
        Ok(true)
    }
    pub fn activate(&self, id: &str, scope: Option<(&AtomicU64, u64)>) -> Result<(), &'static str> {
        let mut store = self.store.lock().map_err(|_| ERROR)?;
        let _commit = self.attempt_gate.lock().map_err(|_| ERROR)?;
        if !ui_current(scope) || self.stopped.load(Ordering::SeqCst) {
            return Err(ERROR);
        }
        self.verify_store(&store)?;
        if active_id(&store.document).is_some_and(|active| active != id) {
            return Err("Use Switch account to replace the active connection.");
        }
        if Self::select_active(&mut store, id)? {
            self.publish(&mut store)?;
        }
        Ok(())
    }
    fn helper(
        &self,
        input: Value,
        auth_epoch: Option<u64>,
        scope: Option<(&AtomicU64, u64)>,
    ) -> Result<Value, &'static str> {
        let start = self.attempt_gate.lock().map_err(|_| ERROR)?;
        if self.stopped.load(Ordering::SeqCst)
            || !ui_current(scope)
            || auth_epoch
                .map(|epoch| self.attempt.load(Ordering::SeqCst) != epoch)
                .unwrap_or(false)
        {
            return Err(ERROR);
        }
        let mut command = Command::new(process_tree::node(&self.resources));
        command
            .arg(
                process_tree::runtime_directory(&self.resources)
                    .join("scripts")
                    .join("chatgpt-oauth.mjs"),
            )
            .env_clear()
            .env("PATH", process_tree::search_path("/usr/bin:/bin"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        process_tree::system_environment(&mut command);
        let mut child = Tree::spawn(&mut command).map_err(|_| ERROR)?;
        let pid = child.id() as i32;
        if auth_epoch.is_some() {
            *self.auth_killer.lock().map_err(|_| ERROR)? = Some(child.killer());
            self.auth_pid.store(pid, Ordering::SeqCst);
        }
        drop(start);
        let result = (|| {
            let mut bytes = serde_json::to_vec(&input).map_err(|_| ERROR)?;
            let sent = child.stdin.take().ok_or(ERROR)?.write_all(&bytes);
            bytes.fill(0);
            sent.map_err(|_| ERROR)?;
            let stdout = child.stdout.take().ok_or(ERROR)?;
            let (tx, rx) = std::sync::mpsc::channel();
            let browser = auth_epoch.is_some();
            std::thread::spawn(move || {
                let _ = tx.send(read_helper(stdout, |url| {
                    browser && crate::system_open::authorization(url).is_ok()
                }));
            });
            let deadline =
                Instant::now() + Duration::from_secs(if auth_epoch.is_some() { 180 } else { 50 });
            let mut output = loop {
                if self.stopped.load(Ordering::SeqCst)
                    || !ui_current(scope)
                    || auth_epoch
                        .map(|epoch| self.attempt.load(Ordering::SeqCst) != epoch)
                        .unwrap_or(false)
                    || Instant::now() >= deadline
                {
                    return Err(
                        "The ChatGPT action was cancelled or took too long. Saved connections were kept. Reopen Settings to check before trying again.",
                    );
                }
                match rx.recv_timeout(Duration::from_millis(50)) {
                    Ok(Some(bytes)) if bytes.len() <= 128 * 1024 => break bytes,
                    Ok(_) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                        return Err(ERROR)
                    }
                    Err(_) => continue,
                }
            };
            let parsed = serde_json::from_slice::<Value>(&output);
            output.fill(0);
            let value = parsed.map_err(|_| ERROR)?;
            if auth_epoch.is_some() && input["registration"].is_null() {
                if let Some(client) = value["pendingClientId"].as_str().or_else(|| {
                    (value["ok"] == true)
                        .then(|| value["result"]["clientId"].as_str())
                        .flatten()
                }) {
                    if !text(client, 256)
                        || client == "dynamic_agent_client"
                        || input["pendingClientId"]
                            .as_str()
                            .is_some_and(|prior| prior != client)
                    {
                        return Err(ERROR);
                    }
                    let mut store = self.store.lock().map_err(|_| ERROR)?;
                    self.verify_store(&store)?;
                    store.document.pending_authorization = Some(PendingAuthorization {
                        client_id: Some(client.into()),
                    });
                    self.publish(&mut store)?;
                }
            }
            if value["ok"] != true {
                if auth_epoch.is_some() && value["code"] == "reconnect-required" {
                    if value["pendingClientId"].is_string() {
                        return Err("The ChatGPT sign-in took too long. Sign in again; the new connection is kept.");
                    }
                    return Err("The ChatGPT sign-in took too long. Sign in again with your saved connection.");
                }
                return Err(match value["code"].as_str() {
                    Some("reconnect-required") => "reconnect-required",
                    Some("denied") => "You declined ChatGPT permission. Your previous connection was kept.",
                    Some("identity") => match value["reason"].as_str() {
                        Some("format") => "The ChatGPT sign-in reply had an unexpected format. Your previous connection was kept. Sign in again.",
                        Some("header") => "The ChatGPT sign-in reply used unexpected signing information. Your previous connection was kept. Sign in again.",
                        Some("issuer") => "The sign-in reply came from an unexpected service. Your previous connection was kept. Sign in again.",
                        Some("subject") => "Outbeat couldn't identify the ChatGPT account from the reply. Your previous connection was kept. Sign in again.",
                        Some("audience") => "The ChatGPT reply was meant for a different connected app. Your previous connection was kept. Sign in again.",
                        Some("expiry") => "The ChatGPT sign-in reply was expired or not yet valid. Your previous connection was kept. Check your computer's date and time, then sign in again.",
                        Some("nonce") => "The ChatGPT reply didn't match this sign-in attempt. Your previous connection was kept. Sign in again.",
                        Some("key") => "Outbeat didn't recognize the key used to sign the ChatGPT reply. Your previous connection was kept. Sign in again.",
                        Some("signature") => "Outbeat couldn't verify the signature on the ChatGPT reply. Your previous connection was kept. Sign in again.",
                        Some("registration") => "The ChatGPT reply didn't match your saved connection. Your previous connection was kept. Reopen Settings before signing in again.",
                        _ => "Outbeat couldn't verify the ChatGPT sign-in. Your previous connection was kept. Sign in again.",
                    },
                    Some("model-discovery") => match value["reason"].as_str() {
                        Some("network") => "Outbeat couldn't reach ChatGPT to load models. Check your internet connection and try again. Your saved connection was kept.",
                        Some("request") => "ChatGPT couldn't complete the request for models. Try Refresh models later. Your saved connection was kept.",
                        Some("rate-limit") => "ChatGPT has received too many requests. Wait a while, then try Refresh models again. Your saved connection was kept.",
                        Some("size") => "ChatGPT sent too much information to load the model list. Try Refresh models later. Your saved connection was kept.",
                        Some("response") => "Outbeat couldn't read the full reply for the ChatGPT models. Try Refresh models later. Your saved connection was kept.",
                        Some("catalog") => "The ChatGPT model list came in an unexpected format. Try Refresh models later. Your saved connection was kept.",
                        Some("entry") => "Outbeat couldn't read the details of a ChatGPT model. Try Refresh models later. Your saved connection was kept.",
                        Some("duplicate") => "ChatGPT sent duplicate model entries. Try Refresh models later. Your saved connection was kept.",
                        _ => ERROR,
                    },
                    Some("consent-required") => "Enable plan use for ChatGPT in Settings first.",
                    Some("ineligible") => "ChatGPT plan use isn't available for this account.",
                    _ => ERROR,
                });
            }
            Ok(value["result"].clone())
        })();
        let _settlement = self
            .attempt_gate
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        child.kill();
        let _ = child.wait();
        if auth_epoch.is_some()
            && self
                .auth_pid
                .compare_exchange(pid, 0, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
        {
            *self
                .auth_killer
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = None;
        }
        result
    }
    pub fn cancel(&self) {
        let _gate = self
            .attempt_gate
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        self.cancel_locked();
    }
    fn cancel_locked(&self) {
        self.attempt.fetch_add(1, Ordering::SeqCst);
        if self.auth_pid.load(Ordering::SeqCst) > 0 {
            if let Some(killer) = self
                .auth_killer
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .as_ref()
            {
                killer.terminate();
            }
        }
    }
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.cancel();
    }
    pub fn reserve_sign_in(&self) -> Result<u64, &'static str> {
        let _gate = self.attempt_gate.lock().map_err(|_| ERROR)?;
        if self.stopped.load(Ordering::SeqCst) {
            return Err(ERROR);
        }
        if self.authorizing.swap(true, Ordering::SeqCst) {
            return Err("A ChatGPT sign-in is already in progress.");
        }
        Ok(self.attempt.fetch_add(1, Ordering::SeqCst) + 1)
    }
    pub fn sign_in(
        &self,
        selected: Option<String>,
        consent: bool,
        epoch: u64,
        scope: Option<(&AtomicU64, u64)>,
    ) -> Result<SignIn, &'static str> {
        struct Attempt<'a>(&'a AtomicBool);
        impl Drop for Attempt<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _attempt = Attempt(&self.authorizing);
        if !ui_current(scope)
            || self.attempt.load(Ordering::SeqCst) != epoch
            || self.stopped.load(Ordering::SeqCst)
        {
            return Err(ERROR);
        }
        let (host, registration, pending_client) = {
            let mut store = self.store.lock().map_err(|_| ERROR)?;
            self.verify_store(&store)?;
            let registration = selected
                .as_ref()
                .map(|id| {
                    store
                        .document
                        .registrations
                        .iter()
                        .find(|r| &r.id == id)
                        .cloned()
                        .ok_or(ERROR)
                })
                .transpose()?;
            let pending_client = if registration.is_none() {
                if store.document.registrations.len() >= 16 {
                    return Err("Outbeat keeps at most 16 ChatGPT connections.");
                }
                match &store.document.pending_authorization {
                    Some(PendingAuthorization { client_id: Some(client) }) => Some(client.clone()),
                    Some(_) => return Err("Outbeat couldn't confirm whether an earlier attempt created a connected app. Keep your saved connections and check your connected apps in ChatGPT before creating another one."),
                    None => {
                        let _gate = self.attempt_gate.lock().map_err(|_| ERROR)?;
                        if !ui_current(scope) || self.attempt.load(Ordering::SeqCst) != epoch || self.stopped.load(Ordering::SeqCst) {
                            return Err(ERROR);
                        }
                        store.document.pending_authorization = Some(PendingAuthorization { client_id: None });
                        self.publish(&mut store)?;
                        None
                    }
                }
            } else {
                None
            };
            (store.document.host_id.clone(), registration, pending_client)
        };
        let result = match self.helper(json!({"operation":"sign-in","hostId":host,"registration":registration,"pendingClientId":pending_client,"consent":consent}), Some(epoch), scope) {
            Ok(result) => result,
            Err(error) => {
                if registration.is_none() {
                    let store = self.store.lock().map_err(|_| ERROR)?;
                    if store.document.pending_authorization.as_ref().is_some_and(|pending| pending.client_id.is_none()) {
                        return Err("Outbeat couldn't confirm whether sign-in created a connected app. Your previous connections were kept. Check your connected apps in ChatGPT before creating another one.");
                    }
                }
                return Err(error);
            }
        };
        let mut store = self.store.lock().map_err(|_| ERROR)?;
        let _commit = self.attempt_gate.lock().map_err(|_| ERROR)?;
        if !ui_current(scope)
            || self.attempt.load(Ordering::SeqCst) != epoch
            || self.stopped.load(Ordering::SeqCst)
        {
            return Err("That ChatGPT sign-in was cancelled, so nothing was replaced.");
        }
        self.verify_store(&store)?;
        let id = registration
            .as_ref()
            .map(|r| r.id.clone())
            .unwrap_or_else(|| format!("registration_{}", uuid::Uuid::new_v4()));
        let mut value = result;
        if !value.is_object() {
            return Err(ERROR);
        }
        value["id"] = json!(id);
        value["epoch"] = json!(registration.as_ref().map(|r| r.epoch + 1).unwrap_or(1));
        value["state"] = json!("connected");
        value["disclosed"] = json!(registration.as_ref().map(|r| r.disclosed).unwrap_or(false));
        let mut connection: Registration = serde_json::from_value(value).map_err(|_| ERROR)?;
        if !plan(&connection) {
            connection.state = "identity-only".into();
        }
        if !valid(&Document {
            version: 1,
            host_id: store.document.host_id.clone(),
            registrations: vec![connection.clone()],
            active_registration_id: None,
            pending_authorization: None,
        }) {
            return Err(ERROR);
        }
        if let Some(prior) = registration {
            if prior.issuer != connection.issuer
                || prior.subject != connection.subject
                || prior.client_id != connection.client_id
            {
                return Err(ERROR);
            }
            let position = store
                .document
                .registrations
                .iter()
                .position(|r| r.id == id && r.epoch == prior.epoch)
                .ok_or(ERROR)?;
            Self::select_active(&mut store, &id)?;
            store.document.registrations[position] = connection;
        } else {
            if pending_client
                .as_ref()
                .is_some_and(|client| *client != connection.client_id)
            {
                return Err(ERROR);
            }
            if store
                .document
                .registrations
                .iter()
                .any(|r| r.epoch >= 9_007_199_254_740_991)
            {
                return Err(ERROR);
            }
            for r in &mut store.document.registrations {
                r.epoch += 1;
            }
            store.document.version = 2;
            store.document.active_registration_id = Some(id.clone());
            store.document.registrations.push(connection);
            store.document.pending_authorization = None;
        }
        self.publish(&mut store)?;
        Ok(SignIn {
            registration_id: id,
        })
    }
    fn renewable(
        &self,
        store: &mut Store,
        id: &str,
        epoch: u64,
        scope: Option<(&AtomicU64, u64)>,
    ) -> Result<Registration, &'static str> {
        self.verify_store(store)?;
        if active_id(&store.document) != Some(id) {
            return Err("That ChatGPT connection isn't in use. Choose it in Settings first.");
        }
        let position = store
            .document
            .registrations
            .iter()
            .position(|r| r.id == id && r.epoch == epoch)
            .ok_or(ERROR)?;
        let mut registration = store.document.registrations[position].clone();
        if !plan(&registration) {
            return Err("Reconnect ChatGPT or enable plan use in Settings.");
        }
        if now() + 60 >= registration.expires_at && now() >= registration.earliest_refresh_at {
            if registration.refresh_token.is_none() {
                if registration.expires_at > now() {
                    return Ok(registration);
                }
                let _commit = scope
                    .map(|_| self.attempt_gate.lock().map_err(|_| ERROR))
                    .transpose()?;
                if scope.is_some() {
                    self.models_context(scope)?;
                }
                let r = &mut store.document.registrations[position];
                r.access_token = None;
                r.id_token = None;
                r.epoch += 1;
                r.state = "reconnect-required".into();
                self.publish(store)?;
                return Err("Your ChatGPT sign-in expired. Reconnect in Settings.");
            }
            if scope.is_some() {
                self.models_context(scope)?;
            }
            let result = self.helper(
                json!({"operation":"refresh","registration":registration}),
                None,
                None,
            );
            let _commit = scope
                .map(|_| self.attempt_gate.lock().map_err(|_| ERROR))
                .transpose()?;
            let refreshed = result.and_then(|mut value| {
                if !value.is_object() {
                    return Err(ERROR);
                }
                value["id"] = json!(registration.id);
                value["epoch"] = json!(registration.epoch);
                value["state"] = json!("connected");
                value["disclosed"] = json!(registration.disclosed);
                value["models"] = json!(registration.models);
                let mut next: Registration = serde_json::from_value(value).map_err(|_| ERROR)?;
                if next.client_id != registration.client_id
                    || next.issuer != registration.issuer
                    || next.subject != registration.subject
                {
                    return Err(ERROR);
                }
                if !plan(&next) {
                    next.state = "identity-only".into();
                    next.epoch += 1;
                }
                Ok(next)
            });
            if refreshed.is_err() && scope.is_some() {
                self.models_context(scope)?;
            }
            match refreshed {
                Ok(next) => {
                    store.document.registrations[position] = next.clone();
                    self.publish(store)?;
                    if scope.is_some() {
                        self.models_context(scope)?;
                    }
                    registration = next;
                }
                Err("reconnect-required") => {
                    let r = &mut store.document.registrations[position];
                    r.access_token = None;
                    r.refresh_token = None;
                    r.id_token = None;
                    r.epoch += 1;
                    r.state = "reconnect-required".into();
                    self.publish(store)?;
                    return Err("Your ChatGPT sign-in ended. Reconnect in Settings.");
                }
                Err(error) => return Err(error),
            }
        }
        if registration.expires_at <= now() || !plan(&registration) {
            return Err("Outbeat couldn't use your ChatGPT sign-in. Reconnect or try again later.");
        }
        Ok(registration)
    }
    fn models_context(&self, scope: Option<(&AtomicU64, u64)>) -> Result<(), &'static str> {
        if !ui_current(scope) || self.stopped.load(Ordering::SeqCst) {
            return Err(MODELS_CONTEXT_CHANGED);
        }
        Ok(())
    }
    pub fn discover_models(
        &self,
        id: &str,
        scope: Option<(&AtomicU64, u64)>,
    ) -> Result<ModelDiscovery, &'static str> {
        let mut store = self.store.lock().map_err(|_| ERROR)?;
        self.models_context(scope)?;
        let epoch = store
            .document
            .registrations
            .iter()
            .find(|r| r.id == id)
            .ok_or("That saved ChatGPT connection isn't available. Reopen Settings.")?
            .epoch;
        let registration = self.renewable(&mut store, id, epoch, scope)?;
        let result = self.helper(
            json!({"operation":"models","registration":registration}),
            None,
            scope,
        );
        let _commit = self.attempt_gate.lock().map_err(|_| ERROR)?;
        self.models_context(scope)?;
        let models: Vec<Model> = serde_json::from_value(result.map_err(|error| match error {
            "reconnect-required" => {
                "ChatGPT needs you to sign in again before it can list models. Reconnect the saved connection."
            }
            error => error,
        })?)
        .map_err(|_| ERROR)?;
        let registration = store
            .document
            .registrations
            .iter_mut()
            .find(|r| r.id == id && r.epoch == epoch)
            .ok_or(ERROR)?;
        let outcome = ModelDiscovery {
            count: models.len(),
            changed: registration.models != models,
        };
        if outcome.changed {
            registration.models = models;
            registration.epoch += 1;
            self.publish(&mut store)?;
        }
        Ok(outcome)
    }
    pub fn disclose(&self, id: &str, scope: Option<(&AtomicU64, u64)>) -> Result<(), &'static str> {
        let mut store = self.store.lock().map_err(|_| ERROR)?;
        self.verify_store(&store)?;
        if active_id(&store.document) != Some(id) {
            return Err(ERROR);
        }
        let _commit = self.attempt_gate.lock().map_err(|_| ERROR)?;
        if !ui_current(scope) {
            return Err(ERROR);
        }
        let registration = store
            .document
            .registrations
            .iter_mut()
            .find(|r| r.id == id)
            .ok_or(ERROR)?;
        if !plan(registration) {
            return Err(ERROR);
        }
        if registration.disclosed {
            return Ok(());
        }
        registration.disclosed = true;
        registration.epoch += 1;
        self.publish(&mut store)
    }
    pub fn disconnect(
        &self,
        id: &str,
        after_local: impl FnOnce(),
        scope: Option<(&AtomicU64, u64)>,
    ) -> Result<bool, &'static str> {
        let old = {
            let mut store = self.store.lock().map_err(|_| ERROR)?;
            let _commit = self.attempt_gate.lock().map_err(|_| ERROR)?;
            if !ui_current(scope) {
                return Err(ERROR);
            }
            self.verify_store(&store)?;
            if active_id(&store.document) != Some(id) {
                return Err(ERROR);
            }
            self.cancel_locked();
            let registration = store
                .document
                .registrations
                .iter_mut()
                .find(|r| r.id == id)
                .ok_or(ERROR)?;
            let old = registration.clone();
            registration.epoch += 1;
            registration.access_token = None;
            registration.refresh_token = None;
            registration.id_token = None;
            registration.scopes.clear();
            registration.state = "disconnected".into();
            registration.models.clear();
            self.publish(&mut store)?;
            old
        };
        after_local();
        Ok(old.refresh_token.is_some()
            && self
                .helper(json!({"operation":"revoke","registration":old}), None, None)
                .map(|value| value["confirmed"] == true)
                .unwrap_or(false))
    }
    fn serve(&self, mut socket: TcpStream) -> Result<(), &'static str> {
        socket
            .set_read_timeout(Some(Duration::from_secs(2)))
            .map_err(|_| ERROR)?;
        socket
            .set_write_timeout(Some(Duration::from_secs(2)))
            .map_err(|_| ERROR)?;
        let mut bytes = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(2);
        while !bytes.ends_with(b"\r\n\r\n") {
            if bytes.len() >= 8192 || Instant::now() >= deadline {
                return Err(ERROR);
            }
            let mut byte = [0];
            if socket.read(&mut byte).map_err(|_| ERROR)? != 1 {
                return Err(ERROR);
            }
            bytes.push(byte[0]);
        }
        let header = std::str::from_utf8(&bytes).map_err(|_| ERROR)?;
        let lines: Vec<_> = header.split("\r\n").collect();
        let allowed = format!("x-chatgpt-owner: {}", self.capability);
        let hosts: Vec<_> = lines
            .iter()
            .filter_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("host:")
                    .map(|host| host.trim().to_owned())
            })
            .collect();
        let authorized = !(lines.first() != Some(&"POST /credential HTTP/1.1")
            || hosts != vec![format!("127.0.0.1:{}", self.port)]
            || lines
                .iter()
                .filter(|line| line.to_ascii_lowercase().starts_with("x-chatgpt-owner:"))
                .count()
                != 1
            || !lines.iter().any(|line| *line == allowed)
            || lines.iter().any(|line| {
                let lower = line.to_ascii_lowercase();
                lower.starts_with("origin:")
                    || lower.starts_with("sec-fetch-")
                    || lower.starts_with("transfer-encoding:")
            }));
        let lengths: Vec<_> = lines
            .iter()
            .filter_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .map(str::trim)
                    .and_then(|s| s.parse::<usize>().ok())
            })
            .collect();
        if lengths.len() != 1
            || lengths[0] > 512
            || lines
                .iter()
                .filter(|line| line.to_ascii_lowercase().starts_with("content-length:"))
                .count()
                != 1
        {
            return Err(ERROR);
        }
        let mut body = vec![0; lengths[0]];
        socket.read_exact(&mut body).map_err(|_| ERROR)?;
        if !authorized {
            socket
                .write_all(
                    b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .map_err(|_| ERROR)?;
            return Ok(());
        }
        let result = (|| {
            let value: BrokerRequest = serde_json::from_slice(&body).map_err(|_| ERROR)?;
            let id = value.registration_id.as_str();
            let epoch = value.epoch;
            let mut store = self.store.lock().map_err(|_| ERROR)?;
            if self.stopped.load(Ordering::SeqCst) {
                return Err(ERROR);
            }
            if value.operation == BrokerOperation::Current {
                self.verify_store(&store)?;
                if active_id(&store.document) != Some(id) {
                    return Err(ERROR);
                }
                let r = store
                    .document
                    .registrations
                    .iter()
                    .find(|r| r.id == id && r.epoch == epoch)
                    .ok_or(ERROR)?;
                if !plan(r) {
                    return Err(ERROR);
                }
                return Ok(json!({"current":true}));
            }
            let registration = self.renewable(&mut store, id, epoch, None)?;
            Ok(json!({"accessToken":registration.access_token,"epoch":epoch}))
        })();
        let (status, result) = match result {
            Ok(value) => ("200 OK", value),
            Err(_) => (
                "409 Conflict",
                json!({"code":"chatgpt_connection_unavailable","connections":self.metadata()}),
            ),
        };
        let mut output = serde_json::to_vec(&result).map_err(|_| ERROR)?;
        let sent = write!(socket,"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",output.len()).and_then(|_| socket.write_all(&output));
        output.fill(0);
        sent.map_err(|_| ERROR)
    }
}
impl Drop for Owner {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            Self(crate::private_fs::testing::private_root("trainer-chatgpt"))
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn registration() -> Registration {
        Registration {
            id: format!("registration_{}", uuid::Uuid::new_v4()),
            epoch: 1,
            issuer: "https://auth.openai.com".into(),
            subject: "authored-subject".into(),
            email: "synthetic@example.invalid".into(),
            client_id: "oaiapp_authored".into(),
            access_token: Some("authored-private-access".into()),
            refresh_token: Some("authored-private-refresh".into()),
            id_token: Some("authored-private-id".into()),
            scopes: vec!["resource.invoke".into(), "chatgpt.tokens.use.direct".into()],
            expires_at: now() + 3600,
            earliest_refresh_at: now(),
            models: vec![Model {
                slug: "authored-model".into(),
                display_name: "Authored model".into(),
            }],
            state: "connected".into(),
            disclosed: false,
        }
    }
    fn connected(owner: &Owner) -> Registration {
        let r = registration();
        let mut store = owner.store.lock().unwrap();
        store.document.registrations.push(r.clone());
        store.document.active_registration_id = Some(r.id.clone());
        owner.publish(&mut store).unwrap();
        r
    }
    fn request(owner: &Owner, headers: &str, body: Value) -> String {
        let body = serde_json::to_string(&body).unwrap();
        let mut socket = TcpStream::connect(("127.0.0.1", owner.port)).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        write!(socket,"POST /credential HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\n{headers}\r\n{body}",owner.port,body.len()).unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).unwrap();
        response
    }
    fn stop_and_drop_owner(mut owner: Arc<Owner>) {
        owner.stop();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match Arc::try_unwrap(owner) {
                Ok(settled) => {
                    drop(settled);
                    break;
                }
                Err(active) => {
                    assert!(Instant::now() < deadline, "owner did not settle");
                    owner = active;
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
        }
    }
    #[test]
    fn stopped_owner_retains_lease_until_its_last_reference_is_dropped() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let held = owner.clone();
        let stopping = std::thread::spawn(move || stop_and_drop_owner(owner));
        let deadline = Instant::now() + Duration::from_secs(5);
        while !held.stopped.load(Ordering::SeqCst) {
            assert!(Instant::now() < deadline, "owner did not stop");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(Owner::start(&fixture.0, &fixture.0).is_err());
        assert!(!stopping.is_finished());
        drop(held);
        stopping.join().unwrap();
        let reopened = Owner::start(&fixture.0, &fixture.0).unwrap();
        stop_and_drop_owner(reopened);
    }
    #[test]
    fn private_metadata_restart_and_host_identity_preserve_exact_registration() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let registration = connected(&owner);
        let host = owner.store.lock().unwrap().document.host_id.clone();
        let metadata = owner.metadata().to_string();
        for secret in [
            "authored-private-access",
            "authored-private-refresh",
            "authored-private-id",
            "oaiapp_authored",
            "authored-subject",
        ] {
            assert!(!metadata.contains(secret));
        }
        assert!(metadata.contains("synthetic@example.invalid"));
        stop_and_drop_owner(owner);
        let reopened = Owner::start(&fixture.0, &fixture.0).unwrap();
        let store = reopened.store.lock().unwrap();
        assert_eq!(store.document.host_id, host);
        assert_eq!(store.document.registrations[0].id, registration.id);
        assert_eq!(
            store.document.registrations[0].access_token.as_deref(),
            Some("authored-private-access")
        );
    }
    #[test]
    fn cross_process_ownership_and_unknown_documents_refuse_without_adoption() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        assert!(Owner::start(&fixture.0, &fixture.0).is_err());
        let path = owner.path.clone();
        stop_and_drop_owner(owner);
        let before = crate::private_store::read(&path).unwrap();
        let mut document: Value = serde_json::from_slice(&before).unwrap();
        document["version"] = json!(999);
        let unsupported = serde_json::to_vec(&document).unwrap();
        crate::private_store::publish(&path, &unsupported, Some(&before)).unwrap();
        assert!(Owner::start(&fixture.0, &fixture.0).is_err());
        assert_eq!(crate::private_store::read(&path).unwrap(), unsupported);
    }
    #[test]
    fn broker_refuses_browser_wrong_capability_stale_epoch_and_extra_fields() {
        for body in [
            r#"{"operation":"credential","operation":"current","registrationId":"a","epoch":1}"#,
            r#"{"operation":"unknown","registrationId":"a","epoch":1}"#,
            r#"{"operation":"current","registrationId":"a","epoch":1,"extra":true}"#,
        ] {
            assert!(serde_json::from_str::<BrokerRequest>(body).is_err());
        }
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        let body = json!({"operation":"credential","registrationId":r.id,"epoch":r.epoch});
        let valid = format!("x-chatgpt-owner: {}\r\n", owner.capability);
        assert!(request(&owner, "", body.clone()).starts_with("HTTP/1.1 403"));
        assert!(request(
            &owner,
            &format!("{valid}Host: foreign.invalid\r\n"),
            body.clone()
        )
        .starts_with("HTTP/1.1 403"));
        assert!(request(
            &owner,
            &format!("{valid}Origin: http://127.0.0.1\r\n"),
            body.clone()
        )
        .starts_with("HTTP/1.1 403"));
        assert!(
            request(&owner, "x-chatgpt-owner: foreign\r\n", body.clone())
                .starts_with("HTTP/1.1 403")
        );
        let accepted = request(&owner, &valid, body.clone());
        assert!(accepted.starts_with("HTTP/1.1 200"));
        assert!(accepted.contains("authored-private-access"));
        assert!(!accepted.contains("authored-private-refresh"));
        let mut stale = body.clone();
        stale["epoch"] = json!(2);
        assert!(request(&owner, &valid, stale).starts_with("HTTP/1.1 409"));
        let mut extra = body;
        extra["url"] = json!("https://foreign.invalid");
        assert!(request(&owner, &valid, extra).starts_with("HTTP/1.1 409"));
        assert!(!owner.disconnect(&r.id, || {}, None).unwrap());
        let current = request(
            &owner,
            &valid,
            json!({"operation":"current","registrationId":r.id,"epoch":r.epoch}),
        );
        assert!(current.starts_with("HTTP/1.1 409"));
        let store = owner.store.lock().unwrap();
        let saved = &store.document.registrations[0];
        assert!(
            saved.access_token.is_none()
                && saved.refresh_token.is_none()
                && saved.id_token.is_none()
        );
        assert_eq!(saved.client_id, r.client_id);
        assert_eq!(saved.epoch, 2);
    }
    fn shell_quote(value: &str) -> String {
        Value::String(value.into()).to_string()
    }
    fn host_node() -> PathBuf {
        let name = if cfg!(windows) { "node.exe" } else { "node" };
        std::env::split_paths(&std::env::var_os("PATH").unwrap())
            .map(|dir| dir.join(name))
            .find(|path| path.is_file())
            .expect("Node on PATH for synthetic helper tests")
    }
    fn fake_helper(fixture: &Fixture, result: Value, before: &str) {
        let node = process_tree::node(&fixture.0);
        if !node.exists() {
            let host = host_node();
            #[cfg(unix)]
            std::os::unix::fs::symlink(&host, &node).unwrap();
            #[cfg(windows)]
            if std::fs::hard_link(&host, &node).is_err() {
                std::fs::copy(&host, &node).unwrap();
            }
        }
        let scripts = fixture.0.join("runtime/scripts");
        std::fs::create_dir_all(&scripts).unwrap();
        let script = format!(
            "import fs from 'node:fs';\nimport assert from 'node:assert/strict';\nprocess.umask(0o077);\nlet input = ''; for await (const chunk of process.stdin) input += chunk;\nconst request = JSON.parse(input); input = '';\n{before}\nprocess.stdout.write({});\n",
            shell_quote(&result.to_string())
        );
        std::fs::write(scripts.join("chatgpt-oauth.mjs"), script).unwrap();
    }
    #[test]
    fn returning_authorization_selects_the_saved_client_before_any_remote_registration_intent() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let host = owner.store.lock().unwrap().document.host_id.clone();
        for _ in 0..2 {
            let mut next = prior.clone();
            next.email = "changed-label@example.invalid".into();
            next.access_token = Some("new-client-private-access".into());
            next.models.clear();
            fake_helper(&fixture, json!({"ok":true,"result":next}), &format!(
                "assert.equal(request.registration.clientId, 'oaiapp_authored'); assert.equal(request.pendingClientId, null); assert.equal(request.hostId, {});",
                shell_quote(&host)
            ));
            let epoch = owner.reserve_sign_in().unwrap();
            assert_eq!(
                owner
                    .sign_in(Some(prior.id.clone()), false, epoch, None)
                    .unwrap()
                    .registration_id,
                prior.id
            );
            assert_eq!(owner.store.lock().unwrap().document.registrations.len(), 1);
            assert!(owner
                .store
                .lock()
                .unwrap()
                .document
                .pending_authorization
                .is_none());
        }
    }
    #[cfg(windows)]
    #[test]
    fn helper_runs_from_the_installed_verbatim_resource_spelling() {
        let fixture = Fixture::new();
        let resources = std::fs::canonicalize(&fixture.0).unwrap();
        assert!(resources.to_string_lossy().starts_with(r"\\?\"));
        let owner = Owner::start(&fixture.0, &resources).unwrap();
        let prior = connected(&owner);
        fake_helper(&fixture, json!({"ok":true,"result":prior}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        owner.sign_in(Some(prior.id), false, epoch, None).unwrap();
    }
    #[test]
    fn matching_email_does_not_merge_distinct_verified_subjects() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let mut next = prior.clone();
        next.subject = "another-authored-subject".into();
        next.client_id = "oaiapp_another_authored".into();
        fake_helper(&fixture, json!({"ok":true,"result":next}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        let result = owner.sign_in(None, false, epoch, None).unwrap();
        assert_ne!(result.registration_id, prior.id);
        let store = owner.store.lock().unwrap();
        assert_eq!(store.document.registrations.len(), 2);
        assert_eq!(store.document.registrations[0].client_id, prior.client_id);
        assert_eq!(
            store.document.registrations[0].access_token,
            prior.access_token
        );
    }
    #[test]
    fn duplicate_recovery_records_reuse_only_the_explicit_active_identity_and_preserve_every_record(
    ) {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let mut second = prior.clone();
        second.id = format!("registration_{}", uuid::Uuid::new_v4());
        second.client_id = "oaiapp_second_authored".into();
        {
            let mut store = owner.store.lock().unwrap();
            store.document.registrations.push(second);
            owner.publish(&mut store).unwrap();
        }
        let before =
            serde_json::to_value(&owner.store.lock().unwrap().document.registrations[1]).unwrap();
        let next = prior.clone();
        fake_helper(
            &fixture,
            json!({"ok":true,"result":next}),
            "assert.equal(request.registration.clientId, 'oaiapp_authored');",
        );
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(
            owner.sign_in(Some(prior.id.clone()), false, epoch, None),
            Ok(SignIn {
                registration_id: prior.id,
            })
        );
        assert_eq!(
            before,
            serde_json::to_value(&owner.store.lock().unwrap().document.registrations[1]).unwrap()
        );
        assert_eq!(owner.metadata().as_array().unwrap().len(), 1);
        assert_eq!(owner.store.lock().unwrap().document.registrations.len(), 2);
    }
    #[test]
    fn capacity_and_concurrent_reservations_refuse_before_new_authorization() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        {
            let mut store = owner.store.lock().unwrap();
            for index in 1..16 {
                let mut other = prior.clone();
                other.id = format!("registration_{}", uuid::Uuid::new_v4());
                other.client_id = format!("oaiapp_authored_{index}");
                store.document.registrations.push(other);
            }
            owner.publish(&mut store).unwrap();
        }
        let before = crate::private_store::read(&owner.path).unwrap();
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(
            owner.reserve_sign_in(),
            Err("A ChatGPT sign-in is already in progress.")
        );
        assert_eq!(
            owner.sign_in(None, false, epoch, None),
            Err("Outbeat keeps at most 16 ChatGPT connections.")
        );
        assert_eq!(crate::private_store::read(&owner.path).unwrap(), before);
        fake_helper(&fixture, json!({"ok":true,"result":prior}), "assert.equal(request.registration.clientId, 'oaiapp_authored'); assert.equal(request.pendingClientId, null);");
        let epoch = owner.reserve_sign_in().unwrap();
        owner.sign_in(Some(prior.id), false, epoch, None).unwrap();
        assert_eq!(owner.store.lock().unwrap().document.registrations.len(), 16);
    }
    #[test]
    fn known_issued_client_survives_failure_restart_and_deliberate_retry() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let host = owner.store.lock().unwrap().document.host_id.clone();
        fake_helper(&fixture, json!({"ok":false,"code":"network","pendingClientId":"oaiapp_authored"}),
            &format!("assert.equal(request.registration, null); assert.equal(request.pendingClientId, null); assert.equal(JSON.parse(fs.readFileSync({}, 'utf8')).pendingAuthorization.clientId, null);", shell_quote(owner.path.to_str().unwrap())));
        let epoch = owner.reserve_sign_in().unwrap();
        assert!(owner.sign_in(None, false, epoch, None).is_err());
        assert_eq!(
            owner
                .store
                .lock()
                .unwrap()
                .document
                .pending_authorization
                .as_ref()
                .unwrap()
                .client_id
                .as_deref(),
            Some("oaiapp_authored")
        );
        stop_and_drop_owner(owner);
        let reopened = Owner::start(&fixture.0, &fixture.0).unwrap();
        let connection = registration();
        fake_helper(&fixture, json!({"ok":true,"result":connection}), &format!(
            "assert.equal(request.registration, null); assert.equal(request.pendingClientId, 'oaiapp_authored'); assert.equal(request.hostId, {});", shell_quote(&host)));
        let epoch = reopened.reserve_sign_in().unwrap();
        reopened.sign_in(None, false, epoch, None).unwrap();
        assert!(reopened
            .store
            .lock()
            .unwrap()
            .document
            .pending_authorization
            .is_none());
        assert_eq!(reopened.metadata().as_array().unwrap().len(), 1);
    }
    #[test]
    fn unknown_remote_outcome_blocks_fresh_registration_after_restart_without_losing_connections() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        fake_helper(&fixture, json!({"ok":false,"code":"denied"}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        assert!(owner
            .sign_in(None, false, epoch, None)
            .unwrap_err()
            .contains("couldn't confirm whether sign-in created a connected app"));
        let before = crate::private_store::read(&owner.path).unwrap();
        stop_and_drop_owner(owner);
        let reopened = Owner::start(&fixture.0, &fixture.0).unwrap();
        fake_helper(
            &fixture,
            json!({"ok":true,"result":prior}),
            "throw new Error('must not launch');",
        );
        let epoch = reopened.reserve_sign_in().unwrap();
        assert!(reopened
            .sign_in(None, false, epoch, None)
            .unwrap_err()
            .contains("couldn't confirm whether an earlier attempt created a connected app"));
        assert_eq!(crate::private_store::read(&reopened.path).unwrap(), before);
        fake_helper(
            &fixture,
            json!({"ok":true,"result":prior}),
            "assert.equal(request.registration.clientId, 'oaiapp_authored');",
        );
        let epoch = reopened.reserve_sign_in().unwrap();
        reopened
            .sign_in(Some(prior.id), false, epoch, None)
            .unwrap();
        assert!(reopened
            .store
            .lock()
            .unwrap()
            .document
            .pending_authorization
            .is_some());
    }
    #[test]
    fn explicit_new_workspace_is_not_merged_by_subject_and_switch_choices_never_grant_access() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let mut other = prior.clone();
        other.client_id = "oaiapp_other_workspace".into();
        fake_helper(
            &fixture,
            json!({"ok":true,"result":other}),
            "assert.equal(request.registration, null);",
        );
        let epoch = owner.reserve_sign_in().unwrap();
        let result = owner.sign_in(None, false, epoch, None).unwrap();
        assert_ne!(result.registration_id, prior.id);
        assert_eq!(owner.metadata().as_array().unwrap().len(), 1);
        let choices = owner.switch_choices().unwrap();
        assert_eq!(choices.as_array().unwrap().len(), 2);
        assert!(choices
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["planEnabled"] == false
                && r["state"] == "unavailable"
                && r["models"] == json!([])));
        let public = choices.to_string();
        assert!(!public.contains("oaiapp_"));
        assert!(!public.contains("authored-private"));
        assert!(owner.discover_models(&prior.id, None).is_err());
    }
    #[test]
    fn pending_state_and_mismatched_retry_client_fail_closed() {
        for pending in [
            json!({"clientId":"dynamic_agent_client"}),
            json!({"clientId":""}),
            json!({"clientId":42}),
            json!({"clientId":null,"extra":true}),
        ] {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let path = owner.path.clone();
            stop_and_drop_owner(owner);
            let before = crate::private_store::read(&path).unwrap();
            let mut document: Value = serde_json::from_slice(&before).unwrap();
            document["pendingAuthorization"] = pending;
            let bytes = serde_json::to_vec(&document).unwrap();
            crate::private_store::publish(&path, &bytes, Some(&before)).unwrap();
            assert!(Owner::start(&fixture.0, &fixture.0).is_err());
            assert_eq!(crate::private_store::read(&path).unwrap(), bytes);
        }
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        fake_helper(
            &fixture,
            json!({"ok":false,"code":"reconnect-required","pendingClientId":"oaiapp_authored"}),
            "",
        );
        let epoch = owner.reserve_sign_in().unwrap();
        assert!(owner.sign_in(None, false, epoch, None).is_err());
        let before = crate::private_store::read(&owner.path).unwrap();
        let mut wrong = registration();
        wrong.client_id = "oaiapp_wrong".into();
        fake_helper(
            &fixture,
            json!({"ok":true,"result":wrong}),
            "assert.equal(request.pendingClientId, 'oaiapp_authored');",
        );
        let epoch = owner.reserve_sign_in().unwrap();
        assert!(owner.sign_in(None, false, epoch, None).is_err());
        assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
    }
    #[test]
    fn reconnect_uses_the_selected_client_without_retargeting_identity_or_restoring_plan_permission(
    ) {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let first = connected(&owner);
        owner.disconnect(&first.id, || {}, None).unwrap();
        let mut renewed = first.clone();
        renewed.access_token = Some("authored_reissued_access".into());
        renewed.scopes = vec!["openid".into()];
        fake_helper(&fixture, json!({"ok":true,"result":renewed}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        let result = owner
            .sign_in(Some(first.id.clone()), false, epoch, None)
            .unwrap();
        assert_eq!(result.registration_id, first.id);
        let store = owner.store.lock().unwrap();
        assert_eq!(store.document.registrations.len(), 1);
        let current = &store.document.registrations[0];
        assert_eq!(current.client_id, first.client_id);
        assert_eq!(current.subject, first.subject);
        assert_eq!(
            current.access_token.as_deref(),
            Some("authored_reissued_access")
        );
        assert!(!plan(current));
        assert_eq!(current.state, "identity-only");
        assert!(current.epoch > first.epoch);
    }
    #[test]
    fn switching_accounts_projects_one_connection_fences_old_epochs_and_retains_recovery_on_restart(
    ) {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let first = connected(&owner);
        let mut replacement = registration();
        replacement.subject = "other-subject".into();
        replacement.client_id = "oaiapp_other_authored".into();
        fake_helper(&fixture, json!({"ok":true,"result":replacement}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        let switched = owner.sign_in(None, false, epoch, None).unwrap();
        assert_ne!(switched.registration_id, first.id);
        assert_eq!(owner.metadata().as_array().unwrap().len(), 1);
        assert_eq!(owner.metadata()[0]["id"], switched.registration_id);
        let header = format!("x-chatgpt-owner: {}\r\n", owner.capability);
        assert!(request(
            &owner,
            &header,
            json!({"operation":"current","registrationId":first.id,"epoch":first.epoch})
        )
        .starts_with("HTTP/1.1 409"));
        assert!(request(
            &owner,
            &header,
            json!({"operation":"credential","registrationId":first.id,"epoch":first.epoch+1})
        )
        .starts_with("HTTP/1.1 409"));
        assert!(request(
            &owner,
            &header,
            json!({"operation":"current","registrationId":switched.registration_id,"epoch":1})
        )
        .starts_with("HTTP/1.1 200"));
        {
            let store = owner.store.lock().unwrap();
            assert_eq!(store.document.registrations.len(), 2);
            assert_eq!(
                store.document.registrations[0].access_token,
                first.access_token
            );
            assert_eq!(
                store.document.registrations[0].refresh_token,
                first.refresh_token
            );
        }
        let returning = first.clone();
        fake_helper(&fixture, json!({"ok":true,"result":returning}), "assert.equal(request.registration.clientId, 'oaiapp_authored'); assert.equal(request.pendingClientId, null);");
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(
            owner
                .sign_in(Some(first.id.clone()), false, epoch, None)
                .unwrap(),
            SignIn {
                registration_id: first.id.clone(),
            }
        );
        assert_eq!(owner.metadata()[0]["id"], first.id);
        assert!(owner.metadata()[0]["epoch"].as_u64().unwrap() > first.epoch);
        owner.stop();
        let held = owner.clone();
        drop(owner);
        assert!(Owner::start(&fixture.0, &fixture.0).is_err());
        stop_and_drop_owner(held);
        let reopened = Owner::start(&fixture.0, &fixture.0).unwrap();
        assert_eq!(reopened.metadata().as_array().unwrap().len(), 1);
        assert_eq!(reopened.metadata()[0]["id"], first.id);
        assert_eq!(
            reopened.store.lock().unwrap().document.registrations.len(),
            2
        );
    }
    #[test]
    fn legacy_read_is_nonmutating_and_explicit_selection_preserves_originals_and_denies_archived_access(
    ) {
        for multiple in [false, true] {
            let fixture = Fixture::new();
            let first = registration();
            let mut second = first.clone();
            second.id = format!("registration_{}", uuid::Uuid::new_v4());
            second.subject = "other-authored-subject".into();
            let document = Document {
                version: 1,
                host_id: format!("urn:uuid:{}", uuid::Uuid::new_v4()),
                registrations: if multiple {
                    vec![first.clone(), second.clone()]
                } else {
                    vec![first.clone()]
                },
                active_registration_id: None,
                pending_authorization: None,
            };
            let legacy = fixture
                .0
                .join("chatgpt-v1")
                .join("records")
                .join("credentials-v1.json");
            let bytes = serde_json::to_vec(&document).unwrap();
            assert!(crate::private_store::publish(&legacy, &bytes, None).unwrap());
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            assert!(!owner.path.exists());
            assert_eq!(crate::private_store::read(&legacy).unwrap(), bytes);
            let metadata = owner.metadata();
            if !multiple {
                assert_eq!(metadata.as_array().unwrap().len(), 1);
                assert_eq!(metadata[0]["planEnabled"], true);
                continue;
            }
            assert!(metadata
                .as_array()
                .unwrap()
                .iter()
                .all(|r| r["state"] == "unavailable" && r["planEnabled"] == false));
            let header = format!("x-chatgpt-owner: {}\r\n", owner.capability);
            assert!(request(
                &owner,
                &header,
                json!({"operation":"current","registrationId":first.id,"epoch":first.epoch})
            )
            .starts_with("HTTP/1.1 409"));
            owner.activate(&second.id, None).unwrap();
            assert_eq!(crate::private_store::read(&legacy).unwrap(), bytes);
            assert_eq!(owner.metadata().as_array().unwrap().len(), 1);
            assert_eq!(owner.metadata()[0]["id"], second.id);
            assert!(request(
                &owner,
                &header,
                json!({"operation":"credential","registrationId":first.id,"epoch":first.epoch})
            )
            .starts_with("HTTP/1.1 409"));
            assert!(owner.activate(&first.id, None).is_err());
            assert!(owner.disclose(&first.id, None).is_err());
            assert!(owner.discover_models(&first.id, None).is_err());
            assert!(owner
                .disconnect(&first.id, || panic!("archived effect"), None)
                .is_err());
            let store = owner.store.lock().unwrap();
            assert_eq!(store.document.version, 2);
            assert_eq!(store.document.registrations.len(), 2);
            assert_eq!(
                store.document.registrations[0].refresh_token,
                first.refresh_token
            );
        }
    }
    #[test]
    fn newer_presence_and_migration_races_refuse_without_legacy_fallback_or_overwrite() {
        let fixture = Fixture::new();
        let first = registration();
        let legacy = fixture
            .0
            .join("chatgpt-v1")
            .join("records")
            .join("credentials-v1.json");
        let document = Document {
            version: 1,
            host_id: format!("urn:uuid:{}", uuid::Uuid::new_v4()),
            registrations: vec![first],
            active_registration_id: None,
            pending_authorization: None,
        };
        let original = serde_json::to_vec(&document).unwrap();
        crate::private_store::publish(&legacy, &original, None).unwrap();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let unsupported = br#"{"version":999}"#;
        crate::private_store::publish(&owner.path, unsupported, None).unwrap();
        assert!(Owner::start(&fixture.0, &fixture.0).is_err());
        let mut store = owner.store.lock().unwrap();
        store.document.registrations[0].disclosed = true;
        assert!(owner.publish(&mut store).is_err());
        assert_eq!(crate::private_store::read(&legacy).unwrap(), original);
        assert_eq!(
            crate::private_store::read(&owner.path).unwrap(),
            unsupported
        );
        for alias in [false, true] {
            let fresh = Fixture::new();
            let old = fresh
                .0
                .join("chatgpt-v1")
                .join("records")
                .join("credentials-v1.json");
            let newest = fresh
                .0
                .join("chatgpt-v1")
                .join("records")
                .join("credentials-v2.json");
            crate::private_store::publish(&old, &original, None).unwrap();
            if alias {
                crate::private_fs::testing::symlink(&old, &newest).unwrap();
            } else {
                crate::private_store::publish(&newest, unsupported, None).unwrap();
            }
            assert!(Owner::start(&fresh.0, &fresh.0).is_err());
            assert_eq!(crate::private_store::read(&old).unwrap(), original);
        }
    }
    #[test]
    fn reuse_never_bypasses_selected_client_or_registration_validation() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let before = crate::private_store::read(&owner.path).unwrap();
        let mut next = prior.clone();
        next.client_id = "oaiapp_new_authored".into();
        fake_helper(&fixture, json!({"ok":true,"result":next}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(
            owner.sign_in(Some(prior.id.clone()), false, epoch, None),
            Err(ERROR)
        );
        next.client_id = "dynamic_agent_client".into();
        fake_helper(&fixture, json!({"ok":true,"result":next}), "");
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(
            owner.sign_in(Some(prior.id.clone()), false, epoch, None),
            Err(ERROR)
        );
        assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
    }
    #[test]
    fn returning_account_refuses_same_byte_store_replacement() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let before = crate::private_store::read(&owner.path).unwrap();
        let replacement = fixture.0.join("replacement");
        let selected = Some(prior.id.clone());
        fake_helper(
            &fixture,
            json!({"ok":true,"result":prior}),
            &format!(
                "fs.copyFileSync({0}, {1}); fs.renameSync({2}, {3});",
                shell_quote(owner.path.to_str().unwrap()),
                shell_quote(replacement.to_str().unwrap()),
                shell_quote(replacement.to_str().unwrap()),
                shell_quote(owner.path.to_str().unwrap()),
            ),
        );
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(owner.sign_in(selected, false, epoch, None), Err(ERROR));
        assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
    }
    #[test]
    fn identity_diagnostics_are_closed_and_failed_sign_in_preserves_credentials() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        let before = crate::private_store::read(&owner.path).unwrap();
        for (reason, expected_message) in [
            ("format", "The ChatGPT sign-in reply had an unexpected format. Your previous connection was kept. Sign in again."),
            ("header", "The ChatGPT sign-in reply used unexpected signing information. Your previous connection was kept. Sign in again."),
            ("issuer", "The sign-in reply came from an unexpected service. Your previous connection was kept. Sign in again."),
            ("subject", "Outbeat couldn't identify the ChatGPT account from the reply. Your previous connection was kept. Sign in again."),
            ("audience", "The ChatGPT reply was meant for a different connected app. Your previous connection was kept. Sign in again."),
            ("expiry", "The ChatGPT sign-in reply was expired or not yet valid. Your previous connection was kept. Check your computer's date and time, then sign in again."),
            ("nonce", "The ChatGPT reply didn't match this sign-in attempt. Your previous connection was kept. Sign in again."),
            ("key", "Outbeat didn't recognize the key used to sign the ChatGPT reply. Your previous connection was kept. Sign in again."),
            ("signature", "Outbeat couldn't verify the signature on the ChatGPT reply. Your previous connection was kept. Sign in again."),
            ("registration", "The ChatGPT reply didn't match your saved connection. Your previous connection was kept. Reopen Settings before signing in again."),
        ] {
            fake_helper(
                &fixture,
                json!({"ok":false,"code":"identity","reason":reason,"message":"authored-private-access"}),
                "",
            );
            let epoch = owner.reserve_sign_in().unwrap();
            assert_eq!(
                owner.sign_in(Some(r.id.clone()), false, epoch, None),
                Err(expected_message)
            );
            assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
        }
        for reason in [
            Value::Null,
            json!("authored-private-access"),
            json!({"nonce":"authored-private-id"}),
        ] {
            fake_helper(
                &fixture,
                json!({"ok":false,"code":"identity","reason":reason}),
                "",
            );
            let epoch = owner.reserve_sign_in().unwrap();
            assert_eq!(
                owner.sign_in(Some(r.id.clone()), false, epoch, None),
                Err("Outbeat couldn't verify the ChatGPT sign-in. Your previous connection was kept. Sign in again.")
            );
            assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
        }
        fake_helper(
            &fixture,
            json!({"ok":false,"code":"authored-private-access","reason":"nonce"}),
            "",
        );
        assert_eq!(owner.helper(json!({}), None, None), Err(ERROR));
    }
    #[test]
    fn retained_sign_in_can_discover_immediately_without_reopening_the_owner() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let prior = connected(&owner);
        let mut signed_in = prior.clone();
        signed_in.models.clear();
        fake_helper(&fixture, json!({"ok":true,"result":signed_in}), "");
        let context = AtomicU64::new(1);
        let scope = Some((&context, 1));
        let epoch = owner.reserve_sign_in().unwrap();
        assert_eq!(
            owner
                .sign_in(Some(prior.id.clone()), false, epoch, scope)
                .unwrap()
                .registration_id,
            prior.id
        );
        assert_eq!(owner.metadata()[0]["models"], json!([]));
        assert_eq!(owner.metadata()[0]["planEnabled"], true);

        fake_helper(
            &fixture,
            json!({"ok":true,"result":prior.models}),
            "assert.equal(request.operation, 'models');",
        );
        assert_eq!(
            owner.discover_models(&prior.id, scope),
            Ok(ModelDiscovery {
                count: 1,
                changed: true
            })
        );
        assert_eq!(owner.metadata()[0]["models"], json!(prior.models));
        let after = crate::private_store::read(&owner.path).unwrap();
        assert_eq!(
            owner.discover_models(&prior.id, scope),
            Ok(ModelDiscovery {
                count: 1,
                changed: false
            })
        );
        assert_eq!(after, crate::private_store::read(&owner.path).unwrap());

        fake_helper(&fixture, json!({"ok":true,"result":[]}), "");
        assert_eq!(
            owner.discover_models(&prior.id, scope),
            Ok(ModelDiscovery {
                count: 0,
                changed: true
            })
        );
        assert_eq!(
            owner.discover_models(&prior.id, scope),
            Ok(ModelDiscovery {
                count: 0,
                changed: false
            })
        );
        assert_eq!(owner.metadata()[0]["planEnabled"], true);
        assert_eq!(owner.metadata()[0]["models"], json!([]));
    }
    #[test]
    fn closing_settings_fences_both_queued_model_and_renewal_results() {
        for renew in [false, true] {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            let mut next = r.clone();
            if renew {
                let mut store = owner.store.lock().unwrap();
                store.document.registrations[0].expires_at = now() - 1;
                store.document.registrations[0].earliest_refresh_at = 0;
                owner.publish(&mut store).unwrap();
                next.access_token = Some("authored-rotated-access".into());
            }
            let launched = fixture.0.join("launched");
            let release = fixture.0.join("release");
            let operation = if renew { "refresh" } else { "models" };
            fake_helper(&fixture, json!({"ok":true,"result":if renew {json!(next)} else {json!([])}}), &format!(
                "assert.equal(request.operation, '{operation}'); fs.writeFileSync({}, 'launched'); while (!fs.existsSync({})) await new Promise(resolve => setTimeout(resolve, 5));",
                shell_quote(launched.to_str().unwrap()), shell_quote(release.to_str().unwrap())
            ));
            let before = crate::private_store::read(&owner.path).unwrap();
            let context = AtomicU64::new(1);
            std::thread::scope(|thread| {
                let work = thread.spawn(|| owner.discover_models(&r.id, Some((&context, 1))));
                wait_until(|| launched.exists());
                context.store(3, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(250));
                std::fs::write(&release, "release").unwrap();
                assert_eq!(work.join().unwrap(), Err(MODELS_CONTEXT_CHANGED));
            });
            let after = crate::private_store::read(&owner.path).unwrap();
            if renew {
                let saved: Document = serde_json::from_slice(&after).unwrap();
                let saved = &saved.registrations[0];
                assert_eq!(saved.access_token, next.access_token);
                assert!(saved.models == r.models);
                assert_eq!(saved.epoch, r.epoch);
            } else {
                assert_eq!(after, before);
            }
        }
    }
    fn expire(owner: &Owner) {
        let mut store = owner.store.lock().unwrap();
        store.document.registrations[0].expires_at = now() - 1;
        store.document.registrations[0].earliest_refresh_at = 0;
        owner.publish(&mut store).unwrap();
    }
    fn rotated(prior: &Registration) -> Registration {
        let mut next = prior.clone();
        next.access_token = Some("authored-rotated-access".into());
        next.refresh_token = Some("authored-rotated-refresh".into());
        next
    }
    fn close_settings_during_refresh<T>(
        fixture: &Fixture,
        owner: &Owner,
        id: &str,
        reply: Value,
        meanwhile: impl FnOnce() -> T,
    ) -> (Result<ModelDiscovery, &'static str>, T) {
        let launched = fixture.0.join("launched");
        let release = fixture.0.join("release");
        fake_helper(fixture, reply, &format!(
            "if (request.operation === 'refresh') {{ fs.writeFileSync({}, 'launched'); while (!fs.existsSync({})) await new Promise(resolve => setTimeout(resolve, 5)); }} else {{ assert.equal(request.operation, 'revoke'); fs.writeFileSync({}, request.registration.refreshToken); }}",
            shell_quote(launched.to_str().unwrap()),
            shell_quote(release.to_str().unwrap()),
            shell_quote(fixture.0.join("revoked").to_str().unwrap()),
        ));
        let context = AtomicU64::new(1);
        std::thread::scope(|thread| {
            let work = thread.spawn(|| owner.discover_models(id, Some((&context, 1))));
            wait_until(|| launched.exists());
            context.store(3, Ordering::SeqCst);
            let pending = meanwhile();
            std::thread::sleep(Duration::from_millis(250));
            std::fs::write(&release, "release").unwrap();
            (work.join().unwrap(), pending)
        })
    }
    #[test]
    fn disconnect_queued_behind_a_closed_settings_refresh_ends_disconnected() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        expire(&owner);
        let reply = json!({"ok":true,"result":rotated(&r)});
        let (result, disconnect) =
            close_settings_during_refresh(&fixture, &owner, &r.id, reply, || {
                let (owner, id) = (owner.clone(), r.id.clone());
                std::thread::spawn(move || owner.disconnect(&id, || {}, None))
            });
        assert_eq!(result, Err(MODELS_CONTEXT_CHANGED));
        disconnect.join().unwrap().unwrap();
        let saved: Document =
            serde_json::from_slice(&crate::private_store::read(&owner.path).unwrap()).unwrap();
        let saved = &saved.registrations[0];
        assert_eq!(saved.state, "disconnected");
        assert!(
            saved.access_token.is_none()
                && saved.refresh_token.is_none()
                && saved.id_token.is_none()
        );
        assert_eq!(
            std::fs::read_to_string(fixture.0.join("revoked")).unwrap(),
            "authored-rotated-refresh",
            "the queued disconnect must act on the refreshed record"
        );
    }
    #[test]
    fn closed_settings_refresh_never_overwrites_a_file_changed_meanwhile() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        expire(&owner);
        let original = crate::private_store::read(&owner.path).unwrap();
        let mut changed: Value = serde_json::from_slice(&original).unwrap();
        changed["registrations"][0]["disclosed"] = json!(true);
        let external = serde_json::to_vec(&changed).unwrap();
        let reply = json!({"ok":true,"result":rotated(&r)});
        let (result, ()) = close_settings_during_refresh(&fixture, &owner, &r.id, reply, || {
            crate::private_store::publish(&owner.path, &external, Some(&original)).unwrap();
        });
        assert_eq!(result, Err(ERROR));
        assert_eq!(crate::private_store::read(&owner.path).unwrap(), external);
    }
    #[test]
    fn closed_settings_refresh_failure_leaves_saved_tokens_unchanged() {
        for code in ["reconnect-required", "network"] {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            expire(&owner);
            let before = crate::private_store::read(&owner.path).unwrap();
            let reply = json!({"ok":false,"code":code});
            let (result, ()) = close_settings_during_refresh(&fixture, &owner, &r.id, reply, || {});
            assert_eq!(result, Err(MODELS_CONTEXT_CHANGED), "{code}");
            assert_eq!(crate::private_store::read(&owner.path).unwrap(), before);
        }
    }
    fn non_null_non_object_results() -> [Value; 4] {
        [json!([]), json!("authored"), json!(7), json!(true)]
    }
    fn assert_refused_reply_left_owner_usable(owner: &Owner, id: &str, before: &[u8]) {
        assert_eq!(crate::private_store::read(&owner.path).unwrap(), before);
        owner.disclose(id, None).unwrap();
    }
    #[test]
    fn non_object_sign_in_result_is_an_ordinary_error() {
        for result in non_null_non_object_results() {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            fake_helper(&fixture, json!({"ok":true,"result":result}), "");
            let before = crate::private_store::read(&owner.path).unwrap();
            let epoch = owner.reserve_sign_in().unwrap();
            let outcome = owner.sign_in(Some(r.id.clone()), false, epoch, None);
            assert_eq!(outcome.err(), Some(ERROR));
            assert_refused_reply_left_owner_usable(&owner, &r.id, &before);
        }
    }
    #[test]
    fn non_object_refresh_result_is_an_ordinary_error() {
        for result in non_null_non_object_results() {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            expire(&owner);
            fake_helper(&fixture, json!({"ok":true,"result":result}), "");
            let before = crate::private_store::read(&owner.path).unwrap();
            assert_eq!(owner.discover_models(&r.id, None), Err(ERROR));
            assert_refused_reply_left_owner_usable(&owner, &r.id, &before);
        }
    }
    #[test]
    fn model_discovery_diagnostics_preserve_the_entire_saved_connection() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        let before = crate::private_store::read(&owner.path).unwrap();
        let mut errors = std::collections::HashSet::new();
        for reason in [
            "network",
            "request",
            "rate-limit",
            "size",
            "response",
            "catalog",
            "entry",
            "duplicate",
            "authored-private-access",
        ] {
            fake_helper(
                &fixture,
                json!({"ok":false,"code":"model-discovery","reason":reason,"body":"authored-private-id"}),
                "",
            );
            let error = owner.discover_models(&r.id, None).unwrap_err();
            if reason == "authored-private-access" {
                assert_eq!(error, ERROR);
            } else {
                assert!(error.ends_with("Your saved connection was kept."));
            }
            assert!(!error.contains("authored-private"));
            assert!(errors.insert(error));
            assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
        }
        for (code, message) in [
            (
                "reconnect-required",
                "ChatGPT needs you to sign in again before it can list models. Reconnect the saved connection.",
            ),
            ("consent-required", "Enable plan use for ChatGPT in Settings first."),
            (
                "ineligible",
                "ChatGPT plan use isn't available for this account.",
            ),
        ] {
            fake_helper(&fixture, json!({"ok":false,"code":code}), "");
            assert_eq!(owner.discover_models(&r.id, None), Err(message));
            assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
        }
    }
    #[test]
    fn browser_frame_is_revalidated_bounded_and_never_returned_as_output() {
        let url =
            "https://auth.openai.com/api/accounts/authorize?id_token_hint=authored-private-id";
        let frame = format!("{}\n{{\"ok\":true}}", json!({"type":"browser","url":url}));
        let mut seen = None;
        let rest = read_helper(frame.as_bytes(), |opened| {
            seen = Some(opened.to_owned());
            true
        });
        assert_eq!(rest.as_deref(), Some(br#"{"ok":true}"#.as_slice()));
        assert_eq!(seen.as_deref(), Some(url));
        assert!(read_helper(frame.as_bytes(), |_| false).is_none());
        for bad in [
            format!(
                "{}\n{{}}",
                json!({"type":"browser","url":"https://evil.invalid/api/accounts/authorize"})
            ),
            format!("{{\"type\":\"browser\",\"url\":\"{url}\",\"extra\":1}}\n{{}}"),
            format!("{}\n{{}}", json!({"type":"other","url":url})),
            json!({"type":"browser","url":url}).to_string(),
        ] {
            assert!(read_helper(bad.as_bytes(), |_| panic!("opened {bad}")).is_none());
        }
        assert_eq!(
            read_helper(&b"{\"ok\":false}"[..], |_| unreachable!()).unwrap(),
            b"{\"ok\":false}"
        );
        let large = vec![b' '; 200 * 1024];
        assert_eq!(
            read_helper(&large[..], |_| unreachable!()).unwrap().len(),
            128 * 1024 + 1
        );
    }
    fn wait_until(mut condition: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !condition() {
            assert!(
                Instant::now() < deadline,
                "Owned fixture did not reach the bounded condition"
            );
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    #[test]
    fn ui_generation_refuses_queued_and_stale_operations_before_any_helper_launch() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        let launched = fixture.0.join("launched");
        fake_helper(
            &fixture,
            json!({"ok":true,"result":r}),
            &format!(
                "fs.writeFileSync({}, 'launched');",
                shell_quote(launched.to_str().unwrap())
            ),
        );
        let before = crate::private_store::read(&owner.path).unwrap();
        let generation = AtomicU64::new(0);
        let epoch = owner.reserve_sign_in().unwrap();
        generation.store(1, Ordering::SeqCst);
        assert!(cancel_ui_generation(&generation, 0));
        assert!(owner
            .sign_in(Some(r.id.clone()), false, epoch, Some((&generation, 1)))
            .is_err());
        assert!(!launched.exists());
        assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
        assert!(!cancel_ui_generation(&generation, 0));
        generation.store(3, Ordering::SeqCst);
        assert!(!cancel_ui_generation(&generation, 0));
        assert_eq!(generation.load(Ordering::SeqCst), 3);
        let stale = Some((&generation, 2));
        assert_eq!(
            owner.discover_models(&r.id, stale),
            Err(MODELS_CONTEXT_CHANGED)
        );
        assert!(owner.disclose(&r.id, stale).is_err());
        assert!(owner
            .disconnect(
                &r.id,
                || panic!("Stale disconnect reached activation"),
                stale
            )
            .is_err());
        assert!(!launched.exists());
        assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
        assert!(!cancel_ui_generation(&generation, u64::MAX));
    }
    #[test]
    fn late_success_cannot_commit_or_reuse_after_cancel_and_owned_child_reaping() {
        for returning in [false, true] {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            let before = crate::private_store::read(&owner.path).unwrap();
            let fifo = fixture.0.join("release");
            fake_helper(
                &fixture,
                json!({"ok":true,"result":r}),
                &format!(
                    "while (!fs.existsSync({})) await new Promise((r) => setTimeout(r, 5));",
                    shell_quote(fifo.to_str().unwrap())
                ),
            );
            let worker = owner.clone();
            let selected = returning.then_some(r.id.clone());
            let epoch = worker.reserve_sign_in().unwrap();
            let thread = std::thread::spawn(move || worker.sign_in(selected, false, epoch, None));
            wait_until(|| owner.auth_pid.load(Ordering::SeqCst) > 0);
            let store = owner.store.lock().unwrap();
            std::fs::write(&fifo, b"release authored result").unwrap();
            if returning {
                wait_until(|| owner.auth_pid.load(Ordering::SeqCst) == 0);
            }
            owner.cancel();
            drop(store);
            assert!(thread.join().unwrap().is_err());
            assert_eq!(owner.auth_pid.load(Ordering::SeqCst), 0);
            let after = crate::private_store::read(&owner.path).unwrap();
            if returning {
                assert_eq!(after, before);
            } else {
                let before: Value = serde_json::from_slice(&before).unwrap();
                let after: Value = serde_json::from_slice(&after).unwrap();
                assert_eq!(after["registrations"], before["registrations"]);
                assert!(after.get("pendingAuthorization").is_some());
            }
            assert_eq!(
                owner.store.lock().unwrap().document.registrations[0].epoch,
                1
            );
        }
    }
    #[test]
    fn concurrent_requests_serialize_one_rotating_refresh_and_persist_replacement() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let mut r = connected(&owner);
        {
            let mut store = owner.store.lock().unwrap();
            store.document.registrations[0].expires_at = now() - 1;
            store.document.registrations[0].earliest_refresh_at = 0;
            owner.publish(&mut store).unwrap();
        }
        r.access_token = Some("authored-rotated-access".into());
        r.refresh_token = Some("authored-rotated-refresh".into());
        r.expires_at = now() + 3600;
        let counter = fixture.0.join("helper-count");
        fake_helper(
            &fixture,
            json!({"ok":true,"result":r}),
            &format!(
                "fs.appendFileSync({}, 'x');",
                shell_quote(counter.to_str().unwrap())
            ),
        );
        let a = owner.clone();
        let b = owner.clone();
        let id = r.id.clone();
        let other_id = id.clone();
        let first = std::thread::spawn(move || {
            request(
                &a,
                &format!("x-chatgpt-owner: {}\r\n", a.capability),
                json!({"operation":"credential","registrationId":id,"epoch":1}),
            )
        });
        let second = std::thread::spawn(move || {
            request(
                &b,
                &format!("x-chatgpt-owner: {}\r\n", b.capability),
                json!({"operation":"credential","registrationId":other_id,"epoch":1}),
            )
        });
        for response in [first.join().unwrap(), second.join().unwrap()] {
            assert!(response.starts_with("HTTP/1.1 200"));
            assert!(response.contains("authored-rotated-access"));
            assert!(!response.contains("authored-rotated-refresh"));
        }
        assert_eq!(std::fs::read(counter).unwrap(), b"x");
        let saved = owner.store.lock().unwrap();
        assert_eq!(
            saved.document.registrations[0].refresh_token.as_deref(),
            Some("authored-rotated-refresh")
        );
        assert_eq!(saved.document.registrations[0].epoch, 1);
    }
    #[test]
    fn terminal_refresh_clears_tokens_but_transient_failure_preserves_originals() {
        for terminal in [false, true] {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            {
                let mut store = owner.store.lock().unwrap();
                store.document.registrations[0].expires_at = now() - 1;
                store.document.registrations[0].earliest_refresh_at = 0;
                owner.publish(&mut store).unwrap();
            }
            let before = crate::private_store::read(&owner.path).unwrap();
            fake_helper(
                &fixture,
                json!({"ok":false,"code":if terminal {"reconnect-required"}else{"network"}}),
                "",
            );
            let response = request(
                &owner,
                &format!("x-chatgpt-owner: {}\r\n", owner.capability),
                json!({"operation":"credential","registrationId":r.id,"epoch":1}),
            );
            assert!(
                response.starts_with("HTTP/1.1 409"),
                "terminal={terminal}; broker status={:?}; response_bytes={}",
                response
                    .lines()
                    .next()
                    .map(|line| line.chars().take(64).collect::<String>()),
                response.len()
            );
            let store = owner.store.lock().unwrap();
            let saved = &store.document.registrations[0];
            assert_eq!(saved.client_id, r.client_id);
            if terminal {
                assert!(
                    saved.access_token.is_none()
                        && saved.refresh_token.is_none()
                        && saved.id_token.is_none()
                );
                assert_eq!(saved.state, "reconnect-required");
                assert_eq!(saved.epoch, 2);
            } else {
                assert_eq!(crate::private_store::read(&owner.path).unwrap(), before);
                assert!(saved.access_token.is_some());
                assert_eq!(saved.epoch, 1);
            }
        }
    }
    #[test]
    fn same_byte_file_or_record_parent_replacement_never_transfers_credential_authority() {
        for replace_parent in [false, true] {
            let fixture = Fixture::new();
            let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
            let r = connected(&owner);
            let before = crate::private_store::read(&owner.path).unwrap();
            let launched = fixture.0.join("launched");
            fake_helper(
                &fixture,
                json!({"ok":true,"result":r}),
                &format!(
                    "fs.writeFileSync({}, 'launched');",
                    shell_quote(launched.to_str().unwrap())
                ),
            );
            if replace_parent {
                std::fs::rename(
                    owner.path.parent().unwrap(),
                    owner.path.parent().unwrap().with_file_name("prior-records"),
                )
                .unwrap();
                crate::private_store::publish(&owner.path, &before, None).unwrap();
            } else {
                let incoming = owner.path.with_file_name("incoming.json");
                crate::private_store::publish(&incoming, &before, None).unwrap();
                std::fs::rename(incoming, &owner.path).unwrap();
            }
            assert_eq!(owner.metadata()[0]["state"], "unavailable");
            let denied = request(
                &owner,
                &format!("x-chatgpt-owner: {}\r\n", owner.capability),
                json!({"operation":"credential","registrationId":r.id,"epoch":r.epoch}),
            );
            assert!(denied.starts_with("HTTP/1.1 409"));
            assert!(!denied.contains(r.access_token.as_ref().unwrap()));
            assert!(owner.disclose(&r.id, None).is_err());
            let epoch = owner.reserve_sign_in().unwrap();
            assert!(owner.sign_in(Some(r.id), false, epoch, None).is_err());
            assert!(!launched.exists());
            assert_eq!(before, crate::private_store::read(&owner.path).unwrap());
            owner.stop();
        }
    }
    #[test]
    fn failed_publication_restores_prior_memory_without_overwriting_changed_disk() {
        let fixture = Fixture::new();
        let owner = Owner::start(&fixture.0, &fixture.0).unwrap();
        let r = connected(&owner);
        let original = crate::private_store::read(&owner.path).unwrap();
        let mut changed: Value = serde_json::from_slice(&original).unwrap();
        changed["registrations"][0]["disclosed"] = json!(true);
        let external = serde_json::to_vec(&changed).unwrap();
        crate::private_store::publish(&owner.path, &external, Some(&original)).unwrap();
        let mut store = owner.store.lock().unwrap();
        store.document.registrations[0].email = "changed@example.invalid".into();
        assert!(owner.publish(&mut store).is_err());
        assert_eq!(store.document.registrations[0].email, r.email);
        assert_eq!(store.bytes, original);
        assert_eq!(crate::private_store::read(&owner.path).unwrap(), external);
    }
}

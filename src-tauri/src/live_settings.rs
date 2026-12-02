use crate::settings::Settings;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct LiveSettings {
    pub startup_fields: BTreeMap<String, String>,
    pub startup_garmin: Option<String>,
    pub startup_revision: String,
    generation: u64,
    confirmed: u64,
    pub revision: String,
    pub uncertain: bool,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Ack {
    version: u8,
    boot: String,
    generation: u64,
    revision: String,
    state: String,
}
pub enum Failure {
    Unapplied,
    Unknown,
}

fn exchange(port: u16, boot: &str, body: Option<&[u8]>) -> Result<Ack, Failure> {
    let deadline = Instant::now() + Duration::from_secs(3);
    let address: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .map_err(|_| Failure::Unapplied)?;
    let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(1))
        .map_err(|_| Failure::Unapplied)?;
    socket
        .set_write_timeout(Some(Duration::from_secs(1)))
        .map_err(|_| Failure::Unapplied)?;
    let method = if body.is_some() { "POST" } else { "GET" };
    let bytes = body.unwrap_or_default();
    write!(socket, "{method} /__desktop/live-settings HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-trainer-identity: {boot}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).map_err(|_| Failure::Unknown)?;
    socket.write_all(bytes).map_err(|_| Failure::Unknown)?;
    let mut response = Vec::new();
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or(Failure::Unknown)?;
        socket
            .set_read_timeout(Some(remaining))
            .map_err(|_| Failure::Unknown)?;
        let mut buffer = [0u8; 512];
        let count = socket.read(&mut buffer).map_err(|_| Failure::Unknown)?;
        if count == 0 {
            break;
        }
        response.extend_from_slice(&buffer[..count]);
        if response.len() > 4096 {
            return Err(Failure::Unknown);
        }
    }
    let split = response
        .windows(4)
        .position(|part| part == b"\r\n\r\n")
        .ok_or(Failure::Unknown)?;
    let headers = std::str::from_utf8(&response[..split]).map_err(|_| Failure::Unknown)?;
    if headers.starts_with("HTTP/1.1 409 ") || headers.starts_with("HTTP/1.1 403 ") {
        return Err(Failure::Unapplied);
    }
    let payload = &response[split + 4..];
    if !headers.starts_with("HTTP/1.1 200 ")
        || !headers
            .lines()
            .any(|line| line.eq_ignore_ascii_case(&format!("x-trainer-identity: {boot}")))
        || !headers
            .lines()
            .any(|line| line.eq_ignore_ascii_case(&format!("content-length: {}", payload.len())))
        || headers
            .lines()
            .any(|line| line.to_ascii_lowercase().starts_with("transfer-encoding:"))
    {
        return Err(Failure::Unknown);
    }
    let ack: Ack = serde_json::from_slice(payload).map_err(|_| Failure::Unknown)?;
    if ack.version != 1 || ack.boot != boot || ack.state != "applied" || ack.revision.len() > 256 {
        return Err(Failure::Unknown);
    }
    Ok(ack)
}
impl LiveSettings {
    pub fn new(startup_fields: BTreeMap<String, String>, startup_garmin: Option<String>) -> Self {
        Self {
            startup_fields,
            startup_garmin,
            ..Default::default()
        }
    }
    pub fn reconcile(&mut self, port: u16, boot: &str) -> bool {
        if let Ok(ack) = exchange(port, boot, None) {
            if ack.generation >= self.confirmed
                && ack.generation <= self.generation
                && ((ack.generation == 0 && ack.revision == "startup")
                    || (ack.generation > 0
                        && ack.revision.chars().all(|c| c.is_ascii_digit() || c == '-')))
            {
                self.confirmed = ack.generation;
                self.revision = if ack.generation == 0 {
                    self.startup_revision.clone()
                } else {
                    ack.revision
                };
                self.uncertain = false;
                return true;
            }
        }
        false
    }
    pub fn apply(
        &mut self,
        port: u16,
        boot: &str,
        settings: &Settings,
        revision: &str,
    ) -> Result<(), Failure> {
        self.generation = self
            .generation
            .checked_add(1)
            .filter(|g| *g <= 9_007_199_254_740_991)
            .ok_or(Failure::Unapplied)?;
        let mut body = serde_json::to_vec(&serde_json::json!({"version":1,"boot":boot,"generation":self.generation,"revision":revision,"chatCatalog":settings.chat_catalog,"secrets":settings.keys})).map_err(|_| Failure::Unapplied)?;
        if body.len() > 96 * 1024 {
            body.fill(0);
            return Err(Failure::Unapplied);
        }
        let result = exchange(port, boot, Some(&body));
        body.fill(0);
        match result {
            Ok(ack) if ack.generation == self.generation && ack.revision == revision => {
                self.confirmed = ack.generation;
                self.revision = ack.revision;
                self.uncertain = false;
                Ok(())
            }
            Err(Failure::Unapplied) => Err(Failure::Unapplied),
            _ => {
                self.uncertain = true;
                Err(Failure::Unknown)
            }
        }
    }
    pub fn pending_restart(&self, settings: &Settings) -> bool {
        self.pending_fields(&settings.fields) || self.pending_garmin(settings)
    }
    pub fn pending_garmin(&self, settings: &Settings) -> bool {
        crate::settings::garmin_fingerprint(settings.garmin_api_key.as_deref())
            != self.startup_garmin
    }
    pub fn pending_fields(&self, saved: &BTreeMap<String, String>) -> bool {
        restart_delta(&self.startup_fields, saved, None)
    }
}

pub fn restart_delta(
    before: &BTreeMap<String, String>,
    saved: &BTreeMap<String, String>,
    active: Option<&BTreeMap<String, String>>,
) -> bool {
    let fields: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../ui/settings-fields.json"))
            .expect("compiled Settings inventory");
    fields.iter().any(|field| {
        let key = field["key"].as_str().expect("compiled Settings field key");
        let default = field["default"]
            .as_str()
            .or_else(|| field["options"].as_array()?.first()?.as_str())
            .unwrap_or("");
        let value = |map: &BTreeMap<String, String>| {
            map.get(key)
                .map(String::as_str)
                .filter(|value| !value.is_empty())
                .unwrap_or(default)
                .to_owned()
        };
        value(before) != value(saved)
            && active
                .map(|active| value(active) != value(saved))
                .unwrap_or(true)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn auto_sync_is_default_on_startup_only_and_off_requires_restart() {
        let absent = BTreeMap::new();
        let on = BTreeMap::from([("GARMIN_AUTO_SYNC".into(), "true".into())]);
        let off = BTreeMap::from([("GARMIN_AUTO_SYNC".into(), "false".into())]);
        assert!(!restart_delta(&absent, &on, Some(&absent)));
        assert!(restart_delta(&on, &off, Some(&absent)));
        assert!(!restart_delta(&off, &off, Some(&absent)));
        assert!(!restart_delta(&off, &on, Some(&absent)));
        assert!(LiveSettings::new(absent, None).pending_fields(&off));
    }
    fn endpoint(
        revision: &'static str,
        generation: u64,
        boot: &'static str,
    ) -> (u16, std::thread::JoinHandle<()>) {
        endpoint_with(revision, generation, boot, |_| ())
    }
    fn endpoint_with(
        revision: &'static str,
        generation: u64,
        boot: &'static str,
        inspect: impl FnOnce(&[u8]) + Send + 'static,
    ) -> (u16, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut buffer = [0; 512];
                let count = socket.read(&mut buffer).unwrap();
                if count == 0 {
                    break;
                }
                bytes.extend_from_slice(&buffer[..count]);
                if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&bytes[..end]);
                    assert!(headers.contains("/__desktop/live-settings"));
                    assert!(headers.contains("x-trainer-identity: owned-boot"));
                    let length: usize = headers
                        .lines()
                        .find_map(|line| line.strip_prefix("Content-Length: "))
                        .unwrap()
                        .parse()
                        .unwrap();
                    if bytes.len() == end + 4 + length {
                        break;
                    }
                }
            }
            inspect(&bytes);
            let body = serde_json::to_string(&Ack {
                version: 1,
                boot: boot.into(),
                generation,
                revision: revision.into(),
                state: "applied".into(),
            })
            .unwrap();
            write!(socket, "HTTP/1.1 200 OK\r\nx-trainer-identity: owned-boot\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        (port, server)
    }
    #[test]
    fn exact_ack_required_and_unknown_reconciles_without_save_replay() {
        let mut live = LiveSettings::default();
        let settings = Settings {
            version: 3,
            chat_catalog: Some(Default::default()),
            ..Default::default()
        };
        let (port, server) = endpoint("wrong-revision", 1, "owned-boot");
        assert!(matches!(
            live.apply(port, "owned-boot", &settings, "1-2-3"),
            Err(Failure::Unknown)
        ));
        server.join().unwrap();
        assert!(live.uncertain);
        assert_eq!(live.confirmed, 0);
        let (port, server) = endpoint("1-2-3", 1, "owned-boot");
        assert!(live.reconcile(port, "owned-boot"));
        server.join().unwrap();
        assert_eq!(live.generation, 1);
        assert_eq!(live.revision, "1-2-3");
        assert!(!live.uncertain);
        let (port, server) = endpoint("2-2-3", 2, "foreign-boot");
        assert!(matches!(
            live.apply(port, "owned-boot", &settings, "2-2-3"),
            Err(Failure::Unknown)
        ));
        server.join().unwrap();
        assert_eq!(live.revision, "1-2-3");
    }
    #[test]
    fn effective_restart_delta_covers_every_inventory_group_and_pending_intersection() {
        let fields: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../ui/settings-fields.json")).unwrap();
        let empty = BTreeMap::new();
        for field in fields {
            let key = field["key"].as_str().unwrap();
            let default = field["default"]
                .as_str()
                .or_else(|| field["options"].as_array()?.first()?.as_str())
                .unwrap_or("");
            for equivalent in ["", default] {
                let saved = BTreeMap::from([(key.into(), equivalent.into())]);
                assert!(
                    !restart_delta(&empty, &saved, Some(&empty)),
                    "default {key}"
                );
                assert!(!restart_delta(&empty, &saved, None), "absent backend {key}");
            }
            let changed = BTreeMap::from([(key.into(), "different-validated-value".into())]);
            assert!(
                restart_delta(&empty, &changed, Some(&empty)),
                "changed {key}"
            );
            assert!(restart_delta(&empty, &changed, None), "absent/busy {key}");
            assert!(
                !restart_delta(&changed, &changed, Some(&empty)),
                "repeated/live-only {key}"
            );
            assert!(
                !restart_delta(&changed, &empty, Some(&empty)),
                "restored active {key}"
            );
            assert!(
                !restart_delta(&empty, &empty, Some(&empty)),
                "edit/revert {key}"
            );
        }
        let active = BTreeMap::from([("MEMORY_ENABLED".into(), "false".into())]);
        let prior_pending = BTreeMap::from([("MEMORY_ENABLED".into(), "true".into())]);
        let mixed = BTreeMap::from([("MEMORY_EMBEDDING_DIMS".into(), "2048".into())]);
        assert!(restart_delta(&prior_pending, &mixed, Some(&active)));
        let live = BTreeMap::from([
            ("OPENAI_API_KEY".into(), "not-an-inventory-field".into()),
            ("chatCatalog".into(), "ignored".into()),
        ]);
        assert!(!restart_delta(&empty, &live, Some(&empty)));
    }
    #[test]
    fn unavailable_backend_and_restart_only_fields_are_independent() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let mut live = LiveSettings::new(
            BTreeMap::from([("MEMORY_ENABLED".into(), "false".into())]),
            None,
        );
        let mut settings = Settings {
            version: 3,
            fields: live.startup_fields.clone(),
            chat_catalog: Some(Default::default()),
            ..Default::default()
        };
        assert!(!live.pending_restart(&settings));
        settings
            .fields
            .insert("MEMORY_EMBEDDING_BASE_URL".into(), String::new());
        assert!(!live.pending_restart(&settings));
        settings
            .fields
            .insert("MEMORY_ENABLED".into(), "true".into());
        assert!(live.pending_restart(&settings));
        assert!(matches!(
            live.apply(port, "owned-boot", &settings, "1-2-3"),
            Err(Failure::Unapplied)
        ));
        assert!(!live.uncertain);
    }
    #[test]
    fn garmin_key_is_startup_only_and_never_travels_on_live_apply() {
        let key = "synthetic-garmin-live-key";
        let mut live = LiveSettings::new(
            BTreeMap::new(),
            crate::settings::garmin_fingerprint(Some(key)),
        );
        let mut settings = Settings {
            version: 3,
            chat_catalog: Some(Default::default()),
            garmin_api_key: Some(key.into()),
            ..Default::default()
        };
        assert!(!live.pending_restart(&settings));
        settings.garmin_api_key = Some("synthetic-garmin-replacement".into());
        assert!(live.pending_garmin(&settings));
        assert!(live.pending_restart(&settings));
        settings.garmin_api_key = None;
        assert!(live.pending_restart(&settings));
        settings.garmin_api_key = Some("synthetic-garmin-replacement".into());
        let (port, server) = endpoint_with("1-2-3", 1, "owned-boot", |body| {
            let text = String::from_utf8_lossy(body);
            assert!(!text.contains("synthetic-garmin"));
            assert!(!text.contains("garmin"));
        });
        assert!(live.apply(port, "owned-boot", &settings, "1-2-3").is_ok());
        server.join().unwrap();
        assert!(live.pending_garmin(&settings));
    }
}

use crate::process_tree::{self, Tree};
use serde::Deserialize;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};

pub struct Service {
    child: Tree,
    pub port: u16,
    stopped: bool,
    nonce: String,
    pub live: crate::live_settings::LiveSettings,
}
#[derive(Deserialize)]
struct Ready {
    #[serde(rename = "type")]
    kind: String,
    version: u8,
    port: Option<u16>,
    code: Option<String>,
}

fn verify_identity(port: u16, nonce: &str) -> Result<(), &'static str> {
    let address: SocketAddr = format!("127.0.0.1:{port}").parse().map_err(|_| {
        "Outbeat received an invalid address for its local service. Quit and reopen Outbeat."
    })?;
    let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(3))
        .map_err(|_| "Outbeat couldn't reach its local service. Quit and reopen Outbeat.")?;
    socket
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|_| "Outbeat couldn't set a time limit for checking its local service. Quit and reopen Outbeat.")?;
    socket
        .set_write_timeout(Some(Duration::from_secs(3)))
        .map_err(|_| "Outbeat couldn't set a time limit for checking its local service. Quit and reopen Outbeat.")?;
    write!(socket, "GET /__desktop/ready HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nx-trainer-identity: {nonce}\r\nConnection: close\r\n\r\n").map_err(|_| "Outbeat couldn't ask its local service if it was ready. Quit and reopen Outbeat.")?;
    let mut response = String::new();
    socket
        .take(8192)
        .read_to_string(&mut response)
        .map_err(|_| {
            "Outbeat couldn't read the reply from its local service. Quit and reopen Outbeat."
        })?;
    if !response.starts_with("HTTP/1.1 200 ")
        || !response
            .lines()
            .any(|line| line.eq_ignore_ascii_case(&format!("x-trainer-identity: {nonce}")))
    {
        return Err("Outbeat couldn't verify that the reply came from its own service, so it stopped. Quit any other copy of Outbeat, then reopen.");
    }
    Ok(())
}

const STARTUP_LIMIT: Duration = Duration::from_secs(90);

fn await_backend(
    messages: &mpsc::Receiver<Ready>,
    stopped: impl Fn() -> bool,
    limit: Duration,
    upgrading: &dyn Fn(bool),
) -> Result<Ready, &'static str> {
    let mut deadline = Some(Instant::now() + limit);
    let mut upgrade_seen = false;
    loop {
        if stopped() {
            return Err("Startup was cancelled. Open Outbeat again when you're ready.");
        }
        if deadline.is_some_and(|deadline| Instant::now() >= deadline) {
            return Err(
                "The local service took too long to start. Quit Outbeat, then open it again.",
            );
        }
        let message = match messages.recv_timeout(Duration::from_millis(100)) {
            Ok(message) => message,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) if deadline.is_none() => return Err(
                "The data upgrade was interrupted. Your data is safe; reopen Outbeat to finish it.",
            ),
            Err(_) => return Err(
                "The local service stopped before it was ready. Quit Outbeat, then open it again.",
            ),
        };
        match (message.kind.as_str(), message.version) {
            ("upgrading", 1) if !upgrade_seen => {
                upgrade_seen = true;
                deadline = None;
                upgrading(true);
            }
            ("upgraded", 1) if deadline.is_none() => {
                deadline = Some(Instant::now() + limit);
                upgrading(false);
            }
            _ => return Ok(message),
        }
    }
}

fn prepare_backup_directory(database: &str) -> Result<(), &'static str> {
    use crate::private_fs::{access, create_private_dir, Kind};
    let message = |code| {
        crate::settings::database_refusal(code)
            .unwrap_or("The database backup folder is unavailable.")
    };
    let database = Path::new(database);
    let path = database
        .parent()
        .ok_or(message("upgrade-backup"))?
        .join("backups");
    match create_private_dir(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => {
            return Err(message("upgrade-backup"));
        }
        _ => {}
    }
    let unusable = message("upgrade-backup-folder");
    let folder = access(&path).map_err(|_| unusable)?;
    if folder.kind != Kind::Directory {
        return Err(unusable);
    }
    if !(folder.owned && folder.restricted)
        && access(database)
            .map_err(|_| message("upgrade-backup"))?
            .restricted
    {
        return Err(unusable);
    }
    Ok(())
}

impl Service {
    pub fn start(
        resources: &Path,
        snapshot: &mut [u8],
        quitting: &AtomicBool,
        cancelled: &AtomicBool,
        diagnostics: Option<&Path>,
        upgrading: &dyn Fn(bool),
    ) -> Result<Self, &'static str> {
        let frame: serde_json::Value = serde_json::from_slice(snapshot).map_err(|_| {
            "Outbeat couldn't read its startup information. Quit and reopen Outbeat."
        })?;
        let fields = serde_json::from_value(if frame["version"] == 4 {
            frame["activation"]["fields"].clone()
        } else {
            frame["fields"].clone()
        })
        .map_err(|_| {
            "Outbeat couldn't read its startup settings. Open Settings and check the saved values."
        })?;
        let (startup_fields, upgrade) = crate::settings::validate(resources, &fields)?;
        if upgrade && cfg!(windows) {
            prepare_backup_directory(
                startup_fields
                    .get("DATABASE_PATH")
                    .ok_or("Select a database.")?,
            )?;
        }
        let activation = if frame["version"] == 4 {
            &frame["activation"]
        } else {
            &frame
        };
        let startup_garmin = crate::settings::garmin_fingerprint(activation["garminKey"].as_str());
        let nonce = uuid::Uuid::new_v4().to_string();
        let runtime = process_tree::runtime_directory(resources);
        let mut command = Command::new(process_tree::node(resources));
        command
            .arg(runtime.join("runtime.cjs"))
            .current_dir(runtime)
            .env_clear()
            .env("TRAINER_DESKTOP_NONCE", &nonce)
            .env("NODE_ENV", "production")
            .env("NEXT_TELEMETRY_DISABLED", "1")
            .env("PATH", process_tree::search_path("/usr/bin:/bin"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        process_tree::user_environment(&mut command);
        if let Some(diagnostics) = diagnostics {
            command.env("TRAINER_DIAGNOSTICS_DIR", diagnostics);
        }
        let mut child = Tree::spawn(&mut command)
            .map_err(|_| "Outbeat couldn't run a file it needs to start. Reinstall Outbeat.")?;
        if child.share_ownership_with_child().is_err() {
            child.kill();
            let _ = child.wait();
            return Err("Outbeat couldn't take control of its local service, so it stopped it. Quit and reopen Outbeat.");
        }
        let sent = child
            .stdin
            .as_mut()
            .ok_or("Outbeat couldn't send settings to its local service. Quit and reopen Outbeat.")?
            .write_all(snapshot);
        snapshot.fill(0);
        if sent.is_err() {
            child.kill();
            let _ = child.wait();
            return Err("The local service stopped receiving settings. Quit and reopen Outbeat.");
        }
        let stdout = child.stdout.take().ok_or("Outbeat couldn't receive startup updates from its local service. Quit and reopen Outbeat.")?;
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            for line in Read::by_ref(&mut reader)
                .take(64 * 1024)
                .lines()
                .take(32)
                .flatten()
            {
                if let Ok(message) = serde_json::from_str::<Ready>(&line) {
                    let last = matches!(message.kind.as_str(), "ready" | "failed");
                    if tx.send(message).is_err() || last {
                        break;
                    }
                }
            }
            let _ = std::io::copy(&mut reader, &mut std::io::sink());
        });
        let mut service = Self {
            child,
            port: 0,
            stopped: false,
            nonce: nonce.clone(),
            live: crate::live_settings::LiveSettings::new(startup_fields, startup_garmin),
        };
        let result = (|| {
            let message = await_backend(
                &rx,
                || quitting.load(Ordering::SeqCst) || cancelled.load(Ordering::SeqCst),
                STARTUP_LIMIT,
                upgrading,
            )?;
            if message.kind != "ready" || message.version != 1 {
                if let Some(refusal) = message
                    .code
                    .as_deref()
                    .and_then(crate::settings::database_refusal)
                {
                    return Err(refusal);
                }
                return Err(match message.code.as_deref() {
                    Some("configuration") => "The local service couldn't use your saved settings. Open Settings and check the provider keys and database location.",
                    Some("database") => "Outbeat couldn't open your database. Check that the file and its folder can be read and written, then reopen.",
                    Some("database-ownership") => "Outbeat couldn't get sole access to write to your database. Quit any other copy of Outbeat or tool using it, then reopen. Don't remove database lock files to force it open.",
                    Some("resources") => "An app file failed to load. Reinstall Outbeat from the official download; don't bypass safety checks to use this copy.",
                    _ => "Its local service didn't start. Quit Outbeat, then open it again.",
                });
            }
            service.port = message.port.filter(|port| *port != 0).ok_or(
                "The local service didn't give Outbeat an address. Quit and reopen Outbeat.",
            )?;
            verify_identity(service.port, &nonce)
        })();
        if let Err(error) = result {
            service.stop();
            return Err(error);
        }
        Ok(service)
    }
    pub fn update_chatgpt(&mut self, connections: &serde_json::Value) -> Result<(), &'static str> {
        if self.stopped || self.exited() {
            return Err("Owned backend not running.");
        }
        let body = serde_json::to_vec(connections).map_err(|_| "Connection metadata invalid.")?;
        if body.len() > 128 * 1024 {
            return Err("Connection metadata exceeded bound.");
        }
        let address: SocketAddr = format!("127.0.0.1:{}", self.port)
            .parse()
            .map_err(|_| "Invalid owned port.")?;
        let mut socket = TcpStream::connect_timeout(&address, Duration::from_secs(1))
            .map_err(|_| "Owned backend unavailable.")?;
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .map_err(|_| "Connection timeout unavailable.")?;
        socket
            .set_write_timeout(Some(Duration::from_secs(1)))
            .map_err(|_| "Connection timeout unavailable.")?;
        write!(socket,"POST /__desktop/chatgpt-connections HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nx-trainer-identity: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",self.port,self.nonce,body.len()).and_then(|_| socket.write_all(&body)).map_err(|_| "Connection activation unknown.")?;
        let mut response = String::new();
        socket
            .take(4096)
            .read_to_string(&mut response)
            .map_err(|_| "Connection activation unknown.")?;
        if !response.starts_with("HTTP/1.1 200 ")
            || !response.lines().any(|line| {
                line.eq_ignore_ascii_case(&format!("x-trainer-identity: {}", self.nonce))
            })
        {
            return Err("Connection activation unknown.");
        }
        Ok(())
    }
    pub fn pid(&self) -> u32 {
        self.child.id()
    }
    pub fn reconcile_live(&mut self) -> bool {
        !self.stopped && !self.exited() && self.live.reconcile(self.port, &self.nonce)
    }
    pub fn apply_live(
        &mut self,
        settings: &crate::settings::Settings,
        revision: &str,
    ) -> Result<(), crate::live_settings::Failure> {
        if self.stopped || self.exited() {
            return Err(crate::live_settings::Failure::Unapplied);
        }
        self.live.apply(self.port, &self.nonce, settings, revision)
    }
    pub fn exited(&mut self) -> bool {
        self.child
            .try_wait()
            .map(|status| status.is_some())
            .unwrap_or(true)
    }
    pub fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        #[cfg(unix)]
        self.child.terminate();
        #[cfg(windows)]
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            if self.child.try_wait().ok().flatten().is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        self.child.kill();
        let _ = self.child.wait();
        eprintln!("desktop: owned backend group stopped");
    }
}
impl Drop for Service {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sleeper() -> Command {
        #[cfg(unix)]
        {
            let mut command = Command::new("/bin/sleep");
            command.arg("30");
            command
        }
        #[cfg(windows)]
        {
            let mut command = Command::new("ping.exe");
            command
                .args(["-n", "30", "127.0.0.1"])
                .stdout(Stdio::null())
                .stdin(Stdio::piped());
            command
        }
    }
    #[test]
    fn stops_only_its_owned_group_and_is_idempotent() {
        let child = Tree::spawn(&mut sleeper()).unwrap();
        let mut unrelated = sleeper().spawn().unwrap();
        let mut service = Service {
            child,
            port: 0,
            stopped: false,
            nonce: String::new(),
            live: Default::default(),
        };
        service.stop();
        assert!(service.child.try_wait().unwrap().is_some());
        service.stop();
        assert!(unrelated.try_wait().unwrap().is_none());
        unrelated.kill().unwrap();
        unrelated.wait().unwrap();
    }
    fn said(kind: &str) -> Ready {
        Ready {
            kind: kind.into(),
            version: 1,
            port: None,
            code: None,
        }
    }
    fn backend(script: &[(u64, &'static str)]) -> mpsc::Receiver<Ready> {
        let (tx, rx) = mpsc::channel();
        let queued = script.iter().take_while(|(delay, _)| *delay == 0).count();
        for (_, kind) in &script[..queued] {
            tx.send(said(kind)).unwrap();
        }
        let script = script[queued..].to_vec();
        std::thread::spawn(move || {
            for (delay, kind) in script {
                std::thread::sleep(Duration::from_millis(delay));
                if tx.send(said(kind)).is_err() {
                    return;
                }
            }
            std::thread::sleep(Duration::from_secs(3));
        });
        rx
    }
    fn waited(
        script: &[(u64, &'static str)],
        stop_after: Duration,
    ) -> (Result<String, &'static str>, Vec<bool>) {
        let shown = std::cell::RefCell::new(Vec::new());
        let started = Instant::now();
        let result = await_backend(
            &backend(script),
            || started.elapsed() >= stop_after,
            Duration::from_millis(400),
            &|active| shown.borrow_mut().push(active),
        )
        .map(|message| message.kind);
        (result, shown.into_inner())
    }
    const NEVER: Duration = Duration::from_secs(60);

    #[test]
    fn an_upgrade_is_not_cut_off_and_the_limit_restarts_after_it() {
        let (result, shown) = waited(&[(0, "upgrading"), (900, "upgraded"), (0, "ready")], NEVER);
        assert_eq!(result.as_deref(), Ok("ready"));
        assert_eq!(shown, [true, false]);
        let (result, _) = waited(&[(0, "upgrading"), (0, "upgraded"), (900, "ready")], NEVER);
        let timeout = result.unwrap_err();
        assert!(timeout.contains("took too long"));
        let (result, shown) = waited(&[(900, "ready")], NEVER);
        assert_eq!(result, Err(timeout));
        assert!(shown.is_empty());
    }
    #[test]
    fn quit_ends_an_upgrade_wait() {
        let (result, _) = waited(&[(0, "upgrading")], Duration::from_millis(600));
        assert_eq!(
            result,
            Err("Startup was cancelled. Open Outbeat again when you're ready.")
        );
    }
    #[test]
    fn upgrade_messages_are_accepted_once_and_in_order() {
        let (result, _) = waited(&[(0, "upgraded")], NEVER);
        assert_eq!(result.as_deref(), Ok("upgraded"));
        let (result, _) = waited(
            &[(0, "upgrading"), (0, "upgraded"), (0, "upgrading")],
            NEVER,
        );
        assert_eq!(result.as_deref(), Ok("upgrading"));
        let (result, _) = waited(&[(0, "upgrading"), (0, "failed")], NEVER);
        assert_eq!(result.as_deref(), Ok("failed"));
    }
    #[test]
    fn a_backend_that_exits_mid_upgrade_says_the_data_is_safe() {
        let (tx, rx) = mpsc::channel();
        tx.send(said("upgrading")).unwrap();
        drop(tx);
        let result = await_backend(&rx, || false, NEVER, &|_| {});
        assert!(result.err().unwrap().contains("Your data is safe"));
    }
    #[test]
    fn a_shared_parent_gets_a_private_backup_folder() {
        use crate::private_fs::{access, testing::*, walk};
        let root = private_root("outbeat-backups");
        let database = root.join("trainer.sqlite");
        write_private(&database, b"x");
        make_replaceable(&root);
        assert!(walk(&root, false).is_err());
        let database = database.to_str().unwrap();
        prepare_backup_directory(database).unwrap();
        prepare_backup_directory(database).unwrap();
        let folder = root.join("backups");
        assert!(access(&folder).unwrap().restricted);
        std::fs::write(folder.join("copy"), b"x").unwrap();
        #[cfg(windows)]
        assert!(access(&folder.join("copy")).unwrap().restricted);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn a_shared_backup_folder_is_refused_only_for_a_private_database() {
        use crate::private_fs::testing::*;
        let root = private_root("outbeat-backups");
        let database = root.join("trainer.sqlite");
        write_private(&database, b"x");
        let folder = root.join("backups");
        private_dir(&folder);
        make_shared(&folder);
        let path = database.to_str().unwrap();
        let refused = prepare_backup_directory(path).unwrap_err();
        assert!(refused.contains("permissions"));
        make_shared(&database);
        prepare_backup_directory(path).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn a_linked_or_replaced_backup_folder_is_refused() {
        use crate::private_fs::testing::*;
        let root = private_root("outbeat-backups");
        let database = root.join("trainer.sqlite");
        write_private(&database, b"x");
        make_shared(&database);
        let path = database.to_str().unwrap();
        let folder = root.join("backups");
        let elsewhere = root.join("elsewhere");
        private_dir(&elsewhere);
        symlink(&elsewhere, &folder).unwrap();
        assert!(prepare_backup_directory(path).is_err());
        remove_link(&folder);
        std::fs::write(&folder, b"x").unwrap();
        assert!(prepare_backup_directory(path).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_foreign_readiness() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut connection, _) = listener.accept().unwrap();
            let mut input = [0u8; 1024];
            let _ = connection.read(&mut input);
            connection
                .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nforeign")
                .unwrap();
        });
        assert!(verify_identity(port, "expected").is_err());
        server.join().unwrap();
    }
}

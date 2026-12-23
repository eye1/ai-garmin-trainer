use std::ffi::OsString;
use std::io;
use std::ops::{Deref, DerefMut};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

pub fn node(resources: &Path) -> PathBuf {
    resources.join(if cfg!(windows) { "node.exe" } else { "node" })
}

pub fn runtime_directory(resources: &Path) -> PathBuf {
    let runtime = resources.join("runtime");
    #[cfg(windows)]
    if matches!(runtime.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::VerbatimDisk(_)))
    {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let wide: Vec<u16> = runtime.as_os_str().encode_wide().skip(4).collect();
        return PathBuf::from(OsString::from_wide(&wide));
    }
    runtime
}

pub fn system_environment(command: &mut Command) {
    #[cfg(windows)]
    for key in ["SystemRoot", "SystemDrive", "windir", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(unix)]
    let _ = command;
}

pub fn user_environment(command: &mut Command) {
    #[cfg(unix)]
    let keys = ["HOME", "TMPDIR", "SSL_CERT_FILE", "SSL_CERT_DIR", "LANG"].as_slice();
    #[cfg(windows)]
    let keys = [
        "USERPROFILE",
        "LOCALAPPDATA",
        "APPDATA",
        "HOMEDRIVE",
        "HOMEPATH",
        "PATHEXT",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "LANG",
    ]
    .as_slice();
    for key in keys {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    system_environment(command);
}

pub fn search_path(unix: &str) -> OsString {
    #[cfg(windows)]
    {
        let _ = unix;
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut path = OsString::from(Path::new(&root).join("System32"));
        path.push(";");
        path.push(&root);
        path
    }
    #[cfg(unix)]
    OsString::from(unix)
}

pub struct Tree {
    child: Child,
    #[cfg(windows)]
    job: std::sync::Arc<std::os::windows::io::OwnedHandle>,
}

#[derive(Clone)]
pub struct Killer {
    #[cfg(unix)]
    group: i32,
    #[cfg(windows)]
    job: std::sync::Arc<std::os::windows::io::OwnedHandle>,
}
impl Killer {
    pub fn terminate(&self) {
        #[cfg(unix)]
        // SAFETY: The child PID names its process group; kill takes only that integer group and a valid signal number.
        unsafe {
            libc::kill(-self.group, libc::SIGTERM);
        }
        #[cfg(windows)]
        windows::terminate(&self.job);
    }
    pub fn kill(&self) {
        #[cfg(unix)]
        // SAFETY: The supervised child created this process group; SIGKILL and the group ID are by-value arguments.
        unsafe {
            libc::kill(-self.group, libc::SIGKILL);
        }
        #[cfg(windows)]
        windows::terminate(&self.job);
    }
}

impl Tree {
    pub fn spawn(command: &mut Command) -> io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            let child = command.process_group(0).spawn()?;
            Ok(Self { child })
        }
        #[cfg(windows)]
        {
            let (child, job) = windows::spawn(command)?;
            Ok(Self {
                child,
                job: std::sync::Arc::new(job),
            })
        }
    }
    pub fn killer(&self) -> Killer {
        Killer {
            #[cfg(unix)]
            group: self.child.id() as i32,
            #[cfg(windows)]
            job: self.job.clone(),
        }
    }
    #[cfg(unix)]
    pub fn terminate(&self) {
        self.killer().terminate();
    }
    pub fn kill(&mut self) {
        self.killer().kill();
    }
    pub fn share_ownership_with_child(&self) -> io::Result<()> {
        #[cfg(windows)]
        return windows::share(&self.child, &self.job);
        #[cfg(unix)]
        Ok(())
    }
}
impl Deref for Tree {
    type Target = Child;
    fn deref(&self) -> &Child {
        &self.child
    }
}
impl DerefMut for Tree {
    fn deref_mut(&mut self) -> &mut Child {
        &mut self.child
    }
}

#[cfg(windows)]
mod windows {
    use std::io;
    use std::mem::{size_of, zeroed};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, Command};
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{
        CloseHandle, DuplicateHandle, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED,
        THREAD_SUSPEND_RESUME,
    };

    fn job() -> io::Result<OwnedHandle> {
        // SAFETY: Null requests default security attributes and a new unnamed job; no user buffers are passed.
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: A successful CreateJobObjectW result is new and not yet owned by another Rust value.
        let job = unsafe { OwnedHandle::from_raw_handle(handle as _) };
        // SAFETY: These limit fields are integer counters and flags; their zero bit patterns are valid.
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: job holds the handle, and limits points to initialized storage of the stated Win32 record size.
        if unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
    fn resume(pid: u32) -> io::Result<()> {
        // SAFETY: TH32CS_SNAPTHREAD requests the thread list; the ignored process ID is zero and no pointers are passed.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: The invalid sentinel was rejected; this OwnedHandle takes the fresh snapshot exactly once.
        let snapshot = unsafe { OwnedHandle::from_raw_handle(snapshot as _) };
        // SAFETY: THREADENTRY32 contains integer fields; set dwSize before passing the valid zeroed record to Win32.
        let mut entry: THREADENTRY32 = unsafe { zeroed() };
        entry.dwSize = size_of::<THREADENTRY32>() as u32;
        let mut threads = Vec::new();
        let mut more =
            // SAFETY: The snapshot stays open and entry is correctly sized writable storage with dwSize set.
            unsafe { Thread32First(snapshot.as_raw_handle() as HANDLE, &mut entry) } != 0;
        while more {
            if entry.th32OwnerProcessID == pid {
                threads.push(entry.th32ThreadID);
            }
            // SAFETY: The borrowed snapshot is alive and entry is the live writable thread-enumeration record.
            more = unsafe { Thread32Next(snapshot.as_raw_handle() as HANDLE, &mut entry) } != 0;
        }
        let [thread] = threads[..] else {
            return Err(io::Error::other("unexpected suspended thread set"));
        };
        // SAFETY: The thread ID came from enumeration and OpenThread takes only integers.
        let handle = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, thread) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: OpenThread returned a non-null handle with suspend/resume access; it has not been closed.
        let resumed = unsafe { ResumeThread(handle) };
        // SAFETY: The raw thread handle is uniquely owned here and is closed exactly once after ResumeThread.
        unsafe { CloseHandle(handle) };
        if resumed == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    pub fn spawn(command: &mut Command) -> io::Result<(Child, OwnedHandle)> {
        let job = job()?;
        let mut child = command
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .spawn()?;
        // SAFETY: job and the suspended child own live handles until assignment returns.
        let assigned = unsafe {
            AssignProcessToJobObject(
                job.as_raw_handle() as HANDLE,
                child.as_raw_handle() as HANDLE,
            )
        } != 0;
        let started = if assigned {
            resume(child.id())
        } else {
            Err(io::Error::last_os_error())
        };
        if let Err(error) = started {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        Ok((child, job))
    }
    pub fn terminate(job: &OwnedHandle) {
        // SAFETY: The OwnedHandle keeps the job object live throughout this operation.
        unsafe {
            TerminateJobObject(job.as_raw_handle() as HANDLE, 1);
        }
    }
    pub fn share(child: &Child, job: &OwnedHandle) -> io::Result<()> {
        let mut duplicate: HANDLE = null_mut();
        // SAFETY: The live job and child handles stay borrowed and duplicate is writable; the new handle is in the child.
        if unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                job.as_raw_handle() as HANDLE,
                child.as_raw_handle() as HANDLE,
                &mut duplicate,
                0,
                0,
                windows_sys::Win32::Foundation::DUPLICATE_SAME_ACCESS,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[cfg(windows)]
    #[test]
    fn node_runtime_uses_dos_spelling_without_rewriting_unc_or_device_paths() {
        assert_eq!(
            runtime_directory(Path::new(r"\\?\D:\app with spaces\resources")),
            PathBuf::from(r"D:\app with spaces\resources\runtime")
        );
        assert_eq!(
            runtime_directory(Path::new(r"D:\app with spaces\resources")),
            PathBuf::from(r"D:\app with spaces\resources\runtime")
        );
        for path in [r"\\?\UNC\server\share\resources", r"\\.\device\resources"] {
            assert_eq!(
                runtime_directory(Path::new(path)),
                Path::new(path).join("runtime")
            );
        }
    }

    fn wait_until(mut done: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[cfg(unix)]
    fn alive(pid: u32) -> bool {
        // SAFETY: Signal zero queries a PID without delivering a signal; no pointer is passed.
        unsafe { libc::kill(pid as i32, 0) == 0 }
    }
    #[cfg(windows)]
    fn alive(pid: u32) -> bool {
        use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        // SAFETY: OpenProcess receives only the scalar PID and a read-only query access mask.
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        // SAFETY: The successful OpenProcess handle is still live and code is writable u32 storage.
        let ok = unsafe { GetExitCodeProcess(handle, &mut code) } != 0;
        // SAFETY: This test owns the unwrapped process handle and closes it once after the query.
        unsafe { CloseHandle(handle) };
        ok && code == STILL_ACTIVE as u32
    }

    fn parent_of_grandchild(seconds: u32) -> Command {
        #[cfg(unix)]
        {
            let mut command = Command::new("/bin/sh");
            command.args([
                "-c",
                &format!("/bin/sleep 60 & echo $!; /bin/sleep {seconds}"),
            ]);
            command
        }
        #[cfg(windows)]
        {
            let node = std::env::split_paths(&std::env::var_os("PATH").unwrap())
                .map(|dir| dir.join("node.exe"))
                .find(|path| path.is_file())
                .expect("Node on PATH for the synthetic process fixture");
            let mut command = Command::new(node);
            command.args([
                "-e",
                &format!(
                    "const c=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{{}},90000)'],{{stdio:'ignore'}});console.log(c.pid);setTimeout(()=>process.exit(0),{}*1000)",
                    seconds
                ),
            ]);
            command
        }
    }
    fn spawn_with_grandchild(seconds: u32) -> (Tree, u32) {
        use std::io::{BufRead, BufReader};
        let mut command = parent_of_grandchild(seconds);
        command
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        system_environment(&mut command);
        let mut tree = Tree::spawn(&mut command).unwrap();
        let mut line = String::new();
        BufReader::new(tree.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let grandchild = line.trim().parse().unwrap();
        assert!(alive(grandchild));
        (tree, grandchild)
    }
    fn unrelated() -> Child {
        #[cfg(unix)]
        return Command::new("/bin/sleep").arg("60").spawn().unwrap();
        #[cfg(windows)]
        return Command::new("ping.exe")
            .args(["-n", "90", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
    }

    #[test]
    fn kill_stops_child_and_grandchild_but_never_foreign_processes() {
        let mut foreign = unrelated();
        let (mut tree, grandchild) = spawn_with_grandchild(60);
        tree.kill();
        tree.wait().unwrap();
        assert!(wait_until(|| !alive(grandchild)), "grandchild escaped");
        assert!(
            foreign.try_wait().unwrap().is_none(),
            "foreign process touched"
        );
        foreign.kill().unwrap();
        foreign.wait().unwrap();
    }

    #[test]
    fn cancellation_capability_reaches_the_tree_from_another_owner() {
        let (mut tree, grandchild) = spawn_with_grandchild(60);
        let killer = tree.killer();
        std::thread::spawn(move || killer.terminate())
            .join()
            .unwrap();
        tree.wait().unwrap();
        #[cfg(unix)]
        tree.kill();
        assert!(wait_until(|| !alive(grandchild)));
    }

    #[cfg(windows)]
    #[test]
    fn windows_host_loss_closes_the_job_unless_the_child_shares_ownership() {
        let (tree, grandchild) = spawn_with_grandchild(60);
        let pid = tree.id();
        drop(tree);
        assert!(wait_until(|| !alive(pid) && !alive(grandchild)));
        let (tree, grandchild) = spawn_with_grandchild(3);
        tree.share_ownership_with_child().unwrap();
        let pid = tree.id();
        drop(tree);
        std::thread::sleep(Duration::from_millis(500));
        assert!(
            alive(grandchild),
            "shared job must survive host handle loss"
        );
        assert!(wait_until(|| !alive(pid) && !alive(grandchild)));
    }

    #[test]
    fn search_path_never_includes_user_directories() {
        let path = search_path("/usr/bin:/bin");
        if cfg!(unix) {
            assert_eq!(path, "/usr/bin:/bin");
        } else {
            let text = path.to_string_lossy().to_ascii_lowercase();
            assert!(text.ends_with("windows") || text.contains("system32"));
            assert!(!text.contains("users"));
        }
        assert!(node(Path::new("/r")).ends_with(if cfg!(windows) { "node.exe" } else { "node" }));
    }
}

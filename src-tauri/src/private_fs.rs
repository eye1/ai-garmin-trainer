use std::ffi::OsStr;
use std::fs::File;
use std::io;
use std::path::{Component, Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FileId {
    pub volume: u64,
    pub file: u128,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    File,
    Directory,
    Other,
}

#[derive(Clone, Debug)]
pub struct Meta {
    pub id: FileId,
    pub kind: Kind,
    pub links: u64,
    pub len: u64,
    pub owned: bool,
    pub restricted: bool,
    pub exact: bool,
    pub ancestor_safe: bool,
    stamp: [i64; 4],
}

impl Meta {
    pub fn private_file(&self) -> bool {
        self.kind == Kind::File && self.links == 1 && self.owned && self.restricted
    }
    pub fn private_dir(&self) -> bool {
        self.kind == Kind::Directory && self.owned && self.restricted
    }
    pub fn revision(&self) -> String {
        format!(
            "{}-{}-{}-{}-{}-{}-{}",
            self.id.volume,
            self.id.file,
            self.len,
            self.stamp[0],
            self.stamp[1],
            self.stamp[2],
            self.stamp[3]
        )
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Walk {
    Alias,
    Create,
    Missing,
    Unsafe,
}

pub struct Access {
    pub kind: Kind,
    pub owned: bool,
    pub restricted: bool,
}

pub use os::{
    access, create_at, create_dir_at, create_private_dir, exists_at, id, meta, open_at,
    open_dir_at, path_meta, remove_at, rename_at, sync_dir, try_lock, unlock, Lock,
};

pub fn walk(path: &Path, create: bool) -> Result<File, Walk> {
    if !path.is_absolute() || path.as_os_str().len() > 4096 || !os::local_form(path) {
        return Err(Walk::Alias);
    }
    let mut current: Option<File> = None;
    for component in path.components() {
        match component {
            Component::Prefix(_) | Component::RootDir => {
                if current.is_none() {
                    current = Some(os::root(path).map_err(|_| Walk::Missing)?);
                }
            }
            Component::Normal(part) => {
                if !valid_name(part) {
                    return Err(Walk::Alias);
                }
                let parent = current.as_ref().ok_or(Walk::Alias)?;
                let mut next = open_dir_at(parent, part);
                if create && matches!(&next, Err(error) if error.kind() == io::ErrorKind::NotFound)
                {
                    create_dir_at(parent, part).map_err(|_| Walk::Create)?;
                    next = open_dir_at(parent, part);
                }
                let next = next.map_err(|_| Walk::Missing)?;
                if !meta(&next).map(|m| m.ancestor_safe).unwrap_or(false) {
                    return Err(Walk::Unsafe);
                }
                current = Some(next);
            }
            Component::CurDir | Component::ParentDir => return Err(Walk::Alias),
        }
    }
    current.ok_or(Walk::Alias)
}

pub fn canonical(path: &Path) -> bool {
    os::local_form(path) && os::canonical(path)
}

pub fn same_object(path: &Path, held: &File) -> bool {
    match (path_meta(path), id(held)) {
        (Ok(current), Ok(held)) => current.id == held,
        _ => false,
    }
}

pub fn valid_name(name: &OsStr) -> bool {
    let Some(text) = name.to_str() else {
        return cfg!(unix) && !name.is_empty() && !name.as_encoded_bytes().contains(&0);
    };
    if text.is_empty() || text == "." || text == ".." || text.contains(['/', '\0']) {
        return false;
    }
    if cfg!(windows) {
        if text.len() > 255
            || text.ends_with(['.', ' '])
            || text
                .chars()
                .any(|c| (c as u32) < 32 || "<>:\"\\|?*".contains(c))
        {
            return false;
        }
        let stem = text
            .split('.')
            .next()
            .unwrap_or_default()
            .trim_end()
            .to_ascii_uppercase();
        let device = matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && stem
                .chars()
                .nth(3)
                .is_some_and(|c| c.is_ascii_digit() || "¹²³".contains(c)));
        if device {
            return false;
        }
    }
    true
}

pub fn create_private_file(path: &Path) -> io::Result<File> {
    let refused = || io::Error::new(io::ErrorKind::PermissionDenied, "unsafe parent");
    let parent = walk(path.parent().ok_or_else(refused)?, false).map_err(|_| refused())?;
    let name = path
        .file_name()
        .filter(|n| valid_name(n))
        .ok_or_else(refused)?;
    create_at(&parent, name)
}

#[cfg(unix)]
mod os {
    use super::{Access, FileId, Kind, Meta};
    use std::ffi::{CString, OsStr};
    use std::fs::{self, File};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::MetadataExt;
    use std::path::Path;

    fn c(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput.into())
    }
    fn opened(fd: i32) -> io::Result<File> {
        if fd < 0 {
            Err(io::Error::last_os_error())
        } else {
            // SAFETY: The callers pass fresh openat results; a nonnegative fd transfers to this sole File owner.
            Ok(unsafe { File::from_raw_fd(fd) })
        }
    }
    fn me() -> u32 {
        // SAFETY: getuid reads the current process identity and takes no pointer arguments.
        unsafe { libc::getuid() }
    }
    fn from_std(m: &fs::Metadata) -> Meta {
        let kind = if m.file_type().is_file() {
            Kind::File
        } else if m.file_type().is_dir() {
            Kind::Directory
        } else {
            Kind::Other
        };
        let sticky = m.uid() == 0 && m.mode() & u32::from(libc::S_ISVTX) != 0;
        Meta {
            id: FileId {
                volume: m.dev(),
                file: u128::from(m.ino()),
            },
            kind,
            links: m.nlink(),
            len: m.len(),
            owned: m.uid() == me(),
            restricted: m.mode() & 0o077 == 0,
            exact: m.mode() & 0o777
                == if kind == Kind::Directory {
                    0o700
                } else {
                    0o600
                },
            ancestor_safe: (m.uid() == 0 || m.uid() == me()) && (m.mode() & 0o022 == 0 || sticky),
            stamp: [m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec()],
        }
    }
    pub fn meta(file: &File) -> io::Result<Meta> {
        file.metadata().map(|m| from_std(&m))
    }
    pub fn id(file: &File) -> io::Result<FileId> {
        meta(file).map(|m| m.id)
    }
    pub fn path_meta(path: &Path) -> io::Result<Meta> {
        fs::symlink_metadata(path).map(|m| from_std(&m))
    }
    pub fn access(path: &Path) -> io::Result<Access> {
        path_meta(path).map(|m| Access {
            kind: m.kind,
            owned: m.owned,
            restricted: m.restricted,
        })
    }
    pub fn create_private_dir(path: &Path) -> io::Result<()> {
        use std::os::unix::fs::DirBuilderExt;
        fs::DirBuilder::new().mode(0o700).create(path)
    }
    pub(super) fn local_form(_path: &Path) -> bool {
        true
    }
    pub(super) fn canonical(path: &Path) -> bool {
        fs::canonicalize(path).ok().as_deref() == Some(path)
    }
    pub(super) fn root(_path: &Path) -> io::Result<File> {
        File::open("/")
    }
    pub fn open_dir_at(dir: &File, name: &OsStr) -> io::Result<File> {
        let name = c(name)?;
        // SAFETY: The borrowed directory fd and terminated CString are live through openat; no mode is required.
        opened(unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        })
    }
    pub fn create_dir_at(dir: &File, name: &OsStr) -> io::Result<()> {
        let name = c(name)?;
        // SAFETY: The borrowed directory fd and terminated component live through mkdirat; the mode is valid.
        if unsafe { libc::mkdirat(dir.as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    pub fn open_at(dir: &File, name: &OsStr) -> io::Result<File> {
        let name = c(name)?;
        // SAFETY: The directory fd and CString are borrowed for this call; read-only openat takes no mode.
        opened(unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        })
    }
    pub fn create_at(dir: &File, name: &OsStr) -> io::Result<File> {
        let name = c(name)?;
        // SAFETY: The fd and terminated CString live through openat, and O_CREAT is paired with an explicit mode.
        opened(unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        })
    }
    pub fn exists_at(dir: &File, name: &OsStr) -> io::Result<bool> {
        let name = c(name)?;
        let mut meta = std::mem::MaybeUninit::<libc::stat>::uninit();
        // SAFETY: The fd/CString remain live and meta gives fstatat a writable, aligned stat slot.
        if unsafe {
            libc::fstatat(
                dir.as_raw_fd(),
                name.as_ptr(),
                meta.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } == 0
        {
            return Ok(true);
        }
        match io::Error::last_os_error() {
            error if error.kind() == io::ErrorKind::NotFound => Ok(false),
            error => Err(error),
        }
    }
    pub fn rename_at(
        dir: &File,
        from: &OsStr,
        _source: &File,
        to: &OsStr,
        replace: bool,
    ) -> io::Result<()> {
        let (from, to) = (c(from)?, c(to)?);
        // SAFETY: Both CStrings remain terminated and live; the pinned directory fd is held for both path arguments.
        if unsafe {
            libc::renameatx_np(
                dir.as_raw_fd(),
                from.as_ptr(),
                dir.as_raw_fd(),
                to.as_ptr(),
                if replace { 0 } else { libc::RENAME_EXCL },
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    pub fn remove_at(dir: &File, name: &OsStr, expected: &File) -> io::Result<()> {
        if id(&open_at(dir, name)?)? != id(expected)? {
            return Err(io::ErrorKind::Other.into());
        }
        let name = c(name)?;
        // SAFETY: The directory remains pinned, and name is a terminated CString live through unlinkat.
        if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    pub fn sync_dir(dir: &File) -> bool {
        dir.sync_all().is_ok()
    }
    pub struct Lock(());
    pub fn try_lock(dir: &File) -> Option<Lock> {
        // SAFETY: dir holds the live descriptor through the nonblocking exclusive flock call.
        (unsafe { libc::flock(dir.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0)
            .then_some(Lock(()))
    }
    pub fn unlock(dir: &File) {
        // SAFETY: The live borrowed fd is the same directory descriptor used to acquire the flock.
        unsafe {
            libc::flock(dir.as_raw_fd(), libc::LOCK_UN);
        }
    }
}

#[cfg(windows)]
mod os {
    use super::{Access, FileId, Kind, Meta};
    use std::ffi::{c_void, OsStr};
    use std::fs::File;
    use std::io;
    use std::mem::{offset_of, size_of, zeroed};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::{Component, Path, Prefix};
    use std::ptr::{null, null_mut};
    use std::sync::OnceLock;
    use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
    use windows_sys::Wdk::Storage::FileSystem::{
        FileDispositionInformationEx, FileRenameInformationEx, NtCreateFile, NtSetInformationFile,
        FILE_CREATE, FILE_DIRECTORY_FILE, FILE_DISPOSITION_DELETE, FILE_DISPOSITION_INFORMATION_EX,
        FILE_DISPOSITION_POSIX_SEMANTICS, FILE_NON_DIRECTORY_FILE, FILE_OPEN,
        FILE_OPEN_REPARSE_POINT, FILE_RENAME_INFORMATION, FILE_SYNCHRONOUS_IO_NONALERT,
    };
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, RtlNtStatusToDosError, ERROR_ALREADY_EXISTS,
        GENERIC_ALL, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
        OBJ_CASE_INSENSITIVE, UNICODE_STRING,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        ConvertStringSidToSidW, GetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows_sys::Win32::Security::{
        AclSizeInformation, CreateWellKnownSid, EqualSid, GetAce, GetAclInformation, GetLengthSid,
        GetTokenInformation, TokenOwner, TokenUser, WinBuiltinAdministratorsSid, WinLocalSystemSid,
        ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, ACL_SIZE_INFORMATION, DACL_SECURITY_INFORMATION,
        INHERIT_ONLY_ACE, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
        SECURITY_ATTRIBUTES, SID, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateDirectoryW, CreateFileW, FileBasicInfo, FileIdInfo, FlushFileBuffers, GetDriveTypeW,
        GetFileInformationByHandle, GetFileInformationByHandleEx, GetFileType,
        BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ADD_FILE, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO, FILE_DELETE_CHILD,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO,
        FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, FILE_TRAVERSE, FILE_TYPE_DISK, OPEN_EXISTING, READ_CONTROL, SYNCHRONIZE,
        WRITE_DAC, WRITE_OWNER,
    };
    use windows_sys::Win32::System::SystemServices::{
        ACCESS_ALLOWED_ACE_TYPE, ACCESS_DENIED_ACE_TYPE, SID_MAX_SUB_AUTHORITIES, SID_REVISION,
    };
    use windows_sys::Win32::System::Threading::{
        CreateMutexW, GetCurrentProcess, OpenProcessToken,
    };
    use windows_sys::Win32::System::WindowsProgramming::{
        DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE, FILE_RENAME_FLAG_POSIX_SEMANTICS,
        FILE_RENAME_FLAG_REPLACE_IF_EXISTS,
    };
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    const DIR_ACCESS: u32 =
        FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE;
    const REPLACE_RIGHTS: u32 = DELETE
        | FILE_DELETE_CHILD
        | WRITE_DAC
        | WRITE_OWNER
        | GENERIC_ALL
        | GENERIC_WRITE
        | 0x0200_0000;
    const TRUSTED_INSTALLER: &str =
        "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";

    fn wide(text: &OsStr) -> Vec<u16> {
        text.encode_wide().chain(Some(0)).collect()
    }
    fn os_error(status: i32) -> io::Error {
        // SAFETY: RtlNtStatusToDosError accepts the integer NTSTATUS value and retains no references.
        io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(status) } as i32)
    }
    fn handle(file: &File) -> HANDLE {
        file.as_raw_handle() as HANDLE
    }

    struct Sids {
        user: Vec<u8>,
        owner: Vec<u8>,
        system: Vec<u8>,
        admins: Vec<u8>,
        installer: Vec<u8>,
        user_sddl: String,
    }
    fn copy_sid(sid: PSID) -> Vec<u8> {
        // SAFETY: Callers pass live, valid token or Windows-allocated SIDs while their backing buffers are held.
        let length = unsafe { GetLengthSid(sid) } as usize;
        // SAFETY: GetLengthSid sizes the initialized SID bytes; the backing allocation lives through the copy.
        unsafe { std::slice::from_raw_parts(sid as *const u8, length) }.to_vec()
    }
    fn token_sid(class: i32) -> Option<Vec<u8>> {
        // SAFETY: The token query fills aligned, bounded storage; copy its class-specific SID before releasing the buffer.
        unsafe {
            let mut token: HANDLE = null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return None;
            }
            let token = OwnedHandle::from_raw_handle(token as _);
            let mut length = 0u32;
            GetTokenInformation(
                token.as_raw_handle() as HANDLE,
                class,
                null_mut(),
                0,
                &mut length,
            );
            let mut buffer = vec![0u64; (length as usize).div_ceil(8) + 1];
            if GetTokenInformation(
                token.as_raw_handle() as HANDLE,
                class,
                buffer.as_mut_ptr() as *mut c_void,
                (buffer.len() * 8) as u32,
                &mut length,
            ) == 0
            {
                return None;
            }
            let sid = if class == TokenUser {
                (*(buffer.as_ptr() as *const TOKEN_USER)).User.Sid
            } else {
                (*(buffer.as_ptr() as *const TOKEN_OWNER)).Owner
            };
            Some(copy_sid(sid))
        }
    }
    fn well_known(kind: i32) -> Option<Vec<u8>> {
        let mut buffer = vec![0u8; 68];
        let mut length = buffer.len() as u32;
        // SAFETY: The writable SID buffer and its initialized in/out byte count live through the call; no domain SID is supplied.
        (unsafe { CreateWellKnownSid(kind, null_mut(), buffer.as_mut_ptr() as PSID, &mut length) }
            != 0)
            .then(|| {
                buffer.truncate(length as usize);
                buffer
            })
    }
    fn string_sid(text: &str) -> Option<Vec<u8>> {
        let mut sid: PSID = null_mut();
        // SAFETY: The temporary wide SID string is NUL-terminated and the out slot is writable for the call.
        if unsafe { ConvertStringSidToSidW(wide(OsStr::new(text)).as_ptr(), &mut sid) } == 0 {
            return None;
        }
        let copied = copy_sid(sid);
        // SAFETY: Conversion allocated this SID via LocalAlloc; the copy owns its bytes and the original is freed once.
        unsafe { LocalFree(sid as _) };
        Some(copied)
    }
    fn sid_text(sid: &[u8]) -> Option<String> {
        let mut text: *mut u16 = null_mut();
        // SAFETY: sid holds a full validated SID, and text is a writable output slot for the allocated wide string.
        if unsafe { ConvertSidToStringSidW(sid.as_ptr() as PSID, &mut text) } == 0 {
            return None;
        }
        // SAFETY: Successful conversion returned a live NUL-terminated UTF-16 allocation; scanning stops at the terminator.
        let length = (0..).take_while(|&i| unsafe { *text.add(i) } != 0).count();
        // SAFETY: The initialized wide-string prefix was measured above and remains live through the UTF-16 copy.
        let value = String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) }).ok();
        // SAFETY: The converted string is a Windows LocalAlloc result; no borrow to it survives the copy.
        unsafe { LocalFree(text as _) };
        value
    }
    fn sids() -> Option<&'static Sids> {
        static SIDS: OnceLock<Option<Sids>> = OnceLock::new();
        SIDS.get_or_init(|| {
            let user = token_sid(TokenUser)?;
            Some(Sids {
                user_sddl: sid_text(&user)?,
                owner: token_sid(TokenOwner)?,
                system: well_known(WinLocalSystemSid)?,
                admins: well_known(WinBuiltinAdministratorsSid)?,
                installer: string_sid(TRUSTED_INSTALLER)?,
                user,
            })
        })
        .as_ref()
    }
    fn equal(sid: PSID, expected: &[u8]) -> bool {
        // SAFETY: GetSecurityInfo's live descriptor owns the owner SID; expected owns a complete comparison SID.
        unsafe { EqualSid(sid, expected.as_ptr() as PSID) != 0 }
    }

    fn allowed_ace_payload(bytes: &[u8]) -> Option<(u32, &[u8])> {
        let sid_at = offset_of!(ACCESS_ALLOWED_ACE, SidStart);
        let mask = u32::from_ne_bytes(
            bytes
                .get(offset_of!(ACCESS_ALLOWED_ACE, Mask)..sid_at)?
                .try_into()
                .ok()?,
        );
        let sid = bytes.get(sid_at..)?;
        let revision = u32::from(*sid.get(offset_of!(SID, Revision))?);
        let count = u32::from(*sid.get(offset_of!(SID, SubAuthorityCount))?);
        if revision != SID_REVISION || count > SID_MAX_SUB_AUTHORITIES {
            return None;
        }
        let length = offset_of!(SID, SubAuthority) + count as usize * size_of::<u32>();
        Some((mask, sid.get(..length)?))
    }

    fn security(object: HANDLE) -> (bool, bool, bool) {
        let Some(sids) = sids() else {
            return (false, false, false);
        };
        let (mut owner, mut dacl, mut descriptor): (PSID, *mut ACL, PSECURITY_DESCRIPTOR) =
            (null_mut(), null_mut(), null_mut());
        // SAFETY: object is borrowed from a live File; the requested output slots are writable and unused slots are null.
        if unsafe {
            GetSecurityInfo(
                object,
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                &mut dacl,
                null_mut(),
                &mut descriptor,
            )
        } != 0
        {
            return (false, false, false);
        }
        let result = (|| {
            let owned = equal(owner, &sids.user) || equal(owner, &sids.owner);
            let trusted_owner = owned
                || equal(owner, &sids.system)
                || equal(owner, &sids.admins)
                || equal(owner, &sids.installer);
            if dacl.is_null() {
                return (owned, false, false);
            }
            // SAFETY: ACL_SIZE_INFORMATION contains only integer fields, for which zero is valid.
            let mut size: ACL_SIZE_INFORMATION = unsafe { zeroed() };
            // SAFETY: dacl is a checked non-null ACL in the live descriptor; size is aligned storage of the exact API size.
            if unsafe {
                GetAclInformation(
                    dacl,
                    &mut size as *mut _ as *mut c_void,
                    size_of::<ACL_SIZE_INFORMATION>() as u32,
                    AclSizeInformation,
                )
            } == 0
            {
                return (owned, false, false);
            }
            let (mut restricted, mut ancestor) = (true, trusted_owner);
            for index in 0..size.AceCount {
                let mut ace: *mut c_void = null_mut();
                // SAFETY: The descriptor keeps dacl alive, index is below AceCount, and ace is a writable out pointer.
                if unsafe { GetAce(dacl, index, &mut ace) } == 0 {
                    return (owned, false, false);
                }
                let Some(remaining) = (ace as usize)
                    .checked_sub(dacl as usize)
                    .filter(|&offset| offset >= size_of::<ACL>())
                    .and_then(|offset| (size.AclBytesInUse as usize).checked_sub(offset))
                    .filter(|&bytes| bytes >= size_of::<ACE_HEADER>())
                else {
                    return (owned, false, false);
                };
                // SAFETY: GetAce points into the live descriptor's ACL. The checked used range covers the integer-only header.
                let header = unsafe { ace.cast::<ACE_HEADER>().read_unaligned() };
                let length = usize::from(header.AceSize);
                if !(size_of::<ACE_HEADER>()..=remaining).contains(&length) {
                    return (owned, false, false);
                }
                if u32::from(header.AceFlags) & INHERIT_ONLY_ACE != 0 {
                    continue;
                }
                match u32::from(header.AceType) {
                    ACCESS_DENIED_ACE_TYPE => {}
                    ACCESS_ALLOWED_ACE_TYPE => {
                        // SAFETY: The initialized entry lies wholly within the live ACL's used range, and the slice cannot outlive it.
                        let bytes = unsafe { std::slice::from_raw_parts(ace.cast::<u8>(), length) };
                        let Some((mask, sid)) = allowed_ace_payload(bytes) else {
                            return (owned, false, false);
                        };
                        let private = [
                            sids.user.as_slice(),
                            &sids.owner,
                            &sids.system,
                            &sids.admins,
                        ]
                        .contains(&sid);
                        restricted &= private;
                        if !private
                            && sid != sids.installer.as_slice()
                            && mask & REPLACE_RIGHTS != 0
                        {
                            ancestor = false;
                        }
                    }
                    _ => {
                        restricted = false;
                        ancestor = false;
                    }
                }
            }
            (owned, restricted, ancestor)
        })();
        // SAFETY: GetSecurityInfo allocated the descriptor for LocalFree; all ACE and SID borrows have ended.
        unsafe { LocalFree(descriptor as _) };
        result
    }

    pub fn id(file: &File) -> io::Result<FileId> {
        // SAFETY: FILE_ID_INFO contains an integer and a byte array, both valid in the zero state.
        let mut info: FILE_ID_INFO = unsafe { zeroed() };
        // SAFETY: The File keeps its handle alive and info is an aligned output buffer of exactly FILE_ID_INFO size.
        if unsafe {
            GetFileInformationByHandleEx(
                handle(file),
                FileIdInfo,
                &mut info as *mut _ as *mut c_void,
                size_of::<FILE_ID_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(FileId {
            volume: info.VolumeSerialNumber,
            file: u128::from_le_bytes(info.FileId.Identifier),
        })
    }
    fn information(object: HANDLE) -> io::Result<BY_HANDLE_FILE_INFORMATION> {
        // SAFETY: BY_HANDLE_FILE_INFORMATION has only integer scalars and integer FILETIME fields.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { zeroed() };
        // SAFETY: Callers hold the handle's File, and info is writable storage for the full record.
        if unsafe { GetFileInformationByHandle(object, &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info)
    }
    fn kind(object: HANDLE, info: &BY_HANDLE_FILE_INFORMATION) -> Kind {
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            Kind::Other
        } else if info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
            Kind::Directory
        // SAFETY: Callers hold the handle's File throughout this handle-only query.
        } else if unsafe { GetFileType(object) } == FILE_TYPE_DISK {
            Kind::File
        } else {
            Kind::Other
        }
    }
    pub fn meta(file: &File) -> io::Result<Meta> {
        let object = handle(file);
        let info = information(object)?;
        // SAFETY: FILE_BASIC_INFO contains only integer timestamps and flags, all valid when zeroed.
        let mut basic: FILE_BASIC_INFO = unsafe { zeroed() };
        // SAFETY: The borrowed handle stays live and the exact-size aligned FILE_BASIC_INFO output is valid through this query.
        if unsafe {
            GetFileInformationByHandleEx(
                object,
                FileBasicInfo,
                &mut basic as *mut _ as *mut c_void,
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let kind = kind(object, &info);
        let (owned, restricted, ancestor_safe) = security(object);
        Ok(Meta {
            id: id(file)?,
            kind,
            links: u64::from(info.nNumberOfLinks),
            len: (u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow),
            owned,
            restricted,
            exact: restricted,
            ancestor_safe: ancestor_safe && kind != Kind::Other,
            stamp: [basic.LastWriteTime, 0, basic.ChangeTime, 0],
        })
    }
    fn verbatim(path: &Path) -> Vec<u16> {
        let mut text = std::ffi::OsString::from(r"\\?\");
        text.push(path.as_os_str());
        wide(&text)
    }
    pub fn path_meta(path: &Path) -> io::Result<Meta> {
        meta(&open_path(path)?)
    }
    pub fn access(path: &Path) -> io::Result<Access> {
        let file = open_path(path)?;
        let object = handle(&file);
        let kind = kind(object, &information(object)?);
        let (owned, restricted, _) = security(object);
        Ok(Access {
            kind,
            owned,
            restricted,
        })
    }
    pub fn create_private_dir(path: &Path) -> io::Result<()> {
        if !local_form(path) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let descriptor = private_descriptor(true)?;
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: 0,
        };
        // SAFETY: The NUL-terminated path, attributes and their descriptor stay live through the call.
        if unsafe { CreateDirectoryW(verbatim(path).as_ptr(), &attributes) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    fn open_path(path: &Path) -> io::Result<File> {
        if !local_form(path) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        // SAFETY: The temporary verbatim path is NUL-terminated; optional pointers are null and not dereferenced.
        let object = unsafe {
            CreateFileW(
                verbatim(path).as_ptr(),
                FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE,
                SHARE_ALL,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                null_mut(),
            )
        };
        if object == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: CreateFileW succeeded, yielding a new handle owned exclusively by the returned File.
        Ok(unsafe { File::from_raw_handle(object as _) })
    }
    pub(super) fn local_form(path: &Path) -> bool {
        let Some(text) = path.to_str() else {
            return false;
        };
        let mut components = path.components();
        let drive = match components.next() {
            Some(Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::Disk(letter) => letter,
                _ => return false,
            },
            _ => return false,
        };
        if text.contains('/')
            || components.next() != Some(Component::RootDir)
            || !components.all(|c| matches!(c, Component::Normal(name) if super::valid_name(name)))
        {
            return false;
        }
        let root = format!("{}:\\", char::from(drive));
        matches!(
            // SAFETY: The wide drive-root string includes its NUL terminator and lives through GetDriveTypeW.
            unsafe { GetDriveTypeW(wide(OsStr::new(&root)).as_ptr()) },
            DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_RAMDISK
        )
    }
    pub(super) fn canonical(path: &Path) -> bool {
        std::fs::canonicalize(path)
            .ok()
            .and_then(|full| full.to_str().map(str::to_owned))
            .is_some_and(|full| full.strip_prefix(r"\\?\") == path.to_str())
    }
    pub(super) fn root(path: &Path) -> io::Result<File> {
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let root = format!(r"\\?\{}:\", char::from(letter));
        // SAFETY: The temporary NUL-terminated drive root is live for CreateFileW; optional pointers are null.
        let object = unsafe {
            CreateFileW(
                wide(OsStr::new(&root)).as_ptr(),
                DIR_ACCESS,
                SHARE_ALL,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS,
                null_mut(),
            )
        };
        if object == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: The failure sentinel was checked, and this File takes the only ownership of the new root handle.
        Ok(unsafe { File::from_raw_handle(object as _) })
    }

    struct Descriptor(PSECURITY_DESCRIPTOR);
    impl Drop for Descriptor {
        fn drop(&mut self) {
            // SAFETY: Descriptor uniquely owns the LocalAlloc result of security-descriptor conversion.
            unsafe { LocalFree(self.0 as _) };
        }
    }
    fn private_descriptor(directory: bool) -> io::Result<Descriptor> {
        let user = &sids().ok_or(io::ErrorKind::PermissionDenied)?.user_sddl;
        let inherit = if directory { "OICI" } else { "" };
        let text = format!("O:{user}D:P(A;{inherit};FA;;;{user})(A;{inherit};FA;;;SY)");
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        // SAFETY: The SDDL scratch string is NUL-terminated and descriptor is a writable result slot.
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                wide(OsStr::new(&text)).as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                null_mut(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Descriptor(descriptor))
    }

    #[allow(clippy::too_many_arguments)]
    fn nt_open(
        root: &File,
        name: &OsStr,
        access: u32,
        disposition: u32,
        options: u32,
        descriptor: Option<&Descriptor>,
    ) -> io::Result<File> {
        if !name.is_empty() && !super::valid_name(name) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut units: Vec<u16> = name.encode_wide().collect();
        let bytes = u16::try_from(units.len() * 2).map_err(|_| io::ErrorKind::InvalidInput)?;
        let object_name = UNICODE_STRING {
            Length: bytes,
            MaximumLength: bytes,
            Buffer: units.as_mut_ptr(),
        };
        let attributes = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: handle(root),
            ObjectName: &object_name,
            Attributes: OBJ_CASE_INSENSITIVE,
            SecurityDescriptor: descriptor.map(|d| d.0 as *const _).unwrap_or(null()),
            SecurityQualityOfService: null(),
        };
        let mut object: HANDLE = null_mut();
        // SAFETY: The status union and Information word permit an all-zero initial representation.
        let mut status: IO_STATUS_BLOCK = unsafe { zeroed() };
        // SAFETY: Name units, object attributes, optional descriptor and outputs stay live during the synchronous call.
        let result = unsafe {
            NtCreateFile(
                &mut object,
                access,
                &attributes,
                &mut status,
                null(),
                FILE_ATTRIBUTE_NORMAL,
                SHARE_ALL,
                disposition,
                options | FILE_SYNCHRONOUS_IO_NONALERT,
                null(),
                0,
            )
        };
        if result < 0 {
            return Err(os_error(result));
        }
        // SAFETY: Successful NtCreateFile supplied a fresh handle; all subsequent closes belong to the returned File.
        Ok(unsafe { File::from_raw_handle(object as _) })
    }
    fn not_link(file: File, directory: bool) -> io::Result<File> {
        // SAFETY: All fields of this Win32 info struct are integer or integer-based FILETIME values.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { zeroed() };
        // SAFETY: The File keeps the kernel handle live and info is correctly typed writable output.
        if unsafe { GetFileInformationByHandle(handle(&file), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
        {
            return Err(io::Error::other("link or wrong object type"));
        }
        Ok(file)
    }
    pub fn open_dir_at(dir: &File, name: &OsStr) -> io::Result<File> {
        not_link(
            nt_open(
                dir,
                name,
                DIR_ACCESS,
                FILE_OPEN,
                FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT,
                None,
            )?,
            true,
        )
    }
    pub fn create_dir_at(dir: &File, name: &OsStr) -> io::Result<()> {
        nt_open(
            dir,
            name,
            FILE_LIST_DIRECTORY | SYNCHRONIZE,
            FILE_CREATE,
            FILE_DIRECTORY_FILE,
            Some(&private_descriptor(true)?),
        )
        .map(drop)
    }
    pub fn open_at(dir: &File, name: &OsStr) -> io::Result<File> {
        nt_open(
            dir,
            name,
            GENERIC_READ | FILE_READ_ATTRIBUTES | READ_CONTROL | SYNCHRONIZE,
            FILE_OPEN,
            FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT,
            None,
        )
    }
    pub fn create_at(dir: &File, name: &OsStr) -> io::Result<File> {
        nt_open(
            dir,
            name,
            GENERIC_READ | GENERIC_WRITE | READ_CONTROL | SYNCHRONIZE,
            FILE_CREATE,
            FILE_NON_DIRECTORY_FILE,
            Some(&private_descriptor(false)?),
        )
    }
    pub fn exists_at(dir: &File, name: &OsStr) -> io::Result<bool> {
        match nt_open(
            dir,
            name,
            FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            FILE_OPEN,
            FILE_OPEN_REPARSE_POINT,
            None,
        ) {
            Ok(_) => Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }
    pub fn rename_at(
        dir: &File,
        from: &OsStr,
        source: &File,
        to: &OsStr,
        replace: bool,
    ) -> io::Result<()> {
        if !super::valid_name(to) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let moving = nt_open(
            dir,
            from,
            DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            FILE_OPEN,
            FILE_OPEN_REPARSE_POINT,
            None,
        )?;
        if id(&moving)? != id(source)? {
            return Err(io::Error::other("rename source identity changed"));
        }
        let units: Vec<u16> = to.encode_wide().collect();
        let offset = std::mem::offset_of!(FILE_RENAME_INFORMATION, FileName);
        let length = offset + units.len() * 2;
        let mut buffer = vec![0u64; length.div_ceil(8) + 1];
        // SAFETY: The u64 backing buffer aligns the fixed header and covers the UTF-16 tail; the source units do not alias it.
        unsafe {
            let info = buffer.as_mut_ptr() as *mut FILE_RENAME_INFORMATION;
            (*info).Anonymous.Flags = FILE_RENAME_FLAG_POSIX_SEMANTICS
                | if replace {
                    FILE_RENAME_FLAG_REPLACE_IF_EXISTS
                } else {
                    0
                };
            (*info).RootDirectory = handle(dir);
            (*info).FileNameLength = (units.len() * 2) as u32;
            std::ptr::copy_nonoverlapping(
                units.as_ptr(),
                (buffer.as_mut_ptr() as *mut u8).add(offset) as *mut u16,
                units.len(),
            );
        }
        // SAFETY: IO_STATUS_BLOCK permits zero for the status union and integer Information value.
        let mut status: IO_STATUS_BLOCK = unsafe { zeroed() };
        // SAFETY: The source and root handles and exact-length aligned rename record are live through the call.
        let result = unsafe {
            NtSetInformationFile(
                handle(&moving),
                &mut status,
                buffer.as_ptr() as *const c_void,
                length as u32,
                FileRenameInformationEx,
            )
        };
        if result < 0 {
            return Err(os_error(result));
        }
        Ok(())
    }
    pub fn remove_at(dir: &File, name: &OsStr, expected: &File) -> io::Result<()> {
        let target = nt_open(
            dir,
            name,
            DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
            FILE_OPEN,
            FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT,
            None,
        )?;
        if id(&target)? != id(expected)? {
            return Err(io::ErrorKind::Other.into());
        }
        let info = FILE_DISPOSITION_INFORMATION_EX {
            Flags: FILE_DISPOSITION_DELETE | FILE_DISPOSITION_POSIX_SEMANTICS,
        };
        // SAFETY: The status union and its integer Information field have a valid zero representation.
        let mut status: IO_STATUS_BLOCK = unsafe { zeroed() };
        // SAFETY: The opened target handle remains live and the API reads a fully initialized disposition record.
        let result = unsafe {
            NtSetInformationFile(
                handle(&target),
                &mut status,
                &info as *const _ as *const c_void,
                size_of::<FILE_DISPOSITION_INFORMATION_EX>() as u32,
                FileDispositionInformationEx,
            )
        };
        if result < 0 {
            return Err(os_error(result));
        }
        Ok(())
    }
    pub fn sync_dir(dir: &File) -> bool {
        nt_open(
            dir,
            OsStr::new(""),
            FILE_ADD_FILE | SYNCHRONIZE,
            FILE_OPEN,
            FILE_DIRECTORY_FILE,
            None,
        )
        // SAFETY: The closure owns the live directory File for the duration of FlushFileBuffers.
        .map(|writable| unsafe { FlushFileBuffers(handle(&writable)) } != 0)
        .unwrap_or(false)
    }
    pub struct Lock(#[allow(dead_code)] OwnedHandle);
    pub fn try_lock(dir: &File) -> Option<Lock> {
        let identity = id(dir).ok()?;
        let user = &sids()?.user_sddl;
        let name = format!(
            "Local\\garmin-trainer-private-{:016x}-{:032x}",
            identity.volume, identity.file
        );
        let descriptor = {
            let text = format!("D:P(A;;GA;;;{user})");
            let mut value: PSECURITY_DESCRIPTOR = null_mut();
            // SAFETY: The temporary NUL-terminated SDDL is live for conversion and value is a writable output slot.
            if unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    wide(OsStr::new(&text)).as_ptr(),
                    SDDL_REVISION_1,
                    &mut value,
                    null_mut(),
                )
            } == 0
            {
                return None;
            }
            Descriptor(value)
        };
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: descriptor.0,
            bInheritHandle: 0,
        };
        // SAFETY: The initialized attributes borrow a live security descriptor; the mutex name is NUL-terminated.
        let object = unsafe { CreateMutexW(&attributes, 0, wide(OsStr::new(&name)).as_ptr()) };
        // SAFETY: GetLastError reads this thread’s status immediately after CreateMutexW, without pointer arguments.
        let existed = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
        if object.is_null() {
            return None;
        }
        if existed {
            // SAFETY: CreateMutexW returned a non-null handle for the existing mutex; no RAII owner took it.
            unsafe { CloseHandle(object) };
            return None;
        }
        // SAFETY: This fresh non-null mutex handle has not been closed or placed in another owner.
        Some(Lock(unsafe { OwnedHandle::from_raw_handle(object as _) }))
    }
    pub fn unlock(_dir: &File) {}

    #[test]
    fn allowed_entry_reads_only_the_complete_sid_within_its_bounds() {
        let sid = well_known(WinLocalSystemSid).unwrap();
        let sid_at = offset_of!(ACCESS_ALLOWED_ACE, SidStart);
        let mut bytes = vec![0; sid_at];
        bytes[offset_of!(ACCESS_ALLOWED_ACE, Mask)..sid_at]
            .copy_from_slice(&GENERIC_READ.to_ne_bytes());
        bytes.extend_from_slice(&sid);
        assert_eq!(
            allowed_ace_payload(&bytes),
            Some((GENERIC_READ, sid.as_slice()))
        );
        assert_eq!(allowed_ace_payload(&bytes[..size_of::<ACE_HEADER>()]), None);
        assert_eq!(allowed_ace_payload(&bytes[..bytes.len() - 1]), None);
    }

    #[cfg(test)]
    pub(super) fn set_dacl(path: &Path, sddl: &str) {
        use windows_sys::Win32::Security::Authorization::SetNamedSecurityInfoW;
        use windows_sys::Win32::Security::{
            GetSecurityDescriptorDacl, PROTECTED_DACL_SECURITY_INFORMATION,
        };
        let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
        let text = sddl.replace("{user}", &sids().unwrap().user_sddl);
        assert_ne!(
            // SAFETY: The test passes a terminated SDDL string and a writable descriptor slot for the result.
            unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    wide(OsStr::new(&text)).as_ptr(),
                    SDDL_REVISION_1,
                    &mut descriptor,
                    null_mut(),
                )
            },
            0
        );
        let descriptor = Descriptor(descriptor);
        let (mut present, mut defaulted, mut dacl) = (0, 0, null_mut());
        assert_ne!(
            // SAFETY: The descriptor owns live security data and all three DACL outputs have writable storage.
            unsafe {
                GetSecurityDescriptorDacl(descriptor.0, &mut present, &mut dacl, &mut defaulted)
            },
            0
        );
        assert_eq!(
            // SAFETY: The test path is NUL-terminated; the DACL still borrows from the live descriptor.
            unsafe {
                SetNamedSecurityInfoW(
                    wide(path.as_os_str()).as_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    null_mut(),
                    null_mut(),
                    dacl,
                    null(),
                )
            },
            0
        );
    }
}

#[cfg(test)]
pub mod testing {
    use std::fs;
    use std::path::{Path, PathBuf};

    pub fn temp_root() -> PathBuf {
        let temp = fs::canonicalize(std::env::temp_dir()).unwrap();
        #[cfg(windows)]
        let temp = PathBuf::from(temp.to_str().unwrap().strip_prefix(r"\\?\").unwrap());
        temp
    }
    pub fn private_root(prefix: &str) -> PathBuf {
        let name = format!("{prefix}-{}", uuid::Uuid::new_v4());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = std::env::temp_dir().join(name);
            fs::create_dir(&path).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
            fs::canonicalize(path).unwrap()
        }
        #[cfg(windows)]
        {
            let temp = temp_root();
            let parent = super::walk(&temp, false).unwrap();
            super::create_dir_at(&parent, name.as_ref()).unwrap();
            temp.join(name)
        }
    }
    pub fn private_dir(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::create_dir(path).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        #[cfg(windows)]
        {
            let parent = super::walk(path.parent().unwrap(), false).unwrap();
            super::create_dir_at(&parent, path.file_name().unwrap()).unwrap();
        }
    }
    pub fn write_private(path: &Path, bytes: &[u8]) {
        if !path.exists() {
            drop(super::create_private_file(path).unwrap());
        }
        fs::write(path, bytes).unwrap();
        make_private(path);
    }
    pub fn make_private(path: impl AsRef<Path>) {
        let path = path.as_ref();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if path.is_dir() { 0o700 } else { 0o600 };
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        }
        #[cfg(windows)]
        super::os::set_dacl(path, "D:P(A;;FA;;;{user})(A;;FA;;;SY)");
    }
    pub fn make_shared(path: impl AsRef<Path>) {
        let path = path.as_ref();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if path.is_dir() { 0o755 } else { 0o644 };
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        }
        #[cfg(windows)]
        super::os::set_dacl(path, "D:P(A;;FA;;;{user})(A;;FA;;;SY)(A;;FR;;;WD)");
    }
    pub fn make_replaceable(path: impl AsRef<Path>) {
        let path = path.as_ref();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o777)).unwrap();
        }
        #[cfg(windows)]
        super::os::set_dacl(path, "D:P(A;;FA;;;{user})(A;;FA;;;SY)(A;;FA;;;WD)");
    }
    pub fn remove_link(link: impl AsRef<Path>) {
        let link = link.as_ref();
        #[cfg(windows)]
        if fs::remove_dir(link).is_ok() {
            return;
        }
        fs::remove_file(link).unwrap();
    }
    pub fn try_swap_dir(from: &Path, to: &Path) -> bool {
        match fs::rename(from, to) {
            Ok(()) => true,
            Err(error) if cfg!(windows) && error.kind() == std::io::ErrorKind::PermissionDenied => {
                false
            }
            Err(error) => panic!("{error}"),
        }
    }
    pub fn symlink(target: impl AsRef<Path>, link: impl AsRef<Path>) -> std::io::Result<()> {
        #[cfg(unix)]
        return std::os::unix::fs::symlink(target, link);
        #[cfg(windows)]
        return if target.as_ref().is_dir() {
            std::os::windows::fs::symlink_dir(target, link)
        } else {
            std::os::windows::fs::symlink_file(target, link)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::testing::*;
    use super::*;
    use std::fs;
    #[cfg(windows)]
    use std::path::PathBuf;

    #[test]
    fn private_creation_identity_rename_and_owned_removal() {
        let root = private_root("trainer-fs");
        let dir = walk(&root, false).unwrap();
        assert!(meta(&dir).unwrap().private_dir());
        let staged = create_at(&dir, "stage".as_ref()).unwrap();
        assert!(meta(&staged).unwrap().private_file());
        assert!(
            create_at(&dir, "stage".as_ref()).is_err(),
            "creation is exclusive"
        );
        rename_at(&dir, "stage".as_ref(), &staged, "final".as_ref(), false).unwrap();
        assert!(!exists_at(&dir, "stage".as_ref()).unwrap());
        assert_eq!(
            id(&open_at(&dir, "final".as_ref()).unwrap()).unwrap(),
            id(&staged).unwrap()
        );
        let other = create_at(&dir, "other".as_ref()).unwrap();
        assert!(
            rename_at(&dir, "other".as_ref(), &other, "final".as_ref(), false).is_err(),
            "no-replace rename refuses an existing target"
        );
        rename_at(&dir, "other".as_ref(), &other, "final".as_ref(), true).unwrap();
        assert!(
            remove_at(&dir, "final".as_ref(), &staged).is_err(),
            "identity bound"
        );
        remove_at(&dir, "final".as_ref(), &other).unwrap();
        assert!(!exists_at(&dir, "final".as_ref()).unwrap());
        assert!(sync_dir(&dir));
        drop((staged, other, dir));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn traversal_creates_private_components_and_refuses_aliases() {
        let root = private_root("trainer-walk");
        let nested = root.join("a").join("b");
        assert_eq!(walk(&nested, false).unwrap_err(), Walk::Missing);
        let pinned = walk(&nested, true).unwrap();
        assert!(meta(&pinned).unwrap().private_dir());
        assert!(canonical(&nested));
        assert_eq!(
            walk(&root.join("a").join("..").join("a"), false).unwrap_err(),
            Walk::Alias
        );
        assert_eq!(walk(Path::new("relative"), false).unwrap_err(), Walk::Alias);
        drop(pinned);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn shared_objects_are_not_private_and_locks_are_exclusive() {
        let root = private_root("trainer-acl");
        let file = root.join("settings.json");
        write_private(&file, b"x");
        assert!(path_meta(&file).unwrap().private_file());
        make_shared(&file);
        assert!(!path_meta(&file).unwrap().private_file());
        make_private(&file);
        assert!(path_meta(&file).unwrap().private_file());
        let first = walk(&root, false).unwrap();
        let second = walk(&root, false).unwrap();
        {
            let _lock = try_lock(&first).unwrap();
            assert!(
                try_lock(&second).is_none(),
                "second owner refused, never stolen"
            );
        }
        unlock(&first);
        assert!(try_lock(&second).is_some());
        drop((first, second));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn names_refuse_streams_devices_and_separators() {
        for bad in ["", ".", "..", "a/b", "a\0b"] {
            assert!(!valid_name(bad.as_ref()), "{bad:?}");
        }
        if cfg!(windows) {
            for bad in [
                "a:stream", "CON", "nul.txt", "COM1", "lpt9.log", "trail.", "trail ", "a\\b", "q?",
            ] {
                assert!(!valid_name(bad.as_ref()), "{bad:?}");
            }
        }
        assert!(valid_name("settings-v3.json".as_ref()));
        assert!(valid_name("Résumé plan.json".as_ref()));
    }
    #[cfg(windows)]
    #[test]
    fn windows_paths_require_local_drive_canonical_spelling() {
        let root = private_root("trainer-case");
        assert!(canonical(&root));
        let upper = PathBuf::from(root.to_str().unwrap().to_uppercase());
        assert!(
            !canonical(&upper),
            "case alias is not the canonical spelling"
        );
        for bad in [
            r"\\server\share\x",
            r"\\?\C:\Windows",
            r"\\.\C:\Windows",
            r"C:relative",
            r"C:/Windows",
            r"C:\Windows\file.txt:stream",
            r"C:\Windows\NUL",
        ] {
            assert!(!canonical(Path::new(bad)), "{bad}");
            assert_eq!(
                walk(Path::new(bad), false).unwrap_err(),
                Walk::Alias,
                "{bad}"
            );
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn windows_junctions_and_hardlinks_are_never_private_objects() {
        let root = private_root("trainer-reparse");
        let target = root.join("target");
        private_dir(&target);
        let junction = root.join("junction");
        let status = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(&junction)
            .arg(&target)
            .status()
            .unwrap();
        assert!(status.success());
        assert_eq!(path_meta(&junction).unwrap().kind, Kind::Other);
        assert_eq!(walk(&junction, false).unwrap_err(), Walk::Missing);
        let file = target.join("settings.json");
        write_private(&file, b"x");
        fs::hard_link(&file, root.join("hard")).unwrap();
        assert!(
            !path_meta(&file).unwrap().private_file(),
            "hard link count refused"
        );
        fs::remove_file(root.join("hard")).unwrap();
        assert!(path_meta(&file).unwrap().private_file());
        fs::remove_dir(&junction).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}

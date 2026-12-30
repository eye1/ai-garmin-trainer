use crate::private_fs::{self, FileId};
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

const LIMIT: usize = 128 * 1024;
const UNSAFE: &str = "Outbeat couldn't safely open its private files. Keep them unchanged and check that only your account can access them.";
fn name(part: &OsStr) -> Result<OsString, &'static str> {
    private_fs::valid_name(part)
        .then(|| part.to_owned())
        .ok_or(UNSAFE)
}
fn staging_name(part: &OsStr) -> bool {
    part.to_str()
        .and_then(|name| name.strip_prefix(".provider-")?.strip_suffix(".tmp"))
        .is_some_and(|id| {
            uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id)
        })
}
fn private(meta: &private_fs::Meta) -> bool {
    meta.private_file() && meta.exact && meta.len <= LIMIT as u64
}
struct Parent {
    file: File,
    path: PathBuf,
    lock: Option<private_fs::Lock>,
}
impl Parent {
    fn open(path: &Path, create: bool) -> Result<Self, &'static str> {
        let file = private_fs::walk(path, create).map_err(|_| UNSAFE)?;
        let parent = Self {
            file,
            path: path.into(),
            lock: None,
        };
        parent.verify()?;
        Ok(parent)
    }
    fn verify(&self) -> Result<(), &'static str> {
        let meta = private_fs::meta(&self.file).map_err(|_| UNSAFE)?;
        if !meta.private_dir()
            || !meta.exact
            || !private_fs::canonical(&self.path)
            || !private_fs::same_object(&self.path, &self.file)
        {
            return Err(UNSAFE);
        }
        Ok(())
    }
    fn lock(&mut self) -> bool {
        self.lock = private_fs::try_lock(&self.file);
        self.lock.is_some()
    }
    fn open_file(&self, part: &OsStr) -> Result<Option<File>, &'static str> {
        let file = match private_fs::open_at(&self.file, part) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(UNSAFE),
        };
        if !private(&private_fs::meta(&file).map_err(|_| UNSAFE)?) {
            return Err(UNSAFE);
        }
        Ok(Some(file))
    }
    fn identity(&self, part: &OsStr, file: &File) -> bool {
        match (self.open_file(part), private_fs::id(file)) {
            (Ok(Some(current)), Ok(id)) => {
                private_fs::id(&current).map(|c| c == id).unwrap_or(false)
            }
            _ => false,
        }
    }
    fn read(&self, part: &OsStr) -> Result<Option<Vec<u8>>, &'static str> {
        let Some(mut file) = self.open_file(part)? else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        Read::by_ref(&mut file)
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| UNSAFE)?;
        if bytes.len() > LIMIT || !self.identity(part, &file) {
            return Err(UNSAFE);
        }
        self.verify()?;
        Ok(Some(bytes))
    }
    fn remove_abandoned_stages(&self) {
        let Ok(entries) = std::fs::read_dir(&self.path) else {
            return;
        };
        for part in entries.flatten().map(|entry| entry.file_name()) {
            if !staging_name(&part) {
                continue;
            }
            if let Ok(Some(file)) = self.open_file(&part) {
                let _ = private_fs::remove_at(&self.file, &part, &file);
            }
        }
    }
}
impl Drop for Parent {
    fn drop(&mut self) {
        if self.lock.take().is_some() {
            private_fs::unlock(&self.file);
        }
    }
}
pub struct PinnedDirectory(Parent);
impl PinnedDirectory {
    pub fn open(path: &Path) -> Result<Self, &'static str> {
        Parent::open(path, false).map(Self)
    }
    pub fn verify(&self) -> Result<(), &'static str> {
        self.0.verify()
    }
    pub fn lock_exclusive(&mut self) -> Result<(), &'static str> {
        self.verify()?;
        if !self.0.lock() {
            return Err("Isolated run already owned; no lease stealing or fallback.");
        }
        Ok(())
    }
}

pub type Capture = (FileId, Vec<u8>);

pub fn capture(path: &Path) -> Result<Capture, &'static str> {
    let parent = Parent::open(path.parent().ok_or(UNSAFE)?, false)?;
    let part = name(path.file_name().ok_or(UNSAFE)?)?;
    let mut file = parent
        .open_file(&part)?
        .ok_or("Outbeat couldn't find the saved settings. Keep any backup and restore the settings before reopening Outbeat.")?;
    let id = private_fs::id(&file).map_err(|_| UNSAFE)?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut file)
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNSAFE)?;
    if bytes.len() > LIMIT || !parent.identity(&part, &file) {
        return Err(UNSAFE);
    }
    parent.verify()?;
    Ok((id, bytes))
}
pub fn read(path: &Path) -> Result<Vec<u8>, &'static str> {
    capture(path).map(|(_, bytes)| bytes)
}

pub fn publish(path: &Path, bytes: &[u8], expected: Option<&[u8]>) -> Result<bool, &'static str> {
    publish_with(path, bytes, expected, |_| Ok(()), false)
}
fn publish_with(
    path: &Path,
    bytes: &[u8],
    expected: Option<&[u8]>,
    before: impl FnOnce(&Path) -> Result<(), &'static str>,
    deny_sync: bool,
) -> Result<bool, &'static str> {
    if bytes.len() > LIMIT {
        return Err("The settings file is too large to save. Reopen Settings and shorten unusually long entries.");
    }
    let mut parent = Parent::open(path.parent().ok_or(UNSAFE)?, true)?;
    if !parent.lock() {
        return Err("Outbeat is still saving settings. Wait for it to finish before trying again.");
    }
    let target = name(path.file_name().ok_or(UNSAFE)?)?;
    let prior = parent.open_file(&target)?;
    if parent.read(&target)?.as_deref() != expected {
        return Err("The saved settings changed. Reopen Settings and review your changes before saving again.");
    }
    parent.remove_abandoned_stages();
    let tmp = OsString::from(format!(".provider-{}.tmp", uuid::Uuid::new_v4()));
    let Ok(mut file) = private_fs::create_at(&parent.file, &tmp) else {
        return Err("Outbeat couldn't start saving your settings. The previous settings are unchanged. Check that you can write to the settings folder.");
    };
    let result = (|| {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "Outbeat couldn't write your settings. The previous settings are unchanged. Check that you have free disk space.")?;
        file.seek(SeekFrom::Start(0))
            .map_err(|_| "Outbeat couldn't check the new settings it wrote. The previous settings are unchanged. Quit and reopen before trying again.")?;
        let mut verified = Vec::new();
        Read::by_ref(&mut file)
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut verified)
            .map_err(|_| "Outbeat couldn't check the new settings it wrote. The previous settings are unchanged. Quit and reopen before trying again.")?;
        let matches = verified == bytes;
        verified.fill(0);
        if !matches {
            return Err("The new settings didn't match what Outbeat tried to save. The previous settings are unchanged. Quit and reopen before trying again.");
        }
        before(&parent.path)?;
        parent.verify()?;
        if !parent.identity(&tmp, &file)
            || prior
                .as_ref()
                .map(|old| !parent.identity(&target, old))
                .unwrap_or(false)
            || parent.read(&target)?.as_deref() != expected
        {
            return Err("The settings file changed while Outbeat was saving, so it stopped. Reopen Settings before trying again.");
        }
        drop(prior);
        if private_fs::rename_at(&parent.file, &tmp, &file, &target, expected.is_some()).is_err() {
            return Err("Outbeat couldn't replace the old settings and kept them unchanged. Reopen Settings before trying again.");
        }
        Ok(!deny_sync
            && private_fs::sync_dir(&parent.file)
            && parent.verify().is_ok()
            && parent.identity(&target, &file)
            && parent.read(&target).ok().flatten().as_deref() == Some(bytes))
    })();
    if result.is_err() && parent.identity(&tmp, &file) {
        let _ = private_fs::remove_at(&parent.file, &tmp, &file);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::private_fs::testing::{
        make_private, make_shared, private_dir, private_root, symlink,
    };
    use std::fs;
    fn root() -> PathBuf {
        private_root("trainer-private")
    }
    #[test]
    fn publication_is_private_exclusive_and_compare_before_replace() {
        let root = root();
        let path = root.join("settings.json");
        assert!(publish(&path, b"first", None).unwrap());
        let meta = private_fs::path_meta(&path).unwrap();
        assert!(meta.private_file() && meta.exact);
        assert!(publish(&path, b"collision", None).is_err());
        assert!(publish(&path, b"stale", Some(b"other")).is_err());
        assert!(publish(&path, b"second", Some(b"first")).unwrap());
        assert_eq!(read(&path).unwrap(), b"second");
        assert!(!publish_with(&path, b"committed", Some(b"second"), |_| Ok(()), true).unwrap());
        assert_eq!(read(&path).unwrap(), b"committed");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn failures_and_target_races_preserve_originals_and_clean_only_owned_stage() {
        let root = root();
        let path = root.join("settings.json");
        publish(&path, b"original", None).unwrap();
        assert!(publish_with(
            &path,
            b"next",
            Some(b"original"),
            |_| Err("injected sync failure"),
            false
        )
        .is_err());
        assert_eq!(read(&path).unwrap(), b"original");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        let reached = std::cell::Cell::new(false);
        let result = publish_with(
            &path,
            b"next",
            Some(b"original"),
            |_| {
                reached.set(true);
                fs::rename(&path, root.join("preserved")).unwrap();
                assert!(publish(&path, b"raced", None).is_err());
                symlink(root.join("preserved"), &path).unwrap();
                Ok(())
            },
            false,
        );
        assert!(reached.get(), "race hook not reached: {result:?}");
        assert!(result.is_err());
        assert_eq!(fs::read(root.join("preserved")).unwrap(), b"original");
        assert!(read(&path).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn same_content_target_replacement_is_not_the_pinned_target() {
        let root = root();
        let path = root.join("settings.json");
        publish(&path, b"original", None).unwrap();
        assert!(publish_with(
            &path,
            b"next",
            Some(b"original"),
            |_| {
                fs::rename(&path, root.join("preserved")).unwrap();
                crate::private_fs::testing::write_private(&path, b"original");
                Ok(())
            },
            false
        )
        .is_err());
        assert_eq!(read(&path).unwrap(), b"original");
        assert_eq!(read(&root.join("preserved")).unwrap(), b"original");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn parent_swap_refuses_publication_and_preserves_both_paths() {
        let root = root();
        let parent = root.join("private");
        private_dir(&parent);
        let path = parent.join("settings.json");
        publish(&path, b"original", None).unwrap();
        let retained = root.join("retained");
        assert!(publish_with(
            &path,
            b"next",
            Some(b"original"),
            |_| {
                if crate::private_fs::testing::try_swap_dir(&parent, &retained) {
                    private_dir(&parent);
                    Ok(())
                } else {
                    Err("Windows refused swapping the pinned parent")
                }
            },
            false
        )
        .is_err());
        if retained.exists() {
            assert!(!path.exists());
            assert_eq!(read(&retained.join("settings.json")).unwrap(), b"original");
            assert_eq!(fs::read_dir(&retained).unwrap().count(), 1);
        } else {
            assert_eq!(read(&path).unwrap(), b"original");
            assert_eq!(fs::read_dir(&parent).unwrap().count(), 1);
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn transaction_unlocks_even_with_a_duplicated_descriptor() {
        let root = root();
        let mut parent = Parent::open(&root, false).unwrap();
        assert!(parent.lock());
        assert!(publish(&root.join("settings.json"), b"held", None).is_err());
        let duplicate = parent.file.try_clone().unwrap();
        drop(parent);
        assert!(publish(&root.join("settings.json"), b"new", None).unwrap());
        drop(duplicate);
        fs::remove_dir_all(root).unwrap();
    }
    fn stage_name() -> String {
        format!(".provider-{}.tmp", uuid::Uuid::new_v4())
    }
    #[test]
    fn next_save_removes_abandoned_stages() {
        let root = root();
        let path = root.join("settings.json");
        publish(&path, b"original", None).unwrap();
        let abandoned = [root.join(stage_name()), root.join(stage_name())];
        for stage in &abandoned {
            crate::private_fs::testing::write_private(stage, b"abandoned secret");
        }
        assert!(publish(&path, b"next", Some(b"original")).unwrap());
        assert!(abandoned.iter().all(|stage| !stage.exists()));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn abandoned_stage_cleanup_leaves_everything_it_cannot_prove_is_its_own() {
        let root = root();
        let path = root.join("settings.json");
        publish(&path, b"original", None).unwrap();
        let id = uuid::Uuid::new_v4();
        let near_misses = [
            format!(".provider-{}.tmp", id.to_string().to_uppercase()),
            format!(".provider-{}.tmp", id.simple()),
            format!(".provider-{}.tmp", id.braced()),
            format!(".provider-{id}.tmp.bak"),
            format!("provider-{id}.tmp"),
            format!(".trainer-window-{id}.tmp"),
            format!(".capture-{id}.tmp"),
            ".provider-settings.tmp".into(),
        ];
        for name in &near_misses {
            crate::private_fs::testing::write_private(&root.join(name), b"keep");
        }
        let target = root.join("link-target");
        crate::private_fs::testing::write_private(&target, b"untouched");
        let link = root.join(stage_name());
        symlink(&target, &link).unwrap();
        let other = root.join("hard-linked");
        crate::private_fs::testing::write_private(&other, b"two names");
        let hard = root.join(stage_name());
        fs::hard_link(&other, &hard).unwrap();
        let directory = root.join(stage_name());
        private_dir(&directory);
        let shared = root.join(stage_name());
        crate::private_fs::testing::write_private(&shared, b"shared");
        make_shared(&shared);
        let oversized = root.join(stage_name());
        crate::private_fs::testing::write_private(&oversized, &vec![b'x'; LIMIT + 1]);

        assert!(publish(&path, b"next", Some(b"original")).unwrap());

        for name in &near_misses {
            assert_eq!(fs::read(root.join(name)).unwrap(), b"keep", "{name}");
        }
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&target).unwrap(), b"untouched");
        assert_eq!(fs::read(&hard).unwrap(), b"two names");
        assert!(directory.is_dir());
        assert_eq!(fs::read(&shared).unwrap(), b"shared");
        assert!(oversized.exists());
        crate::private_fs::testing::remove_link(&link);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn refused_saves_remove_no_staged_file() {
        let root = root();
        let path = root.join("settings.json");
        publish(&path, b"original", None).unwrap();
        let stage = root.join(stage_name());
        crate::private_fs::testing::write_private(&stage, b"possibly live");
        let mut holder = Parent::open(&root, false).unwrap();
        assert!(holder.lock());
        assert!(publish(&path, b"next", Some(b"original")).is_err());
        assert!(stage.exists());
        drop(holder);
        assert!(publish(&path, b"next", Some(b"stale")).is_err());
        assert!(stage.exists());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn refuses_aliases_links_modes_large_and_nonregular_objects() {
        let root = root();
        let path = root.join("settings.json");
        publish(&path, b"original", None).unwrap();
        let link = root.join("alias");
        symlink(&path, &link).unwrap();
        assert!(read(&link).is_err());
        let hard = root.join("hard");
        fs::hard_link(&path, &hard).unwrap();
        assert!(read(&path).is_err());
        fs::remove_file(hard).unwrap();
        make_shared(&path);
        assert!(read(&path).is_err());
        make_private(&path);
        fs::write(&path, vec![b'x'; LIMIT + 1]).unwrap();
        assert!(read(&path).is_err());
        assert!(read(&root).is_err());
        let alias = root.join("parent-alias");
        symlink(&root, &alias).unwrap();
        assert!(read(&alias.join("settings.json")).is_err());
        crate::private_fs::testing::remove_link(&alias);
        make_shared(&root);
        assert!(read(&path).is_err());
        make_private(&root);
        fs::remove_dir_all(root).unwrap();
    }
}

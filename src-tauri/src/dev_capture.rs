use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
const VIEWPORT_DEADLINE: Duration = Duration::from_millis(1500);
#[cfg(target_os = "macos")]
const VIEWPORT_POLL_INTERVAL: Duration = Duration::from_millis(20);
#[cfg(target_os = "macos")]
const NON_KEY_FRAME_FALLBACK: Duration = Duration::from_millis(600);
#[cfg(target_os = "macos")]
const MAX_FRAME_FALLBACK: Duration = Duration::from_millis(600);

#[cfg(target_os = "macos")]
fn poll_readiness(
    budget: Duration,
    mut probe: impl FnMut(Duration) -> Result<bool, String>,
) -> Result<Duration, String> {
    let started = Instant::now();
    let deadline = started + budget;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("Capture viewport readiness deadline".into());
        }
        if probe(remaining)? && Instant::now() < deadline {
            return Ok(started.elapsed());
        }
        std::thread::sleep(
            VIEWPORT_POLL_INTERVAL.min(deadline.saturating_duration_since(Instant::now())),
        );
    }
}

#[cfg(target_os = "macos")]
fn probe_viewport(
    window: &WebviewWindow,
    remaining: Duration,
) -> Result<Option<(bool, u32, u32)>, String> {
    use objc2::{class, msg_send, runtime::AnyObject};
    use std::{ffi::CString, sync::mpsc};
    let script = CString::new(
        "JSON.stringify([document.readyState === 'complete', innerWidth, innerHeight])",
    )
    .expect("Fixed probe without NUL");
    let (tx, rx) = mpsc::sync_channel(1);
    window
        .with_webview(move |webview| {
            let completion =
                block2::RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                    // SAFETY: The WebKit callback supplies live objects on its thread; copy UTF-8 only from a checked NSString.
                    let value = unsafe {
                        let is_string: bool =
                            !result.is_null() && msg_send![result, isKindOfClass: class!(NSString)];
                        if error.is_null() && is_string {
                            let text: *const std::ffi::c_char = msg_send![result, UTF8String];
                            if text.is_null() {
                                None
                            } else {
                                let bytes = std::ffi::CStr::from_ptr(text).to_bytes();
                                (bytes.len() <= 64)
                                    .then(|| serde_json::from_slice::<(bool, u32, u32)>(bytes).ok())
                                    .flatten()
                            }
                        } else {
                            None
                        }
                    };
                    let _ = tx.try_send(value);
                });
            // SAFETY: Tauri provides the live WKWebView on its thread; the CString lives through dispatch and WebKit copies the block.
            unsafe {
                let view = webview.inner().cast::<AnyObject>();
                let text: *mut AnyObject =
                    msg_send![class!(NSString), stringWithUTF8String: script.as_ptr()];
                let _: () =
                    msg_send![view, evaluateJavaScript: text, completionHandler: &*completion];
            }
        })
        .map_err(|_| "Capture viewport probe unavailable")?;
    Ok(rx.recv_timeout(remaining).ok().flatten())
}

#[cfg(target_os = "macos")]
fn renderer_target(window: &WebviewWindow, requested: (u32, u32)) -> Result<(u32, u32), String> {
    let (_, width, height) =
        probe_viewport(window, VIEWPORT_DEADLINE)?.ok_or("Capture viewport insets unavailable")?;
    let scale = window
        .scale_factor()
        .map_err(|_| "Capture viewport scale unavailable")?;
    let native = window
        .inner_size()
        .map_err(|_| "Capture viewport size unavailable")?
        .to_logical::<u32>(scale);
    let content_size = |native: u32, renderer: u32, requested: u32| {
        native
            .checked_sub(renderer)
            .filter(|inset| *inset <= 64)
            .and_then(|inset| requested.checked_sub(inset))
            .ok_or_else(|| "Capture viewport insets unavailable".to_owned())
    };
    Ok((
        content_size(native.width, width, requested.0)?,
        content_size(native.height, height, requested.1)?,
    ))
}

#[cfg(windows)]
fn renderer_target(_: &WebviewWindow, requested: (u32, u32)) -> Result<(u32, u32), String> {
    Ok(requested)
}

#[cfg(target_os = "macos")]
pub fn wait_for_viewport(window: &WebviewWindow, target: Option<(u32, u32)>) -> Result<(), String> {
    let mut observed = None;
    let elapsed = poll_readiness(VIEWPORT_DEADLINE, |remaining| {
        let current = probe_viewport(window, remaining)?;
        if current.is_some() {
            observed = current;
        }
        Ok(current.is_some_and(|(complete, width, height)| {
            complete && target.is_none_or(|size| size == (width, height))
        }))
    })
    .inspect_err(|_| {
        eprintln!("desktop capture: viewport {target:?}, last observed {observed:?}");
    })?;
    eprintln!(
        "desktop capture: renderer ready in {} ms",
        elapsed.as_millis()
    );
    Ok(())
}

#[cfg(windows)]
pub fn wait_for_viewport(_: &WebviewWindow, _: Option<(u32, u32)>) -> Result<(), String> {
    Ok(())
}

pub fn resize_and_wait(
    window: &WebviewWindow,
    requested: (u32, u32),
    resize_error: &str,
) -> Result<(), String> {
    let target = renderer_target(window, requested)?;
    window
        .set_size(tauri::LogicalSize::new(requested.0, requested.1))
        .map_err(|_| resize_error.to_owned())?;
    wait_for_viewport(window, Some(target))
}

pub fn publish(parent: &Path, id: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    crate::isolated_run::private_directory(parent)?;
    let bounded_dimension = |at: usize| {
        bytes
            .get(at..at + 4)
            .and_then(|field| field.try_into().ok())
            .map(u32::from_be_bytes)
            .is_some_and(|value| (1..=4096).contains(&value))
    };
    if uuid::Uuid::parse_str(id).is_err()
        || bytes.len() < 45
        || bytes.len() > 4 * 1024 * 1024
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || &bytes[12..16] != b"IHDR"
        || !bytes.ends_with(b"\0\0\0\0IEND\xaeB`\x82")
        || !bounded_dimension(16)
        || !bounded_dimension(20)
    {
        return Err("Invalid bounded PNG".into());
    }
    let path = parent.join(format!("capture-{id}.png"));
    let tmp = parent.join(format!(".capture-{id}.tmp"));
    let mut file =
        crate::private_fs::create_private_file(&tmp).map_err(|_| "Exclusive capture temporary")?;
    let staged = tmp.clone();
    let result = (move || {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|_| "Complete capture write")?;
        drop(file);
        fs::hard_link(&staged, &path).map_err(|_| "Exclusive atomic capture publication")?;
        fs::remove_file(&staged).map_err(|_| "Capture temporary cleanup")?;
        Ok(path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
#[cfg(target_os = "macos")]
fn force_display(window: &WebviewWindow) -> Result<(), String> {
    use objc2::{msg_send, runtime::AnyObject};
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window
        .with_webview(move |webview| {
            // SAFETY: Tauri supplies this live owned WKWebView on the main thread.
            unsafe {
                let view = webview.inner().cast::<AnyObject>();
                let _: () = msg_send![view, setNeedsDisplay: true];
                let _: () = msg_send![view, displayIfNeeded];
            }
            let _ = tx.try_send(());
        })
        .map_err(|_| "Own WebView unavailable")?;
    rx.recv_timeout(Duration::from_millis(150))
        .map_err(|_| "Capture display deadline".into())
}

#[cfg(target_os = "macos")]
fn bounded_fallback(delay: Duration) -> Duration {
    delay.min(MAX_FRAME_FALLBACK)
}

#[cfg(target_os = "macos")]
pub fn masked_png(window: &WebviewWindow) -> Result<Vec<u8>, String> {
    let started = Instant::now();
    force_display(window)?;
    std::thread::sleep(bounded_fallback(NON_KEY_FRAME_FALLBACK));
    eprintln!(
        "desktop capture: display and fallback in {} ms",
        started.elapsed().as_millis()
    );
    snapshot(window)
}

#[cfg(windows)]
pub fn masked_png(window: &WebviewWindow) -> Result<Vec<u8>, String> {
    png(window)
}

#[cfg(target_os = "macos")]
pub fn png(window: &WebviewWindow) -> Result<Vec<u8>, String> {
    force_display(window)?;
    snapshot(window)
}

#[cfg(target_os = "macos")]
fn snapshot(window: &WebviewWindow) -> Result<Vec<u8>, String> {
    use objc2::{class, msg_send, runtime::AnyObject};
    use std::{sync::mpsc, time::Duration};
    let (tx, rx) = mpsc::sync_channel(1);
    window.with_webview(move|webview|{
        let completion=block2::RcBlock::new(move|image:*mut AnyObject,error:*mut AnyObject|{
            // SAFETY: WebKit calls on its main thread with live autoreleased objects.
            // No screen/foreign window API or OS input is used.
            let result=unsafe{
                if image.is_null()||!error.is_null(){Err("Own WebView snapshot failed".into())}else{
                    let tiff:*mut AnyObject=msg_send![image,TIFFRepresentation];
                    let bitmap:*mut AnyObject=msg_send![class!(NSBitmapImageRep),imageRepWithData:tiff];
                    let props:*mut AnyObject=msg_send![class!(NSDictionary),dictionary];
                    let data:*mut AnyObject=msg_send![bitmap,representationUsingType:4usize,properties:props];
                    if data.is_null(){Err("PNG unavailable".into())}else{
                        let len:usize=msg_send![data,length];let bytes:*const u8=msg_send![data,bytes];
                        if bytes.is_null()||len==0||len>4*1024*1024{Err("PNG bound".into())}else{Ok(std::slice::from_raw_parts(bytes,len).to_vec())}
                    }
                }
            };let _=tx.try_send(result);
        });
        // SAFETY: Tauri supplies this live owned WKWebView on the main thread.
        // WebKit copies the completion block for its asynchronous snapshot.
        unsafe {
            let view = webview.inner().cast::<AnyObject>();
            let configuration: *mut AnyObject = msg_send![class!(WKSnapshotConfiguration), new];
            let _: () = msg_send![configuration, setAfterScreenUpdates: true];
            let _: () = msg_send![view, takeSnapshotWithConfiguration: configuration, completionHandler: &*completion];
            let _: () = msg_send![configuration, release];
        }
    }).map_err(|_|"Own WebView unavailable")?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| "Capture deadline")?
}
#[cfg(windows)]
pub fn png(window: &WebviewWindow) -> Result<Vec<u8>, String> {
    crate::windows_webview::png(window)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::private_fs::testing::symlink;

    #[cfg(target_os = "macos")]
    #[test]
    fn readiness_waits_for_a_successful_probe() {
        let mut probes = 0;
        let result = poll_readiness(VIEWPORT_DEADLINE, |remaining| {
            assert!(remaining <= VIEWPORT_DEADLINE);
            probes += 1;
            Ok(probes == 2)
        });
        assert!(result.is_ok());
        assert_eq!(probes, 2);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn readiness_times_out_without_accepting_false() {
        let error = poll_readiness(Duration::from_millis(10), |_| Ok(false)).unwrap_err();
        assert_eq!(error, "Capture viewport readiness deadline");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn fallback_never_exceeds_six_hundred_milliseconds() {
        assert_eq!(
            bounded_fallback(Duration::from_secs(2)),
            Duration::from_millis(600)
        );
        assert_eq!(
            bounded_fallback(Duration::from_millis(150)),
            Duration::from_millis(150)
        );
        assert_eq!(
            bounded_fallback(NON_KEY_FRAME_FALLBACK),
            NON_KEY_FRAME_FALLBACK
        );
    }

    #[test]
    fn refuses_invalid_bytes_and_paths() {
        assert!(publish(Path::new("/missing"), "bad", b"not png").is_err());
    }
    #[test]
    fn publication_is_private_atomic_exclusive_and_confined() {
        let parent = crate::private_fs::testing::private_root("capture-test");
        let id = uuid::Uuid::new_v4().to_string();
        let mut bytes = vec![0; 45];
        bytes[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        bytes[12..16].copy_from_slice(b"IHDR");
        bytes[19] = 1;
        bytes[23] = 1;
        bytes[33..].copy_from_slice(b"\0\0\0\0IEND\xaeB`\x82");
        assert!(publish(&parent, "../escape", &bytes).is_err());
        let mut zero = bytes.clone();
        zero[19] = 0;
        assert!(publish(&parent, &id, &zero).is_err());
        let path = publish(&parent, &id, &bytes).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(crate::private_fs::path_meta(&path).unwrap().private_file());
        assert!(publish(&parent, &id, &bytes).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let next = uuid::Uuid::new_v4().to_string();
        let tmp = parent.join(format!(".capture-{next}.tmp"));
        fs::write(&tmp, b"unowned existing temporary").unwrap();
        assert!(publish(&parent, &next, &bytes).is_err());
        assert!(tmp.exists());
        let alias = parent.with_extension("alias");
        symlink(&parent, &alias).unwrap();
        assert!(publish(&alias, &next, &bytes).is_err());
        #[cfg(windows)]
        fs::remove_dir(alias).unwrap();
        #[cfg(unix)]
        fs::remove_file(alias).unwrap();
        fs::remove_file(tmp).unwrap();
        fs::remove_file(path).unwrap();
        fs::remove_dir(parent).unwrap();
    }
}

//! Native OS directory picker for Crewden Desktop (macOS `NSOpenPanel` and Windows `IFileOpenDialog`).
//!
//! Purely read-only: resolves an optional starting directory without creating any path on disk,
//! holds a dialog-scoped single-flight guard across the entire native UI lifecycle, and returns
//! the user's selected directory path (or cancellation) over a non-blocking `oneshot::Receiver`.

use crate::local_node::normalize_windows_verbatim_path;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::oneshot;

/// Dialog-scoped RAII guard ensuring only one native directory picker can be open at a time.
///
/// The guard is moved into the platform dialog callback / STA thread so aborting the HTTP request
/// while a native modal window is still on screen never releases the lock early.
pub struct PickerGuard {
    active: Arc<AtomicBool>,
}

impl PickerGuard {
    /// Attempt to claim the single-flight slot; returns `None` while another picker is still open.
    pub fn try_acquire(active: &Arc<AtomicBool>) -> Option<Self> {
        active
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self {
                active: Arc::clone(active),
            })
    }
}

impl Drop for PickerGuard {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
    }
}

/// Resolve an optional candidate path to the nearest existing local directory, falling back to `$HOME`.
///
/// Never creates directories on disk. Supports leading `~`, `~/`, and `~\` expansion.
pub fn resolve_initial_directory(raw: Option<&str>) -> Option<PathBuf> {
    let home = dirs::home_dir();
    if let Some(candidate) = raw.map(str::trim).filter(|value| !value.is_empty()) {
        let expanded = expand_tilde(candidate, home.as_deref());
        if let Some(existing) = nearest_existing_directory(&expanded) {
            return Some(normalize_windows_verbatim_path(existing));
        }
    }
    home.filter(|dir| dir.is_dir())
        .map(normalize_windows_verbatim_path)
}

fn expand_tilde(raw: &str, home: Option<&Path>) -> PathBuf {
    let Some(home) = home else {
        return PathBuf::from(raw);
    };
    if raw == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        return home.join(rest);
    }
    PathBuf::from(raw)
}

fn nearest_existing_directory(path: &Path) -> Option<PathBuf> {
    let mut current: Option<&Path> = Some(path);
    while let Some(candidate) = current {
        if let Ok(meta) = std::fs::metadata(candidate) {
            if meta.is_dir() {
                return Some(candidate.to_path_buf());
            }
        }
        current = candidate.parent();
    }
    None
}

/// Present the OS-native directory selection panel without blocking Tokio worker threads.
pub fn open_native_directory_picker(
    app: &tauri::AppHandle,
    initial_dir: Option<PathBuf>,
    title: Option<String>,
    guard: PickerGuard,
) -> oneshot::Receiver<Result<Option<PathBuf>, String>> {
    #[cfg(target_os = "macos")]
    {
        open_macos_directory_picker(app, initial_dir, title, guard)
    }

    #[cfg(target_os = "windows")]
    {
        open_windows_directory_picker(app, initial_dir, title, guard)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, initial_dir, title, guard);
        let (tx, rx) = oneshot::channel();
        let _ = tx.send(Err(
            "Native directory picker is not supported on this platform".to_string(),
        ));
        rx
    }
}

#[cfg(target_os = "macos")]
fn open_macos_directory_picker(
    app: &tauri::AppHandle,
    initial_dir: Option<PathBuf>,
    title: Option<String>,
    guard: PickerGuard,
) -> oneshot::Receiver<Result<Option<PathBuf>, String>> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponse, NSModalResponseOK, NSOpenPanel, NSWindow};
    use objc2_foundation::{NSString, NSURL};
    use std::cell::RefCell;
    use tauri::Manager;

    let (tx, rx) = oneshot::channel();
    let app_clone = app.clone();
    let dispatch_result = app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = tx.send(Err("Directory picker requires the macOS main thread".to_string()));
            return;
        };

        let panel = NSOpenPanel::openPanel(mtm);
        panel.setCanChooseDirectories(true);
        panel.setCanChooseFiles(false);
        panel.setAllowsMultipleSelection(false);
        panel.setCanCreateDirectories(true);
        if let Some(prompt) = title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let ns_msg = NSString::from_str(prompt);
            panel.setMessage(Some(&ns_msg));
        }
        if let Some(dir) = initial_dir.as_deref().and_then(|d| d.to_str()) {
            let ns_dir = NSString::from_str(dir);
            let url = NSURL::fileURLWithPath_isDirectory(&ns_dir, true);
            panel.setDirectoryURL(Some(&url));
        }

        let panel_for_cb = panel.clone();
        let completion_state = RefCell::new(Some((tx, guard)));
        let block = RcBlock::new(move |response: NSModalResponse| {
            let Some((tx, _guard)) = completion_state.borrow_mut().take() else {
                return;
            };
            let selected = if response == NSModalResponseOK {
                panel_for_cb
                    .URL()
                    .and_then(|url| url.path())
                    .map(|path| PathBuf::from(path.to_string()))
            } else {
                None
            };
            let _ = tx.send(Ok(selected));
        });

        let main_ns_window = app_clone
            .get_window(crate::tray::MAIN_WINDOW_LABEL)
            .and_then(|win| win.ns_window().ok())
            .filter(|ptr| !ptr.is_null());

        if let Some(ns_window_ptr) = main_ns_window {
            // SAFETY: Live Tauri-owned `NSWindow` pointer accessed on the macOS main thread.
            let ns_window: &NSWindow = unsafe { &*(ns_window_ptr as *const NSWindow) };
            panel.beginSheetModalForWindow_completionHandler(ns_window, &block);
        } else {
            panel.beginWithCompletionHandler(&block);
        }
    });

    if let Err(err) = dispatch_result {
        let (err_tx, err_rx) = oneshot::channel();
        let _ = err_tx.send(Err(format!(
            "Failed to schedule macOS directory picker on main thread: {err}"
        )));
        return err_rx;
    }
    rx
}

#[cfg(target_os = "windows")]
fn open_windows_directory_picker(
    app: &tauri::AppHandle,
    initial_dir: Option<PathBuf>,
    title: Option<String>,
    guard: PickerGuard,
) -> oneshot::Receiver<Result<Option<PathBuf>, String>> {
    use tauri::Manager;
    use windows::{
        core::{HSTRING, HRESULT},
        Win32::{
            Foundation::{ERROR_CANCELLED, HWND, S_FALSE, S_OK},
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            },
            UI::Shell::{
                FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
                FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
            },
        },
    };

    let (tx, rx) = oneshot::channel();
    let owner_hwnd_raw: isize = app
        .get_window(crate::tray::MAIN_WINDOW_LABEL)
        .and_then(|win| win.hwnd().ok())
        .map(|hwnd| hwnd.0 as isize)
        .unwrap_or(0);

    std::thread::spawn(move || {
        let _guard = guard;
        let outcome: Result<Option<PathBuf>, String> = (|| unsafe {
            let hr_init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let should_uninit = hr_init == S_OK || hr_init == S_FALSE;
            if hr_init.is_err() {
                return Err(format!("CoInitializeEx failed: {hr_init:?}"));
            }

            let run = (|| -> Result<Option<PathBuf>, String> {
                let dialog: IFileOpenDialog =
                    CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                        .map_err(|e| format!("CoCreateInstance(FileOpenDialog) failed: {e}"))?;
                let options = dialog
                    .GetOptions()
                    .map_err(|e| format!("IFileOpenDialog::GetOptions failed: {e}"))?;
                dialog
                    .SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
                    .map_err(|e| format!("IFileOpenDialog::SetOptions failed: {e}"))?;

                if let Some(prompt) = title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    let wide_title = HSTRING::from(prompt);
                    let _ = dialog.SetTitle(&wide_title);
                }

                if let Some(dir) = initial_dir.as_deref() {
                    let wide_dir = HSTRING::from(dir.as_os_str());
                    if let Ok(folder_item) =
                        SHCreateItemFromParsingName::<_, _, IShellItem>(&wide_dir, None)
                    {
                        let _ = dialog.SetFolder(&folder_item);
                    }
                }

                let owner = if owner_hwnd_raw != 0 {
                    Some(HWND(owner_hwnd_raw as *mut core::ffi::c_void))
                } else {
                    None
                };

                match dialog.Show(owner) {
                    Ok(()) => {}
                    Err(err) if err.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => {
                        return Ok(None);
                    }
                    Err(err) => {
                        return Err(format!("IFileOpenDialog::Show failed: {err}"));
                    }
                }

                let item = dialog
                    .GetResult()
                    .map_err(|e| format!("IFileOpenDialog::GetResult failed: {e}"))?;
                let pwstr = item
                    .GetDisplayName(SIGDN_FILESYSPATH)
                    .map_err(|e| format!("IShellItem::GetDisplayName failed: {e}"))?;
                let path_string = pwstr
                    .to_string()
                    .map_err(|e| format!("Invalid UTF-16 path from Windows dialog: {e}"));
                CoTaskMemFree(Some(pwstr.0 as *const core::ffi::c_void));
                let raw_path = path_string?;
                if raw_path.trim().is_empty() {
                    return Ok(None);
                }
                Ok(Some(normalize_windows_verbatim_path(PathBuf::from(raw_path))))
            })();

            if should_uninit {
                CoUninitialize();
            }
            run
        })();
        let _ = tx.send(outcome);
    });

    rx
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn resolve_initial_directory_walks_up_to_nearest_existing_dir_without_creating() {
        let root = tempdir().unwrap();
        let existing_parent = root.path().join("projects");
        fs::create_dir_all(&existing_parent).unwrap();
        let missing_leaf = existing_parent.join("not-created-yet").join("agent-1");

        let resolved = resolve_initial_directory(Some(missing_leaf.to_str().unwrap()))
            .expect("should resolve existing ancestor");
        assert_eq!(resolved, existing_parent);
        assert!(!missing_leaf.exists());
    }

    #[test]
    fn resolve_initial_directory_uses_parent_when_target_is_file() {
        let root = tempdir().unwrap();
        let file_path = root.path().join("README.md");
        fs::write(&file_path, b"hello").unwrap();

        let resolved = resolve_initial_directory(Some(file_path.to_str().unwrap()))
            .expect("should resolve file parent");
        assert_eq!(resolved, root.path());
    }

    #[test]
    fn resolve_initial_directory_falls_back_to_home_for_empty_or_missing_root() {
        let expected_home = dirs::home_dir()
            .filter(|d| d.is_dir())
            .map(normalize_windows_verbatim_path);
        assert_eq!(resolve_initial_directory(None), expected_home);
        assert_eq!(resolve_initial_directory(Some("   ")), expected_home);
    }

    #[test]
    fn picker_guard_enforces_single_flight_and_releases_on_drop() {
        let active = Arc::new(AtomicBool::new(false));
        let first = PickerGuard::try_acquire(&active).expect("first acquire succeeds");
        assert!(PickerGuard::try_acquire(&active).is_none());
        drop(first);
        assert!(PickerGuard::try_acquire(&active).is_some());
    }
}

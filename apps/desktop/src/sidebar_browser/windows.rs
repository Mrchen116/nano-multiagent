//! Windows WebView2 native adapter for sidebar browser tabs (aligned with `windows = 0.62` & `webview2-com = 0.39`).

use super::{
    unique_downloads_destination, DownloadCancelOutcome, SidebarBrowserManager, TrackedDownload,
};
use crate::sidebar_state::is_loopback_host;
use crate::tray::MAIN_WEBVIEW_LABEL;
use serde_json::json;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::oneshot;
use uuid::Uuid;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2, ICoreWebView2Controller, ICoreWebView2DownloadOperation,
    ICoreWebView2Environment15, ICoreWebView2NavigationCompletedEventArgs,
    ICoreWebView2NavigationStartingEventArgs, ICoreWebView2PermissionRequestedEventArgs,
    ICoreWebView2PermissionRequestedEventArgs3, ICoreWebView2ProcessFailedEventArgs,
    ICoreWebView2SourceChangedEventArgs, ICoreWebView2_15, ICoreWebView2_2, ICoreWebView2_28,
    ICoreWebView2_4, ICoreWebView2_8, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED, COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED,
    COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS, COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED,
    COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ,
    COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS,
    COREWEBVIEW2_PERMISSION_STATE_ALLOW, COREWEBVIEW2_PERMISSION_STATE_DENY,
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
};
use webview2_com::{
    take_pwstr, AcceleratorKeyPressedEventHandler, BytesReceivedChangedEventHandler,
    CapturePreviewCompletedHandler, DocumentTitleChangedEventHandler,
    DownloadStartingEventHandler, FaviconChangedEventHandler,
    FindActiveMatchIndexChangedEventHandler, FindMatchCountChangedEventHandler,
    FindStartCompletedHandler, FocusChangedEventHandler, HistoryChangedEventHandler,
    IsDocumentPlayingAudioChangedEventHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
    SourceChangedEventHandler, StateChangedEventHandler,
};
use windows::core::{Interface, HSTRING, PWSTR};
use windows::Win32::System::Com::StructuredStorage::CreateStreamOnHGlobal;
use windows::Win32::System::Com::{IStream, STATSTG, STATFLAG_NONAME, STREAM_SEEK_SET};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VK_ADD, VK_CONTROL, VK_F5, VK_LEFT, VK_MENU, VK_NUMPAD0, VK_OEM_MINUS,
    VK_OEM_PLUS, VK_RIGHT, VK_SHIFT, VK_SUBTRACT, VK_TAB,
};

/// Return true only for fatal browser or main-frame renderer exits; recoverable GPU, utility,
/// sandbox helper, plugin, and subframe exits are self-healed by WebView2 without closing the tab.
pub(crate) fn is_fatal_webview2_process_failure(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> bool {
    kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
        || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
}

fn active_downloads() -> &'static Mutex<HashMap<String, SendDownload>> {
    static MAP: OnceLock<Mutex<HashMap<String, SendDownload>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

struct SendDownload(ICoreWebView2DownloadOperation);
unsafe impl Send for SendDownload {}

pub fn attach_platform_hooks(
    child: &Webview,
    manager: Arc<SidebarBrowserManager>,
    tab_id: String,
    conversation_id: String,
    storage_key: String,
    user_id: String,
) {
    let app_for_keys = child.app_handle().clone();
    let _ = child.with_webview(move |platform_wv| unsafe {
        let controller: ICoreWebView2Controller = platform_wv.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };

        // 1a. Navigation starting: clear stale HTTP status and signal loading (matching macOS parity).
        {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let mut token = 0i64;
            let handler = NavigationStartingEventHandler::create(Box::new(
                move |sender: Option<ICoreWebView2>, args: Option<ICoreWebView2NavigationStartingEventArgs>| {
                    let (Some(wv), Some(ev)) = (sender, args) else {
                        return Ok(());
                    };
                    let mut cancelled = windows::core::BOOL::default();
                    if ev.Cancel(&mut cancelled).is_ok() && cancelled.as_bool() {
                        return Ok(());
                    }
                    mgr.reset_http_status(&tid);
                    let mut can_back = windows::core::BOOL::default();
                    let mut can_fwd = windows::core::BOOL::default();
                    let _ = wv.CanGoBack(&mut can_back);
                    let _ = wv.CanGoForward(&mut can_fwd);
                    mgr.record_nav_update(
                        &tid,
                        None,
                        None,
                        None,
                        Some(true),
                        Some(can_back.as_bool()),
                        Some(can_fwd.as_bool()),
                        None,
                    );
                    Ok(())
                },
            ));
            let _ = core.add_NavigationStarting(&handler, &mut token);
        }

        // 1b. Source changed: sync address bar URL on SPA pushState/replaceState/hash navigations.
        {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let mut token = 0i64;
            let handler = SourceChangedEventHandler::create(Box::new(
                move |sender: Option<ICoreWebView2>, _args: Option<ICoreWebView2SourceChangedEventArgs>| {
                    let Some(wv) = sender else {
                        return Ok(());
                    };
                    let mut source_ptr = PWSTR::null();
                    let _ = wv.Source(&mut source_ptr);
                    let url = take_pwstr(source_ptr);
                    if url.starts_with("http://") || url.starts_with("https://") {
                        let mut can_back = windows::core::BOOL::default();
                        let mut can_fwd = windows::core::BOOL::default();
                        let _ = wv.CanGoBack(&mut can_back);
                        let _ = wv.CanGoForward(&mut can_fwd);
                        mgr.record_nav_update(
                            &tid,
                            Some(url),
                            None,
                            None,
                            None,
                            Some(can_back.as_bool()),
                            Some(can_fwd.as_bool()),
                            None,
                        );
                    }
                    Ok(())
                },
            ));
            let _ = core.add_SourceChanged(&handler, &mut token);
        }

        // 1c. Navigation completed: title/URL/back/forward/HTTP status & unreachable error page.
        {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let cid = conversation_id.clone();
            let mut token = 0i64;
            let handler = NavigationCompletedEventHandler::create(Box::new(
                move |sender: Option<ICoreWebView2>, args: Option<ICoreWebView2NavigationCompletedEventArgs>| {
                    let (Some(wv), Some(ev)) = (sender, args) else {
                        return Ok(());
                    };
                    let mut ok = windows::core::BOOL::default();
                    let _ = ev.IsSuccess(&mut ok);
                    let mut source_ptr = PWSTR::null();
                    let _ = wv.Source(&mut source_ptr);
                    let url = take_pwstr(source_ptr);
                    let mut title_ptr = PWSTR::null();
                    let _ = wv.DocumentTitle(&mut title_ptr);
                    let title = take_pwstr(title_ptr);
                    let mut can_back = windows::core::BOOL::default();
                    let mut can_fwd = windows::core::BOOL::default();
                    let _ = wv.CanGoBack(&mut can_back);
                    let _ = wv.CanGoForward(&mut can_fwd);
                    let http_status = ev
                        .cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2NavigationCompletedEventArgs2>()
                        .ok()
                        .and_then(|a2| {
                            let mut code = 0i32;
                            a2.HttpStatusCode(&mut code).ok().filter(|_| code >= 100 && code <= 599).map(|_| code as u16)
                        });
                    if ok.as_bool() {
                        mgr.record_nav_update(
                            &tid,
                            Some(url),
                            Some(title),
                            None,
                            Some(false),
                            Some(can_back.as_bool()),
                            Some(can_fwd.as_bool()),
                            http_status,
                        );
                    } else {
                        let mut web_err = Default::default();
                        if ev.WebErrorStatus(&mut web_err).is_ok()
                            && web_err == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
                        {
                            return Ok(());
                        }
                        let is_loopback = url::Url::parse(&url).map(|u| is_loopback_host(&u)).unwrap_or(false);
                        mgr.record_nav_failure(
                            &tid,
                            &cid,
                            url,
                            http_status.unwrap_or(0) as i64,
                            "页面加载失败".to_string(),
                            is_loopback,
                        );
                    }
                    Ok(())
                },
            ));
            let _ = core.add_NavigationCompleted(&handler, &mut token);
        }

        // 2. History & DocumentTitle changes.
        {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let mut token = 0i64;
            let handler = HistoryChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(wv) = sender {
                    let mut can_back = windows::core::BOOL::default();
                    let mut can_fwd = windows::core::BOOL::default();
                    let _ = wv.CanGoBack(&mut can_back);
                    let _ = wv.CanGoForward(&mut can_fwd);
                    mgr.record_nav_update(&tid, None, None, None, None, Some(can_back.as_bool()), Some(can_fwd.as_bool()), None);
                }
                Ok(())
            }));
            let _ = core.add_HistoryChanged(&handler, &mut token);
        }
        {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let mut token = 0i64;
            let handler = DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(wv) = sender {
                    let mut title_ptr = PWSTR::null();
                    let _ = wv.DocumentTitle(&mut title_ptr);
                    mgr.record_nav_update(&tid, None, Some(take_pwstr(title_ptr)), None, None, None, None, None);
                }
                Ok(())
            }));
            let _ = core.add_DocumentTitleChanged(&handler, &mut token);
        }

        // 3. Favicon updates (`ICoreWebView2_15`).
        if let Ok(wv15) = core.cast::<ICoreWebView2_15>() {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let mut token = 0i64;
            let handler = FaviconChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(w) = sender {
                    if let Ok(w15) = w.cast::<ICoreWebView2_15>() {
                        let mut uri = PWSTR::null();
                        let _ = w15.FaviconUri(&mut uri);
                        let fav = take_pwstr(uri);
                        if !fav.is_empty() {
                            mgr.record_nav_update(&tid, None, None, Some(fav), None, None, None, None);
                        }
                    }
                }
                Ok(())
            }));
            let _ = wv15.add_FaviconChanged(&handler, &mut token);
        }

        // 4. Native audio detection (`ICoreWebView2_8`).
        if let Ok(wv8) = core.cast::<ICoreWebView2_8>() {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let mut token = 0i64;
            let handler = IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                if let Some(w) = sender {
                    if let Ok(w8) = w.cast::<ICoreWebView2_8>() {
                        let mut playing = windows::core::BOOL::default();
                        let mut muted = windows::core::BOOL::default();
                        let _ = w8.IsDocumentPlayingAudio(&mut playing);
                        let _ = w8.IsMuted(&mut muted);
                        mgr.update_audio_state(&tid, playing.as_bool(), Some(muted.as_bool()));
                    }
                }
                Ok(())
            }));
            let _ = wv8.add_IsDocumentPlayingAudioChanged(&handler, &mut token);
        }

        // 5. Native downloads (`ICoreWebView2_4::add_DownloadStarting`, Handled=TRUE, progress + cancel + reveal + retry).
        if let Ok(wv4) = core.cast::<ICoreWebView2_4>() {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let sk = storage_key.clone();
            let uid = user_id.clone();
            let mut token = 0i64;
            let handler = DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()); };
                let _ = args.SetHandled(true);
                let Ok(op) = args.DownloadOperation() else { return Ok(()); };
                let mut uri_ptr = PWSTR::null();
                let _ = op.Uri(&mut uri_ptr);
                let source_url = take_pwstr(uri_ptr);
                let mut default_path_ptr = PWSTR::null();
                let _ = args.ResultFilePath(&mut default_path_ptr);
                let suggested = take_pwstr(default_path_ptr);
                let Ok((file_name, dest_path)) = unique_downloads_destination(&suggested) else {
                    let _ = args.SetCancel(true);
                    return Ok(());
                };
                let _ = args.SetResultFilePath(&HSTRING::from(dest_path.as_os_str()));
                let mut total = 0i64;
                let _ = op.TotalBytesToReceive(&mut total);
                let total_opt = if total > 0 { Some(total as u64) } else { None };
                let dl_id = format!("dl-{}", Uuid::new_v4().simple());
                active_downloads().lock().unwrap().insert(dl_id.clone(), SendDownload(op.clone()));
                mgr.register_download(TrackedDownload {
                    download_id: dl_id.clone(),
                    storage_key: sk.clone(),
                    user_id: uid.clone(),
                    tab_id: tid.clone(),
                    source_url,
                    file_name,
                    dest_path,
                    status: "downloading".into(),
                    received_bytes: 0,
                    total_bytes: total_opt,
                });

                let mgr_b = mgr.clone();
                let id_b = dl_id.clone();
                let mut b_tok = 0i64;
                let b_handler = BytesReceivedChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(d) = sender {
                        let mut rec = 0i64;
                        let mut tot = 0i64;
                        let _ = d.BytesReceived(&mut rec);
                        let _ = d.TotalBytesToReceive(&mut tot);
                        mgr_b.update_download_progress(
                            &id_b,
                            "downloading",
                            rec.max(0) as u64,
                            if tot > 0 { Some(tot as u64) } else { None },
                            None,
                        );
                    }
                    Ok(())
                }));
                let _ = op.add_BytesReceivedChanged(&b_handler, &mut b_tok);

                let mgr_s = mgr.clone();
                let id_s = dl_id;
                let mut s_tok = 0i64;
                let s_handler = StateChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(d) = sender {
                        let mut state = Default::default();
                        let _ = d.State(&mut state);
                        if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                            active_downloads().lock().unwrap().remove(&id_s);
                            let mut rec = 0i64;
                            let _ = d.BytesReceived(&mut rec);
                            mgr_s.update_download_progress(&id_s, "completed", rec.max(0) as u64, Some(rec.max(0) as u64), None);
                        } else if state == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED {
                            active_downloads().lock().unwrap().remove(&id_s);
                            let mut reason = Default::default();
                            let _ = d.InterruptReason(&mut reason);
                            let mut rec = 0i64;
                            let _ = d.BytesReceived(&mut rec);
                            if reason == COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED {
                                mgr_s.finalize_download_cancelled(&id_s, Some(rec.max(0) as u64));
                            } else {
                                mgr_s.update_download_progress(
                                    &id_s,
                                    "failed",
                                    rec.max(0) as u64,
                                    None,
                                    Some("下载中断"),
                                );
                            }
                        }
                    }
                    Ok(())
                }));
                let _ = op.add_StateChanged(&s_handler, &mut s_tok);
                Ok(())
            }));
            let _ = wv4.add_DownloadStarting(&handler, &mut token);
        }

        // 6. Sensitive permissions: default DENY camera, mic, geolocation, notifications, sensors; ALLOW interactive clipboard.
        {
            let mgr = manager.clone();
            let tid = tab_id.clone();
            let cid = conversation_id.clone();
            let mut token = 0i64;
            let handler = PermissionRequestedEventHandler::create(Box::new(
                move |_, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                    let Some(args) = args else { return Ok(()); };
                    let mut kind = Default::default();
                    let _ = args.PermissionKind(&mut kind);
                    if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                        return Ok(());
                    }
                    let perm_name = if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
                        Some("camera")
                    } else if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                        Some("microphone")
                    } else if kind == COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION {
                        Some("geolocation")
                    } else if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS {
                        Some("notifications")
                    } else if kind == COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS {
                        Some("sensors")
                    } else {
                        Some("device")
                    };
                    if let Some(perm) = perm_name {
                        let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                        if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                            let _ = args3.SetSavesInProfile(false);
                        }
                        let mut uri_ptr = PWSTR::null();
                        let _ = args.Uri(&mut uri_ptr);
                        mgr.emit_event(json!({
                            "type": "permission_denied",
                            "tab_id": tid,
                            "conversation_id": cid,
                            "permission": perm,
                            "origin": take_pwstr(uri_ptr),
                        }));
                    }
                    Ok(())
                },
            ));
            let _ = core.add_PermissionRequested(&handler, &mut token);
        }

        // 7. Native WebView2 Find (`ICoreWebView2_28::Find`) event listeners.
        if let Ok(wv28) = core.cast::<ICoreWebView2_28>() {
            if let Ok(find) = wv28.Find() {
                let mgr1 = manager.clone();
                let tid1 = tab_id.clone();
                let mut t1 = 0i64;
                let h1 = FindMatchCountChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(f) = sender {
                        let mut total = 0i32;
                        let mut active = 0i32;
                        let _ = f.MatchCount(&mut total);
                        let _ = f.ActiveMatchIndex(&mut active);
                        mgr1.emit_event(json!({ "type": "find_result", "tab_id": tid1, "active": active, "total": total }));
                    }
                    Ok(())
                }));
                let _ = find.add_MatchCountChanged(&h1, &mut t1);

                let mgr2 = manager.clone();
                let tid2 = tab_id.clone();
                let mut t2 = 0i64;
                let h2 = FindActiveMatchIndexChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(f) = sender {
                        let mut total = 0i32;
                        let mut active = 0i32;
                        let _ = f.MatchCount(&mut total);
                        let _ = f.ActiveMatchIndex(&mut active);
                        mgr2.emit_event(json!({ "type": "find_result", "tab_id": tid2, "active": active, "total": total }));
                    }
                    Ok(())
                }));
                let _ = find.add_ActiveMatchIndexChanged(&h2, &mut t2);
            }
        }

        // 8. Focus / click notification to auto-dismiss main-ui popovers.
        {
            let mgr = manager.clone();
            let mut token = 0i64;
            let handler = FocusChangedEventHandler::create(Box::new(move |_, _| {
                mgr.emit_event(json!({ "type": "pointer_down" }));
                Ok(())
            }));
            let _ = controller.add_GotFocus(&handler, &mut token);
        }

        // 9. Shortcut whitelist via `ICoreWebView2Controller::add_AcceleratorKeyPressed`.
        {
            let mgr = manager.clone();
            let app_k = app_for_keys.clone();
            let mut token = 0i64;
            let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()); };
                let mut kind = Default::default();
                let _ = args.KeyEventKind(&mut kind);
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                    return Ok(());
                }
                let mut vk = 0u32;
                let _ = args.VirtualKey(&mut vk);
                let ctrl = (GetKeyState(VK_CONTROL.0 as i32) as u16 & 0x8000) != 0;
                let alt = (GetKeyState(VK_MENU.0 as i32) as u16 & 0x8000) != 0;
                let shift = (GetKeyState(VK_SHIFT.0 as i32) as u16 & 0x8000) != 0;

                let matched: Option<serde_json::Value> = if alt && !ctrl && vk == VK_LEFT.0 as u32 {
                    Some(json!({ "type": "shortcut", "action": "back" }))
                } else if alt && !ctrl && vk == VK_RIGHT.0 as u32 {
                    Some(json!({ "type": "shortcut", "action": "forward" }))
                } else if !ctrl && !alt && vk == VK_F5.0 as u32 {
                    Some(json!({ "type": "shortcut", "action": "reload" }))
                } else if ctrl && !alt {
                    match (shift, vk) {
                        (false, 0x46) => Some(json!({ "type": "shortcut", "action": "find" })),          // Ctrl+F
                        (false, 0x4C) => Some(json!({ "type": "shortcut", "action": "focus_address" })), // Ctrl+L
                        (false, 0x52) => Some(json!({ "type": "shortcut", "action": "reload" })),        // Ctrl+R
                        (false, 0x57) => Some(json!({ "type": "shortcut", "action": "close_tab" })),     // Ctrl+W
                        (false, 0x54) => Some(json!({ "type": "shortcut", "action": "open_launcher" })), // Ctrl+T
                        (true, 0x54) => Some(json!({ "type": "shortcut", "action": "reopen_closed_tab" })),
                        (false, 0xDC) => Some(json!({ "type": "shortcut", "action": "toggle_sidebar" })), // Ctrl+\
                        (false, 0x4B) => Some(json!({ "type": "shortcut", "action": "global_search" })),  // Ctrl+K
                        (true, 0x53) => Some(json!({ "type": "shortcut", "action": "toggle_conversation_list" })), // Ctrl+Shift+S
                        (true, 0x45) => Some(json!({ "type": "shortcut", "action": "toggle_thread_focus" })),      // Ctrl+Shift+E
                        (_, v) if v == VK_TAB.0 as u32 => Some(json!({ "type": "shortcut", "action": if shift { "prev_tab" } else { "next_tab" } })),
                        (_, v) if v == VK_OEM_PLUS.0 as u32 || v == VK_ADD.0 as u32 => Some(json!({ "type": "shortcut", "action": "zoom_in" })),
                        (false, v) if v == VK_OEM_MINUS.0 as u32 || v == VK_SUBTRACT.0 as u32 => Some(json!({ "type": "shortcut", "action": "zoom_out" })),
                        (false, v) if v == 0x30 || v == VK_NUMPAD0.0 as u32 => Some(json!({ "type": "shortcut", "action": "zoom_reset" })),
                        (false, 0x31..=0x39) => Some(json!({ "type": "shortcut", "action": "select_tab_index", "index": (vk - 0x31) as i64 })),
                        _ => None,
                    }
                } else {
                    None
                };

                if let Some(payload) = matched {
                    if matches!(
                        payload.get("action").and_then(|v| v.as_str()),
                        Some("global_search" | "focus_address" | "find" | "open_launcher")
                    ) {
                        if let Some(main_ui) = app_k.get_webview(MAIN_WEBVIEW_LABEL) {
                            let _ = main_ui.set_focus();
                        }
                    }
                    mgr.emit_event(payload);
                    let _ = args.SetHandled(true);
                }
                Ok(())
            }));
            let _ = controller.add_AcceleratorKeyPressed(&handler, &mut token);
        }

        // 10. Renderer crash isolation (`ProcessFailed`): tear down only on fatal browser/main-frame render exits.
        {
            let mgr = manager.clone();
            let label = format!("{}{}", super::SIDEBAR_WEBVIEW_PREFIX, tab_id);
            let mut token = 0i64;
            let handler = ProcessFailedEventHandler::create(Box::new(
                move |_, args: Option<ICoreWebView2ProcessFailedEventArgs>| {
                    let is_fatal = match args {
                        Some(ev) => {
                            let mut kind = Default::default();
                            ev.ProcessFailedKind(&mut kind)
                                .map(|_| is_fatal_webview2_process_failure(kind))
                                .unwrap_or(true)
                        }
                        None => true,
                    };
                    if is_fatal {
                        mgr.on_web_content_process_terminated(&label);
                    }
                    Ok(())
                },
            ));
            let _ = core.add_ProcessFailed(&handler, &mut token);
        }
    });
}

pub fn perform_platform_action(
    wv: &Webview,
    _tab_id: &str,
    action: &str,
    is_muted: bool,
    query: Option<&str>,
) {
    let action = action.to_string();
    let query = query.map(str::to_string);
    let _ = wv.with_webview(move |platform_wv| unsafe {
        let controller: ICoreWebView2Controller = platform_wv.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        match action.as_str() {
            "back" => {
                let _ = core.GoBack();
            }
            "forward" => {
                let _ = core.GoForward();
            }
            "stop" => {
                let _ = core.Stop();
            }
            "set_muted" => {
                if let Ok(wv8) = core.cast::<ICoreWebView2_8>() {
                    let _ = wv8.SetIsMuted(is_muted);
                }
            }
            "find_start" | "find_next" | "find_prev" | "find_stop" => {
                if let Ok(wv28) = core.cast::<ICoreWebView2_28>() {
                    if let Ok(find) = wv28.Find() {
                        match action.as_str() {
                            "find_start" => {
                                if let Ok(wv2) = core.cast::<ICoreWebView2_2>() {
                                    if let Ok(env) = wv2.Environment() {
                                        if let Ok(env15) = env.cast::<ICoreWebView2Environment15>() {
                                            if let Ok(opts) = env15.CreateFindOptions() {
                                                let _ = opts.SetFindTerm(&HSTRING::from(
                                                    query.as_deref().unwrap_or(""),
                                                ));
                                                let cb = FindStartCompletedHandler::create(Box::new(|_| Ok(())));
                                                let _ = find.Start(&opts, &cb);
                                            }
                                        }
                                    }
                                }
                            }
                            "find_next" => {
                                let _ = find.FindNext();
                            }
                            "find_prev" => {
                                let _ = find.FindPrevious();
                            }
                            "find_stop" => {
                                let _ = find.Stop();
                            }
                            _ => {}
                        }
                    }
                }
            }
            _ => {}
        }
    });
}

pub fn capture_snapshot_png(wv: &Webview, tx: oneshot::Sender<Option<Vec<u8>>>) {
    let tx_cell = Arc::new(Mutex::new(Some(tx)));
    let tx_err = tx_cell.clone();
    let res = wv.with_webview(move |platform_wv| unsafe {
        let controller: ICoreWebView2Controller = platform_wv.controller();
        let Ok(core) = controller.CoreWebView2() else {
            if let Some(s) = tx_cell.lock().unwrap().take() { let _ = s.send(None); }
            return;
        };
        let Ok(stream): Result<IStream, _> = CreateStreamOnHGlobal(Default::default(), true) else {
            if let Some(s) = tx_cell.lock().unwrap().take() { let _ = s.send(None); }
            return;
        };
        let stream_for_cb = stream.clone();
        let cb = CapturePreviewCompletedHandler::create(Box::new(move |hr| {
            let bytes = if hr.is_ok() {
                let mut stat = STATSTG::default();
                if stream_for_cb.Stat(&mut stat, STATFLAG_NONAME).is_ok() && stat.cbSize > 0 {
                    let _ = stream_for_cb.Seek(0, STREAM_SEEK_SET, None);
                    let mut buf = vec![0u8; stat.cbSize as usize];
                    let mut read = 0u32;
                    if stream_for_cb.Read(buf.as_mut_ptr() as *mut _, buf.len() as u32, Some(&mut read)).is_ok() {
                        buf.truncate(read as usize);
                        Some(buf)
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            };
            if let Some(s) = tx_cell.lock().unwrap().take() {
                let _ = s.send(bytes);
            }
            Ok(())
        }));
        let _ = core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &cb);
    });
    if res.is_err() {
        if let Some(s) = tx_err.lock().unwrap().take() {
            let _ = s.send(None);
        }
    }
}

pub fn cancel_download(
    app: &AppHandle,
    _manager: Arc<SidebarBrowserManager>,
    download_id: &str,
) -> Result<DownloadCancelOutcome, String> {
    let dl_id = download_id.to_string();
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        // Clone COM interface and release the mutex BEFORE invoking COM methods on the STA thread
        // so synchronous/re-entrant `StateChanged` callbacks never deadlock on `active_downloads()`.
        let op = active_downloads()
            .lock()
            .unwrap()
            .get(&dl_id)
            .map(|dl| dl.0.clone());
        let outcome = match op {
            None => Ok(DownloadCancelOutcome::NotActive),
            Some(dl) => unsafe {
                let mut state = Default::default();
                let state_ok = dl.State(&mut state).is_ok();
                if state_ok && state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                    active_downloads().lock().unwrap().remove(&dl_id);
                    Ok(DownloadCancelOutcome::AlreadyCompleted)
                } else if !state_ok || state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS {
                    match dl.Cancel() {
                        Ok(()) => Ok(DownloadCancelOutcome::CancelInitiated),
                        Err(e) => Err(format!("取消下载失败: {e}")),
                    }
                } else {
                    active_downloads().lock().unwrap().remove(&dl_id);
                    Ok(DownloadCancelOutcome::NotActive)
                }
            },
        };
        let _ = tx.send(outcome);
    })
    .map_err(|e| format!("无法在主线程取消下载: {e}"))?;
    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|_| "取消下载超时".to_string())?
}

pub fn attach_popup_permission_hooks(
    popup: &tauri::WebviewWindow,
    manager: Arc<SidebarBrowserManager>,
    conversation_id: String,
    popup_label: String,
) {
    let _ = popup.with_webview(move |platform_wv| unsafe {
        let controller: ICoreWebView2Controller = platform_wv.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let handler = PermissionRequestedEventHandler::create(Box::new(
            move |_, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                let Some(args) = args else { return Ok(()); };
                let mut kind = Default::default();
                let _ = args.PermissionKind(&mut kind);
                if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ {
                    let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                    return Ok(());
                }
                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                if let Ok(args3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    let _ = args3.SetSavesInProfile(false);
                }
                let mut uri_ptr = PWSTR::null();
                let _ = args.Uri(&mut uri_ptr);
                manager.emit_event(json!({
                    "type": "permission_denied",
                    "tab_id": popup_label,
                    "conversation_id": conversation_id,
                    "permission": "device",
                    "origin": take_pwstr(uri_ptr),
                }));
                Ok(())
            },
        ));
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

pub fn retry_download(app: &AppHandle, webview_label: &str, source_url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(source_url).map_err(|e| e.to_string())?;
    let app_c = app.clone();
    let label = webview_label.to_string();
    app.run_on_main_thread(move || {
        if let Some(wv) = app_c.get_webview(&label) {
            let _ = wv.navigate(parsed);
        }
    })
    .map_err(|e| e.to_string())
}

//! macOS WKWebView native adapter for sidebar browser tabs (100% public WebKit/AppKit APIs, zero private SPI).
#![allow(non_snake_case)]

use super::{unique_downloads_destination, SidebarBrowserManager, TrackedDownload, SIDEBAR_WEBVIEW_PREFIX};
use crate::sidebar_state::{is_loopback_host, SidebarStore};
use crate::tray::{MAIN_WEBVIEW_LABEL, MAIN_WINDOW_LABEL};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventMask,
    NSEventModifierFlags, NSImage, NSView, NSWindow,
};
use objc2_foundation::{
    NSData, NSDictionary, NSError, NSHTTPURLResponse, NSObject, NSObjectProtocol,
    NSProgressReporting, NSString, NSURLRequest, NSURLResponse, NSURL, NSUUID,
};
use objc2_web_kit::{
    WKContentWorld, WKDownload, WKDownloadDelegate, WKFrameInfo, WKMediaCaptureType, WKNavigation,
    WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse,
    WKNavigationResponsePolicy, WKPermissionDecision, WKScriptMessage, WKScriptMessageHandler,
    WKSecurityOrigin, WKSnapshotConfiguration, WKUIDelegate, WKUserScript,
    WKUserScriptInjectionTime, WKWebView, WKWebViewConfiguration, WKWebsiteDataStore,
    WKWindowFeatures,
};
use serde_json::json;
use std::cell::RefCell;
use std::collections::HashMap;
use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::oneshot;
use uuid::Uuid;

const ISOLATED_WORLD_NAME: &str = "crewden-sidebar-bridge";
const BRIDGE_HANDLER_NAME: &str = "sidebarBridge";

struct RetainedDelegates {
    _nav: Retained<SidebarNavigationDelegateProxy>,
    _ui: Retained<SidebarUIDelegateProxy>,
    _msg: Retained<SidebarScriptMessageHandler>,
    download_delegate: Retained<SidebarDownloadDelegate>,
}

thread_local! {
    static TAB_DELEGATES: RefCell<HashMap<String, RetainedDelegates>> = RefCell::new(HashMap::new());
    static POPUP_DELEGATES: RefCell<HashMap<String, Retained<SidebarUIDelegateProxy>>> = RefCell::new(HashMap::new());
    static ACTIVE_DOWNLOADS: RefCell<HashMap<String, Retained<WKDownload>>> = RefCell::new(HashMap::new());
    static DOWNLOAD_ID_BY_PTR: RefCell<HashMap<usize, String>> = RefCell::new(HashMap::new());
    static GLOBAL_MONITORS: RefCell<Vec<Retained<AnyObject>>> = RefCell::new(Vec::new());
}

struct NavProxyIvars {
    original: Option<Retained<ProtocolObject<dyn WKNavigationDelegate>>>,
    download_delegate: Retained<SidebarDownloadDelegate>,
    manager: Arc<SidebarBrowserManager>,
    tab_id: String,
    conversation_id: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = NavProxyIvars]
    struct SidebarNavigationDelegateProxy;

    unsafe impl NSObjectProtocol for SidebarNavigationDelegateProxy {}

    unsafe impl WKNavigationDelegate for SidebarNavigationDelegateProxy {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        unsafe fn webView_decidePolicyForNavigationAction_decisionHandler(
            &self,
            web_view: &WKWebView,
            navigation_action: &WKNavigationAction,
            decision_handler: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:decidePolicyForNavigationAction:decisionHandler:)];
                if responds {
                    orig.webView_decidePolicyForNavigationAction_decisionHandler(
                        web_view,
                        navigation_action,
                        decision_handler,
                    );
                    return;
                }
            }
            decision_handler.call((WKNavigationActionPolicy::Allow,));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        unsafe fn webView_decidePolicyForNavigationResponse_decisionHandler(
            &self,
            web_view: &WKWebView,
            navigation_response: &WKNavigationResponse,
            decision_handler: &block2::DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            let response = navigation_response.response();
            let mut is_attachment = !navigation_response.canShowMIMEType();
            let mut status_code: Option<u16> = None;

            if let Ok(http_resp) = response.downcast::<NSHTTPURLResponse>() {
                let code = http_resp.statusCode();
                if (100..=599).contains(&code) {
                    status_code = Some(code as u16);
                }
                let headers = http_resp.allHeaderFields();
                for key_name in ["Content-Disposition", "content-disposition"] {
                    let ns_key = NSString::from_str(key_name);
                    let raw_val: Option<Retained<AnyObject>> =
                        msg_send![&*headers, objectForKey: &*ns_key];
                    if let Some(val) = raw_val {
                        if let Ok(s) = val.downcast::<NSString>() {
                            if s.to_string().to_ascii_lowercase().contains("attachment") {
                                is_attachment = true;
                            }
                        }
                    }
                }
            }

            if navigation_response.isForMainFrame() {
                if let Some(code) = status_code {
                    self.ivars().manager.record_nav_update(
                        &self.ivars().tab_id,
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        Some(code),
                    );
                }
            }

            if is_attachment {
                self.ivars().manager.record_nav_update(
                    &self.ivars().tab_id,
                    None,
                    None,
                    None,
                    Some(false),
                    None,
                    None,
                    None,
                );
                decision_handler.call((WKNavigationResponsePolicy::Download,));
                return;
            }

            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:decidePolicyForNavigationResponse:decisionHandler:)];
                if responds {
                    orig.webView_decidePolicyForNavigationResponse_decisionHandler(
                        web_view,
                        navigation_response,
                        decision_handler,
                    );
                    return;
                }
            }
            decision_handler.call((WKNavigationResponsePolicy::Allow,));
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        unsafe fn webView_didStartProvisionalNavigation(
            &self,
            web_view: &WKWebView,
            navigation: Option<&WKNavigation>,
        ) {
            // Reset prior navigation HTTP status strictly at provisional navigation start
            // (decidePolicyForNavigationResponse arrives BEFORE didCommitNavigation).
            self.ivars().manager.reset_http_status(&self.ivars().tab_id);
            // Do not overwrite `tab.url` during provisional navigation so attachment downloads
            // or blocked redirects never clobber the currently displayed address bar URL.
            self.ivars().manager.record_nav_update(
                &self.ivars().tab_id,
                None,
                None,
                None,
                Some(true),
                Some(web_view.canGoBack()),
                Some(web_view.canGoForward()),
                None,
            );
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:didStartProvisionalNavigation:)];
                if responds {
                    orig.webView_didStartProvisionalNavigation(web_view, navigation);
                }
            }
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        unsafe fn webView_didCommitNavigation(
            &self,
            web_view: &WKWebView,
            navigation: Option<&WKNavigation>,
        ) {
            let url = web_view.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string());
            let title = web_view.title().map(|s| s.to_string());
            self.ivars().manager.record_nav_update(
                &self.ivars().tab_id,
                url,
                title,
                None,
                Some(true),
                Some(web_view.canGoBack()),
                Some(web_view.canGoForward()),
                None,
            );
            // Re-apply persisted mute state across in-tab navigations (works even when audio paused during unload).
            if self.ivars().manager.is_tab_muted(&self.ivars().tab_id) {
                eval_isolated_js(web_view, "window.__crewdenSetMuted && window.__crewdenSetMuted(true);");
            }
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:didCommitNavigation:)];
                if responds {
                    orig.webView_didCommitNavigation(web_view, navigation);
                }
            }
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        unsafe fn webView_didFinishNavigation(
            &self,
            web_view: &WKWebView,
            navigation: Option<&WKNavigation>,
        ) {
            let url = web_view.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string());
            let title = web_view.title().map(|s| s.to_string());
            self.ivars().manager.record_nav_update(
                &self.ivars().tab_id,
                url,
                title,
                None,
                Some(false),
                Some(web_view.canGoBack()),
                Some(web_view.canGoForward()),
                None,
            );
            if self.ivars().manager.is_tab_muted(&self.ivars().tab_id) {
                eval_isolated_js(web_view, "window.__crewdenSetMuted && window.__crewdenSetMuted(true);");
            }
            eval_isolated_js(web_view, "window.__crewdenEmitFavicon && window.__crewdenEmitFavicon();");
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:didFinishNavigation:)];
                if responds {
                    orig.webView_didFinishNavigation(web_view, navigation);
                }
            }
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        unsafe fn webView_didFailProvisionalNavigation_withError(
            &self,
            web_view: &WKWebView,
            navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            emit_navigation_failure(&self.ivars().manager, &self.ivars().tab_id, &self.ivars().conversation_id, web_view, error);
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:didFailProvisionalNavigation:withError:)];
                if responds {
                    orig.webView_didFailProvisionalNavigation_withError(web_view, navigation, error);
                }
            }
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        unsafe fn webView_didFailNavigation_withError(
            &self,
            web_view: &WKWebView,
            navigation: Option<&WKNavigation>,
            error: &NSError,
        ) {
            emit_navigation_failure(&self.ivars().manager, &self.ivars().tab_id, &self.ivars().conversation_id, web_view, error);
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webView:didFailNavigation:withError:)];
                if responds {
                    orig.webView_didFailNavigation_withError(web_view, navigation, error);
                }
            }
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        unsafe fn webView_navigationResponse_didBecomeDownload(
            &self,
            _web_view: &WKWebView,
            _navigation_response: &WKNavigationResponse,
            download: &WKDownload,
        ) {
            download.setDelegate(Some(ProtocolObject::from_ref(&*self.ivars().download_delegate)));
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        unsafe fn webView_navigationAction_didBecomeDownload(
            &self,
            _web_view: &WKWebView,
            _navigation_action: &WKNavigationAction,
            download: &WKDownload,
        ) {
            download.setDelegate(Some(ProtocolObject::from_ref(&*self.ivars().download_delegate)));
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        unsafe fn webViewWebContentProcessDidTerminate(&self, web_view: &WKWebView) {
            let label = format!("{SIDEBAR_WEBVIEW_PREFIX}{}", self.ivars().tab_id);
            self.ivars()
                .manager
                .on_web_content_process_terminated(&label);
            if let Some(orig) = &self.ivars().original {
                let responds: bool =
                    msg_send![orig, respondsToSelector: objc2::sel!(webViewWebContentProcessDidTerminate:)];
                if responds {
                    orig.webViewWebContentProcessDidTerminate(web_view);
                }
            }
        }
    }
);

struct UiProxyIvars {
    original: Option<Retained<ProtocolObject<dyn WKUIDelegate>>>,
    manager: Arc<SidebarBrowserManager>,
    tab_id: String,
    conversation_id: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = UiProxyIvars]
    struct SidebarUIDelegateProxy;

    unsafe impl NSObjectProtocol for SidebarUIDelegateProxy {}

    unsafe impl WKUIDelegate for SidebarUIDelegateProxy {
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        unsafe fn webView_createWebViewWithConfiguration_forNavigationAction_windowFeatures(
            &self,
            web_view: &WKWebView,
            configuration: &WKWebViewConfiguration,
            navigation_action: &WKNavigationAction,
            window_features: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            if let Some(orig) = &self.ivars().original {
                let responds: bool = msg_send![
                    orig,
                    respondsToSelector: objc2::sel!(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:)
                ];
                if responds {
                    orig.webView_createWebViewWithConfiguration_forNavigationAction_windowFeatures(
                        web_view,
                        configuration,
                        navigation_action,
                        window_features,
                    )
                } else {
                    None
                }
            } else {
                None
            }
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        unsafe fn webView_requestMediaCapturePermissionForOrigin_initiatedByFrame_type_decisionHandler(
            &self,
            _web_view: &WKWebView,
            origin: &WKSecurityOrigin,
            _frame: &WKFrameInfo,
            media_type: WKMediaCaptureType,
            decision_handler: &block2::DynBlock<dyn Fn(WKPermissionDecision)>,
        ) {
            let perm = if media_type == WKMediaCaptureType::Camera {
                "camera"
            } else if media_type == WKMediaCaptureType::Microphone {
                "microphone"
            } else {
                "camera_and_microphone"
            };
            self.ivars().manager.emit_event(json!({
                "type": "permission_denied",
                "tab_id": self.ivars().tab_id,
                "conversation_id": self.ivars().conversation_id,
                "permission": perm,
                "origin": origin.host().to_string(),
            }));
            decision_handler.call((WKPermissionDecision::Deny,));
        }
    }
);

struct DownloadDelegateIvars {
    app: AppHandle,
    manager: Arc<SidebarBrowserManager>,
    tab_id: String,
    storage_key: String,
    user_id: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DownloadDelegateIvars]
    struct SidebarDownloadDelegate;

    unsafe impl NSObjectProtocol for SidebarDownloadDelegate {}

    unsafe impl WKDownloadDelegate for SidebarDownloadDelegate {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        unsafe fn download_decideDestinationUsingResponse_suggestedFilename_completionHandler(
            &self,
            download: &WKDownload,
            response: &NSURLResponse,
            suggested_filename: &NSString,
            completion_handler: &block2::DynBlock<dyn Fn(*mut NSURL)>,
        ) {
            let suggested = suggested_filename.to_string();
            let source_url = download
                .originalRequest()
                .and_then(|r| r.URL())
                .and_then(|u| u.absoluteString())
                .or_else(|| response.URL().and_then(|u| u.absoluteString()))
                .map(|s| s.to_string())
                .unwrap_or_default();
            let total_bytes = {
                let expected = response.expectedContentLength();
                if expected > 0 { Some(expected as u64) } else { None }
            };

            let Ok((file_name, dest_path)) = unique_downloads_destination(&suggested) else {
                completion_handler.call((std::ptr::null_mut(),));
                return;
            };
            let download_id = format!("dl-{}", Uuid::new_v4().simple());
            let ptr_key = download as *const WKDownload as usize;
            let retained = Retained::retain(download as *const WKDownload as *mut WKDownload);
            if let Some(dl_ret) = retained {
                ACTIVE_DOWNLOADS.with(|m| {
                    m.borrow_mut().insert(download_id.clone(), dl_ret);
                });
                DOWNLOAD_ID_BY_PTR.with(|m| {
                    m.borrow_mut().insert(ptr_key, download_id.clone());
                });
            }

            self.ivars().manager.register_download(TrackedDownload {
                download_id: download_id.clone(),
                storage_key: self.ivars().storage_key.clone(),
                user_id: self.ivars().user_id.clone(),
                tab_id: self.ivars().tab_id.clone(),
                source_url,
                file_name,
                dest_path: dest_path.clone(),
                status: "downloading".into(),
                received_bytes: 0,
                total_bytes,
            });

            // Spawn lightweight progress poller dispatching NSProgress reads onto the AppKit main thread.
            let app_poll = self.ivars().app.clone();
            let mgr_poll = self.ivars().manager.clone();
            let dl_id_poll = download_id.clone();
            let dest_poll = dest_path.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(180)).await;
                    let (tx, rx) = tokio::sync::oneshot::channel::<Option<(u64, Option<u64>)>>();
                    let dl_id_main = dl_id_poll.clone();
                    let dest_main = dest_poll.clone();
                    if app_poll
                        .run_on_main_thread(move || {
                            let sample = ACTIVE_DOWNLOADS.with(|m| {
                                let map = m.borrow();
                                map.get(&dl_id_main).map(|dl| {
                                    let progress = dl.progress();
                                    let done_prog = progress.completedUnitCount().max(0) as u64;
                                    let total_prog = progress.totalUnitCount();
                                    let done_fs = std::fs::metadata(&dest_main)
                                        .map(|meta| meta.len())
                                        .unwrap_or(0);
                                    let rec = done_prog.max(done_fs);
                                    let tot = if total_prog > 0 {
                                        Some(total_prog as u64)
                                    } else {
                                        total_bytes
                                    };
                                    (rec, tot)
                                })
                            });
                            let _ = tx.send(sample);
                        })
                        .is_err()
                    {
                        break;
                    }
                    match rx.await {
                        Ok(Some((rec, tot))) => {
                            mgr_poll.update_download_progress(
                                &dl_id_poll,
                                "downloading",
                                rec,
                                tot,
                                None,
                            );
                        }
                        _ => break,
                    }
                }
            });

            let ns_path = NSString::from_str(&dest_path.to_string_lossy());
            let file_url = NSURL::fileURLWithPath(&ns_path);
            let raw_ptr = Retained::as_ptr(&file_url) as *mut NSURL;
            completion_handler.call((raw_ptr,));
        }

        #[unsafe(method(downloadDidFinish:))]
        unsafe fn downloadDidFinish(&self, download: &WKDownload) {
            let ptr_key = download as *const WKDownload as usize;
            let dl_id = DOWNLOAD_ID_BY_PTR.with(|m| m.borrow_mut().remove(&ptr_key));
            if let Some(id) = dl_id {
                ACTIVE_DOWNLOADS.with(|m| {
                    m.borrow_mut().remove(&id);
                });
                let progress = download.progress();
                let done = progress.completedUnitCount().max(0) as u64;
                let total = progress.totalUnitCount();
                let total_opt = if total > 0 { Some(total as u64) } else { Some(done) };
                self.ivars()
                    .manager
                    .update_download_progress(&id, "completed", done, total_opt, None);
            }
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        unsafe fn download_didFailWithError_resumeData(
            &self,
            download: &WKDownload,
            error: &NSError,
            _resume_data: Option<&NSData>,
        ) {
            let ptr_key = download as *const WKDownload as usize;
            let dl_id = DOWNLOAD_ID_BY_PTR.with(|m| m.borrow_mut().remove(&ptr_key));
            if let Some(id) = dl_id {
                let was_active = ACTIVE_DOWNLOADS.with(|m| m.borrow_mut().remove(&id).is_some());
                // Skip emitting failure if user already cancelled (`cancel_download` removes from ACTIVE_DOWNLOADS).
                if !was_active || error.code() == -999 {
                    return;
                }
                let desc = error.localizedDescription().to_string();
                self.ivars()
                    .manager
                    .update_download_progress(&id, "failed", 0, None, Some(&desc));
            }
        }
    }
);

struct MsgHandlerIvars {
    manager: Arc<SidebarBrowserManager>,
    tab_id: String,
    conversation_id: String,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = MsgHandlerIvars]
    struct SidebarScriptMessageHandler;

    unsafe impl NSObjectProtocol for SidebarScriptMessageHandler {}

    unsafe impl WKScriptMessageHandler for SidebarScriptMessageHandler {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        unsafe fn userContentController_didReceiveScriptMessage(
            &self,
            _user_content_controller: &objc2_web_kit::WKUserContentController,
            message: &WKScriptMessage,
        ) {
            let body = message.body();
            let Ok(text) = body.downcast::<NSString>() else {
                return;
            };
            let Ok(val) = serde_json::from_str::<serde_json::Value>(&text.to_string()) else {
                return;
            };
            let Some(kind) = val.get("kind").and_then(|v| v.as_str()) else {
                return;
            };
            match kind {
                "favicon" => {
                    let fav = val
                        .get("url")
                        .and_then(|v| v.as_str())
                        .filter(|u| {
                            u.starts_with("http://")
                                || u.starts_with("https://")
                                || u.starts_with("data:image/")
                        })
                        .map(str::to_string);
                    let title = val
                        .get("title")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    if fav.is_some() || title.is_some() {
                        self.ivars().manager.record_nav_update(
                            &self.ivars().tab_id,
                            None,
                            title,
                            fav,
                            Some(false),
                            None,
                            None,
                            None,
                        );
                    }
                }
                "audio" => {
                    if let Some(playing) = val.get("playing").and_then(|v| v.as_bool()) {
                        self.ivars().manager.update_audio_state(&self.ivars().tab_id, playing, None);
                    }
                }
                "find_result" => {
                    let active = val.get("active").and_then(|v| v.as_i64()).unwrap_or(0);
                    let total = val.get("total").and_then(|v| v.as_i64()).unwrap_or(0);
                    self.ivars().manager.emit_event(json!({
                        "type": "find_result",
                        "tab_id": self.ivars().tab_id,
                        "active": active,
                        "total": total,
                    }));
                }
                "permission_denied" => {
                    if let Some(perm) = val.get("permission").and_then(|v| v.as_str()) {
                        if matches!(perm, "geolocation" | "notifications" | "display_capture") {
                            let origin = val.get("origin").and_then(|v| v.as_str()).unwrap_or("");
                            self.ivars().manager.emit_event(json!({
                                "type": "permission_denied",
                                "tab_id": self.ivars().tab_id,
                                "conversation_id": self.ivars().conversation_id,
                                "permission": perm,
                                "origin": origin,
                            }));
                        }
                    }
                }
                _ => {}
            }
        }
    }
);

fn emit_navigation_failure(
    manager: &SidebarBrowserManager,
    tab_id: &str,
    conversation_id: &str,
    web_view: &WKWebView,
    error: &NSError,
) {
    // Ignore benign cancelled navigations (-999) and WebKit frame load interrupted by download (102).
    let code = error.code();
    if code == -999 || code == 102 {
        return;
    }
    let url = unsafe { web_view.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string()) }
        .filter(|s| !s.is_empty())
        .or_else(|| manager.tab_url(tab_id))
        .unwrap_or_default();
    let is_loopback = url::Url::parse(&url).map(|u| is_loopback_host(&u)).unwrap_or(false);
    let message = error.localizedDescription().to_string();
    manager.emit_event(json!({
        "type": "navigation_failed",
        "tab_id": tab_id,
        "conversation_id": conversation_id,
        "url": url,
        "code": code,
        "message": message,
        "is_loopback": is_loopback,
    }));
}

fn build_isolated_world_script(nonce: &str) -> String {
    format!(
        r#"(function() {{
  const NONCE = {nonce:?};
  const post = (obj) => {{
    try {{ window.webkit.messageHandlers.{handler}.postMessage(JSON.stringify(obj)); }} catch (_) {{}}
  }};

  // 1. Favicon & document.title discovery
  window.__crewdenEmitFavicon = () => {{
    try {{
      const link = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
      const href = link && link.href ? link.href : (location.origin && location.origin !== 'null' ? location.origin + '/favicon.ico' : '');
      const title = (document.title || '').trim();
      if (href || title) post({{ kind: 'favicon', url: href, title }});
    }} catch (_) {{}}
  }};

  // 2. DOM <audio>/<video> + Web Audio activity & muting (no private Apple SPI)
  let tabMuted = false;
  let webAudioPlaying = false;
  const priorMuted = new WeakMap();
  const isMediaPlaying = (el) => !el.paused && !el.ended && el.readyState > 0 && el.volume > 0 && !el.muted;
  const computeAudio = () => {{
    let domPlaying = false;
    document.querySelectorAll('audio, video').forEach((el) => {{
      if (tabMuted) {{
        if (!priorMuted.has(el)) priorMuted.set(el, Boolean(el.muted));
        el.muted = true;
      }}
      if (!el.paused && !el.ended && el.readyState > 0) domPlaying = true;
    }});
    post({{ kind: 'audio', playing: domPlaying || webAudioPlaying }});
  }};
  window.__crewdenSetMuted = (muted) => {{
    tabMuted = Boolean(muted);
    document.querySelectorAll('audio, video').forEach((el) => {{
      if (tabMuted) {{
        if (!priorMuted.has(el)) priorMuted.set(el, Boolean(el.muted));
        el.muted = true;
      }} else if (priorMuted.has(el)) {{
        el.muted = priorMuted.get(el);
        priorMuted.delete(el);
      }}
    }});
    window.dispatchEvent(new CustomEvent('crewden-mute-' + NONCE, {{ detail: {{ muted: tabMuted }} }}));
    computeAudio();
  }};
  ['play', 'playing', 'pause', 'ended', 'volumechange', 'emptied'].forEach((ev) => {{
    document.addEventListener(ev, computeAudio, true);
  }});
  window.addEventListener('crewden-signal-' + NONCE, (ev) => {{
    const d = ev && ev.detail;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'permission_denied' && (d.permission === 'geolocation' || d.permission === 'notifications' || d.permission === 'display_capture')) {{
      post({{ kind: 'permission_denied', permission: d.permission, origin: location.host || '' }});
    }} else if (d.type === 'web_audio_state' && typeof d.playing === 'boolean') {{
      webAudioPlaying = d.playing;
      computeAudio();
    }}
  }});

  // 3. CSS Custom Highlight API (CSS.highlights) in-page Find — zero DOM mutation!
  let findRanges = [];
  let findIdx = -1;
  let styleEl = null;
  const ensureHighlightCss = () => {{
    if (styleEl && styleEl.isConnected) return;
    styleEl = document.createElement('style');
    styleEl.textContent = '::highlight(crewden-find-all){{background:#fde68a;color:#111}}::highlight(crewden-find-active){{background:#f97316;color:#fff}}';
    (document.head || document.documentElement).appendChild(styleEl);
  }};
  const applyHighlights = () => {{
    if (!window.CSS || !CSS.highlights) return;
    CSS.highlights.delete('crewden-find-all');
    CSS.highlights.delete('crewden-find-active');
    if (findRanges.length === 0) return;
    ensureHighlightCss();
    CSS.highlights.set('crewden-find-all', new Highlight(...findRanges));
    if (findIdx >= 0 && findIdx < findRanges.length) {{
      const activeRange = findRanges[findIdx];
      CSS.highlights.set('crewden-find-active', new Highlight(activeRange));
      const rect = activeRange.getBoundingClientRect();
      if (rect && (rect.top < 40 || rect.bottom > window.innerHeight - 40)) {{
        window.scrollBy({{ top: rect.top - window.innerHeight / 2, behavior: 'instant' }});
      }}
    }}
  }};
  const collectRanges = (root, needleLower, out) => {{
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {{
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') continue;
      const cs = getComputedStyle(parent);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const text = node.nodeValue || '';
      const lower = text.toLowerCase();
      let pos = 0;
      while ((pos = lower.indexOf(needleLower, pos)) !== -1) {{
        const r = document.createRange();
        r.setStart(node, pos);
        r.setEnd(node, pos + needleLower.length);
        out.push(r);
        pos += needleLower.length;
        if (out.length >= 2000) return;
      }}
    }}
  }};
  window.__crewdenFind = {{
    start(q) {{
      const needle = (q || '').trim().toLowerCase();
      findRanges = [];
      findIdx = -1;
      if (!needle) {{
        applyHighlights();
        post({{ kind: 'find_result', active: 0, total: 0 }});
        return;
      }}
      collectRanges(document.body || document.documentElement, needle, findRanges);
      findIdx = findRanges.length > 0 ? 0 : -1;
      applyHighlights();
      post({{ kind: 'find_result', active: findIdx >= 0 ? findIdx + 1 : 0, total: findRanges.length }});
    }},
    step(delta) {{
      if (findRanges.length === 0) {{
        post({{ kind: 'find_result', active: 0, total: 0 }});
        return;
      }}
      findIdx = (findIdx + delta + findRanges.length) % findRanges.length;
      applyHighlights();
      post({{ kind: 'find_result', active: findIdx + 1, total: findRanges.length }});
    }},
    stop() {{
      findRanges = [];
      findIdx = -1;
      applyHighlights();
      post({{ kind: 'find_result', active: 0, total: 0 }});
    }},
  }};
}})();"#,
        nonce = nonce,
        handler = BRIDGE_HANDLER_NAME
    )
}

fn build_page_world_shim(nonce: &str) -> String {
    format!(
        r#"(function() {{
  const NONCE = {nonce:?};
  const signal = (detail) => {{
    try {{ window.dispatchEvent(new CustomEvent('crewden-signal-' + NONCE, {{ detail }})); }} catch (_) {{}}
  }};

  // 1. Default-deny sensitive permissions (geolocation, notifications, display capture) without macOS system popups.
  if (navigator.geolocation) {{
    const denyGeo = (success, err) => {{
      signal({{ type: 'permission_denied', permission: 'geolocation' }});
      if (typeof err === 'function') {{
        err({{ code: 1, message: 'Geolocation denied in Crewden sidebar', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 }});
      }}
    }};
    try {{
      navigator.geolocation.getCurrentPosition = denyGeo;
      navigator.geolocation.watchPosition = (s, e) => {{ denyGeo(s, e); return 0; }};
    }} catch (_) {{}}
  }}
  if (typeof Notification !== 'undefined') {{
    try {{
      Object.defineProperty(Notification, 'permission', {{ get: () => 'denied', configurable: true }});
      Notification.requestPermission = (cb) => {{
        signal({{ type: 'permission_denied', permission: 'notifications' }});
        if (typeof cb === 'function') cb('denied');
        return Promise.resolve('denied');
      }};
    }} catch (_) {{}}
  }}
  if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {{
    try {{
      navigator.mediaDevices.getDisplayMedia = () => {{
        signal({{ type: 'permission_denied', permission: 'display_capture' }});
        return Promise.reject(new DOMException('Display capture denied in Crewden sidebar', 'NotAllowedError'));
      }};
    }} catch (_) {{}}
  }}

  // 2. Web Audio master gain wrapper for non-SPI tab mute + playing detection.
  const OrigAC = window.AudioContext || window.webkitAudioContext;
  if (OrigAC) {{
    const activeGains = new Set();
    let muted = false;
    window.addEventListener('crewden-mute-' + NONCE, (ev) => {{
      muted = Boolean(ev && ev.detail && ev.detail.muted);
      activeGains.forEach((g) => {{ try {{ g.gain.value = muted ? 0 : 1; }} catch (_) {{}} }});
    }});
    const WrappedAC = function(...args) {{
      const ctx = new OrigAC(...args);
      try {{
        const realDest = ctx.destination;
        const master = ctx.createGain();
        master.gain.value = muted ? 0 : 1;
        master.connect(realDest);
        activeGains.add(master);
        Object.defineProperty(ctx, 'destination', {{ get: () => master, configurable: true }});
        ctx.addEventListener('statechange', () => {{
          signal({{ type: 'web_audio_state', playing: ctx.state === 'running' }});
        }});
      }} catch (_) {{}}
      return ctx;
    }};
    WrappedAC.prototype = OrigAC.prototype;
    window.AudioContext = WrappedAC;
    if (window.webkitAudioContext) window.webkitAudioContext = WrappedAC;
  }}
}})();"#,
        nonce = nonce
    )
}

fn eval_isolated_js(web_view: &WKWebView, js: &str) {
    unsafe {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let world_name = NSString::from_str(ISOLATED_WORLD_NAME);
        let world = WKContentWorld::worldWithName(&world_name, mtm);
        let code = NSString::from_str(js);
        web_view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(&code, None, &world, None);
    }
}

pub fn attach_platform_hooks(
    child: &Webview,
    manager: Arc<SidebarBrowserManager>,
    tab_id: String,
    conversation_id: String,
    storage_key: String,
    user_id: String,
) {
    let app_for_dl = child.app_handle().clone();
    let tab_id_for_closure = tab_id.clone();
    let _ = child.with_webview(move |platform_wv| unsafe {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let wk_ptr = platform_wv.inner().cast::<WKWebView>();
        let wk: &WKWebView = &*wk_ptr;

        // Enable macOS two-finger swipe back/forward gestures.
        wk.setAllowsBackForwardNavigationGestures(true);

        let nonce = Uuid::new_v4().simple().to_string();
        let config = wk.configuration();
        let ucc = config.userContentController();

        // Register isolated WKContentWorld message handler (NEVER registered on pageWorld!).
        let isolated_world = WKContentWorld::worldWithName(&NSString::from_str(ISOLATED_WORLD_NAME), mtm);
        let msg_handler = mtm.alloc::<SidebarScriptMessageHandler>().set_ivars(MsgHandlerIvars {
            manager: manager.clone(),
            tab_id: tab_id_for_closure.clone(),
            conversation_id: conversation_id.clone(),
        });
        let msg_handler: Retained<SidebarScriptMessageHandler> = msg_send![super(msg_handler), init];
        let handler_name = NSString::from_str(BRIDGE_HANDLER_NAME);
        ucc.addScriptMessageHandler_contentWorld_name(
            ProtocolObject::from_ref(&*msg_handler),
            &isolated_world,
            &handler_name,
        );

        // Inject isolated-world bridge script (document start so persisted mute applies immediately before media starts)
        // + zero-privilege pageWorld shim (document start, all frames).
        let isolated_js = NSString::from_str(&build_isolated_world_script(&nonce));
        let isolated_script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
            mtm.alloc::<WKUserScript>(),
            &isolated_js,
            WKUserScriptInjectionTime::AtDocumentStart,
            false,
            &isolated_world,
        );
        ucc.addUserScript(&isolated_script);

        let page_world = WKContentWorld::pageWorld(mtm);
        let shim_js = NSString::from_str(&build_page_world_shim(&nonce));
        let shim_script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
            mtm.alloc::<WKUserScript>(),
            &shim_js,
            WKUserScriptInjectionTime::AtDocumentStart,
            false,
            &page_world,
        );
        ucc.addUserScript(&shim_script);

        // Install download delegate + forwarding navigation & UI delegates (preserving wry originals!).
        let dl_delegate = mtm.alloc::<SidebarDownloadDelegate>().set_ivars(DownloadDelegateIvars {
            app: app_for_dl,
            manager: manager.clone(),
            tab_id: tab_id_for_closure.clone(),
            storage_key,
            user_id,
        });
        let dl_delegate: Retained<SidebarDownloadDelegate> = msg_send![super(dl_delegate), init];

        let orig_nav = wk.navigationDelegate();
        let nav_proxy = mtm.alloc::<SidebarNavigationDelegateProxy>().set_ivars(NavProxyIvars {
            original: orig_nav,
            download_delegate: dl_delegate.clone(),
            manager: manager.clone(),
            tab_id: tab_id_for_closure.clone(),
            conversation_id: conversation_id.clone(),
        });
        let nav_proxy: Retained<SidebarNavigationDelegateProxy> = msg_send![super(nav_proxy), init];
        wk.setNavigationDelegate(Some(ProtocolObject::from_ref(&*nav_proxy)));

        let orig_ui = wk.UIDelegate();
        let ui_proxy = mtm.alloc::<SidebarUIDelegateProxy>().set_ivars(UiProxyIvars {
            original: orig_ui,
            manager,
            tab_id: tab_id_for_closure.clone(),
            conversation_id,
        });
        let ui_proxy: Retained<SidebarUIDelegateProxy> = msg_send![super(ui_proxy), init];
        wk.setUIDelegate(Some(ProtocolObject::from_ref(&*ui_proxy)));

        let _ = nonce;
        TAB_DELEGATES.with(|m| {
            m.borrow_mut().insert(
                tab_id_for_closure,
                RetainedDelegates {
                    _nav: nav_proxy,
                    _ui: ui_proxy,
                    _msg: msg_handler,
                    download_delegate: dl_delegate,
                },
            );
        });
    });
}

pub fn perform_platform_action(
    wv: &Webview,
    tab_id: &str,
    action: &str,
    is_muted: bool,
    query: Option<&str>,
) {
    let action = action.to_string();
    let query = query.map(str::to_string);
    let tab_id = tab_id.to_string();
    let _ = wv.with_webview(move |platform_wv| unsafe {
        let wk: &WKWebView = &*platform_wv.inner().cast::<WKWebView>();
        match action.as_str() {
            "back" => {
                if wk.canGoBack() {
                    let _ = wk.goBack();
                }
            }
            "forward" => {
                if wk.canGoForward() {
                    let _ = wk.goForward();
                }
            }
            "stop" => {
                wk.stopLoading();
            }
            "set_muted" => {
                let js = format!(
                    "window.__crewdenSetMuted && window.__crewdenSetMuted({});",
                    if is_muted { "true" } else { "false" }
                );
                eval_isolated_js(wk, &js);
            }
            "find_start" => {
                let q = serde_json::to_string(query.as_deref().unwrap_or("")).unwrap_or_else(|_| "\"\"".into());
                eval_isolated_js(wk, &format!("window.__crewdenFind && window.__crewdenFind.start({q});"));
            }
            "find_next" => {
                eval_isolated_js(wk, "window.__crewdenFind && window.__crewdenFind.step(1);");
            }
            "find_prev" => {
                eval_isolated_js(wk, "window.__crewdenFind && window.__crewdenFind.step(-1);");
            }
            "find_stop" => {
                eval_isolated_js(wk, "window.__crewdenFind && window.__crewdenFind.stop();");
            }
            _ => {
                let _ = tab_id;
            }
        }
    });
}

pub fn capture_snapshot_png(wv: &Webview, tx: oneshot::Sender<Option<Vec<u8>>>) {
    let tx_cell = Arc::new(Mutex::new(Some(tx)));
    let tx_err = tx_cell.clone();
    let res = wv.with_webview(move |platform_wv| unsafe {
        let Some(mtm) = MainThreadMarker::new() else {
            if let Some(sender) = tx_cell.lock().unwrap().take() {
                let _ = sender.send(None);
            }
            return;
        };
        let wk: &WKWebView = &*platform_wv.inner().cast::<WKWebView>();
        let cfg = WKSnapshotConfiguration::new(mtm);
        let block = RcBlock::new(move |img_ptr: *mut NSImage, _err_ptr: *mut NSError| {
            let png = if !img_ptr.is_null() {
                let image: &NSImage = &*img_ptr;
                image.TIFFRepresentation().and_then(|tiff| {
                    NSBitmapImageRep::imageRepWithData(&tiff).and_then(|rep| {
                        let props = NSDictionary::new();
                        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &props)
                            .map(|data| data.to_vec())
                    })
                })
            } else {
                None
            };
            if let Some(sender) = tx_cell.lock().unwrap().take() {
                let _ = sender.send(png);
            }
        });
        wk.takeSnapshotWithConfiguration_completionHandler(Some(&cfg), &block);
    });
    if res.is_err() {
        if let Some(sender) = tx_err.lock().unwrap().take() {
            let _ = sender.send(None);
        }
    }
}

pub fn cancel_download(app: &AppHandle, download_id: &str) {
    let dl_id = download_id.to_string();
    let _ = app.run_on_main_thread(move || {
        let dl = ACTIVE_DOWNLOADS.with(|m| m.borrow_mut().remove(&dl_id));
        if let Some(download) = dl {
            let ptr_key = Retained::as_ptr(&download) as usize;
            DOWNLOAD_ID_BY_PTR.with(|m| {
                m.borrow_mut().remove(&ptr_key);
            });
            unsafe {
                download.cancel(None);
            }
        }
    });
}

pub fn cleanup_tab_delegates(app: &AppHandle, tab_id: &str) {
    let tid = tab_id.to_string();
    let _ = app.run_on_main_thread(move || {
        TAB_DELEGATES.with(|m| {
            m.borrow_mut().remove(&tid);
        });
    });
}

pub fn cleanup_all_tab_delegates(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        TAB_DELEGATES.with(|m| {
            m.borrow_mut().clear();
        });
        POPUP_DELEGATES.with(|m| {
            m.borrow_mut().clear();
        });
    });
}

pub fn cleanup_popup_delegate(app: &AppHandle, popup_label: &str) {
    let lbl = popup_label.to_string();
    let _ = app.run_on_main_thread(move || {
        POPUP_DELEGATES.with(|m| {
            m.borrow_mut().remove(&lbl);
        });
    });
}

pub fn attach_popup_permission_hooks(
    popup: &tauri::WebviewWindow,
    manager: Arc<SidebarBrowserManager>,
    conversation_id: String,
    popup_label: String,
) {
    let label_for_store = popup_label.clone();
    let _ = popup.with_webview(move |platform_wv| unsafe {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let wk: &WKWebView = &*platform_wv.inner().cast::<WKWebView>();
        let orig_ui = wk.UIDelegate();
        let ui_proxy = mtm.alloc::<SidebarUIDelegateProxy>().set_ivars(UiProxyIvars {
            original: orig_ui,
            manager,
            tab_id: popup_label.clone(),
            conversation_id,
        });
        let ui_proxy: Retained<SidebarUIDelegateProxy> = msg_send![super(ui_proxy), init];
        wk.setUIDelegate(Some(ProtocolObject::from_ref(&*ui_proxy)));
        let nonce = Uuid::new_v4().simple().to_string();
        let page_world = WKContentWorld::pageWorld(mtm);
        let shim_js = NSString::from_str(&build_page_world_shim(&nonce));
        let shim_script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
            mtm.alloc::<WKUserScript>(),
            &shim_js,
            WKUserScriptInjectionTime::AtDocumentStart,
            false,
            &page_world,
        );
        wk.configuration().userContentController().addUserScript(&shim_script);
        POPUP_DELEGATES.with(|m| {
            m.borrow_mut().insert(label_for_store, ui_proxy);
        });
    });
}

pub enum MacosCmdWAction {
    ClosedPopup,
    CloseSidebarTab,
    HideMainWindow,
}

/// Determine the exact Cmd+W target on macOS:
/// 1) If an OAuth popup window is key, close that popup directly.
/// 2) If focus is inside a sidebar child WKWebView or main-ui sidebar DOM pane, close active sidebar tab.
/// 3) Otherwise hide the main Crewden window (so left chat/composer Cmd+W never hijacks sidebar tabs).
pub fn resolve_cmd_w_action(app: &AppHandle, manager: &SidebarBrowserManager) -> MacosCmdWAction {
    let Some(mtm) = MainThreadMarker::new() else {
        return if manager.has_focused_sidebar_pane() {
            MacosCmdWAction::CloseSidebarTab
        } else {
            MacosCmdWAction::HideMainWindow
        };
    };
    let ns_app = NSApplication::sharedApplication(mtm);
    if let Some(key_win) = ns_app.keyWindow() {
        let key_ptr = Retained::as_ptr(&key_win) as usize;
        // Check if any tracked OAuth popup matches the key window.
        for (lbl, wv_win) in app.webview_windows() {
            if lbl.starts_with(super::SIDEBAR_POPUP_PREFIX) {
                if let Ok(raw) = wv_win.ns_window() {
                    if raw as usize == key_ptr {
                        let _ = wv_win.close();
                        return MacosCmdWAction::ClosedPopup;
                    }
                }
            }
        }
        // Check if main window's firstResponder is inside a sidebar child WKWebView (not main-ui).
        if let Some(main_win) = app.get_window(MAIN_WINDOW_LABEL) {
            if let Ok(main_raw) = main_win.ns_window() {
                if main_raw as usize == key_ptr {
                    if let Some(first_resp) = key_win.firstResponder() {
                        if let Ok(resp_view) = first_resp.downcast::<NSView>() {
                            if !is_descendant_of_main_ui(app, Retained::as_ptr(&resp_view)) {
                                return MacosCmdWAction::CloseSidebarTab;
                            }
                        }
                    }
                }
            }
        }
    }
    if manager.has_focused_sidebar_pane() {
        MacosCmdWAction::CloseSidebarTab
    } else {
        MacosCmdWAction::HideMainWindow
    }
}

pub fn retry_download(app: &AppHandle, webview_label: &str, source_url: &str) -> Result<(), String> {
    let Some(tab_id) = webview_label.strip_prefix(SIDEBAR_WEBVIEW_PREFIX) else {
        return Err("无效的侧栏标签".into());
    };
    let app_c = app.clone();
    let label = webview_label.to_string();
    let url_s = source_url.to_string();
    let tab_id_owned = tab_id.to_string();
    app.run_on_main_thread(move || {
        let Some(wv) = app_c.get_webview(&label) else {
            return;
        };
        let _ = wv.with_webview(move |platform_wv| unsafe {
            let wk: &WKWebView = &*platform_wv.inner().cast::<WKWebView>();
            let Some(ns_url) = NSURL::URLWithString(&NSString::from_str(&url_s)) else {
                return;
            };
            let req = NSURLRequest::requestWithURL(&ns_url);
            let tab_for_cb = tab_id_owned.clone();
            let block = RcBlock::new(move |dl_ptr: NonNull<WKDownload>| {
                let dl: &WKDownload = dl_ptr.as_ref();
                TAB_DELEGATES.with(|m| {
                    if let Some(entry) = m.borrow().get(&tab_for_cb) {
                        dl.setDelegate(Some(ProtocolObject::from_ref(&*entry.download_delegate)));
                    }
                });
            });
            wk.startDownloadUsingRequest_completionHandler(&req, &block);
        });
    })
    .map_err(|e| e.to_string())
}

pub fn remove_data_stores(app: &AppHandle, uuids: Vec<Uuid>) {
    if uuids.is_empty() {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        for uuid in uuids {
            let Some(ns_uuid) = NSUUID::initWithUUIDString(
                NSUUID::alloc(),
                &NSString::from_str(&uuid.to_string()),
            ) else {
                continue;
            };
            let block = RcBlock::new(|_err: *mut NSError| {});
            WKWebsiteDataStore::removeDataStoreForIdentifier_completionHandler(&ns_uuid, &block, mtm);
        }
    });
}

fn is_descendant_of_main_ui(app: &AppHandle, view_ptr: *const NSView) -> bool {
    let Some(main_wv) = app.get_webview(MAIN_WEBVIEW_LABEL) else {
        return false;
    };
    let flag = Arc::new(Mutex::new(false));
    let flag_c = flag.clone();
    let target = view_ptr as usize;
    let _ = main_wv.with_webview(move |platform_wv| unsafe {
        let main_view: &NSView = &*platform_wv.inner().cast::<NSView>();
        let hit: &NSView = &*(target as *const NSView);
        if hit.isDescendantOf(main_view) {
            *flag_c.lock().unwrap() = true;
        }
    });
    let result = *flag.lock().unwrap();
    result
}

/// Map whitelisted AppKit `KeyDown` shortcuts when firstResponder is inside a sidebar child `WKWebView`.
fn match_macos_sidebar_shortcut(
    cmd: bool,
    ctrl: bool,
    shift: bool,
    opt: bool,
    chars: &str,
) -> Option<serde_json::Value> {
    // Shift+Tab on AppKit yields NSBackTabCharacter (`\u{19}`).
    if ctrl && !cmd && !opt && (chars == "\t" || chars == "\u{19}") {
        Some(json!({ "type": "shortcut", "action": if shift || chars == "\u{19}" { "prev_tab" } else { "next_tab" } }))
    } else if cmd && !ctrl && !opt {
        match (shift, chars) {
            (false, "f") => Some(json!({ "type": "shortcut", "action": "find" })),
            (false, "l") => Some(json!({ "type": "shortcut", "action": "focus_address" })),
            (false, "r") => Some(json!({ "type": "shortcut", "action": "reload" })),
            (false, "w") => Some(json!({ "type": "shortcut", "action": "close_tab" })),
            (false, "t") => Some(json!({ "type": "shortcut", "action": "open_launcher" })),
            (true, "t") => Some(json!({ "type": "shortcut", "action": "reopen_closed_tab" })),
            (false, "\\") => Some(json!({ "type": "shortcut", "action": "toggle_sidebar" })),
            (false, "k") => Some(json!({ "type": "shortcut", "action": "global_search" })),
            (true, "s") => Some(json!({ "type": "shortcut", "action": "toggle_conversation_list" })),
            (true, "e") => Some(json!({ "type": "shortcut", "action": "toggle_thread_focus" })),
            (false, "[") => Some(json!({ "type": "shortcut", "action": "back" })),
            (false, "]") => Some(json!({ "type": "shortcut", "action": "forward" })),
            (_, "=" | "+") => Some(json!({ "type": "shortcut", "action": "zoom_in" })),
            (false, "-") => Some(json!({ "type": "shortcut", "action": "zoom_out" })),
            (false, "0") => Some(json!({ "type": "shortcut", "action": "zoom_reset" })),
            (false, d) if d.len() == 1 && ("1"..="9").contains(&d) => {
                let idx = d.parse::<i64>().unwrap_or(1) - 1;
                Some(json!({ "type": "shortcut", "action": "select_tab_index", "index": idx }))
            }
            _ => None,
        }
    } else {
        None
    }
}

/// Install local AppKit monitors for shortcuts and click-dismiss when focus/clicks hit a child sidebar WKWebView.
pub fn install_global_event_monitors(app: AppHandle, store: Arc<Mutex<SidebarStore>>) {
    let app_c = app.clone();
    let _ = app.run_on_main_thread(move || unsafe {
        let already = GLOBAL_MONITORS.with(|m| !m.borrow().is_empty());
        if already {
            return;
        }

        // 1. KeyDown monitor: intercept whitelisted shortcuts ONLY when firstResponder is a sidebar child WKWebView.
        let app_key = app_c.clone();
        let store_key = store.clone();
        let key_block = RcBlock::new(move |ev_ptr: NonNull<NSEvent>| -> *mut NSEvent {
            let ev: &NSEvent = ev_ptr.as_ref();
            let Some(main_win) = app_key.get_window(MAIN_WINDOW_LABEL) else {
                return ev_ptr.as_ptr();
            };
            let Ok(main_ns_ptr) = main_win.ns_window() else {
                return ev_ptr.as_ptr();
            };
            let Some(mtm) = MainThreadMarker::new() else {
                return ev_ptr.as_ptr();
            };
            let Some(ev_win) = ev.window(mtm) else {
                return ev_ptr.as_ptr();
            };
            if Retained::as_ptr(&ev_win) as usize != main_ns_ptr as usize {
                return ev_ptr.as_ptr();
            }
            let main_ns: &NSWindow = &*main_ns_ptr.cast::<NSWindow>();
            let Some(first_resp) = main_ns.firstResponder() else {
                return ev_ptr.as_ptr();
            };
            let Ok(resp_view) = first_resp.downcast::<NSView>() else {
                return ev_ptr.as_ptr();
            };
            if is_descendant_of_main_ui(&app_key, Retained::as_ptr(&resp_view)) {
                return ev_ptr.as_ptr();
            }

            let flags = ev.modifierFlags();
            let cmd = flags.contains(NSEventModifierFlags::Command);
            let ctrl = flags.contains(NSEventModifierFlags::Control);
            let shift = flags.contains(NSEventModifierFlags::Shift);
            let opt = flags.contains(NSEventModifierFlags::Option);
            let chars = ev
                .charactersIgnoringModifiers()
                .map(|s| s.to_string().to_ascii_lowercase())
                .unwrap_or_default();

            let matched = match_macos_sidebar_shortcut(cmd, ctrl, shift, opt, chars.as_str());

            if let Some(payload) = matched {
                if matches!(
                    payload.get("action").and_then(|v| v.as_str()),
                    Some("global_search" | "focus_address" | "find" | "open_launcher")
                ) {
                    if let Some(main_ui) = app_key.get_webview(MAIN_WEBVIEW_LABEL) {
                        let _ = main_ui.set_focus();
                    }
                }
                store_key.lock().unwrap().emit_event(payload);
                return std::ptr::null_mut();
            }
            ev_ptr.as_ptr()
        });

        if let Some(mon) = NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::KeyDown,
            &key_block,
        ) {
            GLOBAL_MONITORS.with(|m| m.borrow_mut().push(mon));
        }

        // 2. MouseDown monitor: emit pointer_down when clicking inside a sidebar child WKWebView so main-ui dismisses popovers.
        let app_mouse = app_c.clone();
        let store_mouse = store;
        let mouse_block = RcBlock::new(move |ev_ptr: NonNull<NSEvent>| -> *mut NSEvent {
            let ev: &NSEvent = ev_ptr.as_ref();
            if let Some(mtm) = MainThreadMarker::new() {
                if let (Some(main_win), Some(ev_win)) =
                    (app_mouse.get_window(MAIN_WINDOW_LABEL), ev.window(mtm))
                {
                    if let Ok(main_ns_ptr) = main_win.ns_window() {
                        if Retained::as_ptr(&ev_win) as usize == main_ns_ptr as usize {
                            if let Some(content) = ev_win.contentView() {
                                let loc = ev.locationInWindow();
                                if let Some(hit) = content.hitTest(loc) {
                                    if !is_descendant_of_main_ui(&app_mouse, Retained::as_ptr(&hit)) {
                                        store_mouse.lock().unwrap().emit_event(json!({ "type": "pointer_down" }));
                                    }
                                }
                            }
                        }
                    }
                }
            }
            ev_ptr.as_ptr()
        });

        if let Some(mon) = NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown,
            &mouse_block,
        ) {
            GLOBAL_MONITORS.with(|m| m.borrow_mut().push(mon));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::match_macos_sidebar_shortcut;
    use serde_json::json;

    #[test]
    fn macos_sidebar_shortcut_whitelist_forwards_workspace_and_search_keys() {
        assert_eq!(
            match_macos_sidebar_shortcut(true, false, false, false, "k"),
            Some(json!({ "type": "shortcut", "action": "global_search" }))
        );
        assert_eq!(
            match_macos_sidebar_shortcut(true, false, true, false, "s"),
            Some(json!({ "type": "shortcut", "action": "toggle_conversation_list" }))
        );
        assert_eq!(
            match_macos_sidebar_shortcut(true, false, true, false, "e"),
            Some(json!({ "type": "shortcut", "action": "toggle_thread_focus" }))
        );
        assert_eq!(
            match_macos_sidebar_shortcut(true, false, false, false, "\\"),
            Some(json!({ "type": "shortcut", "action": "toggle_sidebar" }))
        );
        assert_eq!(
            match_macos_sidebar_shortcut(true, false, false, false, "w"),
            Some(json!({ "type": "shortcut", "action": "close_tab" }))
        );
        // Unshifted Cmd+S / Cmd+E must pass through to the embedded webpage untouched.
        assert_eq!(match_macos_sidebar_shortcut(true, false, false, false, "s"), None);
        assert_eq!(match_macos_sidebar_shortcut(true, false, false, false, "e"), None);
    }
}

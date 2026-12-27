//! Cross-platform OS system proxy reader and change watcher (macOS SCDynamicStore / Windows Registry).

use crate::network_proxy::parse::validate_proxy_origin;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SystemProxySnapshot {
    pub enabled: bool,
    pub http_url: Option<String>,
    pub https_url: Option<String>,
    pub socks_url: Option<String>,
    pub bypass_list: String,
    pub pac_detected: bool,
}

impl SystemProxySnapshot {
    /// Representative primary origin for UI display and 407 credential binding.
    pub fn primary_origin(&self) -> Option<&str> {
        self.https_url
            .as_deref()
            .or(self.http_url.as_deref())
            .or(self.socks_url.as_deref())
    }
}

fn normalize_host_port(scheme: &str, raw_host_port: &str) -> Option<String> {
    let trimmed = raw_host_port.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("{scheme}://{trimmed}")
    };
    validate_proxy_origin(&candidate).ok().map(|parsed| parsed.origin)
}

/// Pure parser for Windows `HKCU\...\Internet Settings` values (unit-testable on all platforms).
pub fn parse_windows_internet_settings(
    proxy_enable: u32,
    proxy_server: Option<&str>,
    proxy_override: Option<&str>,
    auto_config_url: Option<&str>,
) -> SystemProxySnapshot {
    let pac_detected = auto_config_url
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    let bypass_list = proxy_override
        .map(|s| {
            s.split(';')
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .collect::<Vec<_>>()
                .join(",")
        })
        .unwrap_or_default();

    if proxy_enable == 0 {
        return SystemProxySnapshot {
            enabled: false,
            http_url: None,
            https_url: None,
            socks_url: None,
            bypass_list,
            pac_detected,
        };
    }

    let raw_server = proxy_server.unwrap_or("").trim();
    if raw_server.is_empty() {
        return SystemProxySnapshot {
            enabled: false,
            http_url: None,
            https_url: None,
            socks_url: None,
            bypass_list,
            pac_detected,
        };
    }

    let mut http_url = None;
    let mut https_url = None;
    let mut socks_url = None;

    if raw_server.contains('=') {
        for part in raw_server.split(';') {
            let trimmed = part.trim();
            let Some((proto, addr)) = trimmed.split_once('=') else {
                continue;
            };
            match proto.trim().to_ascii_lowercase().as_str() {
                "http" => http_url = normalize_host_port("http", addr),
                "https" => https_url = normalize_host_port("http", addr),
                "socks" | "socks5" => socks_url = normalize_host_port("socks5", addr),
                _ => {}
            }
        }
    } else {
        // Single host:port applies to both HTTP and HTTPS on Windows.
        if let Some(origin) = normalize_host_port("http", raw_server) {
            http_url = Some(origin.clone());
            https_url = Some(origin);
        }
    }

    let enabled = http_url.is_some() || https_url.is_some() || socks_url.is_some();
    SystemProxySnapshot {
        enabled,
        http_url,
        https_url,
        socks_url,
        bypass_list,
        pac_detected: pac_detected && !enabled,
    }
}

/// Read current OS system proxy settings once.
pub fn read_system_proxy() -> SystemProxySnapshot {
    #[cfg(target_os = "macos")]
    {
        macos::read_system_proxy_macos()
    }
    #[cfg(target_os = "windows")]
    {
        windows_impl::read_system_proxy_windows()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        SystemProxySnapshot::default()
    }
}

/// Start OS-native background watcher thread invoking `on_change` with debounced snapshots.
pub fn spawn_system_proxy_watcher(on_change: Arc<dyn Fn(SystemProxySnapshot) + Send + Sync>) {
    #[cfg(target_os = "macos")]
    {
        macos::spawn_macos_watcher(on_change);
    }
    #[cfg(target_os = "windows")]
    {
        windows_impl::spawn_windows_watcher(on_change);
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = on_change;
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::{CFType, CFTypeRef, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::runloop::{kCFRunLoopCommonModes, CFRunLoop, CFRunLoopSource, CFRunLoopSourceRef};
    use core_foundation::string::{CFString, CFStringRef};
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::mpsc;

    #[repr(C)]
    struct __SCDynamicStore(c_void);
    type SCDynamicStoreRef = *const __SCDynamicStore;

    #[repr(C)]
    struct SCDynamicStoreContext {
        version: isize,
        info: *mut c_void,
        retain: Option<extern "C" fn(*const c_void) -> *const c_void>,
        release: Option<extern "C" fn(*const c_void)>,
        copy_description: Option<extern "C" fn(*const c_void) -> CFStringRef>,
    }

    type SCDynamicStoreCallBack = extern "C" fn(SCDynamicStoreRef, CFArrayRef, *mut c_void);

    #[link(name = "SystemConfiguration", kind = "framework")]
    extern "C" {
        fn SCDynamicStoreCopyProxies(store: SCDynamicStoreRef) -> CFDictionaryRef;
        fn SCDynamicStoreCreate(
            allocator: *const c_void,
            name: CFStringRef,
            callout: SCDynamicStoreCallBack,
            context: *mut SCDynamicStoreContext,
        ) -> SCDynamicStoreRef;
        fn SCDynamicStoreSetNotificationKeys(
            store: SCDynamicStoreRef,
            keys: CFArrayRef,
            patterns: CFArrayRef,
        ) -> u8;
        fn SCDynamicStoreCreateRunLoopSource(
            allocator: *const c_void,
            store: SCDynamicStoreRef,
            order: isize,
        ) -> CFRunLoopSourceRef;
    }

    fn dict_i64(dict: &CFDictionary<CFString, CFType>, key: &str) -> i64 {
        let cf_key = CFString::new(key);
        dict.find(&cf_key)
            .and_then(|val| val.downcast::<CFNumber>())
            .and_then(|num| num.to_i64())
            .unwrap_or(0)
    }

    fn dict_string(dict: &CFDictionary<CFString, CFType>, key: &str) -> Option<String> {
        let cf_key = CFString::new(key);
        dict.find(&cf_key)
            .and_then(|val| val.downcast::<CFString>())
            .map(|s| s.to_string())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    fn dict_string_array(dict: &CFDictionary<CFString, CFType>, key: &str) -> Vec<String> {
        let cf_key = CFString::new(key);
        let Some(val) = dict.find(&cf_key) else {
            return Vec::new();
        };
        let Some(arr) = val.downcast::<CFArray>() else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for idx in 0..arr.len() {
            if let Some(item_ptr) = arr.get(idx) {
                let raw: CFTypeRef = *item_ptr;
                if !raw.is_null() {
                    let cf_type = unsafe { CFType::wrap_under_get_rule(raw) };
                    if let Some(s) = cf_type.downcast::<CFString>() {
                        let trimmed = s.to_string().trim().to_string();
                        if !trimmed.is_empty() {
                            out.push(trimmed);
                        }
                    }
                }
            }
        }
        out
    }

    fn build_origin(scheme: &str, host: Option<String>, port: i64) -> Option<String> {
        let host = host?;
        let candidate = if (1..=65535).contains(&port) {
            if host.contains(':') && !host.starts_with('[') {
                format!("{scheme}://[{host}]:{port}")
            } else {
                format!("{scheme}://{host}:{port}")
            }
        } else {
            format!("{scheme}://{host}")
        };
        validate_proxy_origin(&candidate).ok().map(|p| p.origin)
    }

    pub fn read_system_proxy_macos() -> SystemProxySnapshot {
        let raw_dict = unsafe { SCDynamicStoreCopyProxies(ptr::null()) };
        if raw_dict.is_null() {
            return SystemProxySnapshot::default();
        }
        let dict: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_create_rule(raw_dict) };

        let http_url = if dict_i64(&dict, "HTTPEnable") != 0 {
            build_origin("http", dict_string(&dict, "HTTPProxy"), dict_i64(&dict, "HTTPPort"))
        } else {
            None
        };
        let https_url = if dict_i64(&dict, "HTTPSEnable") != 0 {
            build_origin("http", dict_string(&dict, "HTTPSProxy"), dict_i64(&dict, "HTTPSPort"))
        } else {
            None
        };
        let socks_url = if dict_i64(&dict, "SOCKSEnable") != 0 {
            build_origin("socks5", dict_string(&dict, "SOCKSProxy"), dict_i64(&dict, "SOCKSPort"))
        } else {
            None
        };
        let bypass_list = dict_string_array(&dict, "ExceptionsList").join(",");
        let pac_enabled = dict_i64(&dict, "ProxyAutoConfigEnable") != 0
            && dict_string(&dict, "ProxyAutoConfigURLString").is_some();
        let enabled = http_url.is_some() || https_url.is_some() || socks_url.is_some();

        SystemProxySnapshot {
            enabled,
            http_url,
            https_url,
            socks_url,
            bypass_list,
            pac_detected: pac_enabled && !enabled,
        }
    }

    extern "C" fn store_callback(
        _store: SCDynamicStoreRef,
        _changed_keys: CFArrayRef,
        info: *mut c_void,
    ) {
        if info.is_null() {
            return;
        }
        let tx = unsafe { &*(info as *const mpsc::Sender<()>) };
        let _ = tx.send(());
    }

    pub fn spawn_macos_watcher(on_change: Arc<dyn Fn(SystemProxySnapshot) + Send + Sync>) {
        let (tx, rx) = mpsc::channel::<()>();

        // Debounce thread (200ms) avoids bursts when Clash flips HTTP+HTTPS+SOCKS keys together.
        std::thread::Builder::new()
            .name("crewden-proxy-debounce".into())
            .spawn(move || {
                while rx.recv().is_ok() {
                    while rx.recv_timeout(Duration::from_millis(200)).is_ok() {}
                    let snap = read_system_proxy_macos();
                    on_change(snap);
                }
            })
            .ok();

        std::thread::Builder::new()
            .name("crewden-proxy-scstore".into())
            .spawn(move || {
                let boxed_tx = Box::new(tx);
                let tx_ptr = Box::into_raw(boxed_tx);
                let mut ctx = SCDynamicStoreContext {
                    version: 0,
                    info: tx_ptr as *mut c_void,
                    retain: None,
                    release: None,
                    copy_description: None,
                };
                let name = CFString::new("work.crewden.desktop.network-proxy");
                let store = unsafe {
                    SCDynamicStoreCreate(
                        ptr::null(),
                        name.as_concrete_TypeRef(),
                        store_callback,
                        &mut ctx,
                    )
                };
                if store.is_null() {
                    unsafe { drop(Box::from_raw(tx_ptr)); }
                    return;
                }
                let keys = CFArray::from_CFTypes(&[CFString::new("State:/Network/Global/Proxies")]);
                let ok = unsafe {
                    SCDynamicStoreSetNotificationKeys(
                        store,
                        keys.as_concrete_TypeRef(),
                        ptr::null(),
                    )
                };
                if ok == 0 {
                    unsafe { drop(Box::from_raw(tx_ptr)); }
                    return;
                }
                let source_ref = unsafe { SCDynamicStoreCreateRunLoopSource(ptr::null(), store, 0) };
                if source_ref.is_null() {
                    unsafe { drop(Box::from_raw(tx_ptr)); }
                    return;
                }
                let source = unsafe { CFRunLoopSource::wrap_under_create_rule(source_ref) };
                let run_loop = CFRunLoop::get_current();
                unsafe {
                    run_loop.add_source(&source, kCFRunLoopCommonModes);
                }
                CFRunLoop::run_current();
                unsafe { drop(Box::from_raw(tx_ptr)); }
            })
            .ok();
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::*;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER,
        KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET,
    };
    use windows::core::PCWSTR;
    use winreg::enums::HKEY_CURRENT_USER as WINREG_HKCU;
    use winreg::RegKey;

    const INTERNET_SETTINGS_PATH: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

    pub fn read_system_proxy_windows() -> SystemProxySnapshot {
        let hkcu = RegKey::predef(WINREG_HKCU);
        let Ok(key) = hkcu.open_subkey(INTERNET_SETTINGS_PATH) else {
            return SystemProxySnapshot::default();
        };
        let proxy_enable: u32 = key.get_value("ProxyEnable").unwrap_or(0);
        let proxy_server: Option<String> = key.get_value("ProxyServer").ok();
        let proxy_override: Option<String> = key.get_value("ProxyOverride").ok();
        let auto_config_url: Option<String> = key.get_value("AutoConfigURL").ok();
        parse_windows_internet_settings(
            proxy_enable,
            proxy_server.as_deref(),
            proxy_override.as_deref(),
            auto_config_url.as_deref(),
        )
    }

    pub fn spawn_windows_watcher(on_change: Arc<dyn Fn(SystemProxySnapshot) + Send + Sync>) {
        // Primary event-driven watcher via RegNotifyChangeKeyValue.
        let on_event = on_change.clone();
        std::thread::Builder::new()
            .name("crewden-proxy-winreg".into())
            .spawn(move || {
                let wide: Vec<u16> = INTERNET_SETTINGS_PATH
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();
                let mut hkey = HKEY::default();
                let open_ok = unsafe {
                    RegOpenKeyExW(
                        HKEY_CURRENT_USER,
                        PCWSTR(wide.as_ptr()),
                        Some(0),
                        KEY_NOTIFY,
                        &mut hkey,
                    )
                    .is_ok()
                };
                if !open_ok {
                    return;
                }
                loop {
                    let res = unsafe {
                        RegNotifyChangeKeyValue(
                            hkey,
                            false,
                            REG_NOTIFY_CHANGE_LAST_SET,
                            None,
                            false,
                        )
                    };
                    if res.is_err() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                    on_event(read_system_proxy_windows());
                }
                unsafe {
                    let _ = RegCloseKey(hkey);
                }
            })
            .ok();

        // 30s fallback calibration guards against rare dropped registry change notifications.
        std::thread::Builder::new()
            .name("crewden-proxy-winpoll".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_secs(30));
                on_change(read_system_proxy_windows());
            })
            .ok();
    }
}

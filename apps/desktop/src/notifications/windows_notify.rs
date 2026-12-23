use crate::config::DesktopPaths;
use std::sync::OnceLock;
use windows::core::HSTRING;
use windows::Data::Xml::Dom::XmlDocument;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use winreg::enums::HKEY_CURRENT_USER;
use winreg::RegKey;

pub const WINDOWS_AUMID: &str = "work.crewden.desktop";
const TOAST_ICON_PNG: &[u8] = include_bytes!("../../icons/128x128.png");
static AUMID_REGISTERED: OnceLock<()> = OnceLock::new();

fn xml_escape(input: &str) -> String {
    super::toast::escape_toast_xml(input)
}

fn ensure_windows_aumid_and_protocol(paths: &DesktopPaths) {
    if paths.is_isolated_autostart() {
        return;
    }
    AUMID_REGISTERED.get_or_init(|| {
        let icon_path = paths.desktop_home.join("crewden-toast-icon.png");
        let _ = std::fs::create_dir_all(&paths.desktop_home);
        let _ = std::fs::write(&icon_path, TOAST_ICON_PNG);

        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok((aumid_key, _)) =
            hkcu.create_subkey(format!(r"Software\Classes\AppUserModelId\{}", WINDOWS_AUMID))
        {
            let _ = aumid_key.set_value("DisplayName", &"Crewden");
            let _ = aumid_key.set_value("IconBackgroundColor", &"0");
            let _ = aumid_key.set_value("IconUri", &icon_path.to_string_lossy().to_string());
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Ok((proto_key, _)) = hkcu.create_subkey(r"Software\Classes\crewden-desktop") {
                let _ = proto_key.set_value("", &"URL:Crewden Desktop");
                let _ = proto_key.set_value("URL Protocol", &"");
            }
            if let Ok((cmd_key, _)) =
                hkcu.create_subkey(r"Software\Classes\crewden-desktop\shell\open\command")
            {
                let cmd = format!("\"{}\" \"%1\"", exe.display());
                let _ = cmd_key.set_value("", &cmd);
            }
        }
    });
}

pub fn clear_stale(paths: &DesktopPaths, scope: Option<&str>) -> windows::core::Result<()> {
    let id = HSTRING::from(WINDOWS_AUMID);
    let history = ToastNotificationManager::History()?;
    if scope.is_some() {
        let delivered = history.GetHistoryWithId(&id)?;
        let count = delivered.Size()?;
        let stale = super::toast::has_stale_toast_entry(
            count,
            |i| {
                let toast = delivered.GetAt(i)?;
                let link = toast
                    .Content()?
                    .DocumentElement()?
                    .GetAttribute(&HSTRING::from("launch"))?;
                Ok(link.to_string_lossy())
            },
            |i, err: windows::core::Error| {
                crate::config::append_host_log(
                    Some(paths),
                    "WARN",
                    &format!("Skipping unreadable Windows toast #{i} during stale check: {err}"),
                );
            },
            scope,
        );
        if !stale {
            return Ok(());
        }
    }
    // Legacy toasts have no tag. Windows can only withdraw them by clearing this app's history.
    history.ClearWithId(&id)
}

pub fn send_native_toast(paths: &DesktopPaths, title: &str, body: &str, link: &str) -> bool {
    ensure_windows_aumid_and_protocol(paths);
    let xml_str = format!(
        "<toast activationType=\"protocol\" launch=\"{}\"><visual><binding template=\"ToastGeneric\"><text id=\"1\">{}</text><text id=\"2\">{}</text></binding></visual></toast>",
        xml_escape(link),
        xml_escape(title),
        xml_escape(body),
    );
    let Ok(doc) = XmlDocument::new() else {
        return false;
    };
    if doc.LoadXml(&HSTRING::from(xml_str)).is_err() {
        return false;
    }
    let Ok(toast) = ToastNotification::CreateToastNotification(&doc) else {
        return false;
    };
    if let Ok(notifier) =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(WINDOWS_AUMID))
    {
        return notifier.Show(&toast).is_ok();
    }
    false
}

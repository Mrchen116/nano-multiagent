use super::dismiss::{
    windows_direct_remove_group, windows_direct_remove_permission, windows_toast_group,
    windows_toast_tag, DismissFilter,
};
use super::toast::{
    plan_stale_toast_cleanup, plan_toast_dismissals, StaleToastPlan, ToastHistoryEntry,
};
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

fn read_history_entry(toast: &ToastNotification) -> windows::core::Result<ToastHistoryEntry> {
    let launch = toast
        .Content()?
        .DocumentElement()?
        .GetAttribute(&HSTRING::from("launch"))?
        .to_string_lossy();
    let tag = toast.Tag().map(|v| v.to_string_lossy()).unwrap_or_default();
    let group = toast
        .Group()
        .map(|v| v.to_string_lossy())
        .unwrap_or_default();
    Ok(ToastHistoryEntry { launch, tag, group })
}

pub fn clear_stale(paths: &DesktopPaths, scope: Option<&str>) -> windows::core::Result<()> {
    let id = HSTRING::from(WINDOWS_AUMID);
    let history = ToastNotificationManager::History()?;
    if scope.is_none() {
        return history.ClearWithId(&id);
    }
    let delivered = history.GetHistoryWithId(&id)?;
    let count = delivered.Size()?;
    match plan_stale_toast_cleanup(
        count,
        |i| {
            let toast = delivered.GetAt(i)?;
            read_history_entry(&toast)
        },
        |i, err: windows::core::Error| {
            crate::config::append_host_log(
                Some(paths),
                "WARN",
                &format!("Skipping unreadable Windows toast #{i} during stale check: {err}"),
            );
        },
        scope,
    ) {
        StaleToastPlan::Noop => Ok(()),
        StaleToastPlan::RemoveTagged(items) => {
            for (tag, group) in items {
                let _ = history.RemoveGroupedTagWithId(
                    &HSTRING::from(tag),
                    &HSTRING::from(group),
                    &id,
                );
            }
            Ok(())
        }
        StaleToastPlan::ClearAllLegacy => history.ClearWithId(&id),
    }
}

pub(crate) fn dismiss_matching(
    paths: &DesktopPaths,
    filter: &DismissFilter,
) -> windows::core::Result<()> {
    let id = HSTRING::from(WINDOWS_AUMID);
    let history = ToastNotificationManager::History()?;
    if let Some(group) = windows_direct_remove_group(filter) {
        return history.RemoveGroupWithId(&HSTRING::from(group), &id);
    }
    if let Some((tag, group)) = windows_direct_remove_permission(filter) {
        return history.RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(group), &id);
    }
    let delivered = history.GetHistoryWithId(&id)?;
    let count = delivered.Size()?;
    let to_remove = plan_toast_dismissals(
        count,
        |i| {
            let toast = delivered.GetAt(i)?;
            read_history_entry(&toast)
        },
        |i, err: windows::core::Error| {
            crate::config::append_host_log(
                Some(paths),
                "WARN",
                &format!("Skipping unreadable Windows toast #{i} during dismiss scan: {err}"),
            );
        },
        filter,
    );
    for (tag, group) in to_remove {
        let _ = history.RemoveGroupedTagWithId(&HSTRING::from(tag), &HSTRING::from(group), &id);
    }
    Ok(())
}

pub fn send_native_toast(
    paths: &DesktopPaths,
    title: &str,
    body: &str,
    link: &str,
    scope: &str,
    route: &str,
    request_id: Option<&str>,
) -> bool {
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
    let group = windows_toast_group(scope, route, request_id);
    let tag = windows_toast_tag(request_id);
    let _ = toast.SetGroup(&HSTRING::from(group));
    let _ = toast.SetTag(&HSTRING::from(tag));
    if let Ok(notifier) =
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(WINDOWS_AUMID))
    {
        return notifier.Show(&toast).is_ok();
    }
    false
}

use super::*;

pub(super) fn inject_desktop_boot_script(html: &str, state: &HostSharedState, cfg: &PersistedHostConfig, bundle_sha: Option<&str>, app_version: Option<&str>) -> String {
    let storage_key = cfg.storage_key();
    let (has_stored_session, cached_user) = {
        let sessions = state.sessions.read().unwrap();
        match sessions.by_origin.get(&storage_key) {
            Some(entry) => (true, entry.cached_user.clone()),
            None => (false, None),
        }
    };
    let solo_state = state.effective_solo_state(cfg);
    let mut payload = json!({
        "bundleSha": bundle_sha,
        "appVersion": app_version,
        "imOrigin": cfg.im_origin,
        "contextEpoch": cfg.context_epoch,
        "platform": current_desktop_platform_id(),
        "shellProtocol": crate::updater::CURRENT_DESKTOP_SHELL_PROTOCOL,
        "capabilities": {
            "imageViewer": true,
            "directoryPicker": true,
            "externalOAuth": true,
            "notificationPreferences": true,
        },
        "seedReady": state.is_seed_ready(),
        "seedError": state.seed_error(),
        "hostLogPath": state.paths.host_log_path().to_string_lossy(),
        "pendingServerSwitch": state.pending_server_switch.lock().unwrap().clone(),
        "deepLinkError": state.deep_link_error.lock().unwrap().clone(),
        "readHistory": true,
        "readHistorySocket": true,
        "hasStoredSession": has_stored_session,
        "cachedUser": cached_user,
        "workspaceMode": cfg.workspace_mode.as_str(),
        "storageKey": storage_key,
        "soloAvailable": is_solo_available(state),
        "soloStartupState": solo_state.as_str(),
        "soloStartupError": if cfg.is_solo() { solo_state.error() } else { None },
        "lastRemoteImOrigin": cfg.last_remote_im_origin,
        "displayZoomPercent": crate::display_zoom::clamp_display_zoom(cfg.display_zoom_percent),
        "notificationPopupMode": cfg.notification_popup_mode.as_str(),
    });
    // Legacy or hand-edited sessions.json may contain a partial/corrupt cached_user; drop it cleanly instead of panicking.
    if !generated_desktop_local::valid_desktop_boot(&payload) {
        payload["cachedUser"] = Value::Null;
    }
    assert!(generated_desktop_local::valid_desktop_boot(&payload), "Invalid Desktop boot context");
    let tag = format!(
        "<script>window.{}={};document.documentElement.dataset.crewdenDesktop='true';</script>",
        generated_desktop_local::DESKTOP_BOOT_GLOBAL, payload.to_string().replace('<', "\\u003c")
    );
    if let Some(idx) = html.find("</head>") {
        let mut out = String::with_capacity(html.len() + tag.len() + 1);
        out.push_str(&html[..idx]);
        out.push_str(&tag);
        out.push_str(&html[idx..]);
        out
    } else {
        format!("{}{}", tag, html)
    }
}

pub(super) fn escape_inline_script_json(value: &Value) -> String {
    value
        .to_string()
        .replace('<', "\\u003c")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

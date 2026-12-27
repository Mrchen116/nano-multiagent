use super::{
    build_updater_snapshot, notify_ui_updater_changed, DesktopUpdaterSnapshot, UpdaterMode,
    VerifiedDesktopManifest,
};
use crate::config::append_host_log;
use crate::host_server::HostSharedState;
#[cfg(target_os = "macos")]
use crate::local_node::file_sha256;
use crate::local_node::{launch_platform_installer, verify_downloaded_installer};
#[cfg(target_os = "macos")]
use std::fs;
use std::path::Path;
use std::sync::Arc;

pub(super) fn manual_install_error(path: &Path) -> Option<String> {
    (cfg!(target_os = "macos") && path.with_extension("manual-install").is_file())
        .then(|| "installer_launch_failed".to_owned())
}

/// Install the verified package without blocking the UI or the host server.
pub async fn open_downloaded_installer(state: Arc<HostSharedState>) -> Result<DesktopUpdaterSnapshot, String> {
    open_installer_with(state, launch_platform_installer).await
}

pub(super) async fn open_installer_with(
    state: Arc<HostSharedState>,
    launch: fn(&Path) -> Result<Option<std::process::Child>, String>,
) -> Result<DesktopUpdaterSnapshot, String> {
    let guard = state.updater.task_lock.clone().try_lock_owned().map_err(|_| "Update already in progress")?;
    let cfg = state.host_config.read().unwrap().clone();
    let storage_key = cfg.storage_key();
    // Keep admission closed through failure publication, even if the worker finishes first.
    let launch_guard = Arc::new(guard);
    let guard = launch_guard.clone();
    let (path, target, manual) = {
        let mut map = state.updater.by_origin.lock().unwrap();
        let rt = map.get_mut(&storage_key).ok_or("No installer ready")?;
        let target = rt.target.clone().ok_or("No target manifest")?;
        if rt.phase != "installer_ready" || rt.mode != Some(UpdaterMode::Installer) {
            return Err("No installer ready".into());
        }
        rt.installer_launch = Arc::downgrade(&guard);
        (rt.installer_path.clone().ok_or("No installer path")?, target, rt.error_code.is_some())
    };
    let expected = target.clone();
    let worker = state.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "macos")]
        if !manual && std::env::var("CREWDEN_SUPPRESS_OS_OPEN").as_deref() != Ok("1") {
            if file_sha256(&path).ok().as_deref() != Some(&target.installer.sha256) {
                return Err("Installer integrity check failed".to_owned());
            }
            let staged = crate::mac_update::prepare(&path, &target.version)
                .map_err(|err| format!("Installer verification failed: {err}"))?;
            let active = worker.host_config.read().unwrap();
            let key = cfg.storage_key();
            let mut map = worker.updater.by_origin.lock().unwrap();
            let rt = map.get_mut(&key).filter(|rt| active.context_epoch == cfg.context_epoch
                && active.storage_key() == key && rt.phase == "installer_ready" && rt.target.as_ref() == Some(&target))
                .ok_or("Update target changed")?;
            let mut shutdown = worker.shutdown_tx.lock().unwrap();
            if shutdown.is_none() || crate::quit::started().is_some() { return Err("Already shutting down".into()); }
            // Keep the marker until the helper has successfully relaunched.
            let marker = path.with_extension("manual-install");
            let install = fs::write(&marker, []).and_then(|_| crate::mac_update::launch(staged, &marker));
            match install {
                Ok(()) => { let _ = shutdown.take().unwrap().send(()); }
                Err(e) => {
                    append_host_log(Some(&worker.paths), "WARN", &format!("Manual installation required: {e}"));
                    rt.error_code = Some("installer_launch_failed".into());
                }
            }
            return Ok(());
        }
        let _ = manual;
        #[cfg(test)]
        {
            let gate = worker.updater.by_origin.lock().unwrap()
                .get_mut(&cfg.storage_key()).unwrap().verification_gate.take();
            if let Some((entered, resume)) = gate {
                entered.send(()).unwrap();
                resume.recv().unwrap();
            }
        }
        verify_downloaded_installer(&worker.paths, &path, &target.installer.sha256)?;
        let key = cfg.storage_key();
        let active = worker.host_config.read().unwrap();
        let mut map = worker.updater.by_origin.lock().unwrap();
        let rt = map.get_mut(&key).filter(|rt| active.context_epoch == cfg.context_epoch
            && active.storage_key() == key && rt.phase == "installer_ready" && rt.target.as_ref() == Some(&target))
            .ok_or("Update target changed")?;
        let shutdown = worker.shutdown_tx.lock().unwrap();
        if shutdown.is_none() || crate::quit::started().is_some() {
            return Err("Already shutting down".into());
        }
        if let Some(mut helper) = launch(&path)? {
            drop(shutdown);
            rt.phase = "switching".into();
            rt.error_code = None;
            drop(map);
            drop(active);
            // Setup asks this host to stop. A Tokio blocking worker waiting for
            // Setup would keep the runtime alive during shutdown.
            std::thread::spawn(move || {
                let _guard = guard;
                let result = helper.wait();
                if !matches!(&result, Ok(status) if status.success()) {
                    installer_failed(&worker, &key, &target, "switching", &format!("Setup: {result:?}"));
                }
            });
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?;
    if let Err(detail) = result {
        installer_failed(&state, &storage_key, &expected, "installer_ready", &detail);
        return Err(detail);
    }
    notify_ui_updater_changed(&state, &storage_key);
    Ok(build_updater_snapshot(&state))
}

fn installer_failed(state: &HostSharedState, key: &str, target: &VerifiedDesktopManifest, phase: &str, detail: &str) {
    append_host_log(Some(&state.paths), "WARN", &format!("Installer launch failed: {detail}"));
    let mut map = state.updater.by_origin.lock().unwrap();
    let Some(rt) = map.get_mut(key).filter(|rt| rt.mode == Some(UpdaterMode::Installer)
        && rt.phase == phase && rt.target.as_ref() == Some(target)) else { return };
    rt.phase = "failed".into();
    rt.error_code = Some("installer_launch_failed".into());
    rt.installer_path = None;
    drop(map);
    notify_ui_updater_changed(state, key);
}

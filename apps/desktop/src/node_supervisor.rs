mod probe;

use crate::autostart;
use crate::config::append_host_log;
use crate::host_server::{
    should_supervise_workspace_now, HostSharedState, LocalNodeSupervisionError,
};
use std::collections::{HashMap, HashSet};
use std::sync::{mpsc, Arc, TryLockError};
use std::time::{Duration, Instant};

#[cfg(test)]
pub(crate) use probe::supervise_node;
pub(crate) use probe::{supervise_node_request, SuperviseRunner, SupervisionRequest};

pub(crate) const MAX_CONCURRENT_SUPERVISE_WORKERS: usize = 4;
const SUPERVISE_SCHEDULER_TICK: Duration = Duration::from_secs(1);
const SUPERVISE_POLL_INTERVAL: Duration = Duration::from_secs(3);
const SUPERVISE_LOCK_BUSY_RETRY: Duration = Duration::from_secs(3);
const SUPERVISE_ROLLBACK_RETRY: Duration = Duration::from_millis(200);
const SUPERVISE_BASE_RETRY_SECS: u64 = 30;
const SUPERVISE_MISMATCH_MAX_BACKOFF_SECS: u64 = 300;
pub(crate) const GATEWAY_CONFIG_MISMATCH_CODE: &str = "gateway_config_mismatch";

pub(crate) struct WorkspaceSupervisionSlot {
    pub(crate) owner: String,
    pub(crate) first_check: bool,
    pub(crate) expected_running: bool,
    pub(crate) login_pending: bool,
    pub(crate) next_check_at: Instant,
    pub(crate) consecutive_errors: u32,
    pub(crate) last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SupervisionFailure {
    pub(crate) code: String,
    pub(crate) message: String,
    pub(crate) config_path: Option<String>,
}

impl SupervisionFailure {
    pub(crate) fn from_message(message: impl Into<String>) -> Self {
        let message = message.into();
        let code = if is_gateway_config_mismatch_error(&message) {
            GATEWAY_CONFIG_MISMATCH_CODE
        } else {
            "supervision_failed"
        };
        Self {
            code: code.to_string(),
            message,
            config_path: None,
        }
    }

    pub(crate) fn from_response(
        code: Option<&str>,
        message: &str,
        config_path: Option<&str>,
    ) -> Self {
        let resolved_code = if code == Some(GATEWAY_CONFIG_MISMATCH_CODE)
            || is_gateway_config_mismatch_error(message)
        {
            GATEWAY_CONFIG_MISMATCH_CODE
        } else {
            code.unwrap_or("supervision_failed")
        };
        Self {
            code: resolved_code.to_string(),
            message: message.to_string(),
            config_path: config_path.filter(|s| !s.is_empty()).map(str::to_string),
        }
    }

    pub(crate) fn to_host_error(&self) -> LocalNodeSupervisionError {
        LocalNodeSupervisionError {
            code: self.code.clone(),
            message: self.message.clone(),
            config_path: self.config_path.clone(),
        }
    }
}

pub(crate) fn is_gateway_config_mismatch_error(error: &str) -> bool {
    error.contains("Gateway state belongs to another config")
}

pub(crate) fn apply_supervision_failure(
    state: &HostSharedState,
    storage_key: &str,
    slot: &mut WorkspaceSupervisionSlot,
    failure: &SupervisionFailure,
) -> (Duration, bool) {
    let (backoff, should_log) = record_supervision_error(
        &mut slot.consecutive_errors,
        &mut slot.last_error,
        &failure.message,
    );
    state.set_node_supervision_error(storage_key, failure.to_host_error());
    (backoff, should_log)
}

pub(crate) fn apply_supervision_success(
    state: &HostSharedState,
    storage_key: &str,
    slot: &mut WorkspaceSupervisionSlot,
) {
    slot.first_check = false;
    slot.login_pending = false;
    slot.consecutive_errors = 0;
    slot.last_error = None;
    state.clear_node_supervision_error(storage_key);
}

/// Compute the retry delay and whether to emit a WARN log for a supervision failure.
/// Deterministic config-mismatch errors back off exponentially up to 5 minutes and deduplicate WARN spam.
pub(crate) fn record_supervision_error(
    consecutive_errors: &mut u32,
    last_error: &mut Option<String>,
    error: &str,
) -> (Duration, bool) {
    let same_error = last_error.as_deref() == Some(error);
    if same_error {
        *consecutive_errors = consecutive_errors.saturating_add(1);
    } else {
        *consecutive_errors = 1;
        *last_error = Some(error.to_string());
    }
    if is_gateway_config_mismatch_error(error) {
        let shift = consecutive_errors.saturating_sub(1).min(4);
        let secs = SUPERVISE_BASE_RETRY_SECS
            .saturating_mul(1u64 << shift)
            .min(SUPERVISE_MISMATCH_MAX_BACKOFF_SECS);
        (Duration::from_secs(secs), !same_error)
    } else {
        (Duration::from_secs(SUPERVISE_BASE_RETRY_SECS), true)
    }
}

#[derive(Debug, Clone)]
pub(crate) struct SupervisorConfig {
    pub(crate) max_concurrent_workers: usize,
    pub(crate) scheduler_tick: Duration,
    pub(crate) poll_interval: Duration,
    pub(crate) lock_busy_retry: Duration,
    pub(crate) rollback_retry: Duration,
    pub(crate) panic_retry: Duration,
}

impl Default for SupervisorConfig {
    fn default() -> Self {
        Self {
            max_concurrent_workers: MAX_CONCURRENT_SUPERVISE_WORKERS,
            scheduler_tick: SUPERVISE_SCHEDULER_TICK,
            poll_interval: SUPERVISE_POLL_INTERVAL,
            lock_busy_retry: SUPERVISE_LOCK_BUSY_RETRY,
            rollback_retry: SUPERVISE_ROLLBACK_RETRY,
            panic_retry: Duration::from_secs(SUPERVISE_BASE_RETRY_SECS),
        }
    }
}

enum WorkerOutcome {
    Succeeded,
    Skipped,
    LockBusy,
    Failed {
        failure: SupervisionFailure,
        rolled_back: bool,
    },
    Panicked,
}

struct SupervisionCompletion {
    storage_key: String,
    owner: String,
    expected_running: bool,
    outcome: WorkerOutcome,
}

/// Ensures every dispatched worker reports completion even if it panics while unwinding,
/// preventing `in_flight` leaks that would permanently stall a workspace.
struct CompletionGuard {
    tx: mpsc::Sender<SupervisionCompletion>,
    storage_key: String,
    owner: String,
    expected_running: bool,
    sent: bool,
}

impl CompletionGuard {
    fn new(
        tx: mpsc::Sender<SupervisionCompletion>,
        storage_key: String,
        owner: String,
        expected_running: bool,
    ) -> Self {
        Self {
            tx,
            storage_key,
            owner,
            expected_running,
            sent: false,
        }
    }

    fn complete(mut self, expected_running: bool, outcome: WorkerOutcome) {
        self.sent = true;
        let _ = self.tx.send(SupervisionCompletion {
            storage_key: std::mem::take(&mut self.storage_key),
            owner: std::mem::take(&mut self.owner),
            expected_running,
            outcome,
        });
    }
}

impl Drop for CompletionGuard {
    fn drop(&mut self) {
        if !self.sent {
            let _ = self.tx.send(SupervisionCompletion {
                storage_key: std::mem::take(&mut self.storage_key),
                owner: std::mem::take(&mut self.owner),
                expected_running: self.expected_running,
                outcome: WorkerOutcome::Panicked,
            });
        }
    }
}

struct WorkerDispatch {
    storage_key: String,
    owner: String,
    first_check: bool,
    login: bool,
    expected_running: bool,
}

/// Spawn the non-blocking multi-workspace local node supervisor coordinator.
///
/// The scheduler thread never blocks on `node_lifecycle_lock` or `local-admin` subprocesses;
/// each due workspace runs single-flight in a bounded concurrent worker with foreground priority.
pub(crate) fn spawn_managed_node_supervisor(state: Arc<HostSharedState>, background_login: bool) {
    let runtime = tokio::runtime::Handle::current();
    let runner: Arc<SuperviseRunner> = Arc::new(supervise_node_request);
    let _ = spawn_managed_node_supervisor_with(
        state,
        runtime,
        background_login,
        SupervisorConfig::default(),
        runner,
    );
}

pub(crate) fn spawn_managed_node_supervisor_with(
    state: Arc<HostSharedState>,
    runtime: tokio::runtime::Handle,
    background_login: bool,
    config: SupervisorConfig,
    runner: Arc<SuperviseRunner>,
) -> std::thread::JoinHandle<()> {
    let mut initial_login_owners: HashMap<String, String> = if background_login {
        state
            .sessions
            .read()
            .unwrap()
            .by_origin
            .iter()
            .map(|(k, v)| (k.clone(), v.owner_id.clone()))
            .collect()
    } else {
        HashMap::new()
    };
    let max_workers = config.max_concurrent_workers.max(1);
    let bg_limit = if max_workers <= 1 {
        1
    } else {
        // Reserve one slot for the active foreground workspace so stuck background
        // workspaces cannot starve foreground startup or workspace switching.
        max_workers - 1
    };

    std::thread::Builder::new()
        .name("node-supervisor-scheduler".to_string())
        .spawn(move || {
            let mut slots: HashMap<String, WorkspaceSupervisionSlot> = HashMap::new();
            let mut in_flight: HashSet<String> = HashSet::new();
            let mut waiting_session_logged: HashSet<String> = HashSet::new();
            let mut foreground_context: Option<(String, Option<String>)> = None;
            let mut solo_bg_retry_after = Instant::now();
            let (tx, rx) = mpsc::channel::<SupervisionCompletion>();

            loop {
                while let Ok(completion) = rx.try_recv() {
                    apply_completion(
                        &state,
                        &config,
                        completion,
                        &mut slots,
                        &mut in_flight,
                        &mut initial_login_owners,
                    );
                }
                if state.shutdown_tx.lock().unwrap().is_none() {
                    return;
                }

                let mut active_key_for_wait: Option<String> = None;
                if state.is_seed_ready() {
                    let cfg = state.host_config.read().unwrap().clone();
                    let sessions = state.sessions.read().unwrap().clone();
                    let active_key = cfg.storage_key();
                    active_key_for_wait = Some(active_key.clone());
                    let active_owner = sessions
                        .by_origin
                        .get(&active_key)
                        .map(|s| s.owner_id.clone());
                    let next_fg = (active_key.clone(), active_owner);
                    if foreground_context.as_ref() != Some(&next_fg) {
                        if let Some((prev_key, _)) = foreground_context.as_ref() {
                            if prev_key != &active_key {
                                initial_login_owners.remove(prev_key);
                            }
                        }
                        foreground_context = Some(next_fg);
                        state.ui_bridge.login_autostart_changed(
                            autostart::get_desktop_login_autostart(&state.paths),
                        );
                    }

                    maybe_keep_solo_running(&state, &runtime, &cfg, &mut solo_bg_retry_after);

                    let targets = collect_supervision_targets(&cfg, &active_key);
                    slots.retain(|k, _| targets.iter().any(|(tk, _)| tk == k));
                    waiting_session_logged.retain(|k| targets.iter().any(|(tk, _)| tk == k));

                    let now = Instant::now();
                    for (storage_key, is_foreground) in targets {
                        if storage_key == crate::config::SOLO_STORAGE_KEY
                            && (!state.is_solo_ready()
                                || !state.is_solo_process_running()
                                || state.is_solo_update_paused())
                        {
                            continue;
                        }
                        let Some(owner) = sessions
                            .by_origin
                            .get(&storage_key)
                            .map(|s| s.owner_id.clone())
                        else {
                            if waiting_session_logged.insert(storage_key.clone()) {
                                append_host_log(
                                    Some(&state.paths),
                                    "INFO",
                                    &format!("Node supervisor waiting for active sign-in session on {storage_key}"),
                                );
                            }
                            slots.remove(&storage_key);
                            state.clear_node_supervision_error(&storage_key);
                            continue;
                        };
                        waiting_session_logged.remove(&storage_key);

                        let slot = ensure_slot(
                            &state,
                            &mut slots,
                            &mut initial_login_owners,
                            &storage_key,
                            &owner,
                            now,
                        );
                        if in_flight.contains(&storage_key)
                            || now < slot.next_check_at
                            || !can_dispatch(
                                is_foreground,
                                &active_key,
                                &in_flight,
                                max_workers,
                                bg_limit,
                            )
                        {
                            continue;
                        }

                        let dispatch = WorkerDispatch {
                            storage_key: storage_key.clone(),
                            owner: slot.owner.clone(),
                            first_check: slot.first_check,
                            login: slot.login_pending && slot.first_check,
                            expected_running: slot.expected_running,
                        };
                        match spawn_workspace_worker(
                            state.clone(),
                            runtime.clone(),
                            runner.clone(),
                            tx.clone(),
                            dispatch,
                        ) {
                            Ok(()) => {
                                in_flight.insert(storage_key);
                            }
                            Err(err) => {
                                append_host_log(
                                    Some(&state.paths),
                                    "WARN",
                                    &format!("Failed to spawn node supervisor worker for {storage_key}: {err}"),
                                );
                                slot.next_check_at = Instant::now() + config.lock_busy_retry;
                            }
                        }
                    }
                }

                let wait = compute_next_wait(
                    &config,
                    active_key_for_wait.as_deref(),
                    &slots,
                    &in_flight,
                    max_workers,
                    bg_limit,
                );
                match rx.recv_timeout(wait) {
                    Ok(completion) => apply_completion(
                        &state,
                        &config,
                        completion,
                        &mut slots,
                        &mut in_flight,
                        &mut initial_login_owners,
                    ),
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }
        })
        .expect("spawn node-supervisor-scheduler thread")
}

fn collect_supervision_targets(
    cfg: &crate::config::PersistedHostConfig,
    active_key: &str,
) -> Vec<(String, bool)> {
    let mut targets: Vec<(String, bool)> = vec![(active_key.to_string(), true)];
    for ws in &cfg.saved_workspaces {
        if ws.keep_alive_in_background && ws.storage_key != active_key {
            if !targets.iter().any(|(k, _)| k == &ws.storage_key) {
                targets.push((ws.storage_key.clone(), false));
            }
        }
    }
    targets
}

fn maybe_keep_solo_running(
    state: &Arc<HostSharedState>,
    runtime: &tokio::runtime::Handle,
    cfg: &crate::config::PersistedHostConfig,
    solo_bg_retry_after: &mut Instant,
) {
    // Keep Background Solo IM + Node alive when `solo://local` has `keep_alive_in_background == true` and Solo DB exists.
    let solo_db_exists = state.paths.solo_im_db_path().is_file();
    if !cfg.is_solo()
        && cfg.should_keep_solo_running(solo_db_exists)
        && !state.is_solo_update_paused()
        && Instant::now() >= *solo_bg_retry_after
        && !state.is_solo_process_running()
        && crate::local_im::is_solo_available(state)
    {
        let solo_starting = matches!(
            *state.solo_status.read().unwrap(),
            crate::local_im::SoloStartupState::Starting
        );
        if !solo_starting {
            *solo_bg_retry_after = Instant::now() + Duration::from_secs(30);
            let _enter = runtime.enter();
            crate::local_im::spawn_solo_workspace_startup(state.clone());
        }
    }
}

fn ensure_slot<'a>(
    state: &HostSharedState,
    slots: &'a mut HashMap<String, WorkspaceSupervisionSlot>,
    initial_login_owners: &mut HashMap<String, String>,
    storage_key: &str,
    owner: &str,
    now: Instant,
) -> &'a mut WorkspaceSupervisionSlot {
    match slots.entry(storage_key.to_string()) {
        std::collections::hash_map::Entry::Occupied(mut occ) => {
            if occ.get().owner != owner {
                initial_login_owners.remove(storage_key);
                state.clear_node_supervision_error(storage_key);
                occ.insert(WorkspaceSupervisionSlot {
                    owner: owner.to_string(),
                    first_check: true,
                    expected_running: false,
                    login_pending: false,
                    next_check_at: now,
                    consecutive_errors: 0,
                    last_error: None,
                });
            }
            occ.into_mut()
        }
        std::collections::hash_map::Entry::Vacant(vac) => {
            let login_pending =
                initial_login_owners.get(storage_key).map(String::as_str) == Some(owner);
            vac.insert(WorkspaceSupervisionSlot {
                owner: owner.to_string(),
                first_check: true,
                expected_running: false,
                login_pending,
                next_check_at: now,
                consecutive_errors: 0,
                last_error: None,
            })
        }
    }
}

fn can_dispatch(
    is_foreground: bool,
    active_key: &str,
    in_flight: &HashSet<String>,
    max_workers: usize,
    bg_limit: usize,
) -> bool {
    if is_foreground {
        // Active foreground workspace is always prioritized and never starved by
        // background workers or a previously-active workspace still winding down.
        return true;
    }
    let non_active_in_flight = in_flight.iter().filter(|k| k.as_str() != active_key).count();
    in_flight.len() < max_workers && non_active_in_flight < bg_limit
}

fn compute_next_wait(
    config: &SupervisorConfig,
    active_key: Option<&str>,
    slots: &HashMap<String, WorkspaceSupervisionSlot>,
    in_flight: &HashSet<String>,
    max_workers: usize,
    bg_limit: usize,
) -> Duration {
    let now = Instant::now();
    let mut wait = config.scheduler_tick;
    let Some(active) = active_key else {
        return wait;
    };
    for (storage_key, slot) in slots {
        if in_flight.contains(storage_key) || slot.next_check_at <= now {
            continue;
        }
        if can_dispatch(storage_key == active, active, in_flight, max_workers, bg_limit) {
            wait = wait.min(slot.next_check_at.saturating_duration_since(now));
        }
    }
    wait
}

fn apply_completion(
    state: &HostSharedState,
    config: &SupervisorConfig,
    completion: SupervisionCompletion,
    slots: &mut HashMap<String, WorkspaceSupervisionSlot>,
    in_flight: &mut HashSet<String>,
    initial_login_owners: &mut HashMap<String, String>,
) {
    in_flight.remove(&completion.storage_key);
    let Some(slot) = slots.get_mut(&completion.storage_key) else {
        return;
    };
    if slot.owner != completion.owner {
        return;
    }
    let now = Instant::now();
    match completion.outcome {
        WorkerOutcome::Succeeded => {
            slot.expected_running = completion.expected_running;
            apply_supervision_success(state, &completion.storage_key, slot);
            initial_login_owners.remove(&completion.storage_key);
            slot.next_check_at = now + config.poll_interval;
        }
        WorkerOutcome::Skipped => slot.next_check_at = now + config.poll_interval,
        WorkerOutcome::LockBusy => slot.next_check_at = now + config.lock_busy_retry,
        WorkerOutcome::Failed {
            failure,
            rolled_back,
        } => {
            slot.expected_running = completion.expected_running;
            if rolled_back {
                append_host_log(Some(&state.paths), "WARN", &failure.message);
                slot.next_check_at = now + config.rollback_retry;
                slot.consecutive_errors = 0;
                slot.last_error = None;
                state.clear_node_supervision_error(&completion.storage_key);
            } else {
                let (backoff, should_log) =
                    apply_supervision_failure(state, &completion.storage_key, slot, &failure);
                if should_log {
                    append_host_log(Some(&state.paths), "WARN", &failure.message);
                }
                slot.next_check_at = now + backoff;
            }
        }
        WorkerOutcome::Panicked => {
            append_host_log(
                Some(&state.paths),
                "WARN",
                &format!(
                    "Node supervisor worker panicked for {}; scheduling retry",
                    completion.storage_key
                ),
            );
            slot.next_check_at = now + config.panic_retry;
        }
    }
}

fn spawn_workspace_worker(
    state: Arc<HostSharedState>,
    runtime: tokio::runtime::Handle,
    runner: Arc<SuperviseRunner>,
    tx: mpsc::Sender<SupervisionCompletion>,
    dispatch: WorkerDispatch,
) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("node-supervisor-worker".to_string())
        .spawn(move || {
            let WorkerDispatch {
                storage_key,
                owner,
                first_check,
                login,
                mut expected_running,
            } = dispatch;
            let completion =
                CompletionGuard::new(tx, storage_key.clone(), owner.clone(), expected_running);

            let lock = state.node_lifecycle_lock(&storage_key);
            let _guard = match lock.try_lock() {
                Ok(guard) => guard,
                Err(TryLockError::WouldBlock) => {
                    completion.complete(expected_running, WorkerOutcome::LockBusy);
                    return;
                }
                Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            };
            if state.shutdown_tx.lock().unwrap().is_none() {
                completion.complete(expected_running, WorkerOutcome::Skipped);
                return;
            }
            let Some((runtime_origin, is_foreground, live_owner)) =
                should_supervise_workspace_now(&state, &storage_key, Some(&owner), true)
            else {
                completion.complete(expected_running, WorkerOutcome::Skipped);
                return;
            };

            let result = runner(SupervisionRequest {
                state: &state,
                runtime: &runtime,
                storage_key: &storage_key,
                runtime_origin: &runtime_origin,
                owner: &live_owner,
                first_check,
                is_foreground,
                login,
                expected_running: &mut expected_running,
            });
            match result {
                Ok(true) => {
                    crate::updater::clear_startup_promotion_backup(&state, &storage_key);
                    completion.complete(expected_running, WorkerOutcome::Succeeded);
                }
                Ok(false) => completion.complete(expected_running, WorkerOutcome::Skipped),
                Err(failure) => {
                    let rolled_back = first_check
                        && crate::updater::rollback_startup_promotion_if_needed(
                            &state,
                            &storage_key,
                        );
                    completion.complete(
                        expected_running,
                        WorkerOutcome::Failed {
                            failure,
                            rolled_back,
                        },
                    );
                }
            }
        })
        .map(|_| ())
}

#[cfg(test)]
#[path = "node_supervisor_tests.rs"]
mod tests;

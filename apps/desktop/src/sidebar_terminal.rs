//! Native Desktop sidebar local interactive PTY terminal manager.
//!
//! Spawns real local login shells on macOS/Unix (`portable-pty`) and Windows (native Win32 ConPTY
//! with `dwFlags = 0`, avoiding `portable-pty`'s `PSEUDOCONSOLE_INHERIT_CURSOR` DSR deadlock) with
//! host-validated `cwd`, maintains a 256 KiB replay ring buffer for tab/conversation switches,
//! detects active child processes before tab close, and terminates process trees cleanly on
//! close/logout/quit.

#[path = "sidebar_terminal_buffer.rs"]
pub(crate) mod buffer;

pub use buffer::{
    TerminalFlowControl, TerminalStreamEvent, TerminalSubscriberGuard,
    TerminalSubscriptionSnapshot, MAX_REPLAY_BYTES, PTY_PAUSE_WAIT_TIMEOUT,
};
use buffer::{drain_valid_utf8_prefix, TerminalRuntimeState};

#[cfg(unix)]
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
#[cfg(any(windows, test))]
use std::ffi::{OsStr, OsString};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
#[cfg(any(unix, test))]
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;
use tokio::sync::broadcast;
use uuid::Uuid;

#[cfg(unix)]
const GRACEFUL_KILL_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Serialize)]
pub struct TerminalStatusSnapshot {
    pub running: bool,
    pub exit_code: Option<i32>,
    pub has_active_child: bool,
    pub active_process_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct CreatedTerminalInfo {
    pub session_id: String,
    pub cwd: String,
    pub cwd_label: String,
    pub shell: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CreateSessionError {
    SessionChanged,
    SpawnFailed(String),
}

struct LiveTerminalSession {
    session_id: String,
    tab_id: String,
    conversation_id: String,
    storage_key: String,
    user_id: String,
    cwd: String,
    cwd_label: String,
    shell_name: String,
    shell_pid: Option<u32>,
    #[cfg(unix)]
    master_raw_fd: Option<std::os::unix::io::RawFd>,
    #[cfg(unix)]
    master: Mutex<Box<dyn MasterPty + Send>>,
    #[cfg(unix)]
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    #[cfg(windows)]
    conpty: Arc<Mutex<Option<win_conpty::WinConPtyHandle>>>,
    #[cfg(windows)]
    proc_handle: Arc<win_conpty::WinProcessHandle>,
    #[cfg(windows)]
    _job_handle: Mutex<Option<crate::win_job::WindowsJobObject>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    state: Arc<Mutex<TerminalRuntimeState>>,
    flow: Arc<TerminalFlowControl>,
    closed: Arc<AtomicBool>,
    has_attached_once: AtomicBool,
    tx: broadcast::Sender<TerminalStreamEvent>,
}

impl LiveTerminalSession {
    fn write_input(&self, data: &[u8]) -> Result<(), String> {
        let mut guard = self.writer.lock().unwrap();
        let Some(writer) = guard.as_mut() else {
            return Err("终端会话已关闭".into());
        };
        writer.write_all(data).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())
    }

    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let clamped_cols = cols.clamp(10, 500);
        let clamped_rows = rows.clamp(4, 500);
        #[cfg(unix)]
        {
            let guard = self.master.lock().unwrap();
            guard
                .resize(PtySize {
                    rows: clamped_rows,
                    cols: clamped_cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| e.to_string())
        }
        #[cfg(windows)]
        {
            let guard = self.conpty.lock().unwrap();
            if let Some(ref con) = *guard {
                con.resize(clamped_cols, clamped_rows)
            } else {
                Ok(())
            }
        }
    }

    fn subscribe_with_replay(
        &self,
        force_resync: bool,
    ) -> (TerminalSubscriptionSnapshot, broadcast::Receiver<TerminalStreamEvent>) {
        let is_reattach = if force_resync {
            true
        } else {
            self.has_attached_once.swap(true, Ordering::SeqCst)
        };
        let st = self.state.lock().unwrap();
        st.subscribe_snapshot(&self.tx, is_reattach)
    }

    fn status(&self) -> TerminalStatusSnapshot {
        let (running, exit_code) = {
            let st = self.state.lock().unwrap();
            (st.running, st.exit_code)
        };
        if !running {
            return TerminalStatusSnapshot {
                running: false,
                exit_code,
                has_active_child: false,
                active_process_name: None,
            };
        }
        let active_proc = detect_active_child_process(
            self.shell_pid,
            #[cfg(unix)]
            self.master_raw_fd,
        );
        TerminalStatusSnapshot {
            running: true,
            exit_code: None,
            has_active_child: active_proc.is_some(),
            active_process_name: active_proc,
        }
    }

    fn subscribe_with_flow(
        &self,
    ) -> (
        TerminalSubscriptionSnapshot,
        broadcast::Receiver<TerminalStreamEvent>,
        TerminalSubscriberGuard,
    ) {
        let guard = self.flow.register_subscriber();
        let (snapshot, rx) = self.subscribe_with_replay(false);
        (snapshot, rx, guard)
    }

    fn terminate_gracefully(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        self.flow.mark_closed();
        #[cfg(unix)]
        if let Some(pid) = self.shell_pid {
            let pgid = self
                .master_raw_fd
                .and_then(|fd| {
                    let fg = unsafe { libc::tcgetpgrp(fd) };
                    if fg > 0 { Some(fg) } else { None }
                });
            let c_pid = pid as libc::pid_t;
            unsafe {
                if let Some(fg) = pgid {
                    if fg != c_pid {
                        let _ = libc::kill(-fg, libc::SIGTERM);
                    }
                }
                let _ = libc::kill(-c_pid, libc::SIGTERM);
                let _ = libc::kill(c_pid, libc::SIGTERM);
            }
            let deadline = Instant::now() + GRACEFUL_KILL_TIMEOUT;
            while Instant::now() < deadline {
                if !self.state.lock().unwrap().running {
                    return;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            unsafe {
                if let Some(fg) = pgid {
                    if fg != c_pid {
                        let _ = libc::kill(-fg, libc::SIGKILL);
                    }
                }
                let _ = libc::kill(-c_pid, libc::SIGKILL);
                let _ = libc::kill(c_pid, libc::SIGKILL);
            }
        }

        #[cfg(unix)]
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }

        #[cfg(windows)]
        {
            // Dropping the Job Object immediately terminates the entire process tree.
            let _ = self._job_handle.lock().unwrap().take();
            self.proc_handle.terminate();
            // Close stdin pipe before closing the ConPTY so conhost exits cleanly while the
            // reader thread drains stdout to EOF.
            let _ = self.writer.lock().unwrap().take();
            let con = self.conpty.lock().unwrap().take();
            drop(con);
        }
    }
}

type TabLockKey = (String, String, String, String);

/// Process-wide manager for local interactive PTY sessions in Crewden Desktop.
#[derive(Default)]
pub struct SidebarTerminalManager {
    sessions: Mutex<HashMap<String, Arc<LiveTerminalSession>>>,
    tab_locks: Mutex<HashMap<TabLockKey, Weak<tokio::sync::Mutex<()>>>>,
    teardown_generation: AtomicU64,
}

impl SidebarTerminalManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Monotonic counter incremented on every conversation/workspace/global teardown so late
    /// in-flight terminal creations cannot resurrect orphan PTYs across switches or revocations.
    pub fn teardown_generation(&self) -> u64 {
        self.teardown_generation.load(Ordering::SeqCst)
    }

    /// Return a per-tab async single-flight lock for `(storage_key, user_id, conversation_id, tab_id)`.
    /// Entries are stored as `Weak` references and pruned automatically once idle.
    pub fn tab_lock(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
    ) -> Arc<tokio::sync::Mutex<()>> {
        let key: TabLockKey = (
            storage_key.to_string(),
            user_id.to_string(),
            conversation_id.to_string(),
            tab_id.to_string(),
        );
        let mut map = self.tab_locks.lock().unwrap();
        map.retain(|_, weak| weak.strong_count() > 0);
        if let Some(existing) = map.get(&key).and_then(Weak::upgrade) {
            return existing;
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        map.insert(key, Arc::downgrade(&lock));
        lock
    }

    /// Close all existing sessions belonging to a specific tab (used for atomic `force_new` restart
    /// while holding the per-tab single-flight lock).
    pub fn close_sessions_for_tab(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
    ) -> usize {
        if tab_id.trim().is_empty() {
            return 0;
        }
        let victims: Vec<Arc<LiveTerminalSession>> = {
            let mut map = self.sessions.lock().unwrap();
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, s)| {
                    s.storage_key == storage_key
                        && s.user_id == user_id
                        && s.conversation_id == conversation_id
                        && s.tab_id == tab_id
                })
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter().filter_map(|id| map.remove(&id)).collect()
        };
        let count = victims.len();
        terminate_batch_async(victims);
        count
    }

    /// Re-attach to an existing live running PTY for `(storage_key, user_id, conversation_id, tab_id)`
    /// without killing the running shell, resizing it to `(cols, rows)`.
    pub fn attach_running_session_for_tab(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
        cols: u16,
        rows: u16,
    ) -> Option<CreatedTerminalInfo> {
        if tab_id.trim().is_empty() {
            return None;
        }
        let existing = {
            let map = self.sessions.lock().unwrap();
            map.values()
                .find(|s| {
                    s.storage_key == storage_key
                        && s.user_id == user_id
                        && s.conversation_id == conversation_id
                        && s.tab_id == tab_id
                        && !s.closed.load(Ordering::SeqCst)
                        && s.state.lock().unwrap().running
                })
                .cloned()
        }?;
        let _ = existing.resize(cols, rows);
        Some(CreatedTerminalInfo {
            session_id: existing.session_id.clone(),
            cwd: existing.cwd.clone(),
            cwd_label: existing.cwd_label.clone(),
            shell: existing.shell_name.clone(),
        })
    }

    /// Spawn a real local login shell PTY rooted at `cwd` (falling back to user home if invalid).
    pub fn create_session(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
        cwd: PathBuf,
        cols: u16,
        rows: u16,
    ) -> Result<CreatedTerminalInfo, String> {
        let gen = self.teardown_generation();
        self.create_session_checked(
            storage_key,
            user_id,
            conversation_id,
            tab_id,
            cwd,
            cols,
            rows,
            gen,
            || true,
        )
        .map_err(|err| match err {
            CreateSessionError::SessionChanged => "桌面会话上下文已变更，请重试".into(),
            CreateSessionError::SpawnFailed(msg) => msg,
        })
    }

    /// Spawn a local login shell PTY while guarding against concurrent teardown or session context
    /// switches both before spawning and atomically under the session-map lock before publishing.
    #[allow(clippy::too_many_arguments)]
    pub fn create_session_checked<F>(
        &self,
        storage_key: &str,
        user_id: &str,
        conversation_id: &str,
        tab_id: &str,
        cwd: PathBuf,
        cols: u16,
        rows: u16,
        expected_teardown_gen: u64,
        still_valid: F,
    ) -> Result<CreatedTerminalInfo, CreateSessionError>
    where
        F: Fn() -> bool,
    {
        if self.teardown_generation.load(Ordering::SeqCst) != expected_teardown_gen
            || !still_valid()
        {
            return Err(CreateSessionError::SessionChanged);
        }

        let effective_cwd = crate::local_node::normalize_windows_verbatim_path(if cwd.is_dir() {
            cwd
        } else {
            default_home_dir()
        });
        let cwd_str = effective_cwd.to_string_lossy().to_string();
        let cwd_label = abbreviate_cwd(&effective_cwd);
        let (shell_program, shell_args, shell_name) = resolve_default_shell();
        let clamped_cols = cols.clamp(10, 500);
        let clamped_rows = rows.clamp(4, 500);

        let session_id = format!("term-{}", Uuid::new_v4().simple());
        let (tx, _) = broadcast::channel(512);
        let state = Arc::new(Mutex::new(TerminalRuntimeState::new()));
        let flow = Arc::new(TerminalFlowControl::new());
        let closed = Arc::new(AtomicBool::new(false));

        #[cfg(unix)]
        let (mut reader, session, mut child_wait) = {
            let pty_system = native_pty_system();
            let pair = pty_system
                .openpty(PtySize {
                    rows: clamped_rows,
                    cols: clamped_cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .map_err(|e| CreateSessionError::SpawnFailed(format!("无法初始化本机终端 PTY: {e}")))?;

            let mut cmd = CommandBuilder::new(&shell_program);
            for arg in &shell_args {
                cmd.arg(arg);
            }
            cmd.cwd(&effective_cwd);
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            if std::env::var_os("LANG").is_none() {
                cmd.env("LANG", "en_US.UTF-8");
            }

            let child = pair
                .slave
                .spawn_command(cmd)
                .map_err(|e| {
                    CreateSessionError::SpawnFailed(format!("无法启动本机 Shell ({shell_program}): {e}"))
                })?;
            let shell_pid = child.process_id();
            let killer = child.clone_killer();
            drop(pair.slave);

            let master_raw_fd = pair.master.as_raw_fd();
            let reader = pair
                .master
                .try_clone_reader()
                .map_err(|e| CreateSessionError::SpawnFailed(format!("无法读取本机终端输出: {e}")))?;
            let writer = pair
                .master
                .take_writer()
                .map_err(|e| CreateSessionError::SpawnFailed(format!("无法写入本机终端输入: {e}")))?;

            let session = Arc::new(LiveTerminalSession {
                session_id: session_id.clone(),
                tab_id: tab_id.to_string(),
                conversation_id: conversation_id.to_string(),
                storage_key: storage_key.to_string(),
                user_id: user_id.to_string(),
                cwd: cwd_str.clone(),
                cwd_label: cwd_label.clone(),
                shell_name: shell_name.clone(),
                shell_pid,
                master_raw_fd,
                master: Mutex::new(pair.master),
                killer: Mutex::new(killer),
                writer: Mutex::new(Some(writer)),
                state: state.clone(),
                flow: flow.clone(),
                closed: closed.clone(),
                has_attached_once: AtomicBool::new(false),
                tx: tx.clone(),
            });
            (reader, session, child)
        };

        #[cfg(windows)]
        let (mut reader, session, proc_wait, conpty_wait) = {
            let spawned = win_conpty::spawn_conpty(
                &shell_program,
                &shell_args,
                &effective_cwd,
                clamped_cols,
                clamped_rows,
            )
            .map_err(CreateSessionError::SpawnFailed)?;
            let job_handle = spawned
                .shell_pid
                .and_then(crate::win_job::attach_kill_on_close_job_for_pid);
            let conpty = Arc::new(Mutex::new(Some(spawned.conpty)));
            let proc_handle = Arc::new(spawned.proc_handle);
            let session = Arc::new(LiveTerminalSession {
                session_id: session_id.clone(),
                tab_id: tab_id.to_string(),
                conversation_id: conversation_id.to_string(),
                storage_key: storage_key.to_string(),
                user_id: user_id.to_string(),
                cwd: cwd_str.clone(),
                cwd_label: cwd_label.clone(),
                shell_name: shell_name.clone(),
                shell_pid: spawned.shell_pid,
                conpty: conpty.clone(),
                proc_handle: proc_handle.clone(),
                _job_handle: Mutex::new(job_handle),
                writer: Mutex::new(Some(spawned.writer)),
                state: state.clone(),
                flow: flow.clone(),
                closed: closed.clone(),
                has_attached_once: AtomicBool::new(false),
                tx: tx.clone(),
            });
            (spawned.reader, session, proc_handle, conpty)
        };

        // Atomically re-verify teardown generation and session context under the map lock so a
        // concurrent teardown either sees this session in the map or invalidates its insertion.
        {
            let mut map = self.sessions.lock().unwrap();
            if self.teardown_generation.load(Ordering::SeqCst) != expected_teardown_gen
                || !still_valid()
            {
                drop(map);
                std::thread::spawn(move || session.terminate_gracefully());
                return Err(CreateSessionError::SessionChanged);
            }
            map.insert(session_id.clone(), session);
        }

        // Background PTY reader thread: honours subscriber pause/resume backpressure and decodes
        // UTF-8 incrementally without splitting multi-byte chars.
        let state_reader = state.clone();
        let tx_reader = tx.clone();
        let flow_reader = flow.clone();
        std::thread::Builder::new()
            .name(format!("pty-read-{}", &session_id[..12.min(session_id.len())]))
            .spawn(move || {
                let mut buf = [0u8; 4096];
                let mut pending = Vec::<u8>::new();
                loop {
                    flow_reader.wait_while_paused(PTY_PAUSE_WAIT_TIMEOUT);
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            pending.extend_from_slice(&buf[..n]);
                            let emitted = drain_valid_utf8_prefix(&mut pending);
                            if !emitted.is_empty() {
                                state_reader.lock().unwrap().push_output(emitted, &tx_reader);
                            }
                        }
                        Err(_) => break,
                    }
                }
                if !pending.is_empty() {
                    let tail = String::from_utf8_lossy(&pending).into_owned();
                    state_reader.lock().unwrap().push_output(tail, &tx_reader);
                }
            })
            .ok();

        // Background child waiter thread: records exit status and notifies attached WS clients.
        let state_wait = state;
        let tx_wait = tx;
        let flow_wait = flow;
        std::thread::Builder::new()
            .name(format!("pty-wait-{}", &session_id[..12.min(session_id.len())]))
            .spawn(move || {
                #[cfg(unix)]
                let exit_code = match child_wait.wait() {
                    Ok(status) => Some(status.exit_code() as i32),
                    Err(_) => None,
                };
                #[cfg(windows)]
                let exit_code = {
                    let code = proc_wait.wait_for_exit();
                    // Close the pseudo console once the shell has exited so conhost releases the
                    // output pipe and the reader thread terminates cleanly.
                    let con = conpty_wait.lock().unwrap().take();
                    drop(con);
                    code
                };
                flow_wait.mark_closed();
                state_wait.lock().unwrap().mark_exited(exit_code, &tx_wait);
            })
            .ok();

        Ok(CreatedTerminalInfo {
            session_id,
            cwd: cwd_str,
            cwd_label,
            shell: shell_name,
        })
    }

    pub fn subscribe_session(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Option<(
        TerminalSubscriptionSnapshot,
        broadcast::Receiver<TerminalStreamEvent>,
        TerminalSubscriberGuard,
    )> {
        let session = self.get_owned_session(session_id, storage_key, user_id)?;
        Some(session.subscribe_with_flow())
    }

    pub fn resync_session(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Option<(TerminalSubscriptionSnapshot, broadcast::Receiver<TerminalStreamEvent>)> {
        let session = self.get_owned_session(session_id, storage_key, user_id)?;
        Some(session.subscribe_with_replay(true))
    }

    pub fn write_input(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
        data: &[u8],
    ) -> Result<(), String> {
        let Some(session) = self.get_owned_session(session_id, storage_key, user_id) else {
            return Err("终端会话不存在".into());
        };
        session.write_input(data)
    }

    pub fn resize(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        let Some(session) = self.get_owned_session(session_id, storage_key, user_id) else {
            return Err("终端会话不存在".into());
        };
        session.resize(cols, rows)
    }

    pub fn status(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Option<TerminalStatusSnapshot> {
        let session = self.get_owned_session(session_id, storage_key, user_id)?;
        Some(session.status())
    }

    pub fn close_session(&self, session_id: &str, storage_key: &str, user_id: &str) -> bool {
        let removed = {
            let mut map = self.sessions.lock().unwrap();
            let owned = map
                .get(session_id)
                .is_some_and(|s| s.storage_key == storage_key && s.user_id == user_id);
            if owned {
                map.remove(session_id)
            } else {
                None
            }
        };
        if let Some(session) = removed {
            std::thread::spawn(move || session.terminate_gracefully());
            true
        } else {
            false
        }
    }

    pub fn teardown_conversation(&self, conversation_id: &str) {
        let victims: Vec<Arc<LiveTerminalSession>> = {
            let mut map = self.sessions.lock().unwrap();
            self.teardown_generation.fetch_add(1, Ordering::SeqCst);
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.conversation_id == conversation_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter().filter_map(|id| map.remove(&id)).collect()
        };
        terminate_batch_async(victims);
    }

    pub fn teardown_storage_key(&self, storage_key: &str) {
        let victims: Vec<Arc<LiveTerminalSession>> = {
            let mut map = self.sessions.lock().unwrap();
            self.teardown_generation.fetch_add(1, Ordering::SeqCst);
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, s)| s.storage_key == storage_key)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter().filter_map(|id| map.remove(&id)).collect()
        };
        terminate_batch_async(victims);
    }

    pub fn teardown_all_async(&self) {
        let victims: Vec<Arc<LiveTerminalSession>> = {
            let mut map = self.sessions.lock().unwrap();
            self.teardown_generation.fetch_add(1, Ordering::SeqCst);
            map.drain().map(|(_, s)| s).collect()
        };
        terminate_batch_async(victims);
    }

    pub fn teardown_all_sync(&self) {
        let victims: Vec<Arc<LiveTerminalSession>> = {
            let mut map = self.sessions.lock().unwrap();
            self.teardown_generation.fetch_add(1, Ordering::SeqCst);
            map.drain().map(|(_, s)| s).collect()
        };
        if victims.is_empty() {
            return;
        }
        let handles: Vec<_> = victims
            .into_iter()
            .map(|s| std::thread::spawn(move || s.terminate_gracefully()))
            .collect();
        for h in handles {
            let _ = h.join();
        }
    }

    #[cfg(test)]
    pub fn session_count(&self) -> usize {
        self.sessions.lock().unwrap().len()
    }

    #[cfg(test)]
    pub fn flow_control_counts(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Option<(usize, usize)> {
        let session = self.get_owned_session(session_id, storage_key, user_id)?;
        Some(session.flow.counts())
    }

    #[cfg(test)]
    pub fn inject_synthetic_output_for_test(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
        chunk: String,
    ) -> bool {
        let Some(session) = self.get_owned_session(session_id, storage_key, user_id) else {
            return false;
        };
        session.state.lock().unwrap().push_output(chunk, &session.tx);
        true
    }

    fn get_owned_session(
        &self,
        session_id: &str,
        storage_key: &str,
        user_id: &str,
    ) -> Option<Arc<LiveTerminalSession>> {
        let map = self.sessions.lock().unwrap();
        map.get(session_id)
            .filter(|s| s.storage_key == storage_key && s.user_id == user_id)
            .cloned()
    }
}

fn terminate_batch_async(victims: Vec<Arc<LiveTerminalSession>>) {
    for session in victims {
        std::thread::spawn(move || session.terminate_gracefully());
    }
}

pub fn default_home_dir() -> PathBuf {
    dirs::home_dir()
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn abbreviate_cwd(path: &Path) -> String {
    if let Some(home) = dirs::home_dir() {
        if path == home {
            return "~".to_string();
        }
        if let Ok(rel) = path.strip_prefix(&home) {
            return format!("~/{}", rel.to_string_lossy().replace('\\', "/"));
        }
    }
    path.file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

fn resolve_default_shell() -> (String, Vec<String>, String) {
    #[cfg(unix)]
    {
        if let Ok(env_shell) = std::env::var("SHELL") {
            let p = Path::new(&env_shell);
            if p.is_file() {
                let name = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("shell")
                    .to_string();
                return (env_shell, vec!["-l".into()], name);
            }
        }
        for candidate in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
            if Path::new(candidate).is_file() {
                let name = Path::new(candidate)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("sh")
                    .to_string();
                let args = if candidate == "/bin/sh" {
                    Vec::new()
                } else {
                    vec!["-l".into()]
                };
                return (candidate.into(), args, name);
            }
        }
        ("/bin/sh".into(), Vec::new(), "sh".into())
    }
    #[cfg(windows)]
    {
        let path_var = std::env::var_os("PATH");
        let program_files = std::env::var_os("ProgramFiles");
        let local_app_data = std::env::var_os("LOCALAPPDATA");
        let system_root = std::env::var_os("SystemRoot");
        let comspec = std::env::var("COMSPEC").ok();
        resolve_windows_shell_from_env(
            path_var.as_deref(),
            program_files.as_deref(),
            local_app_data.as_deref(),
            system_root.as_deref(),
            comspec.as_deref(),
        )
    }
}

#[cfg(any(windows, test))]
fn find_executable_in_dirs(
    exe: &str,
    dirs: impl IntoIterator<Item = PathBuf>,
) -> Option<PathBuf> {
    dirs.into_iter()
        .map(|dir| dir.join(exe))
        .find(|candidate| candidate.is_file())
}

/// Resolves the Windows sidebar terminal shell in-process (without spawning `where.exe`,
/// which would briefly flash a console window in a Windows GUI subsystem process).
#[cfg(any(windows, test))]
fn resolve_windows_shell_from_env(
    path_var: Option<&std::ffi::OsStr>,
    program_files: Option<&std::ffi::OsStr>,
    local_app_data: Option<&std::ffi::OsStr>,
    system_root: Option<&std::ffi::OsStr>,
    comspec: Option<&str>,
) -> (String, Vec<String>, String) {
    let path_dirs: Vec<PathBuf> = path_var
        .map(std::env::split_paths)
        .map(|iter| iter.collect())
        .unwrap_or_default();

    let mut pwsh_dirs = path_dirs.clone();
    if let Some(pf) = program_files {
        pwsh_dirs.push(PathBuf::from(pf).join("PowerShell").join("7"));
    }
    if let Some(lad) = local_app_data {
        pwsh_dirs.push(PathBuf::from(lad).join("Microsoft").join("WindowsApps"));
    }
    if let Some(found) = find_executable_in_dirs("pwsh.exe", pwsh_dirs) {
        return (
            found.to_string_lossy().into_owned(),
            vec!["-NoLogo".into()],
            "pwsh".into(),
        );
    }

    let mut ps_dirs = path_dirs;
    let sys_root = system_root
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    ps_dirs.push(
        sys_root
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0"),
    );
    if let Some(found) = find_executable_in_dirs("powershell.exe", ps_dirs) {
        return (
            found.to_string_lossy().into_owned(),
            vec!["-NoLogo".into()],
            "powershell".into(),
        );
    }

    let fallback = comspec
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("cmd.exe")
        .to_string();
    (fallback, Vec::new(), "cmd".into())
}

#[cfg(target_os = "macos")]
fn macos_proc_name(pid: libc::pid_t) -> Option<String> {
    extern "C" {
        fn proc_name(pid: libc::c_int, buffer: *mut libc::c_void, buffersize: u32) -> libc::c_int;
    }
    let mut buf = [0u8; 256];
    let len = unsafe { proc_name(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    if len <= 0 {
        return None;
    }
    let slice = &buf[..(len as usize).min(buf.len())];
    let text = String::from_utf8_lossy(slice)
        .trim_end_matches('\0')
        .trim()
        .to_string();
    if text.is_empty() { None } else { Some(text) }
}

#[cfg(target_os = "macos")]
fn detect_active_child_process(
    shell_pid: Option<u32>,
    master_raw_fd: Option<std::os::unix::io::RawFd>,
) -> Option<String> {
    extern "C" {
        fn proc_listchildpids(
            ppid: libc::pid_t,
            buffer: *mut libc::c_void,
            buffersize: libc::c_int,
        ) -> libc::c_int;
    }
    let pid = shell_pid? as libc::pid_t;

    // 1. Foreground process group check on PTY master fd.
    if let Some(fd) = master_raw_fd {
        let fg = unsafe { libc::tcgetpgrp(fd) };
        if fg > 0 && fg != pid {
            return Some(macos_proc_name(fg).unwrap_or_else(|| format!("pid {fg}")));
        }
    }

    // 2. Direct child process enumeration (`proc_listchildpids` returns PID count, not byte count).
    let mut child_pids = [0 as libc::pid_t; 32];
    let count = unsafe {
        proc_listchildpids(
            pid,
            child_pids.as_mut_ptr().cast(),
            (child_pids.len() * std::mem::size_of::<libc::pid_t>()) as libc::c_int,
        )
    };
    if count > 0 {
        for &cpid in &child_pids[..(count as usize).min(child_pids.len())] {
            if cpid > 0 && cpid != pid {
                return Some(macos_proc_name(cpid).unwrap_or_else(|| format!("pid {cpid}")));
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn detect_active_child_process(shell_pid: Option<u32>) -> Option<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let parent_pid = shell_pid?;
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found: Option<String> = None;
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                if entry.th32ParentProcessID == parent_pid && entry.th32ProcessID != parent_pid {
                    let end = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let exe = String::from_utf16_lossy(&entry.szExeFile[..end]);
                    if !exe.eq_ignore_ascii_case("conhost.exe") && !exe.is_empty() {
                        found = Some(exe);
                        break;
                    }
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
        found
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn detect_active_child_process(
    _shell_pid: Option<u32>,
    #[cfg(unix)] _master_raw_fd: Option<std::os::unix::io::RawFd>,
) -> Option<String> {
    None
}

#[cfg(any(windows, test))]
fn os_str_to_utf16(s: &OsStr) -> Vec<u16> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        s.encode_wide().collect()
    }
    #[cfg(not(windows))]
    {
        s.to_string_lossy().encode_utf16().collect()
    }
}

#[cfg(any(windows, test))]
fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| c == ' ' || c == '\t' || c == '"') {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

#[cfg(any(windows, test))]
fn build_windows_cmdline(program: &str, args: &[String]) -> String {
    let mut parts = Vec::with_capacity(args.len() + 1);
    parts.push(quote_windows_arg(program));
    for arg in args {
        parts.push(quote_windows_arg(arg));
    }
    parts.join(" ")
}

#[cfg(any(windows, test))]
fn build_windows_env_block(base_env: Vec<(OsString, OsString)>) -> Vec<u16> {
    let mut entries: HashMap<String, (OsString, OsString)> = HashMap::new();
    for (k, v) in base_env {
        let upper = k.to_string_lossy().to_ascii_uppercase();
        if upper.is_empty() {
            continue;
        }
        entries.insert(upper, (k, v));
    }
    entries.insert(
        "TERM".into(),
        (OsString::from("TERM"), OsString::from("xterm-256color")),
    );
    entries.insert(
        "COLORTERM".into(),
        (OsString::from("COLORTERM"), OsString::from("truecolor")),
    );
    entries
        .entry("LANG".into())
        .or_insert_with(|| (OsString::from("LANG"), OsString::from("en_US.UTF-8")));

    let mut sorted: Vec<(String, OsString, OsString)> = entries
        .into_iter()
        .map(|(upper, (k, v))| (upper, k, v))
        .collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));

    let mut block = Vec::new();
    for (_, k, v) in sorted {
        block.extend(os_str_to_utf16(&k));
        block.push(b'=' as u16);
        block.extend(os_str_to_utf16(&v));
        block.push(0);
    }
    block.push(0);
    block
}

#[cfg(windows)]
mod win_conpty {
    use super::{build_windows_cmdline, build_windows_env_block, os_str_to_utf16};
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::windows::io::FromRawHandle;
    use std::path::Path;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows::Win32::System::Console::{
        ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON,
    };
    use windows::Win32::System::Pipes::CreatePipe;
    use windows::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
        InitializeProcThreadAttributeList, TerminateProcess, UpdateProcThreadAttribute,
        WaitForSingleObject, CREATE_UNICODE_ENVIRONMENT, EXTENDED_STARTUPINFO_PRESENT, INFINITE,
        LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
        STARTF_USESTDHANDLES, STARTUPINFOEXW, STARTUPINFOW,
    };

    pub struct WinConPtyHandle(HPCON);
    unsafe impl Send for WinConPtyHandle {}

    impl WinConPtyHandle {
        pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
            unsafe {
                ResizePseudoConsole(
                    self.0,
                    COORD {
                        X: cols as i16,
                        Y: rows as i16,
                    },
                )
            }
            .map_err(|e| format!("无法调整本机终端尺寸: {e}"))
        }
    }

    impl Drop for WinConPtyHandle {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    ClosePseudoConsole(self.0);
                }
            }
        }
    }

    pub struct WinProcessHandle(HANDLE);
    unsafe impl Send for WinProcessHandle {}
    unsafe impl Sync for WinProcessHandle {}

    impl WinProcessHandle {
        pub fn terminate(&self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = TerminateProcess(self.0, 1);
                }
            }
        }

        pub fn wait_for_exit(&self) -> Option<i32> {
            if self.0.is_invalid() {
                return None;
            }
            unsafe {
                let _ = WaitForSingleObject(self.0, INFINITE);
                let mut code = 0u32;
                if GetExitCodeProcess(self.0, &mut code).is_ok() {
                    Some(code as i32)
                } else {
                    None
                }
            }
        }
    }

    impl Drop for WinProcessHandle {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    struct RawHandleGuard(Option<HANDLE>);
    impl RawHandleGuard {
        fn new(h: HANDLE) -> Self {
            Self(Some(h))
        }
        fn handle(&self) -> HANDLE {
            self.0.unwrap_or(INVALID_HANDLE_VALUE)
        }
        fn into_raw(mut self) -> HANDLE {
            self.0.take().unwrap_or(INVALID_HANDLE_VALUE)
        }
    }
    impl Drop for RawHandleGuard {
        fn drop(&mut self) {
            if let Some(h) = self.0.take() {
                if !h.is_invalid() {
                    unsafe {
                        let _ = CloseHandle(h);
                    }
                }
            }
        }
    }

    struct AttrListGuard(LPPROC_THREAD_ATTRIBUTE_LIST);
    impl Drop for AttrListGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    DeleteProcThreadAttributeList(self.0);
                }
            }
        }
    }

    pub struct SpawnedWinPty {
        pub conpty: WinConPtyHandle,
        pub proc_handle: WinProcessHandle,
        pub shell_pid: Option<u32>,
        pub reader: Box<dyn Read + Send>,
        pub writer: Box<dyn Write + Send>,
    }

    pub fn spawn_conpty(
        program: &str,
        args: &[String],
        cwd: &Path,
        cols: u16,
        rows: u16,
    ) -> Result<SpawnedWinPty, String> {
        unsafe {
            let mut in_read = HANDLE::default();
            let mut in_write = HANDLE::default();
            CreatePipe(&mut in_read, &mut in_write, None, 0)
                .map_err(|e| format!("无法创建终端输入管道: {e}"))?;
            let in_read_guard = RawHandleGuard::new(in_read);
            let in_write_guard = RawHandleGuard::new(in_write);

            let mut out_read = HANDLE::default();
            let mut out_write = HANDLE::default();
            CreatePipe(&mut out_read, &mut out_write, None, 0)
                .map_err(|e| format!("无法创建终端输出管道: {e}"))?;
            let out_read_guard = RawHandleGuard::new(out_read);
            let out_write_guard = RawHandleGuard::new(out_write);

            // Standard `dwFlags = 0` avoids `PSEUDOCONSOLE_INHERIT_CURSOR` (which emits `\x1b[6n`
            // and blocks `CreatePseudoConsole` / conhost until a terminal replies) and avoids
            // `PSEUDOCONSOLE_WIN32_INPUT_MODE` so standard xterm.js VT input works natively.
            let hpc = CreatePseudoConsole(
                COORD {
                    X: cols as i16,
                    Y: rows as i16,
                },
                in_read_guard.handle(),
                out_write_guard.handle(),
                0,
            )
            .map_err(|e| format!("无法初始化本机终端 ConPTY: {e}"))?;
            let conpty = WinConPtyHandle(hpc);

            // Parent must close the child-side pipe ends immediately after `CreatePseudoConsole`
            // duplicates them so `out_read` cleanly observes EOF when conhost exits.
            drop(in_read_guard);
            drop(out_write_guard);

            let mut attr_size: usize = 0;
            let _ = InitializeProcThreadAttributeList(None, 1, Some(0), &mut attr_size);
            if attr_size == 0 {
                return Err("无法分配本机终端属性列表".into());
            }
            let mut attr_buf = vec![0usize; attr_size.div_ceil(std::mem::size_of::<usize>())];
            let attr_list = LPPROC_THREAD_ATTRIBUTE_LIST(attr_buf.as_mut_ptr().cast());
            InitializeProcThreadAttributeList(Some(attr_list), 1, Some(0), &mut attr_size)
                .map_err(|e| format!("无法初始化本机终端属性列表: {e}"))?;
            let _attr_guard = AttrListGuard(attr_list);

            UpdateProcThreadAttribute(
                attr_list,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                Some(hpc.0 as *const std::ffi::c_void),
                std::mem::size_of::<HPCON>(),
                None,
                None,
            )
            .map_err(|e| format!("无法绑定本机终端 ConPTY 属性: {e}"))?;

            let mut si = STARTUPINFOEXW::default();
            si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = INVALID_HANDLE_VALUE;
            si.StartupInfo.hStdOutput = INVALID_HANDLE_VALUE;
            si.StartupInfo.hStdError = INVALID_HANDLE_VALUE;
            si.lpAttributeList = attr_list;

            let cmdline = build_windows_cmdline(program, args);
            let mut cmdline_utf16: Vec<u16> = cmdline.encode_utf16().chain(Some(0)).collect();
            let mut cwd_utf16 = os_str_to_utf16(cwd.as_os_str());
            cwd_utf16.push(0);
            let env_block = build_windows_env_block(std::env::vars_os().collect());

            let mut pi = PROCESS_INFORMATION::default();
            CreateProcessW(
                PCWSTR::null(),
                Some(PWSTR(cmdline_utf16.as_mut_ptr())),
                None,
                None,
                false,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                Some(env_block.as_ptr().cast()),
                PCWSTR(cwd_utf16.as_ptr()),
                &si.StartupInfo as *const STARTUPINFOW,
                &mut pi,
            )
            .map_err(|e| format!("无法启动本机 Shell ({program}): {e}"))?;

            if !pi.hThread.is_invalid() {
                let _ = CloseHandle(pi.hThread);
            }
            let proc_handle = WinProcessHandle(pi.hProcess);
            let reader_file = File::from_raw_handle(out_read_guard.into_raw().0);
            let writer_file = File::from_raw_handle(in_write_guard.into_raw().0);

            Ok(SpawnedWinPty {
                conpty,
                proc_handle,
                shell_pid: (pi.dwProcessId > 0).then_some(pi.dwProcessId),
                reader: Box::new(reader_file),
                writer: Box::new(writer_file),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn pty_session_runs_commands_detects_active_child_reattaches_and_exits_cleanly() {
        let mgr = SidebarTerminalManager::new();
        let dir = TempDir::new().unwrap();
        let created = mgr
            .create_session("sk", "u1", "conv-1", "tab-pty-1", dir.path().to_path_buf(), 80, 24)
            .unwrap();
        assert!(!created.session_id.is_empty());

        // Re-attaching the same live tab_id returns the exact same session without spawning a new shell.
        let attached = mgr
            .attach_running_session_for_tab("sk", "u1", "conv-1", "tab-pty-1", 100, 30)
            .unwrap();
        assert_eq!(attached.session_id, created.session_id);

        // Resize succeeds on live PTY.
        mgr.resize(&created.session_id, "sk", "u1", 100, 30).unwrap();

        // First subscribe is initial attach; subsequent subscribe reports is_reattach = true.
        let (first_snap, _rx1, _guard1) = mgr.subscribe_session(&created.session_id, "sk", "u1").unwrap();
        assert!(!first_snap.is_reattach);

        // Spawn a short child process to verify active-child detection, then exit shell cleanly.
        let echo_cmd: &[u8] = if cfg!(windows) {
            b"echo CREWDEN_PTY_OK\r\n"
        } else {
            b"echo CREWDEN_PTY_OK\n"
        };
        mgr.write_input(&created.session_id, "sk", "u1", echo_cmd)
            .unwrap();
        let max_polls = if cfg!(windows) { 300 } else { 40 };
        let mut saw_marker = false;
        let mut last_replay = String::new();
        for _ in 0..max_polls {
            let (snap, _, _) = mgr.subscribe_session(&created.session_id, "sk", "u1").unwrap();
            assert!(snap.is_reattach);
            if snap.replay.contains("CREWDEN_PTY_OK") {
                saw_marker = true;
                break;
            }
            last_replay = snap.replay;
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            saw_marker,
            "expected PTY output replay to contain echo marker, got: {last_replay:?}"
        );

        #[cfg(target_os = "macos")]
        {
            mgr.write_input(&created.session_id, "sk", "u1", b"sleep 30 &\n")
                .unwrap();
            let mut saw_child = false;
            for _ in 0..30 {
                if let Some(st) = mgr.status(&created.session_id, "sk", "u1") {
                    if st.has_active_child {
                        saw_child = true;
                        break;
                    }
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            assert!(saw_child, "expected background sleep child to be detected");
        }

        // Graceful teardown terminates shell & child without hanging.
        mgr.teardown_all_sync();
        assert!(mgr.status(&created.session_id, "sk", "u1").is_none());
    }

    #[test]
    fn windows_cmdline_and_env_block_format_paths_with_spaces_and_terminal_vars() {
        let cmdline = build_windows_cmdline(
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            &["-NoLogo".to_string()],
        );
        assert_eq!(cmdline, r#""C:\Program Files\PowerShell\7\pwsh.exe" -NoLogo"#);

        let block = build_windows_env_block(vec![
            (OsString::from("Path"), OsString::from(r"C:\Windows\System32")),
            (OsString::from("term"), OsString::from("dumb")),
        ]);
        assert_eq!(&block[block.len() - 2..], &[0, 0]);
        let decoded: Vec<String> = block[..block.len() - 1]
            .split(|&u| u == 0)
            .filter(|s| !s.is_empty())
            .map(String::from_utf16_lossy)
            .collect();
        assert!(decoded.contains(&"TERM=xterm-256color".to_string()));
        assert!(decoded.contains(&"COLORTERM=truecolor".to_string()));
        assert!(decoded.contains(&"LANG=en_US.UTF-8".to_string()));
        assert!(!decoded.iter().any(|s| s.starts_with("term=")));
    }

    #[test]
    fn windows_shell_resolution_prefers_pwsh_then_powershell_then_comspec_without_spawning() {
        let dir = TempDir::new().unwrap();
        let path_bin = dir.path().join("bin");
        let pf = dir.path().join("ProgramFiles");
        let ps7_dir = pf.join("PowerShell").join("7");
        let sys_root = dir.path().join("Windows");
        let ps5_dir = sys_root
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0");
        std::fs::create_dir_all(&path_bin).unwrap();
        std::fs::create_dir_all(&ps7_dir).unwrap();
        std::fs::create_dir_all(&ps5_dir).unwrap();

        // 1. Neither pwsh nor powershell present -> falls back to COMSPEC / cmd.exe.
        let (prog, args, name) = resolve_windows_shell_from_env(
            Some(path_bin.as_os_str()),
            Some(pf.as_os_str()),
            None,
            Some(sys_root.as_os_str()),
            Some(r"C:\Windows\System32\cmd.exe"),
        );
        assert_eq!(prog, r"C:\Windows\System32\cmd.exe");
        assert!(args.is_empty());
        assert_eq!(name, "cmd");

        // 2. Windows PowerShell 5.1 present in SystemRoot -> selects powershell.exe -NoLogo.
        let ps5_exe = ps5_dir.join("powershell.exe");
        std::fs::write(&ps5_exe, b"").unwrap();
        let (prog, args, name) = resolve_windows_shell_from_env(
            Some(path_bin.as_os_str()),
            Some(pf.as_os_str()),
            None,
            Some(sys_root.as_os_str()),
            Some(r"C:\Windows\System32\cmd.exe"),
        );
        assert_eq!(PathBuf::from(&prog), ps5_exe);
        assert_eq!(args, vec!["-NoLogo"]);
        assert_eq!(name, "powershell");

        // 3. PowerShell 7 present in ProgramFiles even if omitted from PATH -> preferred over 5.1.
        let ps7_exe = ps7_dir.join("pwsh.exe");
        std::fs::write(&ps7_exe, b"").unwrap();
        let (prog, args, name) = resolve_windows_shell_from_env(
            Some(path_bin.as_os_str()),
            Some(pf.as_os_str()),
            None,
            Some(sys_root.as_os_str()),
            Some(r"C:\Windows\System32\cmd.exe"),
        );
        assert_eq!(PathBuf::from(&prog), ps7_exe);
        assert_eq!(args, vec!["-NoLogo"]);
        assert_eq!(name, "pwsh");

        // 4. pwsh.exe on PATH takes precedence over ProgramFiles copy.
        let path_pwsh = path_bin.join("pwsh.exe");
        std::fs::write(&path_pwsh, b"").unwrap();
        let joined_path = std::env::join_paths([&path_bin]).unwrap();
        let (prog, args, name) = resolve_windows_shell_from_env(
            Some(joined_path.as_os_str()),
            Some(pf.as_os_str()),
            None,
            Some(sys_root.as_os_str()),
            Some(r"C:\Windows\System32\cmd.exe"),
        );
        assert_eq!(PathBuf::from(&prog), path_pwsh);
        assert_eq!(args, vec!["-NoLogo"]);
        assert_eq!(name, "pwsh");
    }
}

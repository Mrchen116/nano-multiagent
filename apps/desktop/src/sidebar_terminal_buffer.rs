//! Sequenced replay ring buffer, bounded flow-control backpressure, and atomic snapshot/broadcast
//! primitives for sidebar PTY terminals.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast;

pub const MAX_REPLAY_BYTES: usize = 256 * 1024;
/// Maximum slice a PTY reader sleeps while a WS subscriber requests pause before checking again.
/// Keeping this bounded prevents a stalled client from deadlocking a child process forever while
/// throttling burst output by >99% until `resume`, disconnect, or teardown wakes it immediately.
pub const PTY_PAUSE_WAIT_TIMEOUT: Duration = Duration::from_millis(500);

struct FlowControlState {
    active_subscribers: usize,
    paused_subscribers: usize,
    closed: bool,
}

/// Per-PTY backpressure coordinator driven by active WebSocket subscribers' `pause`/`resume`
/// control frames. Uses an `AtomicBool` fast-path so unpaused reads take zero mutex locks, and
/// `Condvar` wakeups so `resume`, subscriber disconnect (`Drop`), or session teardown unblock the
/// PTY reader immediately.
pub struct TerminalFlowControl {
    paused_hint: AtomicBool,
    state: Mutex<FlowControlState>,
    cvar: Condvar,
}

impl TerminalFlowControl {
    pub fn new() -> Self {
        Self {
            paused_hint: AtomicBool::new(false),
            state: Mutex::new(FlowControlState {
                active_subscribers: 0,
                paused_subscribers: 0,
                closed: false,
            }),
            cvar: Condvar::new(),
        }
    }

    fn update_hint(&self, st: &FlowControlState) {
        let should_pause = !st.closed && st.active_subscribers > 0 && st.paused_subscribers > 0;
        self.paused_hint.store(should_pause, Ordering::Release);
    }

    /// Register an active WebSocket subscriber. Dropping the returned RAII guard always decrements
    /// both `active_subscribers` and any outstanding `paused_subscribers` vote and wakes the reader.
    pub fn register_subscriber(self: &Arc<Self>) -> TerminalSubscriberGuard {
        let mut st = self.state.lock().unwrap();
        st.active_subscribers = st.active_subscribers.saturating_add(1);
        self.update_hint(&st);
        TerminalSubscriberGuard {
            flow: Arc::clone(self),
            is_paused: AtomicBool::new(false),
        }
    }

    /// Permanently unblock any waiting PTY reader on shell exit or session termination.
    pub fn mark_closed(&self) {
        let mut st = self.state.lock().unwrap();
        st.closed = true;
        self.paused_hint.store(false, Ordering::Release);
        self.cvar.notify_all();
    }

    /// Pause the PTY reader thread briefly while at least one active subscriber is paused.
    /// Returns immediately when unpaused, when no active subscribers remain, or on close.
    pub fn wait_while_paused(&self, max_wait: Duration) {
        if !self.paused_hint.load(Ordering::Acquire) {
            return;
        }
        let deadline = Instant::now() + max_wait;
        let mut st = self.state.lock().unwrap();
        while !st.closed && st.active_subscribers > 0 && st.paused_subscribers > 0 {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (next_st, wait_res) = self.cvar.wait_timeout(st, deadline - now).unwrap();
            st = next_st;
            if wait_res.timed_out() {
                break;
            }
        }
    }

    #[cfg(test)]
    pub fn counts(&self) -> (usize, usize) {
        let st = self.state.lock().unwrap();
        (st.active_subscribers, st.paused_subscribers)
    }
}

/// RAII handle representing one attached WebSocket subscriber on a PTY session.
pub struct TerminalSubscriberGuard {
    flow: Arc<TerminalFlowControl>,
    is_paused: AtomicBool,
}

impl TerminalSubscriberGuard {
    /// Toggle this subscriber's backpressure vote idempotently.
    pub fn set_paused(&self, paused: bool) {
        let prev = self.is_paused.swap(paused, Ordering::SeqCst);
        if prev == paused {
            return;
        }
        let mut st = self.flow.state.lock().unwrap();
        if paused {
            st.paused_subscribers = st.paused_subscribers.saturating_add(1);
        } else {
            st.paused_subscribers = st.paused_subscribers.saturating_sub(1);
        }
        self.flow.update_hint(&st);
        if !paused {
            self.flow.cvar.notify_all();
        }
    }
}

impl Drop for TerminalSubscriberGuard {
    fn drop(&mut self) {
        let was_paused = self.is_paused.swap(false, Ordering::SeqCst);
        let mut st = self.flow.state.lock().unwrap();
        st.active_subscribers = st.active_subscribers.saturating_sub(1);
        if was_paused {
            st.paused_subscribers = st.paused_subscribers.saturating_sub(1);
        }
        self.flow.update_hint(&st);
        self.flow.cvar.notify_all();
    }
}

#[derive(Debug, Clone)]
pub enum TerminalStreamEvent {
    Output { seq: u64, data: String },
    Exit { seq: u64, exit_code: Option<i32> },
}

impl TerminalStreamEvent {
    pub fn seq(&self) -> u64 {
        match self {
            Self::Output { seq, .. } | Self::Exit { seq, .. } => *seq,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TerminalSubscriptionSnapshot {
    pub replay: String,
    pub seq: u64,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub is_reattach: bool,
    pub truncated_bytes: u64,
}

pub(crate) struct ReplayBuffer {
    chunks: VecDeque<String>,
    total_bytes: usize,
    dropped_bytes: u64,
}

impl ReplayBuffer {
    pub(crate) fn new() -> Self {
        Self {
            chunks: VecDeque::new(),
            total_bytes: 0,
            dropped_bytes: 0,
        }
    }

    pub(crate) fn push(&mut self, text: String) {
        if text.is_empty() {
            return;
        }
        let len = text.len();
        self.chunks.push_back(text);
        self.total_bytes += len;
        while self.total_bytes > MAX_REPLAY_BYTES && self.chunks.len() > 1 {
            if let Some(front) = self.chunks.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(front.len());
                self.dropped_bytes = self.dropped_bytes.saturating_add(front.len() as u64);
            }
        }
        if self.total_bytes > MAX_REPLAY_BYTES {
            if let Some(only) = self.chunks.front_mut() {
                let drop_target = only.len().saturating_sub(MAX_REPLAY_BYTES);
                let mut split_at = drop_target;
                while split_at < only.len() && !only.is_char_boundary(split_at) {
                    split_at += 1;
                }
                self.dropped_bytes = self.dropped_bytes.saturating_add(split_at as u64);
                *only = only[split_at..].to_string();
                self.total_bytes = only.len();
            }
        }
    }

    pub(crate) fn dropped_bytes(&self) -> u64 {
        self.dropped_bytes
    }

    pub(crate) fn snapshot(&self) -> String {
        let mut out = String::with_capacity(self.total_bytes);
        for chunk in &self.chunks {
            out.push_str(chunk);
        }
        out
    }
}

pub(crate) struct TerminalRuntimeState {
    pub(crate) running: bool,
    pub(crate) exit_code: Option<i32>,
    pub(crate) next_seq: u64,
    pub(crate) replay: ReplayBuffer,
}

impl TerminalRuntimeState {
    pub(crate) fn new() -> Self {
        Self {
            running: true,
            exit_code: None,
            next_seq: 0,
            replay: ReplayBuffer::new(),
        }
    }

    /// Append PTY output to the replay buffer, assign the next monotonic sequence number,
    /// and publish onto `tx` atomically under the caller's `MutexGuard`.
    pub(crate) fn push_output(
        &mut self,
        data: String,
        tx: &broadcast::Sender<TerminalStreamEvent>,
    ) -> u64 {
        if data.is_empty() {
            return self.next_seq;
        }
        self.next_seq = self.next_seq.saturating_add(1);
        let seq = self.next_seq;
        self.replay.push(data.clone());
        let _ = tx.send(TerminalStreamEvent::Output { seq, data });
        seq
    }

    /// Record shell termination, assign the next monotonic sequence number, and publish `Exit`
    /// atomically under the caller's `MutexGuard`.
    pub(crate) fn mark_exited(
        &mut self,
        exit_code: Option<i32>,
        tx: &broadcast::Sender<TerminalStreamEvent>,
    ) -> u64 {
        self.running = false;
        self.exit_code = exit_code;
        self.next_seq = self.next_seq.saturating_add(1);
        let seq = self.next_seq;
        let _ = tx.send(TerminalStreamEvent::Exit { seq, exit_code });
        seq
    }

    /// Capture an atomic `(snapshot, receiver)` pair while holding the state lock so no event
    /// can ever be both included in `replay` and duplicated in `rx`, nor lost between them.
    pub(crate) fn subscribe_snapshot(
        &self,
        tx: &broadcast::Sender<TerminalStreamEvent>,
        is_reattach: bool,
    ) -> (TerminalSubscriptionSnapshot, broadcast::Receiver<TerminalStreamEvent>) {
        let rx = tx.subscribe();
        (
            TerminalSubscriptionSnapshot {
                replay: self.replay.snapshot(),
                seq: self.next_seq,
                running: self.running,
                exit_code: self.exit_code,
                is_reattach,
                truncated_bytes: self.replay.dropped_bytes(),
            },
            rx,
        )
    }
}

pub(crate) fn drain_valid_utf8_prefix(buf: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(buf) {
            Ok(valid) => {
                out.push_str(valid);
                buf.clear();
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    out.push_str(&String::from_utf8_lossy(&buf[..valid_len]));
                    buf.drain(..valid_len);
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        out.push('\u{FFFD}');
                        buf.drain(..invalid_len);
                    }
                    None => {
                        // Incomplete multi-byte UTF-8 sequence at tail; wait for next read.
                        break;
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_buffer_bounds_memory_and_preserves_utf8_boundaries() {
        let mut buf = ReplayBuffer::new();
        let big = "中".repeat(MAX_REPLAY_BYTES / 2);
        buf.push(big);
        assert!(buf.total_bytes <= MAX_REPLAY_BYTES);
        let snap = buf.snapshot();
        assert!(!snap.is_empty());
        assert!(snap.chars().all(|c| c == '中'));
    }

    #[test]
    fn sequenced_subscribe_and_resync_have_zero_duplication_and_recover_from_lag() {
        let (tx, _) = broadcast::channel(4);
        let mut st = TerminalRuntimeState::new();
        st.push_output("a".into(), &tx);
        st.push_output("b".into(), &tx);

        let (snap, mut rx) = st.subscribe_snapshot(&tx, false);
        assert_eq!(snap.replay, "ab");
        assert_eq!(snap.seq, 2);
        assert!(rx.try_recv().is_err(), "already-snapshotted chunks must not be queued in rx");

        // Push a live chunk after subscribe -> delivered exactly once with seq > snap.seq.
        st.push_output("c".into(), &tx);
        let ev = rx.try_recv().unwrap();
        assert_eq!(ev.seq(), 3);
        match ev {
            TerminalStreamEvent::Output { data, .. } => assert_eq!(data, "c"),
            _ => panic!("expected output event"),
        }

        // Overflow the small capacity-4 broadcast channel to force RecvError::Lagged.
        for i in 0..8 {
            st.push_output(format!("-{i}"), &tx);
        }
        assert!(matches!(
            rx.try_recv(),
            Err(broadcast::error::TryRecvError::Lagged(_))
        ));

        // Resync returns full authoritative replay and a fresh synchronized receiver.
        let (resync, mut new_rx) = st.subscribe_snapshot(&tx, true);
        assert!(resync.is_reattach);
        assert_eq!(resync.replay, "abc-0-1-2-3-4-5-6-7");
        assert_eq!(resync.seq, 11);
        assert!(new_rx.try_recv().is_err());

        st.mark_exited(Some(0), &tx);
        let exit_ev = new_rx.try_recv().unwrap();
        assert_eq!(exit_ev.seq(), 12);
        assert!(matches!(
            exit_ev,
            TerminalStreamEvent::Exit { exit_code: Some(0), .. }
        ));
    }

    #[test]
    fn flow_control_pauses_reader_and_unblocks_on_resume_or_subscriber_drop() {
        let flow = Arc::new(TerminalFlowControl::new());

        // With zero subscribers, wait returns immediately.
        let t0 = Instant::now();
        flow.wait_while_paused(Duration::from_millis(400));
        assert!(t0.elapsed() < Duration::from_millis(100));

        // Pausing an active subscriber holds the reader until resume wakes it.
        let guard = flow.register_subscriber();
        guard.set_paused(true);
        guard.set_paused(true); // idempotent duplicate pause
        assert_eq!(flow.counts(), (1, 1));

        let flow_bg = Arc::clone(&flow);
        let handle = std::thread::spawn(move || {
            let start = Instant::now();
            flow_bg.wait_while_paused(Duration::from_secs(2));
            start.elapsed()
        });
        std::thread::sleep(Duration::from_millis(40));
        guard.set_paused(false);
        assert_eq!(flow.counts(), (1, 0));
        let elapsed = handle.join().unwrap();
        assert!(elapsed >= Duration::from_millis(30));
        assert!(elapsed < Duration::from_millis(500));

        // Dropping a paused subscriber automatically releases its pause vote and wakes waiters.
        guard.set_paused(true);
        assert_eq!(flow.counts(), (1, 1));
        let flow_bg2 = Arc::clone(&flow);
        let handle2 = std::thread::spawn(move || {
            let start = Instant::now();
            flow_bg2.wait_while_paused(Duration::from_secs(2));
            start.elapsed()
        });
        std::thread::sleep(Duration::from_millis(40));
        drop(guard);
        assert_eq!(flow.counts(), (0, 0));
        let elapsed2 = handle2.join().unwrap();
        assert!(elapsed2 >= Duration::from_millis(30));
        assert!(elapsed2 < Duration::from_millis(500));
    }
}

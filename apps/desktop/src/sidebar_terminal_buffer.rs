//! Sequenced replay ring buffer and atomic snapshot/broadcast primitives for sidebar PTY terminals.

use std::collections::VecDeque;
use tokio::sync::broadcast;

pub const MAX_REPLAY_BYTES: usize = 256 * 1024;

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
}

pub(crate) struct ReplayBuffer {
    chunks: VecDeque<String>,
    total_bytes: usize,
}

impl ReplayBuffer {
    pub(crate) fn new() -> Self {
        Self {
            chunks: VecDeque::new(),
            total_bytes: 0,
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
            }
        }
        if self.total_bytes > MAX_REPLAY_BYTES {
            if let Some(only) = self.chunks.front_mut() {
                let drop_target = only.len().saturating_sub(MAX_REPLAY_BYTES);
                let mut split_at = drop_target;
                while split_at < only.len() && !only.is_char_boundary(split_at) {
                    split_at += 1;
                }
                *only = only[split_at..].to_string();
                self.total_bytes = only.len();
            }
        }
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
}

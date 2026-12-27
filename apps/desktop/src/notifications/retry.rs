//! Reconnect backoff, jitter, and ticket cooldown policy for the resident user stream.

use futures_util::{Sink, SinkExt};
use serde_json::Value;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message as TungsteniteMsg;

pub(super) const STREAM_RETRY_BASE_SECS: u64 = 2;
pub(super) const STREAM_RETRY_MAX_SECS: u64 = 30;
pub(super) const TICKET_COOLDOWN_POLL: Duration = Duration::from_secs(10);
pub(super) const DEFAULT_429_COOLDOWN: Duration = Duration::from_secs(10);
pub(super) const WS_1013_COOLDOWN: Duration = Duration::from_secs(30);
pub(super) const WS_4009_REPLACED_COOLDOWN: Duration = Duration::from_secs(60);
pub(super) const HEALTHY_STREAM_UPTIME: Duration = Duration::from_secs(5);
pub(super) const WS_PING_INTERVAL: Duration = Duration::from_secs(25);
pub(super) const WS_PONG_TIMEOUT: Duration = Duration::from_secs(10);
pub(super) const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
pub(super) const WS_LEGACY_READY_PROBE: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Copy)]
pub(super) struct WsLivenessConfig {
    pub(super) ping_interval: Duration,
    pub(super) pong_timeout: Duration,
    pub(super) write_timeout: Duration,
    pub(super) legacy_ready_probe: Duration,
    pub(super) healthy_uptime: Duration,
}

impl Default for WsLivenessConfig {
    fn default() -> Self {
        Self {
            ping_interval: WS_PING_INTERVAL,
            pong_timeout: WS_PONG_TIMEOUT,
            write_timeout: WS_WRITE_TIMEOUT,
            legacy_ready_probe: WS_LEGACY_READY_PROBE,
            healthy_uptime: HEALTHY_STREAM_UPTIME,
        }
    }
}

pub(super) async fn send_ws_text_bounded<S, E>(ws: &mut S, text: String, timeout: Duration) -> bool
where
    S: Sink<TungsteniteMsg, Error = E> + Unpin,
{
    matches!(
        tokio::time::timeout(timeout, ws.send(TungsteniteMsg::Text(text))).await,
        Ok(Ok(()))
    )
}

pub(super) fn backoff_base_delay(consecutive_failures: u32) -> Duration {
    if consecutive_failures == 0 {
        return Duration::from_secs(STREAM_RETRY_BASE_SECS);
    }
    let shift = (consecutive_failures - 1).min(4);
    let secs = (STREAM_RETRY_BASE_SECS << shift).min(STREAM_RETRY_MAX_SECS);
    Duration::from_secs(secs)
}

#[derive(Default)]
pub(super) struct StreamRetry {
    pub(super) token: Option<String>,
    pub(super) verified_user: Option<Value>,
    pub(super) ticket_after: Option<tokio::time::Instant>,
    pub(super) consecutive_failures: u32,
}

impl StreamRetry {
    pub(super) fn record_failure(&mut self) {
        self.consecutive_failures = self.consecutive_failures.saturating_add(1);
        self.verified_user = None;
    }

    pub(super) fn reset_failures(&mut self) {
        self.consecutive_failures = 0;
    }

    pub(super) fn delay_at(&self, now: tokio::time::Instant, jitter_factor: f64) -> Duration {
        let clamped_jitter = jitter_factor.clamp(0.85, 1.15);
        if self.consecutive_failures == 0 {
            if let Some(at) = self.ticket_after.filter(|at| *at > now) {
                return (at - now).min(TICKET_COOLDOWN_POLL);
            }
        }
        let base = backoff_base_delay(self.consecutive_failures);
        let jittered = base.mul_f64(clamped_jitter);
        if let Some(at) = self.ticket_after.filter(|at| *at > now) {
            return jittered.max((at - now).min(TICKET_COOLDOWN_POLL));
        }
        jittered
    }

    pub(super) fn delay(&self) -> Duration {
        use rand::Rng;
        let jitter = rand::thread_rng().gen_range(0.85..=1.15);
        self.delay_at(tokio::time::Instant::now(), jitter)
    }

    pub(super) fn reusable_cooldown_identity(
        &mut self,
        now: tokio::time::Instant,
        expected_user_id: &str,
    ) -> Option<(String, Value)> {
        if !self.ticket_after.is_some_and(|at| at > now) {
            self.verified_user = None;
            return None;
        }
        let user = self.verified_user.take()?;
        if user["id"].as_str() != Some(expected_user_id) {
            return None;
        }
        let token = self.token.take()?;
        Some((token, user))
    }

    pub(super) fn finalize_stream_disconnect(
        &mut self,
        access_token: String,
        user: Value,
        ws_cooldown: bool,
        ws_replaced: bool,
        membership_changed: bool,
        policy_close: bool,
        saw_healthy_frame: bool,
        liveness_failed: bool,
        connected_elapsed: Duration,
        healthy_uptime: Duration,
    ) {
        if ws_cooldown || ws_replaced {
            let cooldown = if ws_replaced {
                WS_4009_REPLACED_COOLDOWN
            } else {
                WS_1013_COOLDOWN
            };
            self.token = Some(access_token);
            self.verified_user = Some(user);
            self.ticket_after = Some(tokio::time::Instant::now() + cooldown);
            self.reset_failures();
            return;
        }
        if !membership_changed && !policy_close {
            self.token = Some(access_token);
        }
        if saw_healthy_frame || (!liveness_failed && connected_elapsed >= healthy_uptime) {
            self.reset_failures();
        } else {
            self.record_failure();
        }
    }
}

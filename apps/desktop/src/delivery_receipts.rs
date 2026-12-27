use super::{non_empty_str, normalize_user_id, refresh_stream_credentials, stream_read, ActiveDaemonSession};
use crate::host_server::desktop_http;
use serde_json::{json, Value};
use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, watch};

pub(super) const MAX_DELIVERY_RECEIPT_BATCH: usize = 100;
const MAX_PENDING_DELIVERY_IDS: usize = 2000;
const DELIVERY_CHANNEL_CAPACITY: usize = 256;
const INITIAL_RETRY_BACKOFF: Duration = Duration::from_secs(1);
const MAX_RETRY_BACKOFF: Duration = Duration::from_secs(30);

enum QueueCommand {
    Enqueue(Vec<String>),
    UpdateToken(String),
}

/// Non-blocking handle to the per-session background delivery confirmation worker.
/// Dropping the handle immediately cancels the worker (including any backoff sleep).
pub(super) struct DeliveryReceiptQueue {
    tx: mpsc::Sender<QueueCommand>,
    shutdown_tx: Option<watch::Sender<bool>>,
}

impl DeliveryReceiptQueue {
    pub(super) fn enqueue(&self, ids: Vec<String>) {
        let filtered: Vec<String> = ids
            .into_iter()
            .filter(|id| !id.is_empty() && !id.contains(":relay:"))
            .collect();
        if filtered.is_empty() {
            return;
        }
        let _ = self.tx.try_send(QueueCommand::Enqueue(filtered));
    }

    pub(super) fn update_token(&self, token: String) {
        if token.is_empty() {
            return;
        }
        let _ = self.tx.try_send(QueueCommand::UpdateToken(token));
    }
}

impl Drop for DeliveryReceiptQueue {
    fn drop(&mut self) {
        if let Some(shutdown_tx) = self.shutdown_tx.take() {
            let _ = shutdown_tx.send(true);
        }
    }
}

/// Extract a message ID eligible for background delivery confirmation (`status=1`) from a
/// live WS `message.created` payload (covers both main timeline and threads; never `/read`).
pub(super) fn eligible_ws_delivery_message_id(payload: &Value, self_user_id: &str) -> Option<String> {
    if payload["receipts_requested"].as_bool() != Some(true) {
        return None;
    }
    let mid = non_empty_str(&payload["message_id"]).or_else(|| non_empty_str(&payload["id"]))?;
    if mid.contains(":relay:") {
        return None;
    }
    let sender_uid = non_empty_str(&payload["sender_user_id"])
        .or_else(|| non_empty_str(&payload["sender"]["id"]))?;
    if normalize_user_id(sender_uid) == normalize_user_id(self_user_id) {
        return None;
    }
    Some(mid.to_owned())
}

/// Extract valid pending delivery receipt IDs after decoding a `/im/v1/sync` response.
pub(super) fn extract_sync_pending_receipt_ids(sync_json: &Value) -> Vec<String> {
    sync_json["pending_receipt_message_ids"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim))
                .filter(|id| !id.is_empty() && !id.contains(":relay:"))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn spawn_delivery_receipt_worker(
    host: Arc<crate::host_server::HostSharedState>,
    active: ActiveDaemonSession,
    initial_token: Option<String>,
) -> DeliveryReceiptQueue {
    spawn_delivery_receipt_worker_with_backoff(
        host,
        active,
        initial_token,
        INITIAL_RETRY_BACKOFF,
        MAX_RETRY_BACKOFF,
    )
}

pub(super) fn spawn_delivery_receipt_worker_with_backoff(
    host: Arc<crate::host_server::HostSharedState>,
    active: ActiveDaemonSession,
    initial_token: Option<String>,
    initial_backoff: Duration,
    max_backoff: Duration,
) -> DeliveryReceiptQueue {
    let (tx, mut rx) = mpsc::channel::<QueueCommand>(DELIVERY_CHANNEL_CAPACITY);
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);

    tokio::spawn(async move {
        let mut token = initial_token.unwrap_or_default();
        let mut pending: VecDeque<String> = VecDeque::new();
        let mut pending_set: HashSet<String> = HashSet::new();
        let mut backoff = initial_backoff;

        let apply_command = |cmd: QueueCommand,
                             pending: &mut VecDeque<String>,
                             pending_set: &mut HashSet<String>,
                             token: &mut String| {
            match cmd {
                QueueCommand::Enqueue(ids) => {
                    for id in ids {
                        if pending.len() >= MAX_PENDING_DELIVERY_IDS {
                            break;
                        }
                        if pending_set.insert(id.clone()) {
                            pending.push_back(id);
                        }
                    }
                }
                QueueCommand::UpdateToken(next) => {
                    if !next.is_empty() {
                        *token = next;
                    }
                }
            }
        };

        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            if pending.is_empty() {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    maybe_cmd = rx.recv() => {
                        let Some(cmd) = maybe_cmd else {
                            break;
                        };
                        apply_command(cmd, &mut pending, &mut pending_set, &mut token);
                    }
                }
            }
            while let Ok(cmd) = rx.try_recv() {
                apply_command(cmd, &mut pending, &mut pending_set, &mut token);
            }
            if *shutdown_rx.borrow() {
                break;
            }
            if pending.is_empty() {
                continue;
            }

            if token.is_empty() {
                let refreshed = tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    creds = refresh_stream_credentials(&host, &active) => creds,
                };
                if let Some((fresh, _)) = refreshed {
                    token = fresh;
                } else {
                    tokio::select! {
                        _ = shutdown_rx.changed() => break,
                        _ = tokio::time::sleep(backoff) => {}
                    }
                    backoff = (backoff * 2).min(max_backoff);
                    continue;
                }
            }

            let batch_len = pending.len().min(MAX_DELIVERY_RECEIPT_BATCH);
            let batch: Vec<String> = pending.iter().take(batch_len).cloned().collect();
            let body = json!({ "message_ids": batch });
            let http_client = host.im_api_client(&active.storage_key);

            let outcome = tokio::select! {
                _ = shutdown_rx.changed() => break,
                res = stream_read(&host, &active, &mut token, || {
                    desktop_http::RECEIPTS.request(&http_client, &active.im_origin, &body)
                }) => res,
            };

            let settled = match outcome {
                Ok(res) => {
                    let status = res.status();
                    status.is_success()
                        || (status.is_client_error()
                            && !matches!(status.as_u16(), 401 | 408 | 429))
                }
                Err(_) => false,
            };

            if settled {
                for _ in 0..batch_len {
                    if let Some(id) = pending.pop_front() {
                        pending_set.remove(&id);
                    }
                }
                backoff = initial_backoff;
            } else {
                tokio::select! {
                    _ = shutdown_rx.changed() => break,
                    _ = tokio::time::sleep(backoff) => {}
                }
                backoff = (backoff * 2).min(max_backoff);
            }
        }
    });

    DeliveryReceiptQueue {
        tx,
        shutdown_tx: Some(shutdown_tx),
    }
}

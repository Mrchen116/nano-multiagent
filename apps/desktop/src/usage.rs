//! Installation consent belongs to the desktop home, independently of IM accounts.
use super::*;
use chrono::{NaiveDate, Timelike, Utc};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use uuid::Uuid;

pub(crate) struct Usage {
    // The host and each managed child use the same immutable release configuration.
    pub(crate) distribution: Option<(String, String, bool, String)>,
    path: PathBuf,
    version: String,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    decision: Option<Decision>,
    suspended: bool,
    sender: Option<tokio::task::AbortHandle>,
}

#[derive(Serialize, Deserialize)]
struct Decision {
    receiver: String,
    // No identity, events or team keys are retained for a declined installation.
    grant: Option<Grant>,
}

#[derive(Serialize, Deserialize)]
struct Grant {
    id: Uuid,
    teams: BTreeMap<String, Team>,
    foreground: Option<String>,
    days: BTreeMap<NaiveDate, Day>,
}

#[derive(Default, Serialize, Deserialize)]
struct Team {
    current: bool,
    last_active: Option<NaiveDate>,
}

#[derive(Default, Serialize, Deserialize)]
struct Day {
    revision: u64,
    pending: bool,
    minutes: BTreeSet<u32>,
    current: usize,
    cumulative: usize,
    active_7d: usize,
    uses_local: bool,
    switches: u64,
    feedback_helpful: u64,
    feedback_problem: u64,
    model_ready: bool,
    assistant_ready: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Entered,
    Active,
    FeedbackHelpful,
    FeedbackProblem,
    ModelReady,
    AssistantReady,
}

impl Grant {
    fn key(&self, storage_key: &str) -> String {
        sha256_hex(format!("{}:{storage_key}", self.id).as_bytes())
    }

    fn reconcile(&mut self, config: &PersistedHostConfig, sessions: &StoredSessionsFile) {
        for team in self.teams.values_mut() {
            team.current = false;
        }
        for ws in &config.saved_workspaces {
            let active = sessions
                .by_origin
                .get(&ws.storage_key)
                .and_then(|s| s.cached_user.as_ref())
                .is_some_and(|u| u["membership_status"] == "active");
            if active && self.teams.len() < 4096 {
                let key = self.key(&ws.storage_key);
                self.teams.entry(key).or_default().current = true;
            }
        }
        self.snapshot(Utc::now().date_naive());
    }

    fn snapshot(&mut self, date: NaiveDate) {
        self.days
            .retain(|day, _| (0..14).contains(&(date - *day).num_days()));
        let local = self.key(SOLO_STORAGE_KEY);
        let day = self.days.entry(date).or_default();
        day.current = self.teams.values().filter(|team| team.current).count();
        day.cumulative = self.teams.len();
        day.active_7d = self
            .teams
            .values()
            .filter(|team| {
                team.last_active
                    .is_some_and(|d| (0..7).contains(&(date - d).num_days()))
            })
            .count();
        day.uses_local = self.teams.get(&local).is_some_and(|team| team.current);
        day.revision = day.revision.saturating_add(1);
        day.pending = true;
    }

    fn record(&mut self, storage_key: &str, kind: Kind, now: chrono::DateTime<Utc>) {
        let key = self.key(storage_key);
        if !self.teams.contains_key(&key) && self.teams.len() >= 4096 {
            return;
        }
        let date = now.date_naive();
        let team = self.teams.entry(key.clone()).or_default();
        team.current = true;
        team.last_active = Some(date);
        let day = self.days.entry(date).or_default();
        if self
            .foreground
            .replace(key.clone())
            .is_some_and(|old| old != key)
        {
            day.switches += 1;
        }
        match kind {
            Kind::Entered => {}
            Kind::Active => {
                day.minutes.insert(now.num_seconds_from_midnight() / 60);
            }
            Kind::ModelReady => day.model_ready = true,
            Kind::AssistantReady => day.assistant_ready = true,
            Kind::FeedbackHelpful => day.feedback_helpful += 1,
            Kind::FeedbackProblem => day.feedback_problem += 1,
        }
        self.snapshot(date);
    }

    // Explicit wire allowlist. Local lookup keys and minute buckets never leave this process.
    fn records(&self, channel: &str, version: &str) -> Vec<Value> {
        self.days.iter().filter(|(_,d)|d.pending).map(|(date,d)|json!({
            "kind":"installation","id":self.id,"day":date,"revision":d.revision,
            "channel":channel,"platform":std::env::consts::OS,"version":version,
            "current":d.current,"cumulative":d.cumulative,"active_7d":d.active_7d,"uses_local":d.uses_local,
            "switches":d.switches,"active_minutes":d.minutes.len(),"feedback_helpful":d.feedback_helpful,
            "feedback_problem":d.feedback_problem,"model_ready":u8::from(d.model_ready),"assistant_ready":u8::from(d.assistant_ready)
        })).collect()
    }
}

impl Inner {
    fn grant(&mut self) -> Option<&mut Grant> {
        if self.suspended {
            return None;
        }
        self.decision.as_mut()?.grant.as_mut()
    }

    fn sync(&mut self, state: &HostSharedState) -> bool {
        let mut child = state.solo_im.lock().unwrap();
        if let Some(pipe) = child.as_mut().and_then(|p| p.stdin_guard.as_mut()) {
            let value = self
                .grant()
                .map(|g| g.id.to_string())
                .unwrap_or_else(|| "off".into());
            return writeln!(pipe, "usage:{value}").is_ok();
        }
        // A stopped IM must confirm the persisted grant again before reporting.
        child.is_none()
    }
}

impl Usage {
    pub(super) fn load(
        paths: &DesktopPaths,
        seed: Option<&Path>,
        config: &PersistedHostConfig,
        sessions: &StoredSessionsFile,
        dev: Option<&Path>,
    ) -> Self {
        let seed = crate::local_node::default_seed_archives_dir(seed);
        let distribution = crate::config::resolve_usage_distribution(paths, seed.as_deref())
            .filter(|(_, _, _, token)| !token.trim().is_empty());
        let path = paths.desktop_home.join("usage.json");
        let mut decision = fs::read(&path)
            .ok()
            .and_then(|raw| serde_json::from_slice::<Decision>(&raw).ok());
        if decision
            .as_ref()
            .is_some_and(|d| distribution.as_ref().map(|c| &c.0) != Some(&d.receiver))
        {
            decision = None;
            let _ = fs::remove_file(&path);
        }
        if let Some(grant) = decision.as_mut().and_then(|d| d.grant.as_mut()) {
            grant.reconcile(config, sessions);
        }
        let version = resolve_active_ui_bundle(paths, &config.storage_key(), dev)
            .ok()
            .map(|b| b.version)
            .filter(|v| {
                !v.is_empty()
                    && v.len() <= 80
                    && v.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            })
            .unwrap_or_else(|| "unknown".into());
        Self {
            distribution,
            path,
            version,
            inner: Mutex::new(Inner {
                decision,
                ..Default::default()
            }),
        }
    }

    pub(crate) fn sync_solo(&self, state: &HostSharedState) {
        let mut inner = self.inner.lock().unwrap();
        if !inner.sync(state) {
            inner.suspended = true;
        }
    }

    fn view(&self, inner: &Inner) -> Value {
        let decision = match &inner.decision {
            None => "undecided",
            Some(d) if d.grant.is_some() => "accepted",
            Some(_) => "declined",
        };
        json!({"decision":decision,"available":self.distribution.is_some(),"suspended":inner.suspended,
            "receiver":self.distribution.as_ref().map_or("",|c|c.0.as_str())})
    }

    pub(super) fn invalidate(&self, storage_key: &str) {
        let mut inner = self.inner.lock().unwrap();
        let Some(grant) = inner.grant() else { return };
        let key = grant.key(storage_key);
        let Some(team) = grant.teams.get_mut(&key) else {
            return;
        };
        if team.current {
            team.current = false;
            grant.snapshot(Utc::now().date_naive());
            // The sender persists this change. A restart also reconciles against the session file.
        }
    }

    pub(super) fn resume(&self, state: &Arc<HostSharedState>) {
        let mut inner = self.inner.lock().unwrap();
        if inner.sender.is_some() || inner.grant().is_none() {
            return;
        }
        let weak = Arc::downgrade(state);
        inner.sender = Some(
            tokio::spawn(async move {
                let mut delay = 1;
                loop {
                    tokio::time::sleep(Duration::from_secs(delay)).await;
                    let Some(state) = weak.upgrade() else { return };
                    delay = if state.usage.upload(&state.http_client()).await {
                        30
                    } else {
                        (delay * 2).clamp(10, 900)
                    };
                }
            })
            .abort_handle(),
        );
    }

    async fn upload(&self, client: &reqwest::Client) -> bool {
        let Some((receiver, channel, _, token)) = &self.distribution else {
            return true;
        };
        let records = {
            let mut inner = self.inner.lock().unwrap();
            let Some(grant) = inner.grant() else {
                return true;
            };
            let records = grant.records(channel, &self.version);
            if records.is_empty() {
                return true;
            }
            if write_private_json(&self.path, &inner.decision).is_err() {
                return false;
            }
            records
        };
        let origin = receiver.trim_end_matches(desktop_http::USAGE_INGEST.path);
        let result = desktop_http::USAGE_INGEST
            .request(
                client,
                origin,
                &json!({"schema_version":2,"records":records}),
            )
            .bearer_auth(token)
            .timeout(Duration::from_secs(4))
            .send()
            .await;
        if !result.is_ok_and(|r| r.status().is_success()) {
            return false;
        }
        let mut inner = self.inner.lock().unwrap();
        if let Some(grant) = inner.grant() {
            for (date, d) in &mut grant.days {
                if records.iter().any(|r| {
                    r["id"] == grant.id.to_string()
                        && r["day"] == date.to_string()
                        && r["revision"] == d.revision
                }) {
                    d.pending = false;
                }
            }
            let _ = write_private_json(&self.path, &inner.decision);
        }
        true
    }
}

pub(super) async fn preference(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = verify_capability_guard(&state, &headers) {
        return e;
    }
    Json(state.usage.view(&state.usage.inner.lock().unwrap())).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Choice {
    context_epoch: u64,
    receiver: String,
    enabled: bool,
}

pub(super) async fn choose(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(choice): Json<Choice>,
) -> Response {
    if let Err(e) = verify_capability_guard(&state, &headers) {
        return e;
    }
    let usage = &state.usage;
    let cfg = state.host_config.read().unwrap();
    if cfg.context_epoch != choice.context_epoch
        || usage.distribution.as_ref().map(|c| &c.0) != Some(&choice.receiver)
    {
        return json_error(StatusCode::CONFLICT, "Desktop context changed");
    }
    let sessions = state.sessions.read().unwrap();
    let mut inner = usage.inner.lock().unwrap();
    if choice.enabled && inner.grant().is_some() {
        return Json(usage.view(&inner)).into_response();
    }
    if let Some(sender) = inner.sender.take() {
        sender.abort();
    }
    inner.suspended = true;
    let stopped = choice.enabled || inner.sync(&state);
    let grant = choice.enabled.then(|| {
        let mut grant = Grant {
            id: Uuid::new_v4(),
            teams: BTreeMap::new(),
            days: BTreeMap::new(),
            foreground: None,
        };
        grant.reconcile(&cfg, &sessions);
        grant
    });
    let decision = Decision {
        receiver: choice.receiver,
        grant,
    };
    drop(sessions);
    drop(cfg);
    if write_private_json(&usage.path, &decision).is_ok() {
        inner.decision = Some(decision);
        inner.suspended = !stopped;
        if choice.enabled && !inner.sync(&state) {
            inner.suspended = true;
        }
    } else {
        let _ = fs::remove_file(&usage.path);
    }
    let view = usage.view(&inner);
    drop(inner);
    usage.resume(&state);
    Json(view).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Event {
    context_epoch: u64,
    kind: Kind,
}

pub(super) async fn event(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(event): Json<Event>,
) -> Response {
    if let Err(e) = verify_capability_guard(&state, &headers) {
        return e;
    }
    let Some(token) = extract_bearer_token(&headers) else {
        return json_error(StatusCode::UNAUTHORIZED, "Missing access token");
    };
    let skip = || Json(json!({"ok":false})).into_response();
    let (origin, key, id) = {
        let config = state.host_config.read().unwrap();
        if config.context_epoch != event.context_epoch {
            return skip();
        }
        let mut inner = state.usage.inner.lock().unwrap();
        let Some(grant) = inner.grant() else {
            return skip();
        };
        (config.runtime_im_origin(), config.storage_key(), grant.id)
    };
    if lan::check(&state, &key, &origin).await.is_err() {return skip();}
    // Capture origin together with epoch so a concurrent switch cannot forward this token elsewhere.
    let Ok(res) = desktop_http::IM_ME
        .request(&state.im_client(&key), &origin)
        .bearer_auth(token)
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return skip();
    };
    if !res.status().is_success() {
        return skip();
    }
    let Ok(user) = res.json::<Value>().await else {
        return skip();
    };
    let config = state.host_config.read().unwrap();
    if config.context_epoch != event.context_epoch
        || config.storage_key() != key
        || !config.saved_workspaces.iter().any(|w| w.storage_key == key)
    {
        return skip();
    }
    let sessions = state.sessions.read().unwrap();
    let Some(session) = sessions.by_origin.get(&key) else {
        return skip();
    };
    if user["id"] != session.user_id || user["owner_id"] != session.owner_id {
        return skip();
    }
    if user["membership_status"] != "active" {
        state.usage.invalidate(&key);
        return skip();
    }
    let mut inner = state.usage.inner.lock().unwrap();
    let Some(grant) = inner.grant().filter(|g| g.id == id) else {
        return skip();
    };
    drop(sessions);
    drop(config);
    grant.record(&key, event.kind, Utc::now());
    let _ = write_private_json(&state.usage.path, &inner.decision);
    Json(json!({"ok":true})).into_response()
}

#[cfg(test)]
#[path = "usage_tests.rs"]
mod tests;

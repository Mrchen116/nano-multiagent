//! Local-only address changes for Desktop-hosted teams.
use super::*;
use crate::config::lan_id;
use serde::Serialize;

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Debug)]
struct Addresses {
    previous: Option<String>,
    current: Option<String>,
    version: u64,
}

impl Addresses {
    fn select(&self, origins: &[String]) -> Option<String> {
        self.current
            .as_ref()
            .filter(|o| origins.contains(o))
            .or(origins.first())
            .cloned()
    }

    fn publish(&mut self, origin: Option<String>) {
        if let Some(origin) = origin {
            if self.previous.is_none() {
                self.previous = Some(origin.clone());
            }
            if self.current.as_ref() != Some(&origin) {
                self.current = Some(origin);
                self.version += 1;
            }
        }
    }

    fn pending(&self) -> bool {
        self.previous != self.current
    }
}

#[derive(Default)]
struct Publication {
    saved: Addresses,
    ready: bool,
    error: Option<String>,
}

pub(super) struct LanState {
    publication: Mutex<Publication>,
    ticket: Mutex<Option<Ticket>>,
}

fn path(paths: &DesktopPaths) -> PathBuf {
    paths.solo_im_data_dir().join("lan-address.json")
}

impl LanState {
    pub(super) fn load(paths: &DesktopPaths) -> Self {
        let saved = fs::read(path(paths))
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok())
            .unwrap_or_default();
        Self {
            publication: Mutex::new(Publication {
                saved,
                ..Default::default()
            }),
            ticket: Mutex::new(None),
        }
    }
}

fn local_origins(state: &HostSharedState) -> Option<Vec<String>> {
    let port = state
        .solo_im
        .lock()
        .unwrap()
        .as_ref()
        .filter(|p| p.lan_enabled)?
        .port;
    Some(crate::local_im::build_lan_origins(port).0)
}

pub(super) fn disable(state: &HostSharedState) {
    let mut publication = state.lan.publication.lock().unwrap();
    let _ = fs::remove_file(path(&state.paths));
    *publication = Publication::default();
}

async fn publish(state: &HostSharedState) -> Result<(), String> {
    let _guard = state.solo_transition_lock.lock().await;
    if !state.host_config.read().unwrap().solo_lan_enabled || !state.is_solo_process_running() {
        return Err("局域网访问未开启".into());
    }
    let mut net = reconcile_or_inspect_solo_network(state, false, None).await;
    let saved = state.lan.publication.lock().unwrap().saved.clone();
    net.primary_lan_origin = saved.select(&net.lan_origins);
    if !(net.tailscale_enabled && net.active_share_origin == net.tailscale_origin) {
        net.active_share_origin = net.primary_lan_origin.clone();
    }
    if !sync_solo_access_policy(state, &net).await {
        return Err("局域网地址尚未生效，请重试".into());
    }
    record(state, net.primary_lan_origin)
}

pub(super) fn record(state: &HostSharedState, origin: Option<String>) -> Result<(), String> {
    let mut publication = state.lan.publication.lock().unwrap();
    let mut saved = publication.saved.clone();
    saved.publish(origin.clone());
    if publication.saved != saved {
        write_private_json(&path(&state.paths), &saved)?;
    }
    *publication = Publication {
        saved,
        ready: origin.is_some(),
        error: None,
    };
    Ok(())
}

// Read the OS interface table only. The second sample filters transient DHCP changes.
pub(super) fn observe(state: &Arc<HostSharedState>) {
    let weak = Arc::downgrade(state);
    tokio::spawn(async move {
        let mut last = None;
        loop {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let Some(state) = weak.upgrade() else { break };
            if state.shutdown_tx.lock().unwrap().is_none() {
                break;
            }
            if !state.host_config.read().unwrap().solo_lan_enabled
                || !state.is_solo_process_running()
            {
                last = None;
                continue;
            }
            let sample = local_origins(&state)
                .map(|ips| (ips, state.solo_im.lock().unwrap().as_ref().map(|p| p.pid)));
            if last == sample {
                continue;
            }
            state.lan.publication.lock().unwrap().ready = false;
            tokio::time::sleep(Duration::from_secs(2)).await;
            if sample.as_ref().map(|(ips, _)| ips) != local_origins(&state).as_ref() {
                last = None;
                continue;
            }
            last = sample;
            if let Err(err) = publish(&state).await {
                state.lan.publication.lock().unwrap().error = Some(err)
            }
            state.ui_bridge.notify_host_context_updated();
        }
    });
}

fn owner_name(state: &HostSharedState) -> Option<String> {
    let cfg = state.host_config.read().unwrap();
    if !cfg.is_solo() || !cfg.solo_lan_enabled {
        return None;
    }
    let sessions = state.sessions.read().unwrap();
    let user = sessions
        .by_origin
        .get(SOLO_STORAGE_KEY)?
        .cached_user
        .as_ref()?;
    if user["is_solo_owner"] != true {
        return None;
    }
    let name = user["team"]["name"].as_str().unwrap_or("").trim();
    let invalid =
        name.is_empty() || name.contains(['.', ':', '/']) || name.chars().any(char::is_control);
    Some(if invalid { "本机团队" } else { name }.into())
}

pub(super) async fn status(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(e) = verify_capability_guard(&state, &headers) {
        return e;
    }
    let cfg = state.host_config.read().unwrap().clone();
    let key = cfg.storage_key();
    let owner = owner_name(&state).is_some();
    let has_session = state.sessions.read().unwrap().by_origin.contains_key(&key);
    let member = !cfg.is_solo()
        && has_session
        && (cfg.lan_id_for_key(&key).is_some() || private_origin(&cfg.im_origin));
    let running = member
        && state
            .paths
            .connection_dir(&key)
            .ok()
            .and_then(|p| fs::read(p.join(".gateway-state.json")).ok())
            .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
            .and_then(|v| v["pid"].as_u64())
            .is_some_and(|pid| pid > 0 && crate::is_os_pid_alive(pid as u32));
    let p = state.lan.publication.lock().unwrap();
    Json(json!({
        "role":if owner {"owner"}else if member {"member"}else{"none"},
        "version":if owner{p.saved.version}else{cfg.context_epoch},
        "current_origin":if owner&&p.ready {p.saved.current.clone()} else if member{Some(cfg.im_origin)}else{None},
        "previous_origin":if owner{p.saved.previous.clone()}else{None},
        "pending":owner && p.ready && p.saved.pending(),
        "error":if owner{p.error.clone()}else{None},"node_running":running
    })).into_response()
}

#[derive(Deserialize)]
pub(super) struct Revision {
    version: u64,
}
fn owner_action(state: &HostSharedState, headers: &HeaderMap, version: u64, ack: bool) -> Response {
    if let Err(e) = verify_capability_guard(state, headers) {
        return e;
    }
    let Some(name) = owner_name(state) else {
        return json_error(StatusCode::FORBIDDEN, "仅本机团队主人可操作");
    };
    let active = local_origins(state).unwrap_or_default();
    let mut publication = state.lan.publication.lock().unwrap();
    let saved = &publication.saved;
    let Some(origin) = saved
        .current
        .as_ref()
        .filter(|o| publication.ready && saved.version == version && active.contains(o))
    else {
        return json_error(StatusCode::CONFLICT, "地址已变化，请重新查看");
    };
    if ack {
        let next = Addresses {
            previous: Some(origin.clone()),
            version: version + 1,
            ..saved.clone()
        };
        if let Err(e) = write_private_json(&path(&state.paths), &next) {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
        publication.saved = next;
        Json(json!({"ok":true})).into_response()
    } else {
        let introduction = if saved.pending() {
            "所在电脑的内网地址变了。如果你用原地址连不上，"
        } else {
            "当前的内网地址如下。已连接或地址相同时无需更新。如果你连接不上且地址不同，"
        };
        let text=format!("「{name}」{introduction}请在「{name}」顶部或团队设置中点「更新连接地址」，粘贴整段通知，再点「验证并更新」。无需重新加入团队。\n{origin}");
        Json(json!({"text":text})).into_response()
    }
}

pub(super) async fn notice(
    State(s): State<Arc<HostSharedState>>,
    h: HeaderMap,
    Json(r): Json<Revision>,
) -> Response {
    owner_action(&s, &h, r.version, false)
}
pub(super) async fn acknowledge(
    State(s): State<Arc<HostSharedState>>,
    h: HeaderMap,
    Json(r): Json<Revision>,
) -> Response {
    owner_action(&s, &h, r.version, true)
}
pub(super) async fn retry(State(s): State<Arc<HostSharedState>>, h: HeaderMap) -> Response {
    if let Err(e) = verify_capability_guard(&s, &h) {
        return e;
    }
    if owner_name(&s).is_none() {
        return json_error(StatusCode::FORBIDDEN, "仅本机团队主人可操作");
    }
    match publish(&s).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(e) => json_error(StatusCode::SERVICE_UNAVAILABLE, e),
    }
}

pub(super) fn private_origin(origin: &str) -> bool {
    let Some(raw) = origin.strip_prefix("http://") else {
        return false;
    };
    if let Ok(addr) = raw.parse::<std::net::SocketAddrV4>() {
        return addr.port() != 0 && addr.ip().is_private() && addr.to_string() == raw;
    }
    raw.parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| ip.is_private() && ip.to_string() == raw)
}

pub(super) fn bind(cfg: &mut PersistedHostConfig, key: &str, now: u64) -> Result<(), String> {
    let old = cfg.storage_key();
    if old == key {
        return Ok(());
    }
    let target_id = lan_id(key);
    if cfg.lan_id_for_key(&old).is_some()
        || cfg.saved_workspaces.iter().any(|w| w.storage_key == key)
        || target_id.is_some_and(|id| cfg.has_lan_id(id, Some(&old)))
    {
        return Err("请在原团队中更新连接地址".into());
    }
    let origin = cfg.im_origin.clone();
    cfg.upsert_workspace(&old, WorkspaceMode::Remote, &origin, None, now);
    let entry = cfg
        .saved_workspaces
        .iter_mut()
        .find(|w| w.storage_key == old)
        .unwrap();
    entry.storage_key = key.to_string();
    entry.lan_im_id = None;
    Ok(())
}

// Only compare a *locally* established identifier. A candidate can never enroll itself.
pub(crate) async fn check(state: &HostSharedState, key: &str, origin: &str) -> Result<(), String> {
    let Some(id) = state.lan_id_for_key(key) else {
        return Ok(());
    };
    check_id(&id, origin).await
}

async fn check_id(id: &str, origin: &str) -> Result<(), String> {
    if !private_origin(origin) {
        return Err("请输入有效的内网地址".into());
    }
    // Coalesce concurrent checks only. Never use an old successful response for a later request.
    type Probe = tokio::sync::OnceCell<Result<(), String>>;
    static FLIGHTS: std::sync::LazyLock<Mutex<HashMap<(String, String), Weak<Probe>>>> =
        std::sync::LazyLock::new(Default::default);
    let flight = {
        let mut flights = FLIGHTS.lock().unwrap();
        flights.retain(|_, weak| weak.strong_count() > 0);
        let entry = flights
            .entry((id.to_owned(), origin.to_owned()))
            .or_default();
        match entry.upgrade().filter(|v| !v.initialized()) {
            Some(cell) => cell,
            None => {
                let cell = Arc::new(Probe::new());
                *entry = Arc::downgrade(&cell);
                cell
            }
        }
    };
    flight.get_or_init(|| probe(id, origin)).await.clone()
}

impl HostSharedState {
    pub(crate) fn lan_id_for_key(&self, key: &str) -> Option<String> {
        if let Some(id) = lan_id(key) {
            return Some(id.to_string());
        }
        self.host_config
            .read()
            .unwrap()
            .lan_id_for_key(key)
            .map(str::to_string)
    }

    pub(crate) fn im_api_client(&self, key: &str) -> reqwest::Client {
        if self.lan_id_for_key(key).is_some() {
            direct_clients().api.clone()
        } else {
            self.http_client()
        }
    }

    pub(super) fn im_proxy_client(&self, key: &str) -> reqwest::Client {
        if self.lan_id_for_key(key).is_some() {
            direct_clients().proxy.clone()
        } else {
            self.im_clients.read().unwrap().proxy.clone()
        }
    }
}

fn direct_clients() -> &'static ImClients {
    static CLIENTS: std::sync::OnceLock<ImClients> = std::sync::OnceLock::new();
    CLIENTS.get_or_init(|| {
        let build = |timeout| reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(timeout)
            .build()
            .expect("LAN HTTP client");
        ImClients { api: build(API_TIMEOUT), proxy: build(PROXY_TIMEOUT) }
    })
}

async fn probe_identity(origin: &str) -> Result<String, String> {
    let unavailable = "连不上这个地址，请检查内网连接或联系管理员。";
    let response = desktop_http::LAN_IDENTITY
        .request(&direct_clients().api, origin)
        .send()
        .await
        .map_err(|_| unavailable)?;
    if !response.status().is_success() {
        return Err(unavailable.into());
    }
    let body = response.json::<Value>().await.map_err(|_| unavailable)?;
    let Some(obj) = body.as_object().filter(|o| o.len() == 1) else {
        return Err(unavailable.into());
    };
    let Some(actual) = obj
        .get("lan_im_id")
        .and_then(Value::as_str)
        .filter(|id| crate::config::is_lan_uuid(id))
    else {
        return Err(unavailable.into());
    };
    Ok(actual.to_string())
}

async fn probe(id: &str, origin: &str) -> Result<(), String> {
    let actual = probe_identity(origin).await?;
    if actual != id {
        return Err("团队编号不符，未更新。请向管理员核对地址。".into());
    }
    Ok(())
}

async fn verify_legacy_session(
    origin: &str,
    refresh_token: &str,
    expected_user: &str,
    expected_id: &str,
) -> Result<StoredSessionEntry, String> {
    let unavailable = "连不上这个地址，请检查内网连接或联系管理员。";
    let mismatch = "团队编号不符或当前登录已失效，未更新。请向管理员核对地址。";
    let response = desktop_http::AUTH_REFRESH
        .request(
            &direct_clients().api,
            origin,
            &json!({ "refresh_token": refresh_token }),
        )
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|_| unavailable)?;
    let status = response.status().as_u16();
    if status == 401 || status == 403 {
        return Err(mismatch.into());
    }
    if !response.status().is_success() {
        return Err(unavailable.into());
    }
    let parsed = response.json::<Value>().await.map_err(|_| unavailable)?;
    let session: desktop_http::ProgramSession =
        serde_json::from_value(parsed.clone()).map_err(|_| unavailable)?;
    if session.user.id != expected_user || session.lan_im_id.as_deref() != Some(expected_id) {
        return Err(mismatch.into());
    }
    let mut cached_user_value = parsed["user"].clone();
    if let Some(obj) = cached_user_value.as_object_mut() {
        obj.remove("access_token");
        obj.remove("refresh_token");
    }
    Ok(StoredSessionEntry {
        user_id: session.user.id,
        owner_id: session.user.owner_id,
        username: session.user.username,
        refresh_token: session.refresh_token,
        updated_at: now_secs(),
        cached_user: cached_user_value.is_object().then_some(cached_user_value),
    })
}

struct Ticket {
    value: String,
    key: String,
    epoch: u64,
    user: String,
    origin: String,
    candidate_id: String,
    expected_id: Option<String>,
    expires: Instant,
}
#[derive(Deserialize)]
pub(super) struct Candidate {
    storage_key: String,
    origin: String,
}
#[derive(Deserialize)]
pub(super) struct Confirmation {
    storage_key: String,
    ticket: String,
    #[serde(default)]
    force: bool,
}

const CHANGED: &str = "团队连接已改变，请重新验证";
impl Ticket {
    fn matches(
        &self,
        cfg: &PersistedHostConfig,
        sessions: &StoredSessionsFile,
        check_expiry: bool,
    ) -> bool {
        let lan_consistent = match self.expected_id.as_deref() {
            Some(expected) => cfg.lan_id_for_key(&self.key) == Some(expected),
            None => cfg
                .lan_id_for_key(&self.key)
                .is_none_or(|id| id == self.candidate_id),
        };
        cfg.context_epoch == self.epoch
            && cfg.storage_key() == self.key
            && cfg.im_origin != self.origin
            && (!check_expiry || self.expires > Instant::now())
            && lan_consistent
            && sessions
                .by_origin
                .get(&self.key)
                .is_some_and(|s| s.user_id == self.user)
            && !cfg
                .saved_workspaces
                .iter()
                .any(|w| w.im_origin == self.origin)
            && !cfg.has_lan_id(&self.candidate_id, Some(&self.key))
    }
}
pub(super) async fn verify(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(input): Json<Candidate>,
) -> Response {
    if let Err(e) = verify_capability_guard(&state, &headers) {
        return e;
    }
    let cfg = state.host_config.read().unwrap().clone();
    let expected_id = cfg.lan_id_for_key(&input.storage_key).map(str::to_string);
    let eligible = !cfg.is_solo()
        && cfg.storage_key() == input.storage_key
        && (expected_id.is_some() || private_origin(&cfg.im_origin));
    if !eligible || !private_origin(&input.origin) || !input.origin[7..].contains(':') {
        return json_error(StatusCode::BAD_REQUEST, "请核对当前团队与新地址");
    }
    let Some(user) = state
        .sessions
        .read()
        .unwrap()
        .by_origin
        .get(&input.storage_key)
        .map(|s| s.user_id.clone())
    else {
        return json_error(StatusCode::UNAUTHORIZED, "请重新登录");
    };
    let Ok(origin) = normalize_im_origin(&input.origin) else {
        return json_error(StatusCode::BAD_REQUEST, "请输入内网地址");
    };
    if cfg.im_origin == origin
        || cfg
            .saved_workspaces
            .iter()
            .any(|w| w.im_origin == origin)
    {
        return json_error(StatusCode::CONFLICT, "地址与当前团队或其他已保存团队重复");
    }
    let candidate_id = match probe_identity(&origin).await {
        Ok(id) => id,
        Err(e) => return json_error(StatusCode::CONFLICT, e),
    };
    if let Some(expected) = expected_id.as_deref() {
        if candidate_id != expected {
            return json_error(
                StatusCode::CONFLICT,
                "团队编号不符，未更新。请向管理员核对地址。",
            );
        }
    } else if cfg.has_lan_id(&candidate_id, Some(&input.storage_key)) {
        return json_error(
            StatusCode::CONFLICT,
            "这个地址指向另一个已保存的团队，请核对地址。",
        );
    }
    let latest_cfg = state.host_config.read().unwrap().clone();
    let latest_sessions = state.sessions.read().unwrap().clone();
    let ticket = Ticket {
        key: input.storage_key,
        origin,
        epoch: cfg.context_epoch,
        user,
        candidate_id,
        expected_id,
        value: random_hex_token(24),
        expires: Instant::now() + Duration::from_secs(20),
    };
    if !ticket.matches(&latest_cfg, &latest_sessions, true) {
        return json_error(StatusCode::CONFLICT, CHANGED);
    }
    let value = ticket.value.clone();
    *state.lan.ticket.lock().unwrap() = Some(ticket);
    Json(json!({"ticket":value})).into_response()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum HoldError {
    Busy(String),
    Unresponsive(String),
    ForeignOwner(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RelocateError {
    status: StatusCode,
    code: Option<&'static str>,
    detail: String,
}

impl RelocateError {
    fn conflict(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            code: None,
            detail: detail.into(),
        }
    }

    fn with_code(status: StatusCode, code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status,
            code: Some(code),
            detail: detail.into(),
        }
    }
}

impl From<String> for RelocateError {
    fn from(detail: String) -> Self {
        Self::conflict(detail)
    }
}

fn parse_hold_reply(reply: &Value) -> Result<(), HoldError> {
    if reply["id"] != "move" {
        return Err(HoldError::Unresponsive(
            "本机设备暂时无响应，无法确认是否有任务在运行".into(),
        ));
    }
    if LocalBridgeReply::Closed.valid(reply) {
        return Ok(());
    }
    let msg = reply["message"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match reply["code"].as_str() {
        Some("node_busy" | "node_updating") => Err(HoldError::Busy(
            msg.unwrap_or("本机设备正在运行任务或更新，请等待完成后重试，或强制停止后更新地址")
                .to_string(),
        )),
        Some("foreign_owner") => Err(HoldError::ForeignOwner(
            "本机设备归属于其他账号，无法更新此设备的连接地址".into(),
        )),
        _ => Err(HoldError::Unresponsive(
            "本机设备暂时无响应，无法确认是否有任务在运行".into(),
        )),
    }
}

// A successful reply holds the same admission barrier as an update until the socket
// closes, including the interval between the idle check and the lifecycle stop.
async fn hold_idle(endpoint: &str, owner: &str) -> Result<(BoxedIpcRead, BoxedIpcWrite), HoldError> {
    let unresponsive = || {
        HoldError::Unresponsive("本机设备暂时无响应，无法确认是否有任务在运行".into())
    };
    let (mut reader, mut writer) = connect_local_bridge_ipc(endpoint)
        .await
        .map_err(|_| unresponsive())?;
    write_local_bridge(
        &mut writer,
        LocalBridgeMethod::HoldLanMove,
        json!({"id":"move","ownerId":owner}),
    )
    .await
    .map_err(|_| unresponsive())?;
    let line = BufReader::new(&mut reader)
        .lines()
        .next_line()
        .await
        .map_err(|_| unresponsive())?
        .ok_or_else(unresponsive)?;
    let reply: Value = serde_json::from_str(&line).map_err(|_| unresponsive())?;
    parse_hold_reply(&reply)?;
    Ok((reader, writer))
}

fn relocate(state: &HostSharedState, t: Ticket, force: bool) -> Result<Value, RelocateError> {
    let lock = state.node_lifecycle_lock(&t.key);
    let _guard = lock.lock().unwrap();
    let (old, owner, refresh_token) = {
        let cfg = state.host_config.read().unwrap();
        let sessions = state.sessions.read().unwrap();
        if !t.matches(&cfg, &sessions, true) {
            return Err(RelocateError::conflict(CHANGED));
        }
        let session = &sessions.by_origin[&t.key];
        (
            cfg.im_origin.clone(),
            session.owner_id.clone(),
            session.refresh_token.clone(),
        )
    };
    let managed = state.paths.desktop_active_path(&t.key)?.is_file();
    let run = |origin: &str, action: Option<&str>| -> Result<Value, RelocateError> {
        let bundle = resolve_active_bundle(&state.paths, &t.key, state.dev_repo_root.as_deref())?;
        let cmd = if action.is_some() {
            LocalAdminCommand::Lifecycle
        } else {
            LocalAdminCommand::Supervise
        };
        let payload = action.map(|a| {
            if a == "stop" {
                json!({"action":a,"preserve_user_stopped":true})
            } else {
                json!({"action":a})
            }
        });
        let out = run_local_admin_sync(
            &state.paths,
            &bundle,
            origin,
            cmd,
            Some(&owner),
            None,
            payload.as_ref(),
            Some(&t.key),
        )?;
        if !out.ok {
            return Err(RelocateError::conflict("无法安全更新此设备，请检查设备状态"));
        }
        Ok(out.body)
    };
    let mut restart = false;
    let mut _idle_hold = None;
    if managed {
        let status = run(&old, None)?;
        match status["ownership"].as_str() {
            Some("managed_online") => {
                if !force {
                    let endpoint =
                        local_node_bridge_endpoint(&state.paths.connection_config_path(&t.key)?);
                    let hold = tokio::runtime::Handle::current()
                        .block_on(async {
                            tokio::time::timeout(
                                Duration::from_secs(5),
                                hold_idle(&endpoint, &owner),
                            )
                            .await
                            .map_err(|_| {
                                HoldError::Unresponsive(
                                    "本机设备暂时无响应，无法确认是否有任务在运行".into(),
                                )
                            })
                            .and_then(|res| res)
                        })
                        .map_err(|err| match err {
                            HoldError::Busy(detail) => RelocateError::with_code(
                                StatusCode::CONFLICT,
                                "lan_move_node_busy",
                                detail,
                            ),
                            HoldError::Unresponsive(detail) => RelocateError::with_code(
                                StatusCode::CONFLICT,
                                "lan_move_node_unresponsive",
                                detail,
                            ),
                            HoldError::ForeignOwner(detail) => RelocateError::with_code(
                                StatusCode::FORBIDDEN,
                                "lan_move_foreign_owner",
                                detail,
                            ),
                        })?;
                    _idle_hold = Some(hold);
                }
                restart = true;
            }
            Some("managed_stopped") => {}
            Some("foreign_owner") => {
                return Err(RelocateError::with_code(
                    StatusCode::FORBIDDEN,
                    "lan_move_foreign_owner",
                    "本机设备归属于其他账号，无法更新此设备的连接地址",
                ));
            }
            _ => return Err(RelocateError::conflict("无法确认设备状态，请稍后重试")),
        }
    }
    // For a pre-upgrade legacy `http://<LAN-IP>:<port>` workspace that had never learned a
    // `lan_im_id` before going offline, verify the existing session against the candidate BEFORE
    // stopping the node or mutating config so a wrong server can never wipe the local session.
    // Once the candidate rotates the single-use refresh token, persist `rotated` immediately so
    // any subsequent stop/write error cannot strand the user with a revoked token.
    if t.expected_id.is_none() {
        let rotated = tokio::runtime::Handle::current().block_on(verify_legacy_session(
            &t.origin,
            &refresh_token,
            &t.user,
            &t.candidate_id,
        ))?;
        let mut sessions = state.sessions.write().unwrap();
        if sessions
            .by_origin
            .get(&t.key)
            .is_some_and(|s| s.refresh_token == refresh_token && s.user_id == t.user)
        {
            let mut next_sessions = sessions.clone();
            next_sessions.by_origin.insert(t.key.clone(), rotated);
            write_private_json(&state.paths.sessions_path(), &next_sessions)?;
            *sessions = next_sessions;
        }
    }
    if restart {
        run(&old, Some("stop"))?;
    }
    drop(_idle_hold);
    let apply = || -> Result<(), RelocateError> {
        let mut cfg = state.host_config.write().unwrap();
        let sessions = state.sessions.read().unwrap();
        if !t.matches(&cfg, &sessions, false) {
            return Err(RelocateError::conflict(CHANGED));
        }
        let mut next = cfg.clone();
        next.im_origin = t.origin.clone();
        next.last_remote_im_origin = Some(t.origin.clone());
        next.context_epoch += 1;
        next.upsert_workspace(&t.key, WorkspaceMode::Remote, &t.origin, None, now_secs());
        if lan_id(&t.key).is_none() {
            if let Some(ws) = next.saved_workspaces.iter_mut().find(|w| w.storage_key == t.key) {
                ws.lan_im_id = Some(t.candidate_id.clone());
            }
        }
        let active_session = sessions.by_origin[&t.key].clone();
        write_private_json(&state.paths.host_config_path(), &next)?;
        *cfg = next;
        state.network_proxy.sync_verified_lan_direct_hosts(&cfg);
        state.auth_cache.lock().unwrap().clear();
        state.pending_oauth_flows.lock().unwrap().clear();
        state.trajectory_tickets.lock().unwrap().clear();
        state.work_tickets.lock().unwrap().clear();
        state.workspace_html_tickets.lock().unwrap().clear();
        state.close_and_clear_image_viewer();
        state.session_epoch_tx.send_replace(cfg.context_epoch);
        state.set_notification_session(Some(ActiveDaemonSession {
            storage_key: t.key.clone(),
            im_origin: t.origin.clone(),
            session: active_session,
        }));
        Ok(())
    };
    if let Err(err) = apply() {
        if restart {
            let _ = run(&old, Some("start"));
        }
        return Err(err);
    }
    let active_version_root = crate::local_node::resolve_active_ui_bundle(
        &state.paths,
        &t.key,
        state.dev_repo_root.as_deref(),
    )
    .ok()
    .map(|b| b.version_root);
    if let Err(err) = crate::updater::migrate_same_origin_trusted_release_base(
        &state.paths,
        active_version_root.as_deref(),
        &old,
        &t.origin,
        &t.candidate_id,
    ) {
        append_host_log(
            Some(&state.paths),
            "WARN",
            &format!("Failed to migrate trusted release base after LAN relocation: {err}"),
        );
    }
    crate::updater::clear_relocated_origin_error(state, &t.key);
    let _ = write_host_state_snapshot(state);
    state.ui_bridge.notify_host_context_updated();
    let epoch = t.epoch + 1;
    if managed
        && (run(&t.origin, None).is_err() || (restart && run(&t.origin, Some("start")).is_err()))
    {
        return Ok(
            json!({"ok":true,"context_epoch":epoch,"node_error":"连接地址已更新，设备未连接，请在设备设置中重试。"}),
        );
    }
    Ok(json!({"ok":true,"context_epoch":epoch}))
}

pub(super) async fn commit(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Json(input): Json<Confirmation>,
) -> Response {
    if let Err(e) = verify_capability_guard(&state, &headers) {
        return e;
    }
    let ticket = state.lan.ticket.lock().unwrap().take();
    let Some(t) = ticket.filter(|t| t.value == input.ticket && t.key == input.storage_key) else {
        return json_error(StatusCode::CONFLICT, CHANGED);
    };
    let _rotation = state.refresh_lock.lock().await;
    let host = state.clone();
    let force = input.force;
    match tokio::task::spawn_blocking(move || relocate(&host, t, force)).await {
        Ok(Ok(body)) => Json(body).into_response(),
        Ok(Err(e)) => match e.code {
            Some(code) => (e.status, Json(json!({ "code": code, "detail": e.detail }))).into_response(),
            None => json_error(e.status, e.detail),
        },
        Err(_) => json_error(StatusCode::SERVICE_UNAVAILABLE, "更新失败，请重试"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn probe_uses_no_credentials_and_detects_another_team() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let id = "0fe46f56-5215-4bd1-93a8-f24cbfd985d1";
        let server = Router::new().route(
            "/im/v1/lan/identity",
            get(move |headers: HeaderMap| async move {
                assert!(!headers.contains_key("authorization") && !headers.contains_key("cookie"));
                Json(json!({"lan_im_id":id}))
            }),
        );
        let task = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        probe(id, &origin).await.unwrap();
        assert!(probe("other", &origin).await.unwrap_err().contains("不符"));
        task.abort();
    }

    #[tokio::test]
    async fn binding_persists_after_multiple_moves_and_switches() {
        use crate::config::DesktopCliOptions;
        use crate::notifications::NoopUiBridge;
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server(paths, None, None, Arc::new(NoopUiBridge::default()))
            .await
            .unwrap();
        let state = host.state.clone();
        // Suppress regular daemon traffic in this isolated persistence test.
        let first = "http://127.0.0.1:8000";
        let key = "lan://0fe46f56-5215-4bd1-93a8-f24cbfd985d1";
        {
            let mut cfg = state.host_config.write().unwrap();
            cfg.workspace_mode = WorkspaceMode::Remote;
            cfg.im_origin = first.into();
            bind(&mut cfg, key, 1).unwrap();
        }
        state.sessions.write().unwrap().by_origin.insert(
            key.into(),
            StoredSessionEntry {
                user_id: "u".into(),
                owner_id: "u".into(),
                username: "user".into(),
                refresh_token: "test".into(),
                updated_at: 1,
                cached_user: None,
            },
        );
        let original = state.paths.connection_dir(key).unwrap();
        for address in ["http://127.0.0.1:8001", "http://127.0.0.1:8888"] {
            let epoch = state.host_config.read().unwrap().context_epoch;
            let ticket = Ticket {
                key: key.into(),
                origin: address.into(),
                epoch,
                user: "u".into(),
                candidate_id: "0fe46f56-5215-4bd1-93a8-f24cbfd985d1".into(),
                expected_id: Some("0fe46f56-5215-4bd1-93a8-f24cbfd985d1".into()),
                value: "t".into(),
                expires: Instant::now() + Duration::from_secs(2),
            };
            let result = relocate(&state, ticket, false).unwrap();
            assert_eq!(result["context_epoch"], epoch + 1);
            let loaded: PersistedHostConfig =
                serde_json::from_slice(&fs::read(state.paths.host_config_path()).unwrap()).unwrap();
            assert_eq!(loaded.storage_key(), key);
            assert_eq!(loaded.im_origin, address);
            assert_eq!(
                state.paths.connection_dir(&loaded.storage_key()).unwrap(),
                original
            );
            assert_eq!(
                loaded
                    .saved_workspaces
                    .iter()
                    .filter(|w| w.storage_key == key)
                    .count(),
                1
            );
            assert_eq!(
                state.sessions.read().unwrap().by_origin[key].refresh_token,
                "test"
            );
        }
    }

    #[test]
    fn only_stable_changes_are_pending() {
        let mut a = Addresses::default();
        a.publish(Some("a".into()));
        assert!(!a.pending());
        a.publish(None);
        assert_eq!(a.current.as_deref(), Some("a"));
        assert_eq!(a.select(&["b".into(), "a".into()]).unwrap(), "a");
        a.publish(Some("b".into()));
        a.publish(Some("c".into()));
        assert_eq!(a.previous.as_deref(), Some("a"));
        assert!(a.pending());
        a.publish(Some("a".into()));
        assert!(!a.pending());
    }
    #[test]
    fn only_canonical_lan_candidates() {
        assert!(private_origin("http://192.168.2.3:8000"));
        for s in [
            "http://127.0.0.1:1",
            "http://169.254.1.1:80",
            "http://8.8.8.8:80",
            "http://10.0.0.1:80/path",
            "http://10.0.0.1:0",
            "http://10.0.0.1:080",
            "http://10.0.0.1:80@10.1.1.1:80",
        ] {
            assert!(!private_origin(s), "{s}");
        }
    }

    #[tokio::test]
    async fn legacy_lan_workspace_backfills_id_on_refresh_and_preserves_storage_key_on_relocation() {
        use crate::config::DesktopCliOptions;
        use crate::notifications::NoopUiBridge;
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server(paths, None, None, Arc::new(NoopUiBridge::default()))
            .await
            .unwrap();
        let state = host.state.clone();
        let legacy_key = "http://192.168.10.5:8011";
        let id = "0fe46f56-5215-4bd1-93a8-f24cbfd985d1";
        {
            let mut cfg = state.host_config.write().unwrap();
            cfg.workspace_mode = WorkspaceMode::Remote;
            cfg.im_origin = legacy_key.into();
            cfg.upsert_workspace(legacy_key, WorkspaceMode::Remote, legacy_key, None, 1);
        }
        state.sessions.write().unwrap().by_origin.insert(
            legacy_key.into(),
            StoredSessionEntry {
                user_id: "u1".into(),
                owner_id: "u1".into(),
                username: "alice".into(),
                refresh_token: "rt-1".into(),
                updated_at: 1,
                cached_user: None,
            },
        );

        let mut headers = HeaderMap::new();
        headers.insert(
            "cookie",
            HeaderValue::from_str(&format!("{}={}", CAP_COOKIE_NAME, state.cap_token)).unwrap(),
        );
        let resp = status(State(state.clone()), headers.clone()).await;
        let body: Value =
            serde_json::from_slice(&axum::body::to_bytes(resp.into_body(), 65536).await.unwrap())
                .unwrap();
        assert_eq!(body["role"], "member");
        assert_eq!(body["current_origin"], legacy_key);

        let refresh_reply = json!({
            "lan_im_id": id,
            "access_token": "at-2",
            "refresh_token": "rt-2",
            "user": {
                "id": "u1",
                "username": "alice",
                "display_name": "Alice",
                "owner_id": "u1",
                "locale": "zh",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-01-01T00:00:00Z",
                "membership_status": "active",
                "team_role": "member",
                "is_company_admin": false
            }
        });
        let out = persist_auth_session_from_im(&state, legacy_key, &refresh_reply, Some("rt-1"))
            .unwrap();
        // Legacy storage_key stays stable so cached chats/drafts/node directories stay intact.
        assert!(out.get("lan_im_id").is_none());
        assert_eq!(state.host_config.read().unwrap().storage_key(), legacy_key);
        assert_eq!(state.lan_id_for_key(legacy_key).as_deref(), Some(id));

        let original_dir = state.paths.connection_dir(legacy_key).unwrap();
        let moved = "http://10.0.1.9:8011";
        let epoch = state.host_config.read().unwrap().context_epoch;
        let ticket = Ticket {
            key: legacy_key.into(),
            origin: moved.into(),
            epoch,
            user: "u1".into(),
            candidate_id: id.into(),
            expected_id: Some(id.into()),
            value: "t1".into(),
            expires: Instant::now() + Duration::from_secs(5),
        };
        let relocated = relocate(&state, ticket, false).unwrap();
        assert_eq!(relocated["context_epoch"], epoch + 1);
        let loaded: PersistedHostConfig =
            serde_json::from_slice(&fs::read(state.paths.host_config_path()).unwrap()).unwrap();
        assert_eq!(loaded.im_origin, moved);
        assert_eq!(loaded.storage_key(), legacy_key);
        assert_eq!(loaded.lan_id_for_key(legacy_key), Some(id));
        assert_eq!(
            state.paths.connection_dir(&loaded.storage_key()).unwrap(),
            original_dir
        );
    }

    #[tokio::test]
    async fn legacy_unbound_workspace_verifies_session_on_commit_without_wiping_on_wrong_server() {
        use crate::config::DesktopCliOptions;
        use crate::notifications::NoopUiBridge;
        use std::sync::atomic::{AtomicBool, Ordering};
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server(paths, None, None, Arc::new(NoopUiBridge::default()))
            .await
            .unwrap();
        let state = host.state.clone();
        let legacy_key = "http://192.168.10.5:8011";
        let id = "1fe46f56-5215-4bd1-93a8-f24cbfd985d1";
        {
            let mut cfg = state.host_config.write().unwrap();
            cfg.workspace_mode = WorkspaceMode::Remote;
            cfg.im_origin = legacy_key.into();
            cfg.upsert_workspace(legacy_key, WorkspaceMode::Remote, legacy_key, None, 1);
        }
        state.sessions.write().unwrap().by_origin.insert(
            legacy_key.into(),
            StoredSessionEntry {
                user_id: "u1".into(),
                owner_id: "u1".into(),
                username: "alice".into(),
                refresh_token: "rt-orig".into(),
                updated_at: 1,
                cached_user: None,
            },
        );

        let accept = Arc::new(AtomicBool::new(false));
        let accept_flag = accept.clone();
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let candidate = format!("http://{}", listener.local_addr().unwrap());
        let server = Router::new().route(
            "/im/v1/auth/refresh",
            axum::routing::post(move || {
                let allow = accept_flag.load(Ordering::SeqCst);
                async move {
                    if !allow {
                        return (StatusCode::UNAUTHORIZED, Json(json!({"detail":"invalid"})))
                            .into_response();
                    }
                    Json(json!({
                        "lan_im_id": id,
                        "access_token": "at-new",
                        "refresh_token": "rt-new",
                        "user": {
                            "id": "u1",
                            "username": "alice",
                            "display_name": "Alice",
                            "owner_id": "u1",
                            "locale": "zh",
                            "default_entry_node_id": null,
                            "owned_node_ids": [],
                            "created_at": "2026-01-01T00:00:00Z",
                            "membership_status": "active",
                            "team_role": "member",
                            "is_company_admin": false
                        }
                    }))
                    .into_response()
                }
            }),
        );
        let task = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });

        // 1. Wrong server returns 401: commit fails, session & origin remain untouched.
        let epoch = state.host_config.read().unwrap().context_epoch;
        let bad_ticket = Ticket {
            key: legacy_key.into(),
            origin: candidate.clone(),
            epoch,
            user: "u1".into(),
            candidate_id: id.into(),
            expected_id: None,
            value: "t-bad".into(),
            expires: Instant::now() + Duration::from_secs(5),
        };
        let state_for_bad = state.clone();
        let bad_err = tokio::task::spawn_blocking(move || relocate(&state_for_bad, bad_ticket, false))
            .await
            .unwrap()
            .unwrap_err();
        assert!(bad_err.detail.contains("不符"), "{:?}", bad_err);
        assert_eq!(state.host_config.read().unwrap().im_origin, legacy_key);
        assert_eq!(
            state.sessions.read().unwrap().by_origin[legacy_key].refresh_token,
            "rt-orig"
        );
        assert!(state.lan_id_for_key(legacy_key).is_none());

        // 2. Right server returns 200 with matching user + lan_im_id: commits and locks lan_im_id.
        accept.store(true, Ordering::SeqCst);
        let ok_ticket = Ticket {
            key: legacy_key.into(),
            origin: candidate.clone(),
            epoch,
            user: "u1".into(),
            candidate_id: id.into(),
            expected_id: None,
            value: "t-ok".into(),
            expires: Instant::now() + Duration::from_secs(5),
        };
        let state_for_ok = state.clone();
        let res = tokio::task::spawn_blocking(move || relocate(&state_for_ok, ok_ticket, false))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(res["context_epoch"], epoch + 1);
        assert_eq!(state.host_config.read().unwrap().im_origin, candidate);
        assert_eq!(state.host_config.read().unwrap().storage_key(), legacy_key);
        assert_eq!(state.lan_id_for_key(legacy_key).as_deref(), Some(id));
        assert_eq!(
            state.sessions.read().unwrap().by_origin[legacy_key].refresh_token,
            "rt-new"
        );
        task.abort();
    }

    #[tokio::test]
    async fn stale_refresh_token_cannot_backfill_or_resurrect_removed_workspace() {
        use crate::config::DesktopCliOptions;
        use crate::notifications::NoopUiBridge;
        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().to_owned()),
            ..Default::default()
        })
        .unwrap();
        let host = start_host_server(paths, None, None, Arc::new(NoopUiBridge::default()))
            .await
            .unwrap();
        let state = host.state.clone();
        let removed_key = "http://192.168.10.5:8011";
        let id = "4fe46f56-5215-4bd1-93a8-f24cbfd985d1";
        let refresh_reply = json!({
            "lan_im_id": id,
            "access_token": "at-stale",
            "refresh_token": "rt-stale-next",
            "user": {
                "id": "u1",
                "username": "alice",
                "display_name": "Alice",
                "owner_id": "u1",
                "locale": "zh",
                "default_entry_node_id": null,
                "owned_node_ids": [],
                "created_at": "2026-01-01T00:00:00Z",
                "membership_status": "active",
                "team_role": "member",
                "is_company_admin": false
            }
        });
        let err = persist_auth_session_from_im(&state, removed_key, &refresh_reply, Some("rt-old"))
            .unwrap_err();
        assert!(err.contains("changed during refresh"), "{err}");
        let cfg = state.host_config.read().unwrap();
        assert!(!cfg
            .saved_workspaces
            .iter()
            .any(|w| w.storage_key == removed_key));
        assert!(cfg.lan_id_for_key(removed_key).is_none());
    }

    #[test]
    fn parse_hold_reply_distinguishes_busy_unresponsive_and_foreign_owner() {
        assert!(parse_hold_reply(&json!({"id":"move","ok":true})).is_ok());
        assert!(matches!(
            parse_hold_reply(&json!({"id":"move","ok":false,"code":"node_busy","message":"2 tasks"})),
            Err(HoldError::Busy(msg)) if msg.contains("2 tasks")
        ));
        assert!(matches!(
            parse_hold_reply(&json!({"id":"move","ok":false,"code":"node_updating"})),
            Err(HoldError::Busy(_))
        ));
        assert!(matches!(
            parse_hold_reply(&json!({"id":"move","ok":false,"code":"foreign_owner"})),
            Err(HoldError::ForeignOwner(_))
        ));
        assert!(matches!(
            parse_hold_reply(&json!({"id":"other","ok":true})),
            Err(HoldError::Unresponsive(_))
        ));
        assert!(matches!(
            parse_hold_reply(&json!({"id":"move","ok":false,"code":"unexpected"})),
            Err(HoldError::Unresponsive(_))
        ));
    }

    #[tokio::test]
    async fn relocate_force_skips_hold_on_managed_online_blocks_foreign_owner_and_migrates_same_origin_release_trust() {
        use crate::config::DesktopCliOptions;
        use crate::notifications::NoopUiBridge;

        let dir = tempfile::tempdir().unwrap();
        let paths = DesktopPaths::resolve(&DesktopCliOptions {
            isolated_root: Some(dir.path().join("iso")),
            ..Default::default()
        })
        .unwrap();

        // The source-mode startup poll must not overwrite the injected updater
        // failure while the fake Node processes exercise the relocation.
        crate::updater::write_updater_prefs(
            &paths,
            &crate::config::UpdaterPrefsFile { auto_update: false },
        )
        .unwrap();

        // Seed private same-origin release trust matching `old_origin`.
        let old_origin = "http://192.168.20.10:8000";
        let new_origin = "http://192.168.20.20:8000";
        let team_id = "9fe46f56-5215-4bd1-93a8-f24cbfd985d1";
        let key = format!("lan://{team_id}");
        fs::write(
            paths.desktop_defaults_path(),
            serde_json::to_vec(&json!({
                "default_im_origin": old_origin,
                "trusted_release_base_url": format!("{old_origin}/downloads"),
                "allow_private_http_release_base": true
            }))
            .unwrap(),
        )
        .unwrap();

        // Fake node CLI returning configurable ownership & logging actions.
        let fake_repo = dir.path().join("fake-repo");
        fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
        let mode_file = dir.path().join("ownership-mode.txt");
        let trace_file = dir.path().join("admin-trace.jsonl");
        fs::write(&mode_file, "foreign_owner").unwrap();
        let cli_script = format!(
            r#"const fs = require('node:fs');
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => raw += c);
process.stdin.on('end', () => {{
  const ownership = fs.readFileSync({mode:?}, 'utf8').trim();
  const body = raw.trim() ? JSON.parse(raw) : {{}};
  fs.appendFileSync({trace:?}, JSON.stringify({{ argv: process.argv.slice(2), body }}) + '\n');
  const isLifecycle = process.argv.includes('lifecycle');
  const data = isLifecycle
    ? {{ ok: true, autostart: true, running: body.action !== 'stop', active_tasks: 0 }}
    : {{ ownership, node_name: 'test-node', running: ownership === 'managed_online' }};
  process.stdout.write(JSON.stringify({{ ok: true, status: 200, data }}) + '\n');
}});
"#,
            mode = mode_file.to_string_lossy(),
            trace = trace_file.to_string_lossy(),
        );
        fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

        let host = start_host_server(
            paths,
            None,
            Some(fake_repo),
            Arc::new(NoopUiBridge::default()),
        )
        .await
        .unwrap();
        let state = host.state.clone();
        {
            let mut cfg = state.host_config.write().unwrap();
            cfg.workspace_mode = WorkspaceMode::Remote;
            cfg.im_origin = old_origin.into();
            bind(&mut cfg, &key, 1).unwrap();
        }
        state.sessions.write().unwrap().by_origin.insert(
            key.clone(),
            StoredSessionEntry {
                user_id: "u1".into(),
                owner_id: "u1".into(),
                username: "alice".into(),
                refresh_token: "rt".into(),
                updated_at: 1,
                cached_user: None,
            },
        );
        let conn_dir = state.paths.connection_dir(&key).unwrap();
        fs::create_dir_all(&conn_dir).unwrap();
        write_private_json(
            &conn_dir.join(".desktop-active.json"),
            &json!({"managed_by":"crewden-desktop"}),
        )
        .unwrap();

        let make_ticket = |epoch: u64| Ticket {
            key: key.clone(),
            origin: new_origin.into(),
            epoch,
            user: "u1".into(),
            candidate_id: team_id.into(),
            expected_id: Some(team_id.into()),
            value: "t".into(),
            expires: Instant::now() + Duration::from_secs(10),
        };

        // 1. foreign_owner is rejected even with force = true.
        let epoch = state.host_config.read().unwrap().context_epoch;
        let state_1 = state.clone();
        let t1 = make_ticket(epoch);
        let err = tokio::task::spawn_blocking(move || relocate(&state_1, t1, true))
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(err.status, StatusCode::FORBIDDEN);
        assert_eq!(err.code, Some("lan_move_foreign_owner"));
        assert_eq!(state.host_config.read().unwrap().im_origin, old_origin);

        // 2. managed_online with unresponsive bridge fails with lan_move_node_unresponsive when force = false.
        fs::write(&mode_file, "managed_online").unwrap();
        let state_2 = state.clone();
        let t2 = make_ticket(epoch);
        let err = tokio::task::spawn_blocking(move || relocate(&state_2, t2, false))
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(err.code, Some("lan_move_node_unresponsive"));

        // 3. Seed stale release_source_untrusted error, then force = true succeeds, stops/starts node,
        // migrates trusted release base, and clears the stale updater error.
        state
            .updater
            .seed_failed_error_for_test(&key, "release_source_untrusted");
        assert_eq!(
            crate::updater::build_updater_snapshot(&state).error_code.as_deref(),
            Some("release_source_untrusted")
        );
        let state_3 = state.clone();
        let t3 = make_ticket(epoch);
        let res = tokio::task::spawn_blocking(move || relocate(&state_3, t3, true))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(res["context_epoch"], epoch + 1);
        assert_eq!(state.host_config.read().unwrap().im_origin, new_origin);
        let cleared_snap = crate::updater::build_updater_snapshot(&state);
        assert_eq!(cleared_snap.phase, "idle");
        assert_eq!(cleared_snap.error_code, None);
        let trust = crate::updater::load_trusted_release_config(&state.paths, None);
        assert!(
            trust
                .trusted_bases
                .iter()
                .any(|b| b == &format!("{new_origin}/downloads/")),
            "expected migrated base in {:?}",
            trust.trusted_bases
        );
        let trace = fs::read_to_string(&trace_file).unwrap();
        assert!(trace.contains("\"action\":\"stop\""), "{trace}");
        assert!(trace.contains("\"action\":\"start\""), "{trace}");
    }
}

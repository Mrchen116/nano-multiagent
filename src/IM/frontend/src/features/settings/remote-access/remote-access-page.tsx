import { LanEntry } from "../../../desktop/desktop-lan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ManualCopy, useClipboardWrite } from "../../../hooks/use-clipboard-write";
import { useLayoutEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  getDesktopSoloNetwork,
  updateDesktopSoloNetwork,
} from "../../../desktop/desktop-api";
import {
  AUTH_CONFIG_QUERY_KEY,
  useSoloWorkspaceState,
} from "../../../desktop/solo-mode";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import {
  createSoloPairing,
  getMe,
  getSoloTeamHosting,
  listSoloDevices,
  revokeSoloDevice,
  updateSoloTeamHosting,
  type SoloPairingResponse,
} from "../../auth/auth-api";
import { useAuthStore } from "../../auth/auth-store";
import {
  getAgentConfig,
  listAgentSummaries,
  updateAgentConfig,
  type AgentConfig,
} from "../agents/im-agent-config-api";
import { configuredPersonalAgent, usePersonalAgentEntry } from "../agents/personal-agent-entry";
import { renderSafeQrSvg } from "../agents/qr-svg";
import { TeamSettingsCard } from "../company/team-settings-card";
import { SoloDockerExportDialog } from "./solo-docker-export-dialog";
import "./remote-access-page.css";

type ScopeOption = AgentConfig["collaboration_scope"];

interface PendingScopeWiden {
  agentId: string;
  agentName: string;
  nextScope: ScopeOption;
}

/** Unified single-page Solo multi-device QR pairing & in-place small team hosting control center (`/settings/remote-access`). */
export function RemoteAccessPage() {
  useTranslation();
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const { isSoloHostDesktop, isSoloOwnerSession, isSoloPersonalOnly } = useSoloWorkspaceState();

  const [activePairing, setActivePairing] = useState<SoloPairingResponse | null>(null);
  const [nodeMethodTab, setNodeMethodTab] = useState<"desktop" | "cli">("cli");
  const { copyText, copiedKey, failed, reset } = useClipboardWrite();
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingScopeWiden, setPendingScopeWiden] = useState<PendingScopeWiden | null>(null);
  const [dockerExportOpen, setDockerExportOpen] = useState(false);

  const networkQuery = useQuery({
    queryKey: ["desktop", "solo-network"],
    queryFn: getDesktopSoloNetwork,
    enabled: isSoloHostDesktop,
    refetchInterval: 15_000,
  });

  const devicesQuery = useQuery({
    queryKey: ["solo", "devices", user?.id],
    queryFn: listSoloDevices,
    enabled: isSoloOwnerSession,
    refetchInterval: 10_000,
  });

  const teamHostingQuery = useQuery({
    queryKey: ["solo", "team-hosting", user?.id],
    queryFn: getSoloTeamHosting,
    enabled: isSoloOwnerSession,
  });

  const agentsQuery = useQuery({
    queryKey: ["owned-agent-summaries", user?.id],
    queryFn: ({ signal }) => listAgentSummaries(signal),
    enabled: isSoloOwnerSession,
  });
  const personalQuery = usePersonalAgentEntry();
  const personalBinding = configuredPersonalAgent(personalQuery.data);

  const activeShareOrigin = useMemo(() => {
    if (isSoloHostDesktop) {
      return networkQuery.data?.active_share_origin ?? null;
    }
    if (typeof window !== "undefined") {
      const origin = window.location.origin;
      if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|$)/i.test(origin)) {
        return origin;
      }
    }
    return null;
  }, [isSoloHostDesktop, networkQuery.data?.active_share_origin]);

  const networkMutation = useMutation({
    mutationFn: updateDesktopSoloNetwork,
    onSuccess: async (next) => {
      setActionError(null);
      queryClient.setQueryData(["desktop", "solo-network"], next);
      setActivePairing(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["solo", "team-hosting"] }),
        queryClient.invalidateQueries({ queryKey: AUTH_CONFIG_QUERY_KEY }),
      ]);
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : text("切换网络设置失败", "Failed to update network settings"),
      );
    },
  });

  const pairingMutation = useMutation({
    mutationFn: (kind: "client" | "node") => {
      if (!activeShareOrigin) {
        throw new Error(
          text("请先在上方开启 Tailscale HTTPS 或局域网访问。", "Enable Tailscale HTTPS or LAN access above first."),
        );
      }
      return createSoloPairing({ kind, share_origin: activeShareOrigin });
    },
    onSuccess: (created) => {
      setActionError(null);
      setActivePairing(created);
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : text("生成配对码失败", "Failed to generate pairing code"),
      );
    },
  });

  const revokeMutation = useMutation({
    mutationFn: revokeSoloDevice,
    onSuccess: async () => {
      setActionError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["solo", "devices"] }),
        queryClient.invalidateQueries({ queryKey: ["settings", "nodes"] }),
      ]);
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : text("吊销设备失败", "Failed to revoke device"),
      );
    },
  });

  const teamHostingMutation = useMutation({
    mutationFn: updateSoloTeamHosting,
    onSuccess: async (updated) => {
      setActionError(null);
      queryClient.setQueryData(["solo", "team-hosting", user?.id], updated);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: AUTH_CONFIG_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ["contacts"] }),
        queryClient.invalidateQueries({ queryKey: ["public-agents"] }),
      ]);
      // Refresh the authoritative team projection before changing navigation.
      try {
        const refreshedUser = await getMe();
        useAuthStore.getState().replaceUser(refreshedUser);
      } catch {
        // Keep the previous projection until a server refresh succeeds.
      }
    },
    onError: (err) => {
      setActionError(
        err instanceof Error ? err.message : text("更新团队邀请设置失败", "Failed to update team invite settings"),
      );
    },
  });

  const scopeMutation = useMutation({
    mutationFn: async ({
      agentId,
      nextScope,
      confirmWiden,
    }: {
      agentId: string;
      nextScope: ScopeOption;
      confirmWiden?: boolean;
    }) => {
      const current = await getAgentConfig(agentId, "mirror");
      return updateAgentConfig(agentId, {
        profile_version: current.profile_version,
        display_name: current.display_name,
        description: current.description ?? "",
        features: current.features,
        heartbeat: current.heartbeat,
        skills: current.skills,
        skills_selection_mode: "explicit_denylist",
        tool_allowlist: current.tool_allowlist,
        collaboration_scope: nextScope,
        confirm_scope_widen: confirmWiden,
        default_model: current.default_model,
        model_fallbacks: current.model_fallbacks,
        reasoning_effort: current.reasoning_effort,
        approval_mode: current.approval_mode,
        worker_policy: current.worker_policy,
      });
    },
    onSuccess: async () => {
      setActionError(null);
      setPendingScopeWiden(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["owned-agent-summaries"] }),
        queryClient.invalidateQueries({ queryKey: ["public-agents"] }),
        queryClient.invalidateQueries({ queryKey: ["personal-agent"] }),
        queryClient.invalidateQueries({ queryKey: ["contacts"] }),
      ]);
    },
    onError: (err) => {
      setPendingScopeWiden(null);
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("503")) {
        setActionError(
          text(
            "该助手所在节点当前离线，请待节点在线后再修改可见范围。",
            "The node hosting this assistant is offline. Bring the node online before changing visibility.",
          ),
        );
      } else {
        setActionError(msg || text("更新助手可见范围失败", "Failed to update assistant visibility"));
      }
    },
  });

  function handleScopeClick(agentId: string, agentName: string, currentScope: ScopeOption, nextScope: ScopeOption) {
    if (currentScope === nextScope || scopeMutation.isPending) return;
    if (currentScope === "owner_only" && (nextScope === "project" || nextScope === "team")) {
      setPendingScopeWiden({ agentId, agentName, nextScope });
      return;
    }
    scopeMutation.mutate({ agentId, nextScope });
  }

  const ownedAgents = useMemo(() => {
    const all = (agentsQuery.data ?? []).filter(
      (item) => !user?.owner_id || !item.owner_id || item.owner_id === user.owner_id,
    );
    const paId = personalBinding?.agent_id;
    return [...all].sort((a, b) => {
      if (a.agent_id === paId) return -1;
      if (b.agent_id === paId) return 1;
      return a.display_name.localeCompare(b.display_name);
    });
  }, [agentsQuery.data, personalBinding?.agent_id, user?.owner_id]);

  const inviteState = teamHostingQuery.data;
  const effectiveInviteUrl = useMemo(() => {
    if (!inviteState?.invite_enabled || !inviteState.invite_code || !activeShareOrigin) return null;
    return `${activeShareOrigin}/register?invite=${encodeURIComponent(inviteState.invite_code)}`;
  }, [activeShareOrigin, inviteState?.invite_code, inviteState?.invite_enabled]);

  useLayoutEffect(reset, [reset, user?.id, isSoloOwnerSession, activeShareOrigin, activePairing, nodeMethodTab, effectiveInviteUrl, dockerExportOpen]);

  if (!isSoloOwnerSession) {
    return (
      <section className="remote-access-scroll" data-testid="remote-access-scroll">
        <div className="remote-access-page" data-testid="remote-access-forbidden">
          <div className="remote-access-card">
            <h2>{text("仅限本机空间主人管理", "Host workspace owner only")}</h2>
            <p>{text("只有这台本机团队的主人可以管理多设备配对与团队邀请开关。", "Only the owner of this hosted local crew can manage device pairing and team invites.")}</p>
            <Link to="/chat" className="im-btn im-btn-primary" style={{ alignSelf: "flex-start" }}>
              {text("返回聊天", "Back to chat")}
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const net = networkQuery.data;

  return (
    <section className="remote-access-scroll" data-testid="remote-access-scroll">
    <div className="remote-access-page" data-testid="remote-access-page">
      {isMobile && (
        <Link to="/me" style={{ fontSize: 13.5, fontWeight: 600, color: "#5b4df5", textDecoration: "none" }}>
          ← {text("返回我的", "Back")}
        </Link>
      )}

      <header className="remote-access-header">
        <div>
          <span className="remote-access-kicker">✦ {text("本机做主 · 免服务器", "Host from this machine")}</span>
          <h1>{text("多设备与团队邀请", "Multi-device & team invite")}</h1>
          <p>
            {text(
              "不用买云服务器，扫码就能让你的手机或第二台节点免密连进来；也可以一键发邀请链接，请几位同事直接进来用你的好助手。",
              "Connect your phone or another node via a 10-minute QR code, or open an invite link for teammates right from this machine.",
            )}
          </p>
        </div>
      </header>

      {actionError && (
        <div className="remote-access-error" role="alert" data-testid="remote-access-error">
          {actionError}
        </div>
      )}

      {/* Top Prerequisite Card: Network Exposure */}
      <section className="remote-access-card remote-access-card--network" data-testid="remote-access-network-card">
        <div className="remote-access-card-head">
          <div>
            <h2>{text("1. 开启对外访问入口", "1. Enable remote access")}</h2>
            <p>
              {text(
                "开启后仍必须凭 10 分钟一次性配对码或你的团队邀请链接才能进入，局域网或 Tailscale 内其他设备无法访问。",
                "Devices on your LAN or tailnet still need a one-time pairing code or team invite link to enter.",
              )}
            </p>
          </div>
          {activeShareOrigin ? (
            <div className="remote-access-origin-pill" data-testid="active-share-origin-pill">
              <span className="remote-access-origin-label">● {text("当前可用地址", "Active address")}</span>
              <code>{activeShareOrigin}</code>
              <button
                type="button"
                className="remote-access-origin-copy"
                onClick={() => copyText("origin", activeShareOrigin)}
              >
                {copiedKey === "origin" ? text("已复制", "Copied") : text("复制", "Copy")}
              </button>
              {failed?.key === "origin" && <ManualCopy value={failed.value} />}
            </div>
          ) : (
            <div className="remote-access-origin-pill is-offline" data-testid="active-share-origin-pill">
              ○ {text("仅本机可访问（尚未对外开启）", "This machine only (not shared yet)")}
            </div>
          )}
        </div>

        {isSoloHostDesktop ? (
          <div className="remote-access-network-grid">
            {/* Tailscale HTTPS toggle */}
            <div className={`remote-access-toggle-box${net?.tailscale_enabled ? " is-on" : ""}`}>
              <div style={{ minWidth: 0 }}>
                <div className="remote-access-toggle-title">
                  <span>{text("Tailscale HTTPS", "Tailscale HTTPS")}</span>
                  <span className="remote-access-badge">{text("外网直连推荐", "Recommended")}</span>
                  {net?.tailscale_running ? (
                    <span className="remote-access-badge is-green">{text("已就绪", "Ready")}</span>
                  ) : net && !net.tailscale_installed ? (
                    <span className="remote-access-badge is-amber">{text("未安装 Tailscale", "Not installed")}</span>
                  ) : null}
                </div>
                <p className="remote-access-toggle-desc">
                  {text(
                    "调用本机已安装的 Tailscale 自动映射合法 HTTPS 地址，出门在外手机也能随时连回这台节点。",
                    "Uses your local Tailscale app to serve an HTTPS URL reachable from your devices anywhere.",
                  )}
                </p>
                {net?.tailscale_origin && (
                  <div className="remote-access-toggle-url" data-testid="tailscale-origin-url">
                    {net.tailscale_origin}
                  </div>
                )}
                {net?.tailscale_error && (
                  <p style={{ margin: "6px 0 0", fontSize: 12, color: "#b45309" }} data-testid="tailscale-error-note">
                    {net.tailscale_error}
                  </p>
                )}
              </div>
              <button
                type="button"
                role="switch"
                data-testid="toggle-tailscale-btn"
                aria-label={text("切换 Tailscale HTTPS", "Toggle Tailscale HTTPS")}
                aria-checked={Boolean(net?.tailscale_enabled)}
                disabled={networkMutation.isPending || networkQuery.isPending}
                className="remote-access-switch"
                onClick={() =>
                  networkMutation.mutate({
                    tailscale_enabled: !net?.tailscale_enabled,
                  })
                }
              >
                <span className="remote-access-switch-thumb" />
              </button>
            </div>

            {/* LAN HTTP toggle */}
            <div className={`remote-access-toggle-box${net?.lan_enabled ? " is-on" : ""}`}>
              <div style={{ minWidth: 0 }}>
                <div className="remote-access-toggle-title">
                  <span>{text("局域网访问（同 Wi-Fi）", "Local network (same Wi-Fi)")}</span>
                  {net?.lan_enabled && (
                    <span className="remote-access-badge is-green">{text("已开启", "Enabled")}</span>
                  )}
                </div>
                <p className="remote-access-toggle-desc">
                  {text(
                    "无需安装任何额外软件，适合家里或办公室同一局域网下的手机、平板和另一台节点直连。",
                    "Zero extra software needed — connect devices on the same home or office Wi-Fi / LAN.",
                  )}
                </p>
                {net?.lan_enabled && <LanEntry mode="settings" />}
                {net?.primary_lan_origin && (
                  <div className="remote-access-toggle-url" data-testid="lan-origin-url">
                    {net.primary_lan_origin}
                  </div>
                )}
              </div>
              <button
                type="button"
                role="switch"
                data-testid="toggle-lan-btn"
                aria-label={text("切换局域网访问", "Toggle local network access")}
                aria-checked={Boolean(net?.lan_enabled)}
                disabled={networkMutation.isPending || networkQuery.isPending}
                className="remote-access-switch"
                onClick={() =>
                  networkMutation.mutate({
                    lan_enabled: !net?.lan_enabled,
                  })
                }
              >
                <span className="remote-access-switch-thumb" />
              </button>
            </div>
          </div>
        ) : (
          <p style={{ margin: 0, fontSize: 12.8, color: "#5b5e71" }}>
            {text(
              "当前正在已配对设备上访问。如需调整局域网或 Tailscale 监听开关，请在主电脑的 Crewden 桌面端操作。",
              "Viewing from a paired device. Manage LAN or Tailscale switches on your host computer's Crewden Desktop.",
            )}
          </p>
        )}
      </section>

      {/* Bottom Two Columns: Device/Node Pairing & In-Place Small Team Invite */}
      <div className="remote-access-columns">
        {/* Column A: Pair My Phone & Second Node */}
        <section className="remote-access-card" data-testid="remote-access-pairing-card">
          <div className="remote-access-card-head">
            <div>
              <h2>{text("2. 连接我的手机与其他节点", "2. Connect my phone & other nodes")}</h2>
              <p>
                {text(
                  "生成 10 分钟单次有效的配对二维码，扫码或粘贴即可免密接入同一团队。",
                  "Generate a 10-minute single-use QR code to connect your phone or another node without a password.",
                )}
              </p>
            </div>
          </div>

          <div className="remote-access-pair-actions">
            <button
              type="button"
              data-testid="pair-phone-btn"
              disabled={!activeShareOrigin || pairingMutation.isPending}
              className={`remote-access-action-btn${activePairing?.kind === "client" ? " is-active" : ""}`}
              onClick={() => pairingMutation.mutate("client")}
            >
              + {text("添加我的手机", "Add my phone")}
            </button>
            <button
              type="button"
              data-testid="pair-node-btn"
              disabled={!activeShareOrigin || pairingMutation.isPending}
              className={`remote-access-action-btn${activePairing?.kind === "node" ? " is-active" : ""}`}
              onClick={() => pairingMutation.mutate("node")}
            >
              + {text("添加其他节点", "Add another node")}
            </button>
          </div>

          {!activeShareOrigin ? (
            <div className="remote-access-hint-box" data-testid="enable-network-hint">
              <span>
                {text(
                  "请先在上方开启「Tailscale HTTPS」或「局域网访问」，即可生成手机与第二节点的配对二维码。",
                  "Turn on Tailscale HTTPS or Local network above first to generate pairing codes.",
                )}
              </span>
              {isSoloHostDesktop && (
                <button
                  type="button"
                  data-testid="quick-enable-lan-btn"
                  className="remote-access-action-btn is-primary"
                  disabled={networkMutation.isPending}
                  onClick={() => networkMutation.mutate({ lan_enabled: true })}
                >
                  {text("一键开启局域网访问", "Enable LAN access")}
                </button>
              )}
            </div>
          ) : activePairing ? (
            <div className="remote-access-qr-panel" data-testid="active-pairing-panel">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <strong style={{ fontSize: 13.5 }}>
                  {activePairing.kind === "client"
                    ? text("手机相机扫码免密直连", "Scan with your phone camera")
                    : text("将另一台机器绑定为新节点", "Pair another machine as a node")}
                </strong>
                <span className="remote-access-badge is-amber">
                  {text("一次性 · 10 分钟有效", "Single-use · 10 min")}
                </span>
              </div>

              <div className="remote-access-qr-layout">
                <div className="remote-access-qr-frame" data-testid="pairing-qr-svg">
                  {renderSafeQrSvg(
                    activePairing.qr_svg,
                    text("一次性配对二维码", "One-time pairing QR code"),
                    136,
                  )}
                </div>
                <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: "#5b5e71", marginBottom: 3 }}>
                      {text("一次性配对码", "Pairing code")}
                    </div>
                    <div className="remote-access-code-box" data-testid="pairing-code-value">
                      {activePairing.code}
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    <button
                      type="button"
                      data-testid="copy-pair-url-btn"
                      className="remote-access-action-btn"
                      style={{ padding: "6px 11px", fontSize: 12 }}
                      onClick={() => copyText("pair-url", activePairing.pair_url)}
                    >
                      {copiedKey === "pair-url"
                        ? text("已复制配对链接", "Link copied")
                        : text("复制配对链接", "Copy pairing link")}
                    </button>
                    <button
                      type="button"
                      data-testid="copy-pair-code-btn"
                      className="remote-access-action-btn"
                      style={{ padding: "6px 11px", fontSize: 12 }}
                      onClick={() => copyText("pair-code", activePairing.code)}
                    >
                      {copiedKey === "pair-code"
                        ? text("已复制配对码", "Code copied")
                        : text("复制配对码", "Copy code")}
                    </button>
                  </div>
                  {(failed?.key === "pair-code" || failed?.key === "pair-url") && <ManualCopy value={failed.value} />}
                </div>
              </div>

              {activePairing.kind === "node" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingTop: 4 }}>
                  <div className="remote-access-scope-pills" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={nodeMethodTab === "cli"}
                      className={`remote-access-scope-pill${nodeMethodTab === "cli" ? " is-selected" : ""}`}
                      onClick={() => setNodeMethodTab("cli")}
                    >
                      {text("命令行单行接入", "One-line terminal command")}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={nodeMethodTab === "desktop"}
                      className={`remote-access-scope-pill${nodeMethodTab === "desktop" ? " is-selected" : ""}`}
                      onClick={() => setNodeMethodTab("desktop")}
                    >
                      {text("另一台 Crewden 桌面端", "Another Crewden Desktop")}
                    </button>
                  </div>

                  {nodeMethodTab === "cli" && activePairing.cli_command && (
                    <div>
                      <div className="remote-access-code-box" data-testid="pairing-cli-command">
                        {activePairing.cli_command}
                      </div>
                      <button
                        type="button"
                        data-testid="copy-cli-cmd-btn"
                        className="remote-access-action-btn"
                        style={{ marginTop: 8, padding: "6px 11px", fontSize: 12 }}
                        onClick={() => copyText("cli-cmd", activePairing.cli_command ?? "")}
                      >
                        {copiedKey === "cli-cmd"
                          ? text("已复制终端命令", "Command copied")
                          : text("复制单行终端命令", "Copy terminal command")}
                      </button>
                      {failed?.key === "cli-cmd" && <ManualCopy value={failed.value} />}
                    </div>
                  )}

                  {nodeMethodTab === "desktop" && activePairing.desktop_deep_link && (
                    <div>
                      <div className="remote-access-code-box" data-testid="pairing-desktop-deeplink">
                        {activePairing.desktop_deep_link}
                      </div>
                      <button
                        type="button"
                        className="remote-access-action-btn"
                        style={{ marginTop: 8, padding: "6px 11px", fontSize: 12 }}
                        onClick={() => copyText("desktop-dl", activePairing.desktop_deep_link ?? "")}
                      >
                        {copiedKey === "desktop-dl"
                          ? text("已复制桌面唤醒链接", "Deep link copied")
                          : text("复制桌面配对链接", "Copy Desktop link")}
                      </button>
                      {failed?.key === "desktop-dl" && <ManualCopy value={failed.value} />}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {/* Paired Devices & Nodes List */}
          <div style={{ paddingTop: 4 }} data-testid="paired-devices-list">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 8,
                fontSize: 13,
                fontWeight: 700,
              }}
            >
              <span>
                {text("已接入的设备与节点", "Connected devices & nodes")}
                {devicesQuery.data ? ` (${devicesQuery.data.items.length})` : ""}
              </span>
              <span style={{ fontSize: 11.8, fontWeight: 500, color: "#63677a" }}>
                {text("随时可一键吊销", "Revoke anytime")}
              </span>
            </div>

            <div className="remote-access-list">
              {(devicesQuery.data?.items ?? []).map((device) => (
                <div
                  key={device.device_id}
                  className="remote-access-device-row"
                  data-testid={`paired-device-row-${device.device_id}`}
                >
                  <div className="remote-access-device-meta">
                    <div className="remote-access-device-name">
                      <span>{device.name}</span>
                      <span
                        className={`remote-access-badge${
                          device.status === "online" || device.status === "active" ? " is-green" : ""
                        }`}
                      >
                        {device.kind === "host_node"
                          ? text("主节点", "Host node")
                          : device.kind === "paired_node"
                            ? text("扩展节点", "Paired node")
                            : text("手机 / 网页", "Mobile / Web")}
                      </span>
                    </div>
                    <div className="remote-access-device-sub">{device.subtitle}</div>
                  </div>
                  {device.revocable ? (
                    <button
                      type="button"
                      data-testid={`revoke-device-${device.device_id}`}
                      className="remote-access-revoke-btn"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(device.device_id)}
                    >
                      {text("吊销", "Revoke")}
                    </button>
                  ) : (
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: "#63677a" }}>
                      {text("本机保护", "Protected")}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Column B: In-Place Upgrade to Small Team */}
        <section className="remote-access-card" data-testid="remote-access-team-card">
          <div className="remote-access-card-head">
            <div style={{ flex: 1, minWidth: 0 }}>
              <h2>{text("3. 邀请同事一起用（开启小团队）", "3. Invite teammates")}</h2>
              <p>
                {text(
                  "无需部署新服务器，打开开关即可生成注册邀请链接。同事拥有各自独立账号，你的私人聊天和默认私有的个人助手对同事不可见。",
                  "Turn your local workspace into an invite-only small team. Teammates register their own accounts while your private chats & PA stay private.",
                )}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="toggle-team-invite-btn"
              aria-label={text("开启团队邀请", "Enable team invites")}
              aria-checked={Boolean(inviteState?.invite_enabled)}
              disabled={teamHostingMutation.isPending || teamHostingQuery.isPending}
              className="remote-access-switch"
              onClick={() =>
                teamHostingMutation.mutate({
                  invite_enabled: !inviteState?.invite_enabled,
                })
              }
            >
              <span className="remote-access-switch-thumb" />
            </button>
          </div>

          {!activeShareOrigin ? (
            <div className="remote-access-hint-box" data-testid="team-invite-network-hint">
              <span>
                {text(
                  "请先在上方第 1 步开启「Tailscale HTTPS」或「局域网访问」，开启后这里会显示可发给同事的邀请链接。",
                  "Enable Tailscale HTTPS or Local network in Step 1 above to get a shareable teammate invite link.",
                )}
              </span>
            </div>
          ) : inviteState?.invite_enabled && effectiveInviteUrl ? (
            <div
              style={{
                padding: 14,
                borderRadius: 14,
                border: "1.5px solid #5b4df5",
                background: "#faf9ff",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
              data-testid="team-invite-active-box"
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: "#137a47" }}>
                  ● {text("受邀注册已开启（同事注册后直接入群可用）", "Invite registration active")}
                </span>
                <span style={{ fontSize: 11.5, fontFamily: "monospace", color: "#5b5e71" }}>
                  {inviteState.invite_code}
                </span>
              </div>
              <div className="remote-access-code-box" data-testid="team-invite-url">
                {effectiveInviteUrl}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button
                  type="button"
                  data-testid="copy-team-invite-btn"
                  className="remote-access-action-btn is-primary"
                  style={{ padding: "7px 13px", fontSize: 12.5 }}
                  onClick={() => copyText("team-invite", effectiveInviteUrl)}
                >
                  {copiedKey === "team-invite"
                    ? text("✓ 已复制邀请链接", "✓ Invite link copied")
                    : text("复制邀请链接发给同事", "Copy invite link")}
                </button>
                {failed?.key === "team-invite" && <ManualCopy value={failed.value} />}
                <button
                  type="button"
                  data-testid="rotate-team-invite-btn"
                  className="remote-access-action-btn"
                  style={{ padding: "7px 12px", fontSize: 12.5 }}
                  disabled={teamHostingMutation.isPending}
                  onClick={() => teamHostingMutation.mutate({ invite_enabled: true, rotate_invite: true })}
                >
                  {text("重新生成邀请码", "Rotate code")}
                </button>
              </div>
            </div>
          ) : (
            <div style={{ padding: "13px 14px", borderRadius: 13, border: "1.5px dashed #d8daea", background: "#fafbfe", fontSize: 12.8, color: "#5b5e71" }}>
              {text("打开右上角开关，立即生成发给同事或朋友的专属注册链接。", "Turn on the switch above to generate an invite link for teammates.")}
            </div>
          )}

          {isSoloPersonalOnly ? <TeamSettingsCard /> : (
            <div className="im-proxy-summary-route" data-testid="remote-access-team-manage-link">
              <div className="im-proxy-summary-route-info">
                <span className="im-proxy-summary-route-label">{text("团队名称与成员管理", "Team settings & members")}</span>
                <span className="im-proxy-summary-route-detail">{text("已开启小团队协作，团队名称、成员角色与邀请链接统一在「团队与成员」管理。", "Team name, member roles, and invite links are managed under Team & members.")}</span>
              </div>
              <Link to="/settings/company" className="im-btn im-btn-muted">{text("前往团队与成员 →", "Manage team & members →")}</Link>
            </div>
          )}

          {/* Per-Assistant Visibility Quick Switch */}
          <div style={{ paddingTop: 4 }} data-testid="team-agent-visibility-list">
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
              {text("哪些已有助手对同事可见？", "Which assistants can teammates see?")}
            </div>
            <p style={{ margin: "0 0 10px", fontSize: 12.2, color: "#63677a", lineHeight: 1.5 }}>
              {text(
                "助手保持原有的可见范围。把某个数字员工设为「团队公开」，同事就能找它帮忙。",
                "Existing assistant visibility stays unchanged. Set a digital employee to Team Public so teammates can chat with it.",
              )}
            </p>

            <div className="remote-access-list">
              {ownedAgents.map((agent) => {
                const agentId = agent.agent_id;
                const isPa = agentId === personalBinding?.agent_id;
                const rawScope = (agent as { collaboration_scope?: ScopeOption }).collaboration_scope;
                const currentScope: ScopeOption =
                  rawScope === "team" || rawScope === "project" || rawScope === "owner_only"
                    ? rawScope
                    : "owner_only";
                const options: Array<{ key: ScopeOption; label: string }> = isPa
                  ? [
                      { key: "owner_only", label: text("私有（推荐）", "Private (recommended)") },
                      { key: "team", label: text("团队公开", "Team public") },
                    ]
                  : [
                      { key: "owner_only", label: text("私有", "Private") },
                      { key: "project", label: text("项目级", "Project") },
                      { key: "team", label: text("团队公开", "Team public") },
                    ];

                return (
                  <div
                    key={agentId}
                    className="remote-access-agent-row"
                    data-testid={`team-agent-row-${agentId}`}
                  >
                    <div className="remote-access-device-meta">
                      <div className="remote-access-device-name">
                        <span>{agent.display_name}</span>
                        {isPa && (
                          <span className="remote-access-badge">
                            {text("个人助手", "Personal assistant")}
                          </span>
                        )}
                      </div>
                    </div>
                    <div
                      className="remote-access-scope-pills"
                      role="group"
                      aria-label={`${agent.display_name} ${text("可见范围", "visibility")}`}
                    >
                      {options.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          data-testid={`agent-scope-${agentId}-${opt.key}`}
                          aria-pressed={currentScope === opt.key}
                          disabled={scopeMutation.isPending}
                          className={`remote-access-scope-pill${currentScope === opt.key ? " is-selected" : ""}`}
                          onClick={() =>
                            handleScopeClick(agentId, agent.display_name, currentScope, opt.key)
                          }
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {isSoloHostDesktop && (
          <section
            className="remote-access-card"
            style={{ gridColumn: "1 / -1" }}
            data-testid="remote-access-docker-export-card"
          >
            <div className="remote-access-card-head">
              <div>
                <h2>
                  {text(
                    "4. 升级为 7×24 独立团队服务器（Docker 迁移包）",
                    "4. Upgrade to a 7×24 standalone team server (Docker package)",
                  )}
                </h2>
                <p>
                  {text(
                    "当团队需要合上笔记本后依然 7×24 小时全天在线时，可一键导出开箱即用的 Docker 迁移包，100% 保留现有聊天记录、文件与图片附件、头像以及已受邀同事账号。",
                    "When you want your crew online 24/7 even after closing your laptop, export a ready-to-run Docker package preserving 100% of chats, files/images, avatars, and invited teammates.",
                  )}
                </p>
              </div>
              <button
                type="button"
                className="remote-access-action-btn is-primary"
                data-testid="remote-access-open-docker-export-btn"
                onClick={() => setDockerExportOpen(true)}
              >
                {text("导出 Docker 迁移包", "Export Docker package")}
              </button>
            </div>
          </section>
        )}
      </div>

      <SoloDockerExportDialog
        open={dockerExportOpen}
        onClose={() => setDockerExportOpen(false)}
        currentUsername={user?.username}
        soloNetwork={net}
      />

      {/* Scope-Widen Confirmation Modal */}
      {pendingScopeWiden && (
        <div className="remote-access-confirm-backdrop" data-testid="confirm-scope-widen-dialog">
          <div className="remote-access-confirm-card" role="dialog" aria-modal="true">
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>
              {text(
                `确认向团队开放「${pendingScopeWiden.agentName}」？`,
                `Share "${pendingScopeWiden.agentName}" with teammates?`,
              )}
            </h3>
            <p style={{ margin: 0, fontSize: 13.2, color: "#55586b", lineHeight: 1.55 }}>
              {pendingScopeWiden.nextScope === "team"
                ? text(
                    "设为「团队公开」后，通过邀请链接加入的同事将可以在通讯录发现该助手、发起对话或将它拉入群聊。你之前的私人私聊记录不会被公开。",
                    "Teammates who join via your invite link will be able to discover and chat with this assistant. Your private direct chat history remains private.",
                  )
                : text(
                    "设为「项目级」后，与该助手处于同一个私密群聊的同事可与之协作。",
                    "Teammates sharing a private group with this assistant will be able to collaborate with it.",
                  )}
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
              <button
                type="button"
                className="remote-access-action-btn"
                disabled={scopeMutation.isPending}
                onClick={() => setPendingScopeWiden(null)}
              >
                {text("取消", "Cancel")}
              </button>
              <button
                type="button"
                data-testid="confirm-scope-widen-submit"
                className="remote-access-action-btn is-primary"
                disabled={scopeMutation.isPending}
                onClick={() =>
                  scopeMutation.mutate({
                    agentId: pendingScopeWiden.agentId,
                    nextScope: pendingScopeWiden.nextScope,
                    confirmWiden: true,
                  })
                }
              >
                {scopeMutation.isPending
                  ? text("正在保存…", "Saving…")
                  : text("确认开放", "Confirm")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </section>
  );
}

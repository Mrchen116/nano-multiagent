import { LanEntry } from "../../../desktop/desktop-lan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ManualCopy, useClipboardWrite } from "../../../hooks/use-clipboard-write";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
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
  getSoloTeamHosting,
  listSoloDevices,
  revokeSoloDevice,
  type SoloPairingResponse,
} from "../../auth/auth-api";
import { useAuthStore } from "../../auth/auth-store";
import { openSoloTeamInviteDialog } from "../../team-invite/solo-team-invite-store";
import { renderSafeQrSvg } from "../agents/qr-svg";
import { SoloDockerExportDialog } from "./solo-docker-export-dialog";
import "./remote-access-page.css";

function formatPairingCountdown(totalSec: number): string {
  const clamped = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** Solo multi-device QR pairing, remote access switches, and 7x24 Docker export (`/settings/remote-access`). */
export function RemoteAccessPage() {
  useTranslation();
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const isMobile = useIsMobile();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const { isSoloHostDesktop, isSoloOwnerSession } = useSoloWorkspaceState();

  const [activePairing, setActivePairing] = useState<SoloPairingResponse | null>(null);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [nodeMethodTab, setNodeMethodTab] = useState<"desktop" | "cli">("cli");
  const { copyText, copiedKey, failed, reset } = useClipboardWrite();
  const [actionError, setActionError] = useState<string | null>(null);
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
      setNowSec(Math.floor(Date.now() / 1000));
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

  const inviteState = teamHostingQuery.data;

  const isPairingOriginStale = Boolean(
    activePairing && activePairing.share_origin !== activeShareOrigin,
  );
  const isPairingExpired = Boolean(
    activePairing && nowSec >= activePairing.expires_at,
  );
  const isPairingInvalid = isPairingOriginStale || isPairingExpired;
  const pairingRemainingSec = activePairing
    ? Math.max(0, activePairing.expires_at - nowSec)
    : 0;

  useEffect(() => {
    if (!activePairing || isPairingInvalid) return;
    const syncNow = () => setNowSec(Math.floor(Date.now() / 1000));
    syncNow();
    const timer = window.setInterval(syncNow, 1000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncNow();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [activePairing, isPairingInvalid]);

  function copyActivePairingText(key: string, value: string) {
    if (!activePairing) return;
    const nowMs = Date.now();
    if (
      nowMs >= activePairing.expires_at * 1000 ||
      activePairing.share_origin !== activeShareOrigin
    ) {
      setNowSec(Math.floor(nowMs / 1000));
      return;
    }
    void copyText(key, value);
  }

  useLayoutEffect(reset, [
    reset,
    user?.id,
    isSoloOwnerSession,
    activeShareOrigin,
    activePairing,
    isPairingInvalid,
    nodeMethodTab,
    dockerExportOpen,
  ]);

  if (!isSoloOwnerSession) {
    return (
      <section className="remote-access-scroll" data-testid="remote-access-scroll">
        <div className="remote-access-page" data-testid="remote-access-forbidden">
          <div className="remote-access-card">
            <h2>{text("仅限本机空间主人管理", "Host workspace owner only")}</h2>
            <p>{text("只有这台本机团队的主人可以管理多设备配对与对外连接设置。", "Only the owner of this hosted local crew can manage device pairing and remote access.")}</p>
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
        <Link to="/me" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--im-action)", textDecoration: "underline", textUnderlineOffset: 3 }}>
          ← {text("返回我的", "Back")}
        </Link>
      )}

      <header className="remote-access-header">
        <div>
          <span className="remote-access-kicker">✦ {text("本机做主 · 免服务器", "Host from this machine")}</span>
          <h1>{text("多设备与远程连接", "Multi-device & remote")}</h1>
          <p>
            {text(
              "管理对外访问入口、免密连接你的手机与其他节点，或导出 7×24 Docker 迁移包。",
              "Manage remote access switches, pair your phone or other nodes, or export a 24/7 Docker migration bundle.",
            )}
          </p>
        </div>
      </header>

      {/* Compact Small-Team Invite Status Strip */}
      <section
        className="remote-access-card"
        data-testid="remote-access-team-strip"
        style={{ padding: "14px 18px" }}
      >
        <div className="remote-access-card-head" style={{ alignItems: "center" }}>
          <div>
            <h2 style={{ fontSize: 14.5 }}>
              {inviteState?.invite_enabled
                ? text("小团队邀请 · 已开启", "Team invitations · Active")
                : text("小团队邀请 · 未开启", "Team invitations · Off")}
            </h2>
            <p style={{ marginTop: 3 }}>
              {inviteState?.invite_enabled
                ? text(
                    `${user?.team?.name || "本机团队"}（${user?.team?.active_member_count ?? 1} 位成员）· 可在邀请弹窗中复制、重新生成或关闭链接。`,
                    `${user?.team?.name || "Local crew"} (${user?.team?.active_member_count ?? 1} ${(user?.team?.active_member_count ?? 1) === 1 ? "member" : "members"}) — copy, regenerate, or disable invites anytime.`,
                  )
                : text(
                    "通过左上角团队切换器、左侧栏「邀请」或此处快速生成邀请链接。",
                    "Invite teammates anytime from the workspace switcher, sidebar Invite icon, or here.",
                  )}
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            {inviteState?.invite_enabled && (
              <Link to="/settings/company" className="remote-access-action-btn">
                {text("团队与成员 →", "Team & members →")}
              </Link>
            )}
            <button
              type="button"
              className="remote-access-action-btn is-primary"
              data-testid="remote-access-manage-invite-btn"
              onClick={() => openSoloTeamInviteDialog()}
            >
              {text("管理邀请", "Manage invites")}
            </button>
          </div>
        </div>
      </section>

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
                  <span>{text("局域网访问", "Local network access")}</span>
                  {net?.lan_enabled && (
                    <span className="remote-access-badge is-green">{text("已开启", "Enabled")}</span>
                  )}
                </div>
                <p className="remote-access-toggle-desc">
                  {text(
                    "无需安装任何额外软件，适合同一局域网下的手机、电脑和其他节点直连。",
                    "Zero extra software needed — connect devices and nodes on the same local network.",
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
                <span className="remote-access-badge is-amber" data-testid="pairing-ttl-badge">
                  {isPairingOriginStale
                    ? text("地址已变更 · 已失效", "Address changed · Invalid")
                    : isPairingExpired
                      ? text("已过期 · 请重新生成", "Expired · Regenerate")
                      : text(
                          `一次性 · 剩余 ${formatPairingCountdown(pairingRemainingSec)}`,
                          `Single-use · ${formatPairingCountdown(pairingRemainingSec)} left`,
                        )}
                </span>
              </div>

              {isPairingInvalid ? (
                <div
                  className="remote-access-hint-box"
                  role="status"
                  data-testid="pairing-invalid-banner"
                >
                  <span>
                    {isPairingOriginStale
                      ? text(
                          `当前对外访问地址已变更为 ${activeShareOrigin}（原配对码绑定地址 ${activePairing.share_origin}），旧二维码和配对链接已失效，请重新生成。`,
                          `Active access address changed to ${activeShareOrigin} (issued for ${activePairing.share_origin}). This QR code and pairing link are no longer valid — please regenerate.`,
                        )
                      : text(
                          "该一次性配对码已超过 10 分钟有效期并失效，请重新生成新的配对码。",
                          "This one-time pairing code has expired (10-minute limit). Generate a new pairing code to continue.",
                        )}
                  </span>
                  <button
                    type="button"
                    data-testid="regenerate-pairing-btn"
                    className="remote-access-action-btn is-primary"
                    disabled={!activeShareOrigin || pairingMutation.isPending}
                    onClick={() => pairingMutation.mutate(activePairing.kind)}
                  >
                    {text("重新生成配对码", "Regenerate pairing code")}
                  </button>
                </div>
              ) : (
                <>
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
                          onClick={() => copyActivePairingText("pair-url", activePairing.pair_url)}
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
                          onClick={() => copyActivePairingText("pair-code", activePairing.code)}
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
                            onClick={() => copyActivePairingText("cli-cmd", activePairing.cli_command ?? "")}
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
                            data-testid="copy-desktop-dl-btn"
                            className="remote-access-action-btn"
                            style={{ marginTop: 8, padding: "6px 11px", fontSize: 12 }}
                            onClick={() => copyActivePairingText("desktop-dl", activePairing.desktop_deep_link ?? "")}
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
                </>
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

        {isSoloHostDesktop && (
          <section
            className="remote-access-card"
            data-testid="remote-access-docker-export-card"
          >
            <div className="remote-access-card-head">
              <div>
                <h2>
                  {text(
                    "3. 升级为 7×24 独立团队服务器（Docker 迁移包）",
                    "3. Upgrade to a 7×24 standalone team server (Docker package)",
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
    </div>
    </section>
  );
}

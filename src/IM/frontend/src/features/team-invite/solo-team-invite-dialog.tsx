import { Check, Copy, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { ManualCopy, useClipboardWrite } from "../../hooks/use-clipboard-write";
import { useTranslation } from "../../i18n";
import { useAuthStore } from "../auth/auth-store";
import { colorForAgentSeed, foregroundForAvatar } from "../chat/components/avatar";
import { isImeComposing } from "../chat/ime-guard";
import { renderTextQrSvg } from "../settings/agents/qr-svg";
import {
  closeSoloTeamInviteDialog,
  useSoloTeamInviteModal,
} from "./solo-team-invite-store";
import {
  buildInviteShareMessage,
  buildSoloInviteUrl,
  resolveChannelShareOrigin,
  useSoloTeamInvite,
  type InviteNetworkChannel,
  type ScopeOption,
} from "./use-solo-team-invite";
import "./solo-team-invite-dialog.css";

export interface SoloTeamInviteDialogProps {
  open: boolean;
  contextAgentId?: string | null;
  onClose: () => void;
}

function scopeLabel(scope: ScopeOption, zh: boolean): string {
  if (scope === "team") return zh ? "已团队公开" : "Team public";
  if (scope === "project") return zh ? "当前：项目级" : "Current: Project";
  return zh ? "当前：私有" : "Current: Private";
}

function shortScopeLabel(scope: ScopeOption, zh: boolean): string {
  if (scope === "project") return zh ? "项目级" : "Project";
  return zh ? "私有" : "Private";
}

/** Unified lightweight Solo-to-Team 1-click invite and contextual digital employee share modal. */
export function SoloTeamInviteDialog({
  open,
  contextAgentId = null,
  onClose,
}: SoloTeamInviteDialogProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const savedTeamName = user?.team?.name?.trim() || "";

  const invite = useSoloTeamInvite(open, zh);
  const { copyText, copiedKey, failed, reset: resetClipboard } = useClipboardWrite();

  const [draftTeamName, setDraftTeamName] = useState(savedTeamName);
  const [upgradeIds, setUpgradeIds] = useState<string[]>([]);
  const [channelOverride, setChannelOverride] = useState<InviteNetworkChannel | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [showRemoteAlternatives, setShowRemoteAlternatives] = useState(false);
  const [confirmCloseInvite, setConfirmCloseInvite] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const savedTeamNameRef = useRef(savedTeamName);
  savedTeamNameRef.current = savedTeamName;
  const teamNameTouchedRef = useRef(false);
  const preselectedKeyRef = useRef<string | null>(null);
  const clearErrorRef = useRef(invite.clearError);
  clearErrorRef.current = invite.clearError;

  // Reset transient modal state only when opening or switching contextual agent (never on savedTeamName updates).
  useEffect(() => {
    if (!open) {
      preselectedKeyRef.current = null;
      return;
    }
    teamNameTouchedRef.current = false;
    preselectedKeyRef.current = null;
    setDraftTeamName(savedTeamNameRef.current);
    setUpgradeIds([]);
    setChannelOverride(null);
    setShowQr(false);
    setShowRemoteAlternatives(false);
    setConfirmCloseInvite(false);
    setStatusBanner(null);
    resetClipboard();
    clearErrorRef.current();
  }, [open, contextAgentId, resetClipboard]);

  // Sync saved team name only when untouched (e.g. initial async profile hydration) without resetting channel/QR/clipboard.
  useEffect(() => {
    if (!open || teamNameTouchedRef.current) return;
    setDraftTeamName(savedTeamName);
  }, [open, savedTeamName]);

  // Pre-select the contextual digital employee once fresh non-pending agent & PA data settle.
  useEffect(() => {
    if (!open || !invite.agentsReady) return;
    const sessionKey = contextAgentId ?? "__general__";
    if (preselectedKeyRef.current === sessionKey) return;
    preselectedKeyRef.current = sessionKey;
    if (!contextAgentId) {
      setUpgradeIds([]);
      return;
    }
    const target = invite.digitalEmployees.find((item) => item.agentId === contextAgentId);
    if (target && target.scope !== "team" && !target.nodeOffline) {
      setUpgradeIds([contextAgentId]);
    } else {
      setUpgradeIds([]);
    }
  }, [open, contextAgentId, invite.agentsReady, invite.digitalEmployees]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape" && !invite.busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, invite.busy, onClose]);

  useEffect(() => {
    if (!statusBanner) return;
    const timer = window.setTimeout(() => setStatusBanner(null), 2600);
    return () => window.clearTimeout(timer);
  }, [statusBanner]);

  const preferredChannel: InviteNetworkChannel = useMemo(() => {
    if (channelOverride) return channelOverride;
    return invite.tailscaleAvailable ? "tailscale" : "lan";
  }, [channelOverride, invite.tailscaleAvailable]);

  const resolvedOrigin = useMemo(
    () =>
      resolveChannelShareOrigin(
        invite.network,
        invite.isSoloHostDesktop ? (channelOverride ?? null) : null,
        invite.isSoloHostDesktop,
      ),
    [channelOverride, invite.isSoloHostDesktop, invite.network],
  );

  const inviteEnabled = Boolean(invite.hosting?.invite_enabled && invite.hosting?.invite_code);
  const inviteReady = inviteEnabled && Boolean(resolvedOrigin.origin);
  const networkPausedRecovery = inviteEnabled && !resolvedOrigin.origin;

  const contextAgent = useMemo(
    () =>
      contextAgentId
        ? invite.digitalEmployees.find((item) => item.agentId === contextAgentId) ?? null
        : null,
    [contextAgentId, invite.digitalEmployees],
  );

  const effectiveTeamName = draftTeamName.trim() || savedTeamName || text("我的团队", "My team");
  const teamNameDirty = Boolean(draftTeamName.trim() && draftTeamName.trim() !== savedTeamName);
  const pendingUpgrades = upgradeIds.filter((id) => {
    const item = invite.digitalEmployees.find((d) => d.agentId === id);
    return Boolean(item && item.scope !== "team" && !item.nodeOffline);
  });
  const hasPrivateWiden = pendingUpgrades.some((id) => {
    const item = invite.digitalEmployees.find((d) => d.agentId === id);
    return item?.scope === "owner_only";
  });

  const liveInviteUrl = useMemo(
    () => buildSoloInviteUrl(resolvedOrigin.origin, invite.hosting?.invite_code, contextAgentId, effectiveTeamName),
    [contextAgentId, effectiveTeamName, invite.hosting?.invite_code, resolvedOrigin.origin],
  );

  const liveInviteMessage = useMemo(() => {
    if (!liveInviteUrl) return null;
    const publicNames = invite.digitalEmployees
      .filter((item) => item.scope === "team" || pendingUpgrades.includes(item.agentId))
      .map((item) => item.displayName);
    return buildInviteShareMessage({
      teamName: effectiveTeamName,
      inviteUrl: liveInviteUrl,
      contextAgentName: contextAgent?.displayName ?? null,
      publicAgentNames: publicNames,
      zh,
    });
  }, [contextAgent?.displayName, effectiveTeamName, invite.digitalEmployees, liveInviteUrl, pendingUpgrades, zh]);

  const qrElement = useMemo(
    () =>
      showQr && liveInviteUrl
        ? renderTextQrSvg(liveInviteUrl, zh ? "邀请二维码" : "Invite QR code", 132)
        : null,
    [liveInviteUrl, showQr, zh],
  );

  if (!open) return null;

  function toggleUpgrade(agentId: string) {
    setUpgradeIds((current) =>
      current.includes(agentId) ? current.filter((id) => id !== agentId) : [...current, agentId],
    );
    resetClipboard();
  }

  async function handlePrimarySubmit() {
    resetClipboard();
    setConfirmCloseInvite(false);

    // Fast path: already enabled, reachable, no pending team-name or agent-scope persistence.
    if (inviteReady && !teamNameDirty && pendingUpgrades.length === 0 && liveInviteMessage) {
      await copyText("invite-info", liveInviteMessage);
      return;
    }

    const result = await invite.runPrimaryAction({
      draftTeamName,
      preferredChannel,
      upgradeAgentIds: pendingUpgrades,
      contextAgentId,
      onAgentUpgraded: (id) => {
        setUpgradeIds((current) => current.filter((item) => item !== id));
      },
    });
    if (!result) return;
    teamNameTouchedRef.current = false;
    setDraftTeamName(result.teamName);

    const finalMessage = buildInviteShareMessage({
      teamName: result.teamName,
      inviteUrl: result.inviteUrl,
      contextAgentName: contextAgent?.displayName ?? null,
      publicAgentNames: result.publicAgentNames,
      zh,
    });
    await copyText("invite-info", finalMessage);
  }

  async function handleRotateInvite() {
    resetClipboard();
    setConfirmCloseInvite(false);
    const updated = await invite.rotateInvite();
    if (updated) {
      setStatusBanner(text("已重新生成邀请链接，旧链接已失效", "New invite link generated; previous link invalidated"));
    }
  }

  async function handleDisableInvite() {
    resetClipboard();
    setConfirmCloseInvite(false);
    const updated = await invite.disableInvite();
    if (updated) {
      setShowQr(false);
      setStatusBanner(text("已关闭新成员邀请，现有成员与群聊不受影响", "New invitations disabled; existing members stay active"));
    }
  }

  function openRemoteAccessPage() {
    onClose();
    navigate("/settings/remote-access");
  }

  const primaryButtonLabel = (() => {
    if (invite.busy && invite.busyStep) return invite.busyStep;
    if (inviteReady) {
      if (pendingUpgrades.length > 0 || teamNameDirty) {
        return text("保存并复制邀请信息", "Save & copy invitation");
      }
      if (copiedKey === "invite-info") {
        return text("已复制邀请信息", "Invitation copied");
      }
      return text("复制邀请信息", "Copy invitation");
    }
    if (networkPausedRecovery) {
      return text("开启网络并复制邀请信息", "Enable access & copy invitation");
    }
    if (!invite.tailscaleAvailable && invite.isSoloHostDesktop) {
      return pendingUpgrades.length > 0
        ? text("设为团队公开并复制局域网邀请信息", "Publish & copy LAN invitation")
        : text("开启并复制局域网邀请信息", "Enable & copy LAN invitation");
    }
    return pendingUpgrades.length > 0
      ? text("设为团队公开并复制邀请信息", "Publish & copy invitation")
      : text("开启并复制邀请信息", "Enable & copy invitation");
  })();

  return createPortal(
    <div
      className="solo-invite-overlay"
      data-testid="solo-team-invite-dialog"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !invite.busy) onClose();
      }}
    >
      {statusBanner && (
        <div className="solo-invite-top-banner" role="status" data-testid="solo-invite-status-banner">
          {statusBanner}
        </div>
      )}
      <div
        className="solo-invite-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="solo-invite-dialog-title"
      >
        <div className="solo-invite-head">
          <div>
            <h2 id="solo-invite-dialog-title">
              {contextAgent
                ? text(`分享「${contextAgent.displayName}」给同事`, `Share "${contextAgent.displayName}"`)
                : text("邀请同事", "Invite teammates")}
            </h2>
            <p className="solo-invite-subtitle">
              {contextAgent
                ? text(
                    `同事加入后将直接打开与该助手的对话。你的私人聊天与个人助手「${invite.personalAgentName}」默认仅自己可见。`,
                    `Teammates open a direct chat with this assistant after joining. Your private chats and personal assistant stay private.`,
                  )
                : text(
                    `生成链接邀请同事加入当前空间。你的私人聊天与个人助手「${invite.personalAgentName}」默认仅自己可见。`,
                    "Generate a link to invite teammates. Your private chats and personal assistant stay private by default.",
                  )}
            </p>
          </div>
          <button
            type="button"
            className="solo-invite-close"
            disabled={invite.busy}
            aria-label={text("关闭", "Close")}
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>

        <div className="solo-invite-field">
          <label htmlFor="solo-invite-team-name">{text("团队名称", "Team name")}</label>
          <input
            id="solo-invite-team-name"
            type="text"
            className="solo-invite-input"
            value={draftTeamName}
            disabled={invite.busy}
            placeholder={text("给团队起个名字", "Name your team")}
            onChange={(event) => {
              teamNameTouchedRef.current = true;
              setDraftTeamName(event.target.value);
              resetClipboard();
            }}
          />
        </div>

        {invite.digitalEmployees.length > 0 && (
          <div className="solo-invite-agents" data-testid="solo-invite-agents-section">
            <div className="solo-invite-agents-header">
              <span>{text("设为团队公开（同事加入即可直接使用）", "Make team public (ready on join)")}</span>
              <small>{text("未勾选保持原权限不动", "Unchecked stays unchanged")}</small>
            </div>
            <div className="solo-invite-agent-list">
              {invite.digitalEmployees.map((agent) => {
                const alreadyTeam = agent.scope === "team";
                const checked = !alreadyTeam && pendingUpgrades.includes(agent.agentId);
                const bg = colorForAgentSeed(agent.displayName);
                const fg = foregroundForAvatar(bg);
                const mark = Array.from(agent.displayName).slice(0, 1).join("");

                if (alreadyTeam) {
                  return (
                    <div
                      key={agent.agentId}
                      className="solo-invite-agent-row is-already-public"
                      data-testid={`solo-invite-agent-${agent.agentId}`}
                    >
                      <div className="solo-invite-agent-meta">
                        <span className="solo-invite-avatar" style={{ background: bg, color: fg }} aria-hidden="true">
                          {mark}
                        </span>
                        <div className="solo-invite-agent-copy">
                          <strong>{agent.displayName}</strong>
                          {agent.subtitle && <span>{agent.subtitle}</span>}
                        </div>
                      </div>
                      <span className="solo-invite-badge is-green">{scopeLabel(agent.scope, zh)}</span>
                    </div>
                  );
                }

                return (
                  <label
                    key={agent.agentId}
                    className={`solo-invite-agent-row${checked ? " is-checked" : ""}${agent.nodeOffline ? " is-offline" : ""}`}
                    data-testid={`solo-invite-agent-${agent.agentId}`}
                  >
                    <div className="solo-invite-agent-meta">
                      <span className="solo-invite-avatar" style={{ background: bg, color: fg }} aria-hidden="true">
                        {mark}
                      </span>
                      <div className="solo-invite-agent-copy">
                        <strong>{agent.displayName}</strong>
                        {agent.subtitle && <span>{agent.subtitle}</span>}
                      </div>
                    </div>
                    <div className="solo-invite-agent-actions">
                      {agent.nodeOffline ? (
                        <span className="solo-invite-badge is-muted">
                          {text("节点离线", "Node offline")}
                        </span>
                      ) : checked ? (
                        <span className="solo-invite-badge is-upgrade">
                          {`${shortScopeLabel(agent.scope, zh)} → ${text("团队公开", "Team public")}`}
                        </span>
                      ) : (
                        <span className={`solo-invite-badge ${agent.scope === "project" ? "is-project" : "is-muted"}`}>
                          {scopeLabel(agent.scope, zh)}
                        </span>
                      )}
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={invite.busy || agent.nodeOffline}
                        aria-label={`${agent.displayName} ${text("设为团队公开", "make team public")}`}
                        onChange={() => toggleUpgrade(agent.agentId)}
                      />
                    </div>
                  </label>
                );
              })}
            </div>
            {hasPrivateWiden && (
              <div className="solo-invite-widen-notice" role="note" data-testid="solo-invite-widen-notice">
                {text(
                  "设为团队公开后，所选私有助手的记忆、工作区与工作记录将对团队成员可见；你的私人聊天与个人助手仍仅自己可见。",
                  "Making a private assistant team-public exposes its memory, workspace, and work activity to teammates. Your private chats and personal assistant remain private.",
                )}
              </div>
            )}
            <p className="solo-invite-footnote">
              {text("如需收紧权限或设为项目级，请前往对应智能体配置页调整。", "To tighten visibility or switch to Project scope, edit the assistant in Agent Settings.")}
            </p>
          </div>
        )}

        <div className="solo-invite-footer">
          {invite.error && (
            <div className="solo-invite-error" role="alert" data-testid="solo-invite-error">
              <span>{invite.error}</span>
              <button
                type="button"
                className="solo-invite-retry-btn"
                disabled={invite.busy}
                onClick={() => void handlePrimarySubmit()}
              >
                {text("重试", "Retry")}
              </button>
            </div>
          )}

          {inviteReady && liveInviteMessage ? (
            <>
              <div className="solo-invite-ready-bar">
                <span className="solo-invite-ready-status">
                  {resolvedOrigin.activeChannel === "lan"
                    ? text("局域网邀请已启用", "Local network invitation active")
                    : resolvedOrigin.activeChannel === "tailscale"
                      ? text("Tailscale HTTPS 邀请已启用", "Tailscale HTTPS invitation active")
                      : text("团队邀请已启用", "Team invitation active")}
                </span>
                <button
                  type="button"
                  className="solo-invite-link-btn"
                  data-testid="solo-invite-toggle-qr"
                  onClick={() => setShowQr((value) => !value)}
                >
                  {showQr ? text("隐藏二维码", "Hide QR code") : text("显示二维码", "Show QR code")}
                </button>
              </div>

              <div className="solo-invite-message-box" data-testid="solo-invite-message-preview">
                {liveInviteMessage}
              </div>

              {showQr && qrElement && (
                <div className="solo-invite-qr-card" data-testid="solo-invite-qr-card">
                  <div className="solo-invite-qr-svg">{qrElement}</div>
                  <p>
                    {contextAgent
                      ? text(
                          `面对面扫码即可加入「${effectiveTeamName}」并打开「${contextAgent.displayName}」。`,
                          `Scan to join "${effectiveTeamName}" and chat with "${contextAgent.displayName}".`,
                        )
                      : text(
                          `面对面扫码即可加入「${effectiveTeamName}」。`,
                          `Scan to join "${effectiveTeamName}".`,
                        )}
                  </p>
                </div>
              )}

              {failed && (
                <div className="solo-invite-manual-copy" data-testid="solo-invite-manual-copy">
                  <ManualCopy value={failed.value} />
                </div>
              )}

              <button
                type="button"
                className="solo-invite-primary-btn"
                data-testid="solo-invite-primary-btn"
                disabled={invite.busy}
                onClick={() => void handlePrimarySubmit()}
              >
                {copiedKey === "invite-info" && !teamNameDirty && pendingUpgrades.length === 0 ? (
                  <Check size={15} aria-hidden="true" />
                ) : (
                  <Copy size={15} aria-hidden="true" />
                )}
                <span>{primaryButtonLabel}</span>
              </button>

              <div className="solo-invite-manage-row" data-testid="solo-invite-lifecycle-row">
                <div className="solo-invite-manage-left">
                  <button
                    type="button"
                    className="solo-invite-muted-btn"
                    data-testid="solo-invite-rotate-btn"
                    disabled={invite.busy}
                    onClick={() => void handleRotateInvite()}
                  >
                    {text("重新生成链接", "Regenerate link")}
                  </button>
                  {confirmCloseInvite ? (
                    <span className="solo-invite-confirm-disable">
                      <span>{text("确认关闭？", "Disable?")}</span>
                      <button
                        type="button"
                        className="solo-invite-danger-btn is-strong"
                        data-testid="solo-invite-confirm-disable-btn"
                        disabled={invite.busy}
                        onClick={() => void handleDisableInvite()}
                      >
                        {text("确认", "Confirm")}
                      </button>
                      <button
                        type="button"
                        className="solo-invite-muted-btn"
                        disabled={invite.busy}
                        onClick={() => setConfirmCloseInvite(false)}
                      >
                        {text("取消", "Cancel")}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="solo-invite-danger-btn"
                      data-testid="solo-invite-disable-btn"
                      disabled={invite.busy}
                      onClick={() => setConfirmCloseInvite(true)}
                    >
                      {text("关闭邀请", "Disable invite")}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="solo-invite-muted-btn"
                  onClick={openRemoteAccessPage}
                >
                  {text("网络与多设备 →", "Network & devices →")}
                </button>
              </div>
            </>
          ) : (
            <>
              {networkPausedRecovery && (
                <div className="solo-invite-widen-notice" role="status" data-testid="solo-invite-network-paused-notice">
                  {text(
                    "小团队邀请已开启，但对外连接入口当前已关闭。选择连接方式后即可重新生成可用邀请链接。",
                    "Team invitations are enabled, but network access is currently off. Choose a connection method below to restore a reachable link.",
                  )}
                </div>
              )}

              {invite.isSoloHostDesktop && (
                invite.tailscaleAvailable ? (
                  <div className="solo-invite-network-row">
                    <span className="solo-invite-network-label">{text("连接方式", "Connection")}</span>
                    <div
                      className="solo-invite-seg-group"
                      role="radiogroup"
                      aria-label={text("连接方式", "Connection")}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={preferredChannel === "tailscale"}
                        className={`solo-invite-seg-btn${preferredChannel === "tailscale" ? " is-active" : ""}`}
                        disabled={invite.busy}
                        onClick={() => setChannelOverride("tailscale")}
                      >
                        {text("Tailscale 跨网", "Tailscale")}
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={preferredChannel === "lan"}
                        className={`solo-invite-seg-btn${preferredChannel === "lan" ? " is-active" : ""}`}
                        disabled={invite.busy}
                        onClick={() => setChannelOverride("lan")}
                      >
                        {text("局域网", "Local network")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="solo-invite-lan-block">
                    <div className="solo-invite-network-row">
                      <span className="solo-invite-lan-label">
                        <strong>{text("连接方式", "Connection")}</strong>
                        <span>{text("局域网（同一内网直连）", "Local network (same LAN)")}</span>
                      </span>
                      <button
                        type="button"
                        className="solo-invite-link-btn"
                        data-testid="solo-invite-cross-network-toggle"
                        onClick={() => setShowRemoteAlternatives((value) => !value)}
                      >
                        {showRemoteAlternatives
                          ? text("收起", "Hide")
                          : text("需要跨网访问？", "Need cross-network?")}
                      </button>
                    </div>
                    {showRemoteAlternatives && (
                      <div className="solo-invite-cross-network-panel" data-testid="solo-invite-cross-network-panel">
                        <div>
                          • {text("安装免费 Tailscale，即可免服务器跨网直连。", "Install free Tailscale for server-less cross-network access.")}
                        </div>
                        <div>
                          • {text("或前往 ", "Or open ")}
                          <button type="button" className="solo-invite-link-btn" onClick={openRemoteAccessPage}>
                            {text("多设备与远程连接", "Multi-device & remote")}
                          </button>
                          {text(" 导出 7×24 Docker 迁移包。", " to export a 24/7 Docker migration bundle.")}
                        </div>
                      </div>
                    )}
                  </div>
                )
              )}

              <button
                type="button"
                className="solo-invite-primary-btn"
                data-testid="solo-invite-primary-btn"
                disabled={invite.busy}
                onClick={() => void handlePrimarySubmit()}
              >
                <span>{primaryButtonLabel}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Single AppShell-mounted host rendering the global Solo-to-Team invite dialog. */
export function SoloTeamInviteModalHost() {
  const modal = useSoloTeamInviteModal();
  return (
    <SoloTeamInviteDialog
      open={modal.open}
      contextAgentId={modal.agentId}
      onClose={closeSoloTeamInviteDialog}
    />
  );
}

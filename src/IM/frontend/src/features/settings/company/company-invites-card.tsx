import { FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Link2, Plus, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import type { InviteCodeItem } from "@nano/product-contracts/im-identity-http";

import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { copyText } from "../../../clipboard";
import { claimProtectedInvite, createInvite, listInvites, listProtectedInvites, revokeInvite, revokeProtectedInvite } from "../../auth/auth-api";
import { DEFAULT_AUTH_CONFIG, useAuthConfig } from "../../auth/use-auth-config";

function isLoopbackInviteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return rawUrl.includes("127.0.0.1") || rawUrl.includes("localhost");
  }
}

const EXPIRY_PRESETS: ReadonlyArray<{ hours: number | null; zh: string; en: string }> = [
  { hours: null, zh: "长期有效", en: "Never expires" },
  { hours: 168, zh: "7 天", en: "7 days" },
  { hours: 24, zh: "24 小时", en: "24 hours" },
  { hours: 1, zh: "1 小时", en: "1 hour" },
];

const MAX_USES_PRESETS: ReadonlyArray<{ maxUses: number | null; zh: string; en: string }> = [
  { maxUses: null, zh: "不限人数", en: "Unlimited" },
  { maxUses: 1, zh: "1 人（一次性）", en: "1 person (one-time)" },
  { maxUses: 5, zh: "5 人", en: "5 people" },
  { maxUses: 20, zh: "20 人", en: "20 people" },
];

function formatExpiryMeta(expiresAt: string | null, zh: boolean): string {
  if (!expiresAt) return zh ? "长期有效" : "Never expires";
  const remainingMs = Date.parse(expiresAt) - Date.now();
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return zh ? "已到期" : "Expired";
  }
  const hours = Math.ceil(remainingMs / 3_600_000);
  if (hours >= 48) {
    const days = Math.ceil(hours / 24);
    return zh ? `${days} 天内有效` : `Expires in ${days}d`;
  }
  return zh ? `${Math.max(1, hours)} 小时内有效` : `Expires in ${Math.max(1, hours)}h`;
}

function formatUsageMeta(item: Pick<InviteCodeItem,"max_uses"|"use_count">, zh: boolean): string {
  if (item.max_uses != null) {
    return zh
      ? `已加入 ${item.use_count}/${item.max_uses} 人`
      : `${item.use_count}/${item.max_uses} joined`;
  }
  return item.use_count > 0
    ? zh
      ? `不限人数 · 已加入 ${item.use_count} 人`
      : `Unlimited · ${item.use_count} joined`
    : zh
      ? "不限人数"
      : "Unlimited people";
}

/** Frictionless 1-click team invite link card with optional preset restrictions. */
export function CompanyInvitesCard() {
  const { t } = useTranslation();
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const { isSoloInstance, isSoloOwnerSession } = useSoloWorkspaceState();
  const client = useQueryClient();
  const { config } = useAuthConfig();
  const mode = (config ?? DEFAULT_AUTH_CONFIG).registration_mode;

  const [showCustomBuilder, setShowCustomBuilder] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [expiresHours, setExpiresHours] = useState<number | null>(168);
  const [maxUses, setMaxUses] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const invitesQuery = useQuery({
    queryKey: ["company", "invites"],
    queryFn: listInvites,
    retry: false,
  });

  const protectedQuery = useQuery({
    queryKey: ["company", "protected-invites"],
    queryFn: listProtectedInvites,
    retry: false,
  });

  // Only metadata belongs in the query cache. Keep a claimed link local to this explicit gesture.
  const [protectedBusy, setProtectedBusy] = useState(false);
  async function handleProtected(id: string, action: "claim" | "revoke") {
    setProtectedBusy(true);
    setError(null);
    try {
      if (action === "claim") {
        const { invite_url } = await claimProtectedInvite(id);
        if (!await copyInviteText(id, invite_url, true)) {
          setError(text("未能复制，请检查剪贴板权限或网络设置。", "Check clipboard permissions or network settings and try again."));
        }
      } else {
        await revokeProtectedInvite(id);
      }
    } catch {
      setError(text("邀请状态或权限已改变，请核对最新列表。", "Check the latest invitation status and your access."));
    } finally {
      await protectedQuery.refetch();
      setProtectedBusy(false);
    }
  }

  function markCopied(key: string) {
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2400);
  }

  async function copyInviteText(key: string, value: string, checkLoopbackUrl: boolean): Promise<boolean> {
    if (checkLoopbackUrl && isSoloInstance && isLoopbackInviteUrl(value)) {
      setError(
        text(
          "当前仅开启了本机访问，无法分享 127.0.0.1 链接。请先开启局域网访问或 Tailscale HTTPS。",
          "Only local loopback access is enabled. Enable LAN or Tailscale HTTPS before sharing an invite link.",
        ),
      );
      return false;
    }
    setError(null);
    const ok = await copyText(value);
    if (ok) markCopied(key);
    return ok;
  }

  function prependInviteToCache(created: InviteCodeItem) {
    client.setQueryData<{ invites: InviteCodeItem[] }>(["company", "invites"], (prev) => ({
      invites: [created, ...(prev?.invites ?? []).filter((item) => item.id !== created.id)],
    }));
  }

  const quickCreateMutation = useMutation({
    mutationFn: async (rotateFromId?: string) => {
      if (rotateFromId) {
        await revokeInvite(rotateFromId);
      }
      return createInvite({});
    },
    async onSuccess(created) {
      setError(null);
      prependInviteToCache(created);
      await copyInviteText(`url:${created.id}`, created.invite_url, true);
      await client.invalidateQueries({ queryKey: ["company", "invites"] });
    },
    onError() {
      setError(t("company.updateFailed"));
    },
  });

  const customCreateMutation = useMutation({
    mutationFn: () =>
      createInvite({
        note: note.trim() || undefined,
        max_uses: maxUses,
        expires_in_hours: expiresHours,
      }),
    async onSuccess(created) {
      setShowCustomBuilder(false);
      setNote("");
      setMaxUses(null);
      setExpiresHours(168);
      setError(null);
      prependInviteToCache(created);
      await copyInviteText(`url:${created.id}`, created.invite_url, true);
      await client.invalidateQueries({ queryKey: ["company", "invites"] });
    },
    onError() {
      setError(t("company.updateFailed"));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => revokeInvite(id),
    async onSuccess() {
      setError(null);
      await client.invalidateQueries({ queryKey: ["company", "invites"] });
    },
    onError() {
      setError(t("company.updateFailed"));
    },
  });

  function handleCustomSubmit(event: FormEvent) {
    event.preventDefault();
    customCreateMutation.mutate();
  }

  const invites = invitesQuery.data?.invites ?? [];
  const activeInvites = invites.filter((item) => item.status === "active");
  const inactiveInvites = invites.filter((item) => item.status !== "active");

  const primaryInvite =
    activeInvites.find((item) => item.max_uses == null && !item.expires_at && !item.note) ??
    activeInvites[0] ??
    null;
  const extraActiveInvites = primaryInvite
    ? activeInvites.filter((item) => item.id !== primaryInvite.id)
    : [];

  const busy =
    quickCreateMutation.isPending || customCreateMutation.isPending || revokeMutation.isPending;

  return (
    <section className="company-invite-card" data-testid="company-invites-card">
      <div className="company-invite-hero">
        <div className="company-invite-head">
          <div className="company-invite-title-row">
            <span className="company-invite-icon" aria-hidden="true">
              <Link2 size={18} />
            </span>
            <div>
              <h2 className="company-invite-title">{t("company.invitesTitle")}</h2>
              <p className="company-invite-subtitle">{t("company.invitesSubtitle")}</p>
            </div>
          </div>

          {!primaryInvite && !invitesQuery.isLoading && (
            <button
              type="button"
              className="company-invite-primary-btn"
              data-testid="company-invite-quick-create"
              disabled={busy}
              onClick={() => quickCreateMutation.mutate(undefined)}
            >
              <Link2 size={15} aria-hidden="true" />
              {quickCreateMutation.isPending
                ? text("正在生成链接…", "Generating link…")
                : text("一键生成并复制邀请链接", "Create & copy invite link")}
            </button>
          )}
        </div>

        {mode === "closed" && (
          <div className="company-invite-mode-callout" role="note" data-testid="company-invite-closed-callout">
            <span>
              {text(
                "当前团队已关闭新成员注册，分享链接前需先开启新成员加入。",
                "New registrations are currently closed. Enable member sign-up before sharing links.",
              )}
            </span>
            {isSoloOwnerSession ? (
              <Link to="/settings/remote-access" className="font-semibold underline">
                {text("前往「多设备与远程」开启 →", "Enable in Multi-device & remote →")}
              </Link>
            ) : (
              <span className="font-medium">
                {text("请联系服务部署管理员开启邀请注册。", "Contact your deployment administrator to enable registrations.")}
              </span>
            )}
          </div>
        )}

        {invitesQuery.isLoading && !primaryInvite && (
          <p role="status" className="m-0 text-[13px] text-im-text-muted">
            {t("common.loading")}
          </p>
        )}

        {primaryInvite && (
          <div className="company-invite-ticket" data-testid="company-invite-primary-ticket">
            <div className="company-invite-url-group">
              <div className="company-invite-url" data-testid="company-invite-primary-url">
                {primaryInvite.invite_url}
              </div>
              <div className="company-invite-meta">
                <button
                  type="button"
                  className="company-invite-code-pill"
                  data-testid="company-invite-copy-code"
                  title={text("点击单独复制邀请码", "Click to copy invite code")}
                  onClick={() =>
                    void copyInviteText(`code:${primaryInvite.id}`, primaryInvite.code, false)
                  }
                >
                  {copiedKey === `code:${primaryInvite.id}`
                    ? text(`✓ 已复制 ${primaryInvite.code}`, `✓ Copied ${primaryInvite.code}`)
                    : text(`邀请码 ${primaryInvite.code}`, `Code ${primaryInvite.code}`)}
                </button>
                {primaryInvite.note && (
                  <span className="font-medium text-im-text">{primaryInvite.note}</span>
                )}
                <span>{formatExpiryMeta(primaryInvite.expires_at, zh)}</span>
                <span>·</span>
                <span>{formatUsageMeta(primaryInvite, zh)}</span>
              </div>
            </div>

            <div className="company-invite-ticket-actions">
              <button
                type="button"
                className={`company-invite-primary-btn${
                  copiedKey === `url:${primaryInvite.id}` ? " is-copied" : ""
                }`}
                data-testid="company-invite-copy-primary"
                disabled={busy}
                onClick={() =>
                  void copyInviteText(
                    `url:${primaryInvite.id}`,
                    primaryInvite.invite_url,
                    true,
                  )
                }
              >
                {copiedKey === `url:${primaryInvite.id}` ? (
                  <>
                    <Check size={15} aria-hidden="true" />
                    {text("已复制邀请链接", "Invite link copied")}
                  </>
                ) : (
                  <>
                    <Copy size={15} aria-hidden="true" />
                    {text("复制邀请链接", "Copy invite link")}
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <div className="company-invite-footer-bar">
          <button
            type="button"
            className="company-invite-link-btn"
            data-testid="company-invite-toggle-custom"
            disabled={busy}
            aria-expanded={showCustomBuilder}
            onClick={() => setShowCustomBuilder((v) => !v)}
          >
            <Plus size={14} aria-hidden="true" />
            {text("创建限时 / 限次专属链接", "Create link with expiry or limit")}
          </button>

          {primaryInvite && (
            <div className="flex items-center gap-3">
              <button
                type="button"
                className="company-invite-link-btn"
                data-testid="company-invite-rotate-primary"
                disabled={busy}
                onClick={() => quickCreateMutation.mutate(primaryInvite.id)}
              >
                <RefreshCw size={13} aria-hidden="true" />
                {text("换新链接", "Rotate link")}
              </button>
              <button
                type="button"
                className="company-action company-action--suspend !px-2 !py-1"
                disabled={busy}
                onClick={() => revokeMutation.mutate(primaryInvite.id)}
              >
                {text("停用", "Disable")}
              </button>
            </div>
          )}
        </div>

        {error && (
          <p role="alert" className="m-0 text-[13px] text-im-danger">
            {error}{" "}
            {isSoloInstance && (
              <Link to="/settings/remote-access" className="font-semibold underline">
                {text("前往开启网络 →", "Open network settings →")}
              </Link>
            )}
          </p>
        )}
      </div>

      {showCustomBuilder && (
        <form
          className="company-invite-custom-panel"
          data-testid="company-invite-custom-form"
          onSubmit={handleCustomSubmit}
        >
          <div className="company-invite-preset-grid">
            <div className="company-invite-preset-group">
              <span className="company-invite-preset-label">
                {text("有效期", "Expires after")}
              </span>
              <div
                className="company-invite-pills"
                role="group"
                aria-label={text("有效期", "Expires after")}
              >
                {EXPIRY_PRESETS.map((preset) => (
                  <button
                    key={String(preset.hours)}
                    type="button"
                    className={`company-invite-pill${expiresHours === preset.hours ? " is-selected" : ""}`}
                    aria-pressed={expiresHours === preset.hours}
                    disabled={customCreateMutation.isPending}
                    onClick={() => setExpiresHours(preset.hours)}
                  >
                    {zh ? preset.zh : preset.en}
                  </button>
                ))}
              </div>
            </div>

            <div className="company-invite-preset-group">
              <span className="company-invite-preset-label">
                {text("可用人数", "Max people")}
              </span>
              <div
                className="company-invite-pills"
                role="group"
                aria-label={text("可用人数", "Max people")}
              >
                {MAX_USES_PRESETS.map((preset) => (
                  <button
                    key={String(preset.maxUses)}
                    type="button"
                    className={`company-invite-pill${maxUses === preset.maxUses ? " is-selected" : ""}`}
                    aria-pressed={maxUses === preset.maxUses}
                    disabled={customCreateMutation.isPending}
                    onClick={() => setMaxUses(preset.maxUses)}
                  >
                    {zh ? preset.zh : preset.en}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="company-invite-custom-actions">
            <input
              id="invite-note"
              aria-label={text("备注（选填）", "Note (optional)")}
              className="company-invite-note-input"
              value={note}
              maxLength={128}
              placeholder={text(
                "备注（选填，例如：外部合作伙伴）",
                "Optional note (e.g. external partner)",
              )}
              onChange={(e) => setNote(e.target.value)}
              disabled={customCreateMutation.isPending}
            />
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="company-invite-secondary-btn"
                onClick={() => setShowCustomBuilder(false)}
              >
                {t("company.cancel")}
              </button>
              <button
                type="submit"
                className="company-invite-primary-btn !h-[36px]"
                data-testid="company-invite-custom-submit"
                disabled={customCreateMutation.isPending}
              >
                {customCreateMutation.isPending
                  ? text("生成中…", "Generating…")
                  : text("生成并复制专属链接", "Create & copy link")}
              </button>
            </div>
          </div>
        </form>
      )}

      {!!protectedQuery.data?.invites.length && (
        <section className="company-invite-extra-list">
          <h3 className="px-6 pt-4 text-[14px] font-semibold">{text("个人助手创建的邀请", "Invitations created by personal assistants")}</h3>
          <p className="px-6 pt-1 text-[12px] text-im-text-muted">{text("只有发起人能领取链接，团队管理员均可撤销。", "Only the requester can copy a link. Any team administrator can revoke it.")}</p>
          {protectedQuery.data.invites.map(item =>
            <div key={item.id} className="company-invite-extra-row flex-wrap">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <strong>{item.note || new Date(item.created_at).toLocaleString(zh ? "zh" : "en")}</strong>
                <div className="text-[12px] text-im-text-muted">
                  {item.status === "revoked" ? text("已撤销", "Revoked")
                    : item.status === "exhausted" ? text("已用完", "Exhausted")
                      : item.status === "expired" ? text("已到期", "Expired") : text("可用", "Active")}
                  {" · "}{formatUsageMeta(item, zh)}{" · "}
                  {item.expires_at ? text("到期 ", "Expires ") + new Date(item.expires_at).toLocaleString(zh ? "zh" : "en") : text("长期有效", "Never expires")}
                </div>
              </div>
              {item.status === "active" && <div className="flex flex-wrap items-center gap-2">
                {item.can_claim && <button type="button" className="company-action" disabled={protectedBusy}
                  onClick={() => void handleProtected(item.id, "claim")}>
                  {copiedKey === item.id ? t("auth.common.copied") : text("领取并复制", "Claim and copy")}
                </button>}
                <button type="button" disabled={protectedBusy} className="company-action company-action--suspend"
                  onClick={() => void handleProtected(item.id, "revoke")}>{text("撤销", "Revoke")}</button>
              </div>}
            </div>)}
        </section>
      )}

      {extraActiveInvites.length > 0 && (
        <ul className="company-invite-extra-list" data-testid="company-invite-extra-list">
          {extraActiveInvites.map((item) => (
            <li key={item.id} className="company-invite-extra-row">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  {item.note && <strong className="text-im-text">{item.note}</strong>}
                  <span className="font-mono text-[12.5px] font-semibold text-im-text">
                    {item.code}
                  </span>
                  <span className="text-[12px] text-im-text-muted">
                    {formatExpiryMeta(item.expires_at, zh)} · {formatUsageMeta(item, zh)}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="company-action"
                  onClick={() => void copyInviteText(`url:${item.id}`, item.invite_url, true)}
                >
                  {copiedKey === `url:${item.id}`
                    ? t("auth.common.copied")
                    : t("company.invitesCopyLink")}
                </button>
                <button
                  type="button"
                  className="company-action company-action--suspend"
                  disabled={busy}
                  onClick={() => revokeMutation.mutate(item.id)}
                >
                  {text("停用", "Disable")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {inactiveInvites.length > 0 && (
        <div className="company-invite-history" data-testid="company-invite-history">
          <button
            type="button"
            className="company-invite-history-toggle"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((v) => !v)}
          >
            <span>
              {text(
                `查看已失效的旧链接（${inactiveInvites.length}）`,
                `Past inactive links (${inactiveInvites.length})`,
              )}
            </span>
            <ChevronDown size={14} className={showHistory ? "is-open" : ""} aria-hidden="true" />
          </button>
          <ul className="company-invite-extra-list" hidden={!showHistory}>
            {inactiveInvites.map((item) => (
              <li key={item.id} className="company-invite-extra-row opacity-70">
                <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                  <span className="font-mono font-semibold">{item.code}</span>
                  <span className="rounded bg-im-surface-2 px-1.5 py-0.5 text-[11px]">
                    {t(`company.invitesStatus.${item.status}`)}
                  </span>
                  {item.note && <span>{item.note}</span>}
                  <span className="text-im-text-muted">{formatUsageMeta(item, zh)}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

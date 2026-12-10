import { FormEvent, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { createInvite, listInvites, revokeInvite } from "../../auth/auth-api";
import { DEFAULT_AUTH_CONFIG, useAuthConfig } from "../../auth/use-auth-config";

function isLoopbackInviteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return rawUrl.includes("127.0.0.1") || rawUrl.includes("localhost");
  }
}

/** Admin registration invite code management card mounted inside CompanyMembersPage. */
export function CompanyInvitesCard() {
  const { t } = useTranslation();
  const zh = getCurrentLanguage() === "zh";
  const { isSoloInstance } = useSoloWorkspaceState();
  const client = useQueryClient();
  const { config } = useAuthConfig();
  const mode = (config ?? DEFAULT_AUTH_CONFIG).registration_mode;

  const [showCreate, setShowCreate] = useState(false);
  const [note, setNote] = useState("");
  const [maxUses, setMaxUses] = useState("");
  const [expiresHours, setExpiresHours] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const invitesQuery = useQuery({
    queryKey: ["company", "invites"],
    queryFn: listInvites,
    retry: false,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      createInvite({
        note: note.trim() || undefined,
        max_uses: maxUses.trim() ? Number(maxUses.trim()) : null,
        expires_in_hours: expiresHours.trim() ? Number(expiresHours.trim()) : null,
      }),
    async onSuccess() {
      setShowCreate(false);
      setNote("");
      setMaxUses("");
      setExpiresHours("");
      setError(null);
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

  async function handleCopy(id: string, url: string) {
    if (isSoloInstance && isLoopbackInviteUrl(url)) {
      setError(
        zh
          ? "当前仅开启了本机访问，无法分享 127.0.0.1 链接。请先前往「多设备与团队邀请」开启局域网访问或 Tailscale HTTPS。"
          : "Only local loopback access is enabled. Enable LAN or Tailscale HTTPS in Multi-device & Team Invite before copying an invite link.",
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      // Clipboard may be unavailable in non-secure contexts; user can still select code text.
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    createMutation.mutate();
  }

  const invites = invitesQuery.data?.invites ?? [];

  return (
    <section className="company-directory mt-6" data-testid="company-invites-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-im-border px-5 py-4">
        <div>
          <h2 className="m-0 text-[16px] font-semibold">{t("company.invitesTitle")}</h2>
          <p className="m-0 mt-1 text-[13px] text-im-text-muted">{t("company.invitesSubtitle")}</p>
          {mode !== "invite" && (
            <p className="m-0 mt-1 text-[12px] text-im-text-muted">
              {t("company.invitesModeHint", { mode })}
            </p>
          )}
        </div>
        {!showCreate && (
          <button
            type="button"
            className="im-btn im-btn-primary"
            onClick={() => setShowCreate(true)}
          >
            {t("company.invitesCreate")}
          </button>
        )}
      </div>

      {showCreate && (
        <form className="grid gap-3 border-b border-im-border bg-im-surface-1 px-5 py-4" onSubmit={handleSubmit}>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[12px] font-medium" htmlFor="invite-note">
                {t("company.invitesNote")}
              </label>
              <input
                id="invite-note"
                className="im-input w-full"
                value={note}
                placeholder={t("company.invitesNotePlaceholder")}
                onChange={(e) => setNote(e.target.value)}
                disabled={createMutation.isPending}
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium" htmlFor="invite-max-uses">
                {t("company.invitesMaxUses")}
              </label>
              <input
                id="invite-max-uses"
                type="number"
                min={1}
                max={10000}
                className="im-input w-full"
                value={maxUses}
                placeholder={t("company.invitesMaxUsesPlaceholder")}
                onChange={(e) => setMaxUses(e.target.value)}
                disabled={createMutation.isPending}
              />
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium" htmlFor="invite-expires">
                {t("company.invitesExpiresHours")}
              </label>
              <input
                id="invite-expires"
                type="number"
                min={1}
                max={8760}
                className="im-input w-full"
                value={expiresHours}
                placeholder={t("company.invitesExpiresPlaceholder")}
                onChange={(e) => setExpiresHours(e.target.value)}
                disabled={createMutation.isPending}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" className="im-btn im-btn-muted" onClick={() => setShowCreate(false)}>
              {t("company.cancel")}
            </button>
            <button type="submit" className="im-btn im-btn-primary" disabled={createMutation.isPending}>
              {t(createMutation.isPending ? "company.invitesCreating" : "company.invitesCreate")}
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="m-0 px-5 py-3 text-[13px] text-im-danger">
          {error}{" "}
          {isSoloInstance && (
            <Link to="/settings/remote-access" className="underline font-semibold">
              {zh ? "前往开启网络 →" : "Open network settings →"}
            </Link>
          )}
        </p>
      )}
      {invitesQuery.isLoading && <p role="status" className="m-0 px-5 py-6 text-[13px] text-im-text-muted">{t("common.loading")}</p>}
      {!invitesQuery.isLoading && invites.length === 0 && (
        <p className="m-0 px-5 py-6 text-[13px] text-im-text-muted">{t("company.invitesEmpty")}</p>
      )}
      {invites.length > 0 && (
        <ul className="company-member-list">
          {invites.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-im-border px-5 py-3">
              <div className="min-w-0">
                <p className="m-0 font-mono text-[14px] font-semibold">
                  {item.code}{" "}
                  <span className="ml-2 rounded px-2 py-0.5 font-sans text-[11px] font-medium bg-im-surface-2">
                    {t(`company.invitesStatus.${item.status}`)}
                  </span>
                </p>
                <p className="m-0 mt-1 text-[12px] text-im-text-muted">
                  {item.note ? `${item.note} · ` : ""}
                  {item.max_uses != null
                    ? t("company.invitesUsage", { used: item.use_count, max: item.max_uses })
                    : t("company.invitesUsageUnlimited", { used: item.use_count })}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {item.status === "active" && (
                  <>
                    <button
                      type="button"
                      className="company-action"
                      onClick={() => void handleCopy(item.id, item.invite_url)}
                    >
                      {copiedId === item.id ? t("auth.common.copied") : t("company.invitesCopyLink")}
                    </button>
                    <button
                      type="button"
                      className="company-action company-action--suspend"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(item.id)}
                    >
                      {t("company.invitesRevoke")}
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

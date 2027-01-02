import { Avatar, AvatarIdentities } from "../../chat/components/avatar";
import "./company-members-page.css";

import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";

import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import { copyText } from "../../../clipboard";
import type { CompanyMember, MemberAction } from '@nano/product-contracts/im-identity-http';
import { changeMember, listMembers } from "../../auth/member-api";
import { createMemberResetLink } from "../../auth/auth-api";
import { isTeamAdmin, useAuthStore } from "../../auth/auth-store";
import { TeamSettingsCard } from "./team-settings-card";
import { CompanyInvitesCard } from "./company-invites-card";

const statusStyles = {
  active: "company-status--active",
  pending: "company-status--pending",
  rejected: "company-status--suspended",
  suspended: "company-status--suspended"
};

export function CompanyMembersPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const currentUser = useAuthStore(s => s.user);
  const client = useQueryClient();
  const [target, setTarget] = useState<CompanyMember | null>(null);
  const [resetDialog, setResetDialog] = useState<{ name: string; url: string } | null>(null);
  const [resetCopied, setResetCopied] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["company", "members"],
    initialPageParam: "",
    enabled: isTeamAdmin(currentUser),
    queryFn: ({ pageParam }) => listMembers(pageParam),
    getNextPageParam: last => last.next_cursor ?? undefined
  });
  const change = useMutation({
    mutationFn: ({ id, action }: { id: string; action: MemberAction; name: string }) =>
      changeMember(id, action),
    onSuccess: async (_, variables) => {
      setTarget(null);
      setFeedback(t(variables.action === "approve" ? "company.approvedFeedback" : "company.suspendedFeedback", { name: variables.name }));
      await client.invalidateQueries({ queryKey: ["company", "members"] });
    }
  });
  const resetLinkMutation = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      createMemberResetLink(id).then((res) => ({ name, url: res.reset_url })),
    onSuccess(result) {
      setResetCopied(false);
      setResetDialog(result);
    },
    onError() {
      setFeedback(null);
    },
  });
  if (!currentUser || !isTeamAdmin(currentUser)) return <Navigate to="/chat" replace />;

  const members = query.data?.pages.flatMap(page => page.members) ?? [];
  const mutationError = change.error?.message.includes("cannot suspend the last active administrator")
    ? t("company.lastAdminError")
    : t("company.updateFailed");
  const closeDialog = () => { if (!change.isPending) { setTarget(null); change.reset(); } };

  return (
    <AvatarIdentities source="names" actors={members.map(member => ({
      type:"user", id:member.id, display_name:member.display_name || member.username,
      ...(member.avatar_version !== undefined ? { avatar_version: member.avatar_version } : {}),
    }))}>
    <section className="company-page" aria-label={t("settings.center.company")}>
      <div className="company-content">
        {isMobile && (
          <Link
            to="/me"
            data-testid="company-page-back"
            className="company-page-back"
          >
            ‹ {t("me.title")}
          </Link>
        )}
        <header className="company-heading">
          <div>
            <h1 className="company-title">{t("settings.center.company")}</h1>
            <p className="company-description">{t("company.subtitle")}</p>
          </div>
          <button type="button" className="company-refresh" aria-label={t("company.refreshList")} title={t("company.refreshList")} disabled={query.isFetching} onClick={() => void query.refetch()}>
            <svg className={query.isFetching ? "animate-spin" : ""} aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M20 7v5h-5" /><path d="M19.2 12a7.5 7.5 0 1 0-2 5.3M20 12l-3.4-4" /></svg>
          </button>
        </header>
        {feedback && <p role="status" className="m-0 mb-5 rounded-[10px] bg-[var(--im-success-soft)] px-4 py-3 text-[13px] text-[var(--im-success-text)]">{feedback}</p>}
        {change.isError && !target && <p role="alert" className="m-0 mb-4 text-[13px] text-im-danger">{mutationError}</p>}
        {resetLinkMutation.isError && <p role="alert" className="m-0 mb-4 text-[13px] text-im-danger">{t("company.updateFailed")}</p>}
        <TeamSettingsCard />
        <CompanyInvitesCard />
        <div className="company-directory">
          <div className="company-columns company-column-headings" aria-hidden="true">
            <span className="company-member-heading">{t("company.member")}</span><span>{t("company.role")}</span><span>{t("company.status")}</span><span className="company-actions-heading">{t("company.actions")}</span>
          </div>
          {query.isLoading && <p role="status" className="m-0 px-5 py-8 text-[13px] text-im-text-muted">{t("common.loading")}</p>}
          {query.isError && <div className="px-5 py-6"><p role="alert" className="text-[13px] text-im-danger">{t("company.loadFailed")}</p><button className="im-btn im-btn-muted" onClick={() => void query.refetch()}>{t("common.retry")}</button></div>}
          {!query.isLoading && !query.isError && members.length === 0 && <p className="m-0 px-5 py-8 text-[13px] text-im-text-muted">{t("company.empty")}</p>}
          <ul className="company-member-list">
            {members.map(member => {
              const name = member.display_name || member.username;
              return (
                <li key={member.id} className="company-columns company-member-row">
                  <div className="company-identity">
                    <Avatar id={member.id} size={isMobile ? 34 : 38} />
                    <div className="min-w-0">
                      <p className="company-member-name">{name}{member.id === currentUser.id && <span className="ml-2 text-[11px] font-normal text-im-text-muted">{t("company.you")}</span>}</p>
                      <p className="company-username">@{member.username}</p>
                    </div>
                  </div>
                  <span className="company-role">{t(member.team_role === "owner" ? "company.owner" : member.team_role === "admin" ? "company.admin" : "company.member")}</span>
                  <div className="company-member-status">
                    <span className={`company-status ${statusStyles[member.membership_status]}`}>{t(`company.statusLabel.${member.membership_status}`)}</span>
                    <span className="company-mobile-role">{t(member.team_role === "owner" ? "company.owner" : member.team_role === "admin" ? "company.admin" : "company.member")}</span>
                  </div>
                  <div className="company-member-actions">
                    {(member.membership_status === "active" || member.membership_status === "pending") && (
                      <button
                        type="button"
                        className="company-action"
                        disabled={resetLinkMutation.isPending}
                        onClick={() => {
                          setFeedback(null);
                          resetLinkMutation.mutate({ id: member.id, name });
                        }}
                      >
                        {t("company.resetLinkAction")}
                      </button>
                    )}
                    {member.membership_status === "pending" && <button className="company-action company-action--approve" disabled={change.isPending} onClick={() => { setFeedback(null); change.mutate({ id: member.id, action: "approve", name }); }}>{t("company.approve")}</button>}
                    {member.membership_status === "active" && member.team_role !== "owner" && <button aria-label={t("company.suspend")} className="company-action company-action--suspend" disabled={change.isPending} onClick={() => { change.reset(); setFeedback(null); setTarget(member); }}>{t("company.suspendAction")}</button>}
                  </div>
                </li>
              );
            })}
          </ul>
          {query.hasNextPage && <div className="border-t border-im-border px-5 py-3 text-center"><button className="im-btn im-btn-muted" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t("company.more")}</button></div>}
        </div>
      </div>
      <Dialog.Root open={Boolean(resetDialog)} onOpenChange={open => { if (!open) setResetDialog(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--im-overlay)]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-32px)] max-w-[480px] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-[14px] border border-im-border bg-white p-6 shadow-[var(--im-shadow-strong)]">
            <Dialog.Title className="m-0 text-[18px] font-bold">{t("company.resetLinkTitle")}</Dialog.Title>
            <Dialog.Description className="m-0 text-[13px] leading-6 text-im-text-muted">
              {t("company.resetLinkDescription", { name: resetDialog?.name ?? "" })}
            </Dialog.Description>
            <input
              readOnly
              className="im-input w-full font-mono text-[12px]"
              value={resetDialog?.url ?? ""}
              onFocus={e => e.currentTarget.select()}
            />
            {resetCopied && <p role="status" className="m-0 text-[13px] text-[var(--im-success-text)]">{t("company.resetLinkCopied")}</p>}
            <div className="flex justify-end gap-2 border-t border-im-border pt-4">
              <button type="button" className="im-btn im-btn-muted" onClick={() => setResetDialog(null)}>{t("common.close")}</button>
              <button
                type="button"
                className="im-btn im-btn-primary"
                onClick={() => {
                  if (!resetDialog) return;
                  void copyText(resetDialog.url).then((ok) => {
                    if (ok) setResetCopied(true);
                  });
                }}
              >
                {resetCopied ? t("auth.common.copied") : t("company.resetLinkCopy")}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={Boolean(target)} onOpenChange={open => { if (!open) closeDialog(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--im-overlay)]" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 grid w-[calc(100%-32px)] max-w-[440px] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-[14px] border border-im-border bg-white p-6 shadow-[var(--im-shadow-strong)]" onEscapeKeyDown={event => { if (change.isPending) event.preventDefault(); }} onPointerDownOutside={event => { if (change.isPending) event.preventDefault(); }}>
            <Dialog.Title className="m-0 text-[18px] font-bold">{t("company.suspendTitle", { name: target?.display_name || target?.username || "" })}</Dialog.Title>
            <Dialog.Description className="m-0 text-[13px] leading-6 text-im-text-muted">{t("company.impact", { nodes: target?.node_count ?? 0, agents: target?.agent_count ?? 0 })}</Dialog.Description>
            {change.isError && <p role="alert" className="m-0 text-[13px] text-im-danger">{mutationError}</p>}
            <div className="flex justify-end gap-2 border-t border-im-border pt-4">
              <button className="im-btn im-btn-muted" disabled={change.isPending} onClick={closeDialog}>{t("company.cancel")}</button>
              <button className="im-btn !border-transparent !bg-[var(--im-danger)] !text-white" disabled={change.isPending} onClick={() => { if (target) change.mutate({ id: target.id, action: "suspend", name: target.display_name || target.username }); }}>{t("company.confirm")}</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
    </AvatarIdentities>
  );
}

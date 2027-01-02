import { MessageCircle } from "lucide-react";
import { isBlockingAgentDeletionOperation } from "@nano/product-contracts/agent-deletion";
import { AgentIdentity, AgentNavigation, AgentSettingsButton, OverviewSignature, overviewPath } from "./agent-detail-navigation";
import { AgentExecutionDeletedError, workReads, workRequest } from "./agent-work-api";
import { AgentDeletionDialog, AgentDeletionStatus, deletionUnavailableReason, useAgentDeletion } from "./agent-deletion";
import { AgentLifecycleAction, AgentLifecycleStatus, confirmedDisabled, useAgentLifecycle } from './agent-lifecycle';
import { isOwnedAgentContact } from './agent-ownership';
import "./agent-settings.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "../../auth/auth-store";
import { useTranslation } from "../../../i18n";
import { listContacts, contactActor, type Contact } from "../../chat/contacts-api";
import { createConversation } from "../../chat/chat-api";
import { clearPersonalAgentCache } from "../../chat/chat-list-cache";
import { Avatar } from "../../chat/components/avatar";
import { avatarDotForStatus, lifecycleFlagsFromSnapshot, resolveContactStatus } from "../../chat/agent-presence";
import { AgentDetailPage } from "./agent-detail-page";
import { AgentsRailDesktop } from "./agents-rail-desktop";
import { AgentWorkPanel } from "./agent-work-panel";
import { getAgentConfig } from "./im-agent-config-api";
import "../../people/people-directory.css";

/** Public profile and Work never load another person's writable configuration. */
export function AgentProfilePage() {
  const { agentId } = useParams();
  const lifecycle = useAgentLifecycle(agentId ?? "");
  const user = useAuthStore(s => s.user);
  const self = user?.id;
  const { t, i18n } = useTranslation();
  const l = (zh: string, en: string) => i18n.language.startsWith("zh") ? zh : en;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const workRequested = params.get("view") === "work";
  const query = useQuery({ queryKey: ["contacts", self, "agents"], queryFn: ({signal}) => listContacts("", "agent", signal) });
  const agent = query.data?.find(a => a.agent_id === agentId);
  const isOwner = isOwnedAgentContact(agent, user);
  const ownerConfigQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "config"],
    queryFn: () => getAgentConfig(agentId!),
    enabled: Boolean(isOwner && agentId),
    staleTime: 10_000,
  });
  const isExternalCli = (ownerConfigQuery.data?.main_runtime ?? "dsh") !== "dsh";
  const humansQuery = useQuery({
    queryKey: ["contacts", self, "humans"],
    queryFn: ({signal}) => listContacts("", "human", signal),
    enabled: Boolean(self && agent && !isOwner),
    staleTime: 10_000
  });
  const ownerContact = !isOwner && agent
    ? humansQuery.data?.find(h => h.user_id !== self && h.user_id === (agent.owner_user_id ?? agent.owner_id))
    : undefined;
  const scope = params.get("execution");
  const messageId = params.get("message_id");
  const historical = useQuery({
    queryKey: ["agent-work", agentId, "historical", scope, messageId],
    enabled: query.isSuccess && !agent && !!agentId && workRequested,
    retry: false,
    queryFn: ({signal}) => scope
      ? workRequest(workReads.turns(agentId!,scope,{view:'summary'}),signal)
      : workRequest(workReads.view(agentId!,{view:'summary',message_id:messageId || undefined}),signal),
  });
  const stopped = lifecycle.query.data;
  const closed = Boolean(stopped && confirmedDisabled(stopped));
  const showLifecycleNotice = lifecycle.restartMessage || lifecycle.query.isError || lifecycle.mutation.isError || (
    stopped?.desired === "disabled" && !closed
  );
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const managing = useRef<string | undefined>(undefined);
  const retainedAgent = useRef<Contact | undefined>(undefined);
  useEffect(() => {
    if (agent && isOwner) managing.current = agentId;
    if (agent && agent.agent_id === agentId) retainedAgent.current = agent;
  }, [agent, isOwner, agentId, self]);
  // A directory reset briefly removes the contact. Unmounting this owner's
  // open channels page would cancel the active QR session and discard its PIN.
  const channels = params.get("view") === "channels";
  const channelOwner = useRef<{viewer: string; contact: Contact} | null>(null);
  const prior = channelOwner.current;
  const refreshingOwner = query.isPending && channels && prior && prior.viewer === self
    && prior.contact.agent_id === agentId && isOwnedAgentContact(prior.contact, user) ? prior.contact : undefined;
  useEffect(() => {
    if (!refreshingOwner) {
      channelOwner.current = channels && self && agent && isOwner ? {viewer: self, contact: agent} : null;
    }
  }, [agent, channels, isOwner, refreshingOwner, self]);
  const ownedSession = managing.current === agentId || Boolean(agent && isOwner);
  const followDeletion = !workRequested || ownedSession;
  const deletion = useAgentDeletion(agentId ?? "", query.data !== undefined && (!!agent
    ? isOwner
    : followDeletion && !!self), followDeletion);
  const deletionState = deletion.query.data?.operation?.state;
  const activeAgent = agent ?? refreshingOwner ?? (
    followDeletion && deletionState && deletionState !== "deleted" && retainedAgent.current?.agent_id === agentId
      ? retainedAgent.current
      : undefined
  );
  const activeIsOwner = Boolean(activeAgent && isOwnedAgentContact(activeAgent, user));
  const returnToList = !!agentId && followDeletion && deletionState === "deleted"
    && (managing.current === agentId || !!activeAgent && activeIsOwner);
  useEffect(() => {
    if (!returnToList) return;
    client.setQueryData<Contact[]>(["contacts", self, "agents"],
      agents => agents?.filter(item => item.agent_id !== agentId));
    if (self) void clearPersonalAgentCache(self);
    for (const key of [["settings", "agents"], ["chat", "agents"], ["chat", "conversations"], ["personal-agent"], ["agent-work", agentId]]) {
      void client.invalidateQueries({ queryKey: key });
    }
    navigate("/settings/agents", { replace: true });
  }, [returnToList, agentId, client, navigate, self]);
  const send = useMutation({ mutationFn: () => createConversation({ type: "direct", title: activeAgent!.display_name, participants: [contactActor(activeAgent!)] }), onSuccess: async chat => { await client.invalidateQueries({ queryKey: ["chat", "conversations"] }); navigate(`/chat/${chat.id}`); } });
  const messageOwner = useMutation({
    mutationFn: (owner: Contact) => createConversation({ type: "direct", title: owner.display_name, participants: [contactActor(owner)] }),
    onSuccess: async chat => { await client.invalidateQueries({ queryKey: ["chat", "conversations"] }); navigate(`/chat/${chat.id}`); }
  });
  // Keep detail mounted while an already-open agent is stopping/deleting so progress stays in-page;
  // only show standalone state on deep-link without an agent contact or while redirecting after delete.
  if (returnToList || (followDeletion && !activeAgent && deletionState && deletionState !== "deleted")) {
    return <section className="im-agent-panel im-agent-settings im-create-state">
      <AgentDeletionStatus deletion={deletion} online={activeAgent?.status === "online"} />
    </section>;
  }
  if (historical.error instanceof AgentExecutionDeletedError || (!activeAgent && !workRequested && deletionState === "deleted")) {
    return <section className="im-agent-panel im-agent-settings im-create-state">
      <p role="status">{workRequested ? l("执行记录已删除", "Execution record deleted") : l("助手已删除", "Agent deleted")}</p>
      <Link className="im-settings-action" to="/settings/agents">{t("agents.title")}</Link>
    </section>;
  }
  if ((query.isPending && !refreshingOwner) || (query.isSuccess && !activeAgent && (historical.isFetching || deletion.query.isFetching))) return <section className="im-agent-panel im-agent-settings im-create-state"><p>{t("common.loading")}</p></section>;
  // Keep already-loaded agent detail / editor mounted during transient background poll errors.
  if (query.isError && !activeAgent) return <section className="im-agent-panel im-agent-settings im-create-state"><p role="alert">{t("agents.loadError")}</p><button className="im-settings-action" onClick={() => void query.refetch()}>{t("agents.retry")}</button></section>;
  if (!activeAgent) return <section className="im-agent-panel im-agent-settings im-create-state"><p role="status">{t("agents.unavailablePrivate")}</p><Link className="im-settings-action" to="/settings/agents">{t("agents.title")}</Link></section>;
  const signature = activeAgent.role !== "personal" && activeAgent.signature?.trim();
  const canViewWork = activeAgent.work_mode === "global" && (activeAgent.role !== "personal" || activeIsOwner);
  const work = canViewWork && workRequested;
  const profileDisplayStatus = resolveContactStatus(
    activeAgent,
    lifecycle.query.data ? lifecycleFlagsFromSnapshot(lifecycle.query.data) : undefined,
  );
  const deletionBlocking = isBlockingAgentDeletionOperation(deletion.query.data?.operation);
  return <>
    {activeIsOwner && !work && <AgentDetailPage key={agentId} checkingChannelOwner={!!refreshingOwner} personal={activeAgent.role === "personal"} />}
    {(!activeIsOwner || work) && <div className="agents-overview">
    <AgentsRailDesktop activeId={agentId} onSelectAgent={id=>{
      if(id!==agentId) navigate(overviewPath(id));
    }} />
    <section className="im-agent-panel im-agent-settings agent-home min-w-0">
      <header className="im-agent-panel-header">
        <AgentIdentity
          avatar={<Avatar id={activeAgent.user_id} size={46} status={avatarDotForStatus(profileDisplayStatus)} />}
          name={activeAgent.display_name}
          badge={<AgentLifecycleStatus lifecycle={lifecycle} online={activeAgent.status === "online"} compact />}
          agentStatus={profileDisplayStatus}
          device={activeAgent.node_name} status={activeAgent.status} onBack={()=>navigate("/settings/agents")}>
          {activeIsOwner && <AgentSettingsButton active={false} onClick={()=>setParams({view:"config"}, {state: {returnView: work ? "work" : "overview"}})} />}
            <button
              type="button"
              className="im-settings-action agent-chat"
              disabled={send.isPending}
              onClick={() => send.mutate()}
            >
              <MessageCircle size={17} aria-hidden="true"/>{t("chat.contacts.message")}
            </button>
        </AgentIdentity>
        {!work && signature && <OverviewSignature key={signature} text={signature} />}
        {showLifecycleNotice && !deletionBlocking && <AgentLifecycleStatus lifecycle={lifecycle} online={activeAgent.status === "online"} />}
        {activeIsOwner && deletionState && <AgentDeletionStatus deletion={deletion} online={activeAgent.status === "online"} />}
        {query.isError && <p role="status" className="im-agent-footer-status">{t("computers.stale")} <button type="button" className="im-settings-action" onClick={() => void query.refetch()}>{t("agents.retry")}</button></p>}
        {(send.isError || messageOwner.isError) && <p role="alert" className="im-agent-footer-status error">{t("chat.contacts.failed")}</p>}
        <AgentNavigation owner={activeIsOwner} work={canViewWork} plugins={!isExternalCli}
          active={work?"work":"profile"} select={id=>setParams(id==="profile"?{}:{view:id})}
          trailing={activeIsOwner ? (
            <AgentLifecycleAction
              lifecycle={lifecycle}
              supportsRestart={canViewWork}
              canManage={activeIsOwner && !deletionBlocking}
              online={activeAgent.status === "online"}
              name={activeAgent.display_name || agentId}
              deletion={{
                canDelete: true,
                deleting: deletionBlocking,
                disabledReason: deletionUnavailableReason(
                  deletion.query.data,
                  activeAgent.status === "online",
                  i18n.language.startsWith("zh"),
                  deletion.query.isError,
                ),
                onDelete: () => setDeleteDialogOpen(true),
              }}
            />
          ) : undefined} />
      </header>
      {activeIsOwner && (
        <AgentDeletionDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          deletion={deletion}
          name={activeAgent.display_name || agentId || ""}
          online={activeAgent.status === "online"}
          personal={activeAgent.role === "personal"}
        />
      )}
      <div className={`im-agent-panel-body im-agent-detail-body ${work ? "im-agent-work-body" : ""}`}>
        {work ? <AgentWorkPanel key={activeAgent.agent_id!} agentId={activeAgent.agent_id!} agentName={activeAgent.display_name} agentStatus={profileDisplayStatus} canManage={activeIsOwner} /> : (
          <section className="im-settings-overview agent-overview agent-public" aria-label={t("agents.publicProfile")}>
            {(ownerContact || activeAgent.owner_display_name) && (
              <div className="agent-manager-row">
                <span>{t("agents.managedBy")} · {ownerContact
                  ? <Link className="agent-manager-link" to={`/people/${encodeURIComponent(ownerContact.user_id)}`}>
                      {ownerContact.display_name}{ownerContact.username ? ` (@${ownerContact.username})` : ""}
                    </Link>
                  : activeAgent.owner_display_name}</span>
                {ownerContact && (
                  <button type="button" disabled={messageOwner.isPending} onClick={() => messageOwner.mutate(ownerContact)}>
                    <MessageCircle size={15} aria-hidden="true" />
                    {t("agents.messageOwner", { name: ownerContact.display_name })}
                  </button>
                )}
              </div>
            )}
            <dl className="im-settings-metadata">
              <div><dt>{t("agents.mode")}</dt><dd>{t(activeAgent.role === "personal" ? "pa.label" : activeAgent.work_mode === "global" ? "agents.globalMode" : "agents.threadMode")}</dd></div>
              <div><dt>{t("agents.form.behavior.scope")}</dt><dd>{t(activeAgent.collaboration_scope === "owner_only" ? "agents.form.behavior.ownerOnlyShort" : activeAgent.collaboration_scope === "project" ? "agents.form.behavior.projectShort" : "agents.form.behavior.team")}</dd></div>
              {activeAgent.node_name && <div><dt>{t("agents.device")}</dt><dd>{activeAgent.node_name}</dd></div>}
            </dl>
          </section>
        )}
      </div>
    </section>
  </div>}
  </>;
}

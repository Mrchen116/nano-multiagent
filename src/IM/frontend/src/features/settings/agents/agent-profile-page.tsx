import { MessageCircle } from "lucide-react";
import { AgentIdentity, AgentNavigation, AgentSettingsButton, OverviewSignature, overviewPath } from "./agent-detail-navigation";
import { AgentExecutionDeletedError, workReads, workRequest } from "./agent-work-api";
import { AgentDeletionStatus, useAgentDeletion } from "./agent-deletion";
import { AgentLifecycleAction, AgentLifecycleStatus, confirmedDisabled, useAgentLifecycle } from './agent-lifecycle';
import { isOwnedAgentContact } from './agent-ownership';
import "./agent-settings.css";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useEffect, useRef } from "react";
import { useAuthStore } from "../../auth/auth-store";
import { useTranslation } from "../../../i18n";
import { listContacts, contactActor, type Contact } from "../../chat/contacts-api";
import { createConversation } from "../../chat/chat-api";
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
  const deletion = useAgentDeletion(agentId ?? "", query.data !== undefined && (!!agent
    ? isOwner && agent.role !== "personal" && workRequested && stopped?.desired === "disabled" && stopped.observed === "disabled" && stopped.applied_revision === stopped.revision
    : !workRequested && !!self), !workRequested);
  const deletionState = deletion.query.data?.operation?.state;
  const managing = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (agent && isOwner && !workRequested) managing.current = agentId;
  }, [agent, isOwner, agentId, self, workRequested]);
  const returnToList = !!agentId && !workRequested && deletionState === "deleted"
    && (managing.current === agentId || !!agent && isOwner);
  useEffect(() => {
    if (!returnToList) return;
    client.setQueryData<Contact[]>(["contacts", self, "agents"],
      agents => agents?.filter(item => item.agent_id !== agentId));
    for (const key of [["settings", "agents"], ["chat", "agents"], ["chat", "conversations"], ["agent-work", agentId]]) {
      void client.invalidateQueries({ queryKey: key });
    }
    navigate("/settings/agents", { replace: true });
  }, [returnToList, agentId, client, navigate, self]);
  const send = useMutation({ mutationFn: () => createConversation({ type: "direct", title: agent!.display_name, participants: [contactActor(agent!)] }), onSuccess: async chat => { await client.invalidateQueries({ queryKey: ["chat", "conversations"] }); navigate(`/chat/${chat.id}`); } });
  const messageOwner = useMutation({
    mutationFn: (owner: Contact) => createConversation({ type: "direct", title: owner.display_name, participants: [contactActor(owner)] }),
    onSuccess: async chat => { await client.invalidateQueries({ queryKey: ["chat", "conversations"] }); navigate(`/chat/${chat.id}`); }
  });
  // Once accepted, the receipt is authoritative even if the profile reads start failing.
  if (returnToList || (!workRequested && deletionState && deletionState !== "deleted")) {
    return <section className="im-agent-panel im-agent-settings im-create-state">
      <AgentDeletionStatus deletion={deletion} online={agent?.status === "online"} />
    </section>;
  }
  if (historical.error instanceof AgentExecutionDeletedError || (!agent && !workRequested && deletionState === "deleted")) {
    return <section className="im-agent-panel im-agent-settings im-create-state">
      <p role="status">{workRequested ? l("执行记录已删除", "Execution record deleted") : l("Agent 已删除", "Agent deleted")}</p>
      <Link className="im-settings-action" to="/settings/agents">{t("agents.title")}</Link>
    </section>;
  }
  if (query.isPending || (query.isSuccess && !agent && (historical.isFetching || deletion.query.isFetching))) return <section className="im-agent-panel im-agent-settings im-create-state"><p>{t("common.loading")}</p></section>;
  // Keep already-loaded agent detail / editor mounted during transient background poll errors.
  if (query.isError && !agent) return <section className="im-agent-panel im-agent-settings im-create-state"><p role="alert">{t("agents.loadError")}</p><button className="im-settings-action" onClick={() => void query.refetch()}>{t("agents.retry")}</button></section>;
  if (!agent) return <section className="im-agent-panel im-agent-settings im-create-state"><p role="status">{t("agents.unavailablePrivate")}</p><Link className="im-settings-action" to="/settings/agents">{t("agents.title")}</Link></section>;
  const signature = agent.role !== "personal" && agent.signature?.trim();
  const canViewWork = agent.work_mode === "global" && (agent.role !== "personal" || isOwner);
  const work = canViewWork && workRequested;
  const profileDisplayStatus = resolveContactStatus(
    agent,
    lifecycle.query.data ? lifecycleFlagsFromSnapshot(lifecycle.query.data) : undefined,
  );
  return <>
    {isOwner && !work && <AgentDetailPage key={agentId} personal={agent.role === "personal"} />}
    {(!isOwner || work) && <div className="agents-overview">
    <AgentsRailDesktop activeId={agentId} onSelectAgent={id=>{
      if(id!==agentId) navigate(overviewPath(id));
    }} />
    <section className="im-agent-panel im-agent-settings agent-home min-w-0">
      <header className="im-agent-panel-header">
        <AgentIdentity
          avatar={<Avatar id={agent.user_id} size={46} status={avatarDotForStatus(profileDisplayStatus)} />}
          name={agent.display_name}
          badge={<AgentLifecycleStatus lifecycle={lifecycle} online={agent.status === "online"} compact />}
          agentStatus={profileDisplayStatus}
          device={agent.node_name} status={agent.status} onBack={()=>navigate("/settings/agents")}>
          {isOwner && <AgentSettingsButton active={false} onClick={()=>setParams({view:"config"})} />}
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
        {showLifecycleNotice && <AgentLifecycleStatus lifecycle={lifecycle} online={agent.status === "online"} />}
        {isOwner && deletionState && <AgentDeletionStatus deletion={deletion} online={agent.status === "online"} />}
        {query.isError && <p role="status" className="im-agent-footer-status">{t("computers.stale")} <button type="button" className="im-settings-action" onClick={() => void query.refetch()}>{t("agents.retry")}</button></p>}
        {(send.isError || messageOwner.isError) && <p role="alert" className="im-agent-footer-status error">{t("chat.contacts.failed")}</p>}
        <AgentNavigation owner={isOwner} work={canViewWork} plugins={!isExternalCli}
          active={work?"work":"profile"} select={id=>setParams(id==="profile"?{}:{view:id})}
          trailing={isOwner ? <AgentLifecycleAction lifecycle={lifecycle} supportsRestart={canViewWork} canManage={isOwner && !deletionState} online={agent.status === "online"} name={agent.display_name || agentId} /> : undefined} />
      </header>
      <div className={`im-agent-panel-body im-agent-detail-body ${work ? "im-agent-work-body" : ""}`}>
        {work ? <AgentWorkPanel agentId={agent.agent_id!} agentName={agent.display_name} agentStatus={profileDisplayStatus} canManage={isOwner} /> : (
          <section className="im-settings-overview agent-overview agent-public" aria-label={t("agents.publicProfile")}>
            {(ownerContact || agent.owner_display_name) && (
              <div className="agent-manager-row">
                <span>{t("agents.managedBy")} · {ownerContact
                  ? <Link className="agent-manager-link" to={`/people/${encodeURIComponent(ownerContact.user_id)}`}>
                      {ownerContact.display_name}{ownerContact.username ? ` (@${ownerContact.username})` : ""}
                    </Link>
                  : agent.owner_display_name}</span>
                {ownerContact && (
                  <button type="button" disabled={messageOwner.isPending} onClick={() => messageOwner.mutate(ownerContact)}>
                    <MessageCircle size={15} aria-hidden="true" />
                    {t("agents.messageOwner", { name: ownerContact.display_name })}
                  </button>
                )}
              </div>
            )}
            <dl className="im-settings-metadata">
              <div><dt>{t("agents.mode")}</dt><dd>{t(agent.role === "personal" ? "pa.label" : agent.work_mode === "global" ? "agents.globalMode" : "agents.threadMode")}</dd></div>
              <div><dt>{t("agents.form.behavior.scope")}</dt><dd>{t(agent.collaboration_scope === "owner_only" ? "agents.form.behavior.ownerOnlyShort" : agent.collaboration_scope === "project" ? "agents.form.behavior.projectShort" : "agents.form.behavior.team")}</dd></div>
              {agent.node_name && <div><dt>{t("agents.device")}</dt><dd>{agent.node_name}</dd></div>}
            </dl>
          </section>
        )}
      </div>
    </section>
  </div>}
  </>;
}

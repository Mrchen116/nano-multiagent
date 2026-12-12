import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, MessageCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useTranslation } from "../../i18n";
import { isTeamAdmin, useAuthStore } from "../auth/auth-store";
import { createConversation } from "../chat/chat-api";
import { Avatar, AvatarIdentities, agentPresenceStatus } from "../chat/components/avatar";
import { contactActor, contactAvatarActor, listPeople, type Contact } from "../chat/contacts-api";
import "../settings/agents/agent-settings.css";
import "./people-directory.css";

/**
 * Organization-level People directory (/people): makes human colleagues, their
 * public Personal Assistants, and the specialist Agents they manage equally
 * discoverable alongside the Agents directory.
 */
export function PeopleDirectoryPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const selfId = user?.id ?? null;
  const isActiveMember = user?.membership_status === "active";
  const isAdmin = isTeamAdmin(user);

  const [search, setSearch] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState(false);

  const term = search.trim();
  const directory = useInfiniteQuery({
    queryKey: ["people-directory", selfId, term],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam, signal}) => listPeople(term, pageParam, signal),
    getNextPageParam: page => page.next_cursor ?? undefined,
    enabled: Boolean(selfId && isActiveMember),
  });
  const people = useMemo(() => directory.data?.pages.flatMap(page => page.items) ?? [], [directory.data]);
  const actors = useMemo(() => people.flatMap(({person, agents}) =>
    [contactAvatarActor(person), ...agents.map(contactAvatarActor)]), [people]);

  async function openDirectChat(target: Contact) {
    if (pendingId) return;
    setPendingId(target.user_id);
    setActionError(false);
    try {
      const chat = await createConversation({
        type: "direct",
        title: target.display_name,
        participants: [contactActor(target)]
      });
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${chat.id}`);
    } catch {
      setActionError(true);
    } finally {
      setPendingId(null);
    }
  }

  return (
    <AvatarIdentities actors={actors} source="contacts">
    <section className="im-agent-panel im-agent-settings im-agent-directory im-people-directory">
      <header className="im-settings-list-header">
        <div className="im-people-header-copy">
          <h1>
            {t("people.title")}
            {isActiveMember && directory.data && (
              <span className="im-settings-count">{t(directory.hasNextPage ? "people.loadedCount" : "people.count", { count: people.length })}</span>
            )}
          </h1>
          <p className="im-people-subtitle">{t("people.subtitle")}</p>
        </div>
        <div className="im-people-toolbar">
          {isActiveMember && (
            <input
              type="search"
              role="searchbox"
              className="im-input im-settings-search"
              aria-label={t("people.search")}
              placeholder={t("people.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
          {isAdmin && isActiveMember && (
            <Link className="im-settings-action" to="/settings/company">
              {t("people.manageMembers")}
            </Link>
          )}
        </div>
      </header>

      {directory.isError && (
        <div className="im-settings-feedback" role={directory.data ? "status" : "alert"}>
          <p>{t(directory.data ? "computers.stale" : "people.loadError")}</p>
          <button type="button" className="im-settings-action" onClick={() => void (
            directory.isFetchNextPageError ? directory.fetchNextPage() : directory.refetch()
          )}>{t("people.retry")}</button>
        </div>
      )}

      {actionError && (
        <div className="im-settings-feedback" role="alert">
          <p>{t("chat.contacts.failed")}</p>
        </div>
      )}

      {!isActiveMember ? (
        <div className="im-people-personal-banner" data-testid="people-membership-guide">
          <h2>{t("people.personalSpaceTitle")}</h2>
          <p>{t("people.personalSpaceBody")}</p>
          <Link className="im-settings-action" to="/membership">
            {t("people.openTeamAccess")}
          </Link>
        </div>
      ) : (
        <div className="im-directory-content">
          {directory.isPending ? (
            <p className="im-settings-empty" role="status">{t("common.loading")}</p>
          ) : people.length === 0 ? (
            directory.isError ? null : <p className="im-settings-empty">{t("people.noSearchResults")}</p>
          ) : (
            <ul className="im-people-grid">
              {people.map(({person, agents}) => {
                const isSelf = person.user_id === selfId;
                const pa = agents.find(agent => agent.role === "personal");
                const specialists = agents.filter(agent => agent.role !== "personal");
                return (
                  <li key={person.user_id} className="im-people-row" data-testid={`person-row-${person.user_id}`}>
                    <div className="im-people-row-main">
                      <Avatar id={person.user_id} size={40} />
                      <div className="im-people-identity">
                        <div className="im-people-name-line">
                          <strong className="im-people-name">{person.display_name}</strong>
                          {isSelf && <span className="im-people-self-badge">{t("people.you")}</span>}
                        </div>
                        {person.username && <span className="im-people-username">@{person.username}</span>}
                      </div>
                      {isSelf ? (
                        <Link className="im-settings-action" to="/settings/account">
                          {t("people.accountLink")}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="im-settings-action"
                          disabled={pendingId !== null}
                          onClick={() => void openDirectChat(person)}
                        >
                          {t("people.message")}
                        </button>
                      )}
                    </div>
                    {agents.length > 0 && (
                      <div className="im-people-agents">
                        {pa && (
                          <button
                            type="button"
                            className="im-people-agent-row im-people-agent-row--pa"
                            disabled={pendingId !== null}
                            onClick={() => void openDirectChat(pa)}
                          >
                            <Avatar id={pa.user_id} size={32} status={agentPresenceStatus(pa.status, pa.health)} />
                            <span className="im-people-agent-copy">
                              {pa.display_name}
                              <small>{t(isSelf ? "pa.label" : "people.personalAssistant")}</small>
                            </span>
                            <MessageCircle size={16} aria-hidden="true" />
                          </button>
                        )}
                        {specialists.length > 0 && (
                          <section className="im-people-specialists" aria-label={t("people.managedAgents")}>
                            <h2>{t("people.managedAgents")} · {specialists.length}</h2>
                            {specialists.map(agent => (
                              <Link
                                key={agent.user_id}
                                to={`/settings/agents/${encodeURIComponent(agent.agent_id)}`}
                                className="im-people-agent-row"
                              >
                                <Avatar id={agent.user_id} size={32} status={agentPresenceStatus(agent.status, agent.health)} />
                                <span className="im-people-agent-copy">
                                  {agent.display_name}
                                  {agent.signature?.trim() && <small title={agent.signature}>{agent.signature}</small>}
                                </span>
                                <ArrowUpRight size={16} aria-hidden="true" />
                              </Link>
                            ))}
                          </section>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {directory.hasNextPage && !directory.isFetchNextPageError && (
            <button type="button" className="im-settings-action" disabled={directory.isFetching}
              onClick={() => void directory.fetchNextPage()}>
              {t(directory.isFetchingNextPage ? "common.loading" : "people.loadMore")}
            </button>
          )}
        </div>
      )}
    </section>
    </AvatarIdentities>
  );
}

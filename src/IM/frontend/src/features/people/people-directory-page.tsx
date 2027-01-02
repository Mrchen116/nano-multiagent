import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, MessageCircle, Pencil, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";

import { ResizablePaneSplitter } from "../../components/resizable-pane-splitter";
import { useIsMobile } from "../../hooks/use-is-mobile";
import {
  PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY,
  useResizablePaneWidth,
} from "../../hooks/use-resizable-pane-width";
import { useTranslation } from "../../i18n";
import { isTeamAdmin, useAuthStore } from "../auth/auth-store";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { openSoloTeamInviteDialog } from "../team-invite/solo-team-invite-store";
import { createConversation } from "../chat/chat-api";
import { Avatar, AvatarIdentities } from "../chat/components/avatar";
import { contactActor, contactAvatarActor, getPerson, listPeople, type Contact } from "../chat/contacts-api";
import "./people-directory.css";

type Agent = Extract<Contact, {kind:"agent"}>;

function AssistantRow({ agent, subtitle, onChat, busy }: {
  agent: Agent; subtitle?: string; onChat: (target: Contact) => void; busy: boolean;
}) {
  const content = <>
    <Avatar id={agent.user_id} size={36} />
    <span className="im-people-copy">{agent.display_name}{subtitle && <small>{subtitle}</small>}</span>
    <ChevronRight size={17} aria-hidden />
  </>;
  return agent.role === "personal"
    ? <button className="im-people-item" disabled={busy} onClick={() => onChat(agent)}>{content}</button>
    : <Link className="im-people-item" to={`/settings/agents/${encodeURIComponent(agent.agent_id)}`}>{content}</Link>;
}

function PersonProfile({ userId, viewer, onChat, busy }: {
  userId: string; viewer: string; onChat: (target: Contact) => void; busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language === "zh";
  const profile = useQuery({
    queryKey: ["person-profile", viewer, userId],
    queryFn: ({signal}) => getPerson(userId, signal),
    retry: false,
  });
  const actors = useMemo(() => profile.data
    ? [profile.data.person, ...profile.data.agents].map(contactAvatarActor) : [], [profile.data]);
  if (profile.isError) return <p role="alert">
    {zh ? "暂时无法查看此人的资料。" : "This profile is unavailable."}
    <button className="im-btn" onClick={() => void profile.refetch()}>{t("people.retry")}</button>
  </p>;
  if (!profile.data) return <p role="status">{t("common.loading")}</p>;
  const { person, agents } = profile.data;
  const self = viewer === userId;
  const groups = [
    {title:zh ? "个人助手" : "Personal assistant", items:agents.filter(a => a.role === "personal")},
    {title:zh ? (self ? "我的智能体" : "TA 的智能体") : "Managed Agents", items:agents.filter(a => a.role !== "personal")},
  ];
  return <AvatarIdentities actors={actors} source="contacts">
    <article className="im-person-profile">
      <header>
        <Avatar id={userId} size={76} />
        <div>
          <h2>{person.display_name}</h2>
          <span>@{person.username}</span>
        </div>
        {person.signature && <p>{person.signature}</p>}
        {self
          ? <Link className="im-btn im-btn-primary" to="/settings/account"><Pencil size={16} aria-hidden />{zh ? "编辑资料" : "Edit profile"}</Link>
          : <button className="im-btn im-btn-primary" disabled={busy} onClick={() => onChat(person)}>
              <MessageCircle size={17} aria-hidden />{t("people.message")}
            </button>}
      </header>
      {groups.map(({title,items}) => items.length > 0 && (
        <section key={title} aria-label={title}>
          <h3>{title}</h3>
          {items.map(agent => <AssistantRow key={agent.user_id} agent={agent} subtitle={agent.signature} onChat={onChat} busy={busy} />)}
        </section>
      ))}
    </article>
  </AvatarIdentities>;
}

/** Browse the team and preview the selected member's publicly visible profile. */
export function PeopleDirectoryPage() {
  const { t, i18n } = useTranslation();
  const zh = i18n.language === "zh";
  const mobile = useIsMobile();
  const {userId} = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const { isSoloOwnerSession, isSoloPersonalOnly } = useSoloWorkspaceState();
  const active = user?.membership_status === "active";
  const directoryRef = useRef<HTMLElement | null>(null);
  const sidebar = useResizablePaneWidth({
    storageKey: PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY,
    containerRef: directoryRef,
    disabled: mobile || !active,
  });
  const search = params.get("q") ?? "";
  const [term, setTerm] = useState(search.trim());
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState(false);
  useEffect(() => {
    const next = search.trim();
    if (!next) {
      setTerm("");
      return;
    }
    const timer = setTimeout(() => setTerm(next), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const directory = useInfiniteQuery({
    queryKey: ["people-directory", user?.id, term],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam, signal}) => listPeople(term, pageParam, signal),
    getNextPageParam: page => page.next_cursor ?? undefined,
    enabled: active && (!mobile || !userId),
  });
  const people = useMemo(() => directory.data?.pages.flatMap(page => page.items) ?? [], [directory.data]);
  const actors = useMemo(() => people.flatMap(({person, agents}) =>
    [contactAvatarActor(person), ...agents.map(contactAvatarActor)]), [people]);
  const selected = userId ?? (mobile ? undefined : people[0]?.person.user_id);
  const names = new Set<string>();
  const duplicate = new Set<string>();
  for (const {person} of people) {
    if (names.has(person.display_name)) duplicate.add(person.display_name);
    names.add(person.display_name);
  }
  const assistants = term ? people.flatMap(({person,agents}) => agents
    .filter(agent => agent.display_name.toLowerCase().includes(term.toLowerCase()))
    .map(agent => ({agent, owner: person.display_name}))) : [];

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

  if (!active) return <section className="im-people-personal-banner" data-testid="people-membership-guide">
    <h2>{t("people.personalSpaceTitle")}</h2>
    <p>{t("people.personalSpaceBody")}</p>
    <Link to="/membership">{t("people.openTeamAccess")}</Link>
  </section>;

  const searchLabel = zh ? "搜索姓名、账号或助手" : "Search name, username or assistant";
  return <AvatarIdentities actors={actors} source="contacts">
    {actionError && <p role="alert">{t("chat.contacts.failed")}</p>}
    <section ref={directoryRef} className="im-people-directory">
      <div
        className="im-people-sidebar"
        data-testid="people-sidebar"
        hidden={mobile && Boolean(userId)}
        style={mobile ? undefined : { width: `${sidebar.width}px`, flexBasis: `${sidebar.width}px` }}
      >
        <header>
          <h1>{t("people.title")}
            {directory.data && <small>{t(directory.hasNextPage ? "people.loadedCount" : "people.count", {count:people.length})}</small>}
          </h1>
          {( (isSoloOwnerSession && !isSoloPersonalOnly) || isTeamAdmin(user) ) && (
            <div className="im-people-header-actions">
              {isSoloOwnerSession && !isSoloPersonalOnly && (
                <button
                  type="button"
                  className="im-people-invite-btn"
                  data-testid="people-invite-teammates-btn"
                  onClick={() => openSoloTeamInviteDialog()}
                >
                  {zh ? "邀请同事" : "Invite teammates"}
                </button>
              )}
              {isTeamAdmin(user) && <Link to="/settings/company">{t("people.manageMembers")}</Link>}
            </div>
          )}
          <label>
            <Search size={16} aria-hidden />
            <input type="search" className="im-input" aria-label={searchLabel} placeholder={searchLabel}
              value={search} onChange={e => {
                const query = e.target.value;
                navigate({pathname:"/people", search:query ? "?" + new URLSearchParams({q:query}) : ""}, {replace:true});
              }} />
          </label>
        </header>
        <div className="im-people-results">
          {directory.isError && <div role={directory.data ? "status" : "alert"}>
            <p>{t(directory.data ? "computers.stale" : "people.loadError")}</p>
            <button className="im-btn" onClick={() => void (
              directory.isFetchNextPageError ? directory.fetchNextPage() : directory.refetch()
            )}>{t("people.retry")}</button>
          </div>}
          {directory.isPending && <p role="status">{t("common.loading")}</p>}
          {directory.isSuccess && !people.length && <p>{t("people.noSearchResults")}</p>}
          {term && people.length > 0 && <h3>{t("people.title")}</h3>}
          <ul>
            {people.map(({person}) => (
              <li key={person.user_id} data-testid={`person-row-${person.user_id}`}>
                <Link className="im-people-item" aria-current={selected === person.user_id ? "page" : undefined}
                  to={`/people/${encodeURIComponent(person.user_id)}${location.search}`}>
                  <Avatar id={person.user_id} size={36} />
                  <span className="im-people-copy">{person.display_name}
                    {(term || duplicate.has(person.display_name)) && <small>@{person.username}</small>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {assistants.length > 0 && <>
            <h3>{zh ? "助手" : "Assistants"}</h3>
            {assistants.map(({agent,owner}) => <AssistantRow key={agent.user_id} agent={agent} subtitle={owner} onChat={openDirectChat} busy={!!pendingId} />)}
          </>}
          {directory.hasNextPage && !directory.isFetchNextPageError && (
            <button className="im-btn" disabled={directory.isFetching} onClick={() => void directory.fetchNextPage()}>
              {t(directory.isFetchingNextPage ? "common.loading" : "people.loadMore")}
            </button>
          )}
        </div>
      </div>
      {!mobile && (
        <ResizablePaneSplitter
          testId="people-sidebar-splitter"
          ariaLabel={t("people.resizeList")}
          width={sidebar.width}
          minWidth={sidebar.minWidth}
          maxWidth={sidebar.maxWidth}
          isDragging={sidebar.isDragging}
          onPointerDown={sidebar.startDrag}
          onDoubleClick={sidebar.resetWidth}
          onNudge={sidebar.nudgeWidth}
          onReset={sidebar.resetWidth}
        />
      )}
      {selected && <div className="im-people-detail" key={selected}>
        {mobile && <header>
          <button aria-label={t("common.back")} onClick={() => location.key === "default"
            ? navigate("/people" + location.search, {replace:true}) : navigate(-1)}>
            <ChevronLeft size={22} aria-hidden />
          </button>
          {zh ? "个人资料" : "Profile"}
        </header>}
        <PersonProfile userId={selected} viewer={user.id} onChat={openDirectChat} busy={!!pendingId} />
      </div>}
    </section>
  </AvatarIdentities>;
}

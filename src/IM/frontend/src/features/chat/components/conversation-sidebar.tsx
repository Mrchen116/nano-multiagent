import { localizeInlineEmojiPreview } from "@nano/product-contracts/default-emojis";
import { useMentionDirectory } from "./mention-directory";
import { memo } from "react";
import { Pin, Volume2, VolumeX } from "lucide-react";
import { useOptionalArtifactWorkspace, type ConversationAudioSummary } from "../artifacts/artifact-context";
import { conversationPreview, formatConversationDate } from "./conversation-preview";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MessageSearchResult } from '../chat-api';

import { useTranslation } from "../../../i18n";
import { classifyConversationKind, type Conversation, type ConversationKind } from "../chat-types";
import type { Contact } from "../contacts-api";
import { Avatar, ConversationAvatar, contactPresenceStatus, type AvatarStatus } from "./avatar";
import { resolveContactStatus, type AgentDisplayStatus } from "../agent-presence";
import { ConversationMutedIcon, ConversationUnreadBadge } from "./conversation-unread-badge";
import { FailedSendRowIndicator } from "./optimistic-send-bubble";
import { useFailedSendConversationIds } from "../optimistic-send-store";
import { NewConversationMenu } from "./new-conversation-menu";
import {
  getDistillConversationUnavailableKey,
  isDistillConversationEligible,
} from "./distill-selection";
import { hasSidebarContextActions, SidebarRowContextMenu } from "./sidebar-context-menu";
import { hasBlockingOverlayOpen, useOptionalWorkspaceLayout } from "../use-workspace-layout";

interface SidebarAgent {
  agent_id: string;
  display_name?: string;
  status: AvatarStatus | null;
  displayStatus?: AgentDisplayStatus;
}

type FilterKey = "all" | ConversationKind;
type SidebarSearchState = { query: string; filter: FilterKey; pages: number; scrollTop: number; listFilter?: FilterKey };

const FILTER_ORDER: FilterKey[] = ["all", "direct-user", "direct-agent", "group", "agent-network"];
const CONTACT_PREVIEW_LIMIT = 5;
const UNCHATTED_COLLEAGUES_LIMIT = 6;

const FILTER_LABEL: Record<FilterKey, string> = {
  all: "chat.list.filters.all",
  "direct-agent": "chat.list.filters.agent",
  group: "chat.list.filters.group",
  "agent-network": "chat.list.filters.network",
  "direct-user": "chat.list.filters.people"
};

export interface ConversationSidebarProps {
  conversations: Conversation[];
  searchConversations?: Conversation[];
  personalAgentEntry?: ReactNode;
  joinRequestsEntry?: ReactNode;
  emptyLabel?: string;
  savedChats?: {conversation_id:string;title:string}[];
  selfUserId?: string | null;
  activeConversationId: string | null;
  onSelect(conversationId: string): void;
  searchMessages?(query: string, kind: string, cursor?: string, signal?: AbortSignal): Promise<MessageSearchResult>;
  onSelectMessage?(conversationId: string, messageId: string, threadRootMessageId?: string): void;
  initialSearch?: SidebarSearchState;
  onSearchChange?(state: SidebarSearchState): void;
  onDiscover?(): void;
  onNewGroup(): void;
  onNewChat?(): void;
  soloMode?: boolean;
  onInviteOrPair?(): void;
  onJoinTeam?(): void;
  contacts?: Contact[];
  onStartDirectChat?(contact: Contact): void | Promise<void>;
  onOpenPeopleDirectory?(): void;
  agents?: SidebarAgent[];
  distillMode?: boolean;
  selectedDistillConversationIds?: Set<string>;
  selectedDistillSourceNodeId?: string | null;
  selectedDistillEligibleCount?: number;
  distillNotice?: string | null;
  onToggleDistillConversation?(conversationId: string): void;
  onEnterDistillMode?(conversationId?: string): void;
  onCancelDistillMode?(): void;
  onStartDistill?(): void;
  draftPreviews?: ReadonlyMap<string, string>;
  /** Authoritative personal assistant conversation ID (pinned entry managed separately, never pinnable as ordinary row). */
  personalConversationId?: string | null;
  onTogglePin?(conversation: Conversation): void;
  onToggleMute?(conversation: Conversation): void;
  onMarkRead?(conversation: Conversation): void;
}


function formatSearchDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isNaN(date.getTime()) && date.getFullYear() !== new Date().getFullYear())
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  return formatConversationDate(iso);
}

function highlightMatch(text: string, query: string): ReactNode {
  const index = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (!query.trim() || index < 0) return text;
  return <>{text.slice(0, index)}<mark>{text.slice(index, index + query.trim().length)}</mark>{text.slice(index + query.trim().length)}</>;
}

function SidebarRowContents({ avatar, avatarTestId, title, titleSuffix, detail, previewLeading, preview, badge }: {
  avatar: ReactNode;
  avatarTestId?: string;
  title: ReactNode;
  titleSuffix?: ReactNode;
  detail: ReactNode;
  previewLeading?: ReactNode;
  preview: ReactNode;
  badge?: ReactNode;
}) {
  return <>
    <span data-testid={avatarTestId} className="chat-sidebar-row-avatar">{avatar}</span>
    <span className="chat-sidebar-row-body">
      <span className="chat-sidebar-row-title-line">
        <span className="chat-sidebar-row-title">{title}</span>
        {titleSuffix}
        {detail}
      </span>
      <span className="chat-sidebar-row-preview-line">
        {previewLeading}
        <span className="chat-sidebar-row-preview">{preview}</span>
        {badge}
      </span>
    </span>
  </>;
}

// Selection changes the row button. Keep the other conversations' message previews and avatars mounted.
const ChatRowSummary = memo(function ChatRowSummary({chat, selfUserId, agentStatus, agentDisabled = false, preview, draftPreview, query, reason, hasFailedSend, sidebarAudio}: {
  chat:Conversation; selfUserId:string|null; agentStatus:AvatarStatus|null; agentDisabled?:boolean; preview:string; draftPreview?:string; query:string; reason:string|null; hasFailedSend?:boolean; sidebarAudio?: ConversationAudioSummary;
}) {
  const {t, i18n} = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const date = formatConversationDate(chat.last_message_at);
  return <SidebarRowContents
    avatar={<ConversationAvatar chat={chat} selfUserId={selfUserId} size={36} status={agentStatus} groupLabel={t("chat.list.filters.group")} />}
    avatarTestId={`conv-avatar-${chat.id}`}
    title={query ? highlightMatch(chat.title,query) : chat.title}
    titleSuffix={
      <>
        {agentDisabled && <span className="im-agent-lifecycle-badge">{t("chat.identityCard.disabledBadge")}</span>}
        {chat.is_pinned && <Pin size={12} className="chat-sidebar-pin-icon" aria-hidden="true" data-testid={`conv-pin-${chat.id}`} />}
        {sidebarAudio && (sidebarAudio.playingCount > 0 || sidebarAudio.mutedCount > 0) && (
          <span
            className={`chat-sidebar-audio-badge${sidebarAudio.playingCount > 0 ? " is-playing" : " is-muted"}`}
            data-testid={`conv-audio-${chat.id}`}
            title={
              sidebarAudio.playingCount > 0
                ? zh
                  ? "该会话侧边栏网页正在播放声音"
                  : "Sidebar page playing audio in this chat"
                : zh
                  ? "该会话侧边栏网页已静音"
                  : "Sidebar page muted in this chat"
            }
          >
            {sidebarAudio.playingCount > 0 ? <Volume2 size={12} /> : <VolumeX size={12} />}
          </span>
        )}
        <ConversationMutedIcon muted={chat.is_muted} />
      </>
    }
    detail={reason ? <span className="chat-sidebar-run-state">{reason}</span>
      : date && <span className="chat-sidebar-row-time">{date}</span>}
    previewLeading={hasFailedSend ? <FailedSendRowIndicator /> : undefined}
    preview={draftPreview && !query ? (
      <>
        <span className="chat-sidebar-draft-tag">{zh ? "[草稿]" : "[Draft]"}</span>{" "}
        {localizeInlineEmojiPreview(draftPreview, zh ? "zh" : "en")}
      </>
    ) : query ? highlightMatch(preview,query) : preview}
    badge={<ConversationUnreadBadge conversation={chat} />}
  />;
});

export const GLOBAL_CHAT_SEARCH_EVENT = "crewden:global-search";

export function ConversationSidebar({
  conversations,
  searchConversations = conversations,
  personalAgentEntry,
  joinRequestsEntry,
  emptyLabel,
  savedChats = [],
  selfUserId = null,
  activeConversationId,
  onSelect,
  searchMessages,
  onSelectMessage,
  initialSearch,
  onSearchChange,
  onDiscover,
  onNewGroup,
  onNewChat,
  soloMode = false,
  onInviteOrPair,
  onJoinTeam,
  contacts,
  onStartDirectChat,
  onOpenPeopleDirectory,
  agents,
  distillMode = false,
  selectedDistillConversationIds = new Set(),
  selectedDistillSourceNodeId = null,
  selectedDistillEligibleCount = 0,
  distillNotice = null,
  onToggleDistillConversation,
  onEnterDistillMode,
  onCancelDistillMode,
  onStartDistill,
  draftPreviews,
  personalConversationId = null,
  onTogglePin,
  onToggleMute,
  onMarkRead,
}: ConversationSidebarProps) {
  const { t } = useTranslation();
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const conversationAudioMap = artifactWorkspace?.conversationAudioMap;
  const visibleFilters = useMemo(
    () => (soloMode ? FILTER_ORDER.filter((key) => key !== "direct-user") : FILTER_ORDER),
    [soloMode],
  );
  const [filter, setFilter] = useState<FilterKey>(() =>
    soloMode && initialSearch?.filter === "direct-user" ? "all" : (initialSearch?.filter ?? "all"),
  );
  const [search, setSearch] = useState(initialSearch?.query ?? "");
  const [searchActive, setSearchActive] = useState(Boolean(initialSearch?.query));
  const failedSendConversationIds = useFailedSendConversationIds(selfUserId);
  const [searchResult, setSearchResult] = useState<MessageSearchResult | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [retrySearch, setRetrySearch] = useState(0);
  const searchAbort = useRef<AbortController | null>(null);
  const searchState = useRef<SidebarSearchState>(initialSearch ?? {query:'',filter:'all',pages:1,scrollTop:0});
  const listFilter = useRef<FilterKey>(initialSearch?.listFilter ?? initialSearch?.filter ?? "all");
  const listRef = useRef<HTMLUListElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingSearchFocusRef = useRef(false);
  const restoreScroll = useRef<number | null>(initialSearch?.scrollTop ?? null);
  const [pendingContactId, setPendingContactId] = useState<string | null>(null);
  const [showAllContacts, setShowAllContacts] = useState(false);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  const shortcutLabel = isMac ? "⌘K" : "Ctrl+K";
  const saveSearch = (update: Partial<SidebarSearchState>) => {
    searchState.current = {...searchState.current, ...update};
    onSearchChange?.(searchState.current);
  };
  const workspaceLayout = useOptionalWorkspaceLayout();
  const [contextMenu, setContextMenu] = useState<{ conversationId: string; x: number; y: number } | null>(null);
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);

  useEffect(() => {
    setShowAllContacts(false);
    setActiveSearchIndex(0);
  }, [search, filter]);

  const listVisibleInFourPane = workspaceLayout?.solved.visible.list ?? true;
  useEffect(() => {
    if (!pendingSearchFocusRef.current || !listVisibleInFourPane) return;
    pendingSearchFocusRef.current = false;
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [listVisibleInFourPane]);

  useEffect(() => {
    function activateGlobalSearch() {
      if (distillMode || !searchInputRef.current || hasBlockingOverlayOpen()) return false;
      const shouldRevealList = Boolean(
        workspaceLayout?.isDesktopFourPane && !workspaceLayout.solved.visible.list,
      );
      if (!searchActive && searchMessages) {
        listFilter.current = filter;
        saveSearch({ listFilter: filter });
        setSearchActive(true);
      }
      if (shouldRevealList) {
        pendingSearchFocusRef.current = true;
        workspaceLayout?.revealList();
      } else {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
      return true;
    }

    function handleGlobalKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey) return;
      if (activateGlobalSearch()) {
        event.preventDefault();
      }
    }

    function handleGlobalSearchEvent(event: Event) {
      // Chat sidebar owns global search while mounted; prevent fallback focus leaks during modal/distill blocks.
      event.preventDefault();
      activateGlobalSearch();
    }

    window.addEventListener("keydown", handleGlobalKeyDown);
    window.addEventListener(GLOBAL_CHAT_SEARCH_EVENT, handleGlobalSearchEvent);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
      window.removeEventListener(GLOBAL_CHAT_SEARCH_EVENT, handleGlobalSearchEvent);
    };
  }, [distillMode, filter, searchActive, searchMessages, workspaceLayout]);

  const directory = useMentionDirectory();
  // Fingerprint directory contents so periodic polling with identical contacts does not reset open
  // search results/pagination, while losing a contact or renaming one still refreshes snippets.
  const directoryKey = useMemo(
    () =>
      [...directory.entries()]
        .map(([k, v]) => `${k}=${v}`)
        .sort()
        .join("\0"),
    [directory],
  );
  useEffect(() => {
    const q = search.trim();
    if (!q || !searchMessages || distillMode) { setSearchResult(null); setSearchError(false); setSearchLoading(false); return; }
    const controller = new AbortController(); searchAbort.current = controller;
    setSearchResult(null); setSearchError(false); setSearchLoading(true);
    const pages = searchState.current.pages;
    const timer = setTimeout(() => {
      void (async () => {
        let result = await searchMessages(q, filter, undefined, controller.signal);
        const messages = [...result.messages];
        for (let page = 1; page < pages && result.next_cursor && !controller.signal.aborted; page++) {
          result = await searchMessages(q, filter, result.next_cursor, controller.signal);
          messages.push(...result.messages);
        }
        return {...result, messages};
      })().then(result => {
        if (!controller.signal.aborted) setSearchResult(result);
      }).catch(() => { if (!controller.signal.aborted) setSearchError(true); })
        .finally(() => { if (!controller.signal.aborted) setSearchLoading(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, filter, searchMessages, distillMode, retrySearch, directoryKey]);

  useEffect(() => {
    if (searchResult && restoreScroll.current !== null && listRef.current) {
      listRef.current.scrollTop = restoreScroll.current;
      restoreScroll.current = null;
    }
  }, [searchResult]);

  const loadMore = () => {
    if (!searchMessages || !searchResult?.next_cursor || searchLoading) return;
    const signal = searchAbort.current?.signal;
    setSearchLoading(true); setSearchError(false);
    void searchMessages(search.trim(), filter, searchResult.next_cursor, signal).then(result => {
      if (!signal?.aborted) {
        setSearchResult(previous => ({ ...result, messages: [...(previous?.messages ?? []), ...result.messages] }));
        saveSearch({pages:searchState.current.pages+1});
      }
    }).catch(() => { if (!signal?.aborted) setSearchError(true); })
      .finally(() => { if (!signal?.aborted) setSearchLoading(false); });
  };

  const previews = useMemo(() => new Map(searchConversations.map(c =>
    [c.id, conversationPreview(c, t, directory)]
  )), [searchConversations, t, directory]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (searchActive ? searchConversations : conversations).filter((c) => {
      const kind = classifyConversationKind(c);
      if (filter === "all" && !q && c.is_observer) return false;
      if (filter !== "all" && kind !== filter) return false;
      if (!q) return true;
      const haystack = `${c.title} ${previews.get(c.id) ?? ""}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [conversations, searchConversations, searchActive, filter, search, previews]);

  const matchedContacts = useMemo(() => {
    const rawQ = search.trim().toLowerCase();
    if (!rawQ || distillMode || !contacts?.length || !onStartDirectChat) return [];
    if (filter !== "all" && filter !== "direct-user" && filter !== "direct-agent") return [];
    const userQ = rawQ.startsWith("@") ? rawQ.slice(1) : rawQ;
    const matchedDirectHumans = new Set<string>();
    const matchedDirectAgents = new Set<string>();
    for (const c of filtered) {
      if (c.type !== "direct" || c.external_source || c.direct_kind === "agent-agent" || c.is_observer) continue;
      for (const p of c.participants) {
        if (p.type === "user") {
          const uid = p.user_id ?? p.id;
          if (uid !== selfUserId) matchedDirectHumans.add(uid);
        } else if (p.type === "agent") {
          matchedDirectAgents.add(p.id);
        }
      }
    }
    return contacts
      .filter((c) => {
        if (c.user_id === selfUserId) return false;
        if (filter === "direct-user" && c.kind !== "human") return false;
        if (filter === "direct-agent" && c.kind !== "agent") return false;
        if (c.kind === "human" && matchedDirectHumans.has(c.user_id)) return false;
        if (c.kind === "agent" && c.agent_id && matchedDirectAgents.has(c.agent_id)) return false;
        const fields = [c.display_name, c.agent_id ?? "", c.owner_display_name ?? ""];
        if (fields.some((val) => val.toLowerCase().includes(rawQ))) return true;
        if (c.username && userQ) {
          const uname = c.username.toLowerCase();
          return uname.includes(rawQ) || uname.includes(userQ);
        }
        return false;
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === "human" ? -1 : 1;
        return a.display_name.localeCompare(b.display_name);
      });
  }, [search, distillMode, contacts, onStartDirectChat, filter, filtered, selfUserId]);

  const unchattedColleagues = useMemo(() => {
    if (searchActive || search.trim() || distillMode || filter !== "direct-user" || !contacts?.length || !onStartDirectChat) {
      return [];
    }
    const existingDirectHumans = new Set<string>();
    for (const c of searchConversations) {
      if (c.type !== "direct" || c.external_source || c.direct_kind === "agent-agent" || c.is_observer) continue;
      for (const p of c.participants) {
        if (p.type === "user") {
          const uid = p.user_id ?? p.id;
          if (uid !== selfUserId) existingDirectHumans.add(uid);
        }
      }
    }
    return contacts
      .filter((c) => c.kind === "human" && c.user_id !== selfUserId && !existingDirectHumans.has(c.user_id))
      .sort((a, b) => a.display_name.localeCompare(b.display_name));
  }, [searchActive, search, distillMode, filter, contacts, onStartDirectChat, searchConversations, selfUserId]);

  const totalColleaguesCount = useMemo(
    () => (contacts ?? []).filter((c) => c.kind === "human" && c.user_id !== selfUserId).length,
    [contacts, selfUserId]
  );

  const visibleMatchedContacts = useMemo(
    () => (showAllContacts ? matchedContacts : matchedContacts.slice(0, CONTACT_PREVIEW_LIMIT)),
    [showAllContacts, matchedContacts],
  );

  const openContactChat = useCallback(
    (contact: Contact) => {
      if (!onStartDirectChat || pendingContactId) return;
      setPendingContactId(contact.user_id);
      void Promise.resolve(onStartDirectChat(contact)).finally(() => setPendingContactId(null));
    },
    [onStartDirectChat, pendingContactId],
  );

  const searchItems = useMemo(() => {
    const q = search.trim();
    if (!q || distillMode) return [] as Array<{ key: string; activate(): void }>;
    const items: Array<{ key: string; activate(): void }> = [];
    for (const c of filtered) {
      items.push({ key: `conv:${c.id}`, activate: () => onSelect(c.id) });
    }
    for (const contact of visibleMatchedContacts) {
      items.push({ key: `contact:${contact.user_id}`, activate: () => openContactChat(contact) });
    }
    if (searchMessages && searchResult?.messages.length) {
      for (const message of searchResult.messages) {
        items.push({
          key: `msg:${message.message_id}`,
          activate: () =>
            message.thread_root_message_id
              ? onSelectMessage?.(message.conversation_id, message.message_id, message.thread_root_message_id)
              : onSelectMessage?.(message.conversation_id, message.message_id),
        });
      }
    }
    return items;
  }, [search, distillMode, filtered, visibleMatchedContacts, searchMessages, searchResult, onSelect, onSelectMessage, openContactChat]);

  const effectiveSearchIndex =
    searchItems.length === 0 ? -1 : Math.min(Math.max(activeSearchIndex, 0), searchItems.length - 1);
  const activeSearchKey = effectiveSearchIndex >= 0 ? searchItems[effectiveSearchIndex]?.key ?? null : null;

  useEffect(() => {
    if (!activeSearchKey || !listRef.current) return;
    const rows = listRef.current.querySelectorAll<HTMLElement>("[data-search-item-key]");
    for (const row of rows) {
      if (row.dataset.searchItemKey === activeSearchKey) {
        row.scrollIntoView?.({ block: "nearest" });
        break;
      }
    }
  }, [activeSearchKey]);

  function startChatRow(contact: Contact, source: "contact" | "colleague", subtitle: string) {
    const match = source === "contact";
    const isDisabledAgent = match && contact.kind === "agent" && resolveContactStatus(contact) === "disabled";
    const itemKey = match ? `contact:${contact.user_id}` : undefined;
    const keyboardActive = Boolean(itemKey && itemKey === activeSearchKey);
    return (
      <li key={`${source}:${contact.user_id}`}>
        <button
          type="button"
          className={`chat-sidebar-row${keyboardActive ? " chat-sidebar-row--keyboard-active" : ""}`}
          data-search-item-key={itemKey}
          aria-selected={keyboardActive ? "true" : undefined}
          disabled={pendingContactId === contact.user_id}
          onClick={() => openContactChat(contact)}
        >
          <SidebarRowContents
            avatar={<Avatar id={contact.user_id} size={36} status={match ? (contact.kind === "agent" ? contactPresenceStatus(contact) : contact.status) : undefined} />}
            title={match ? highlightMatch(contact.display_name, search.replace(/^@/, "")) : contact.display_name}
            titleSuffix={isDisabledAgent ? <span className="im-agent-lifecycle-badge">{t("chat.identityCard.disabledBadge")}</span> : undefined}
            detail={<span className="chat-sidebar-row-time">{t("chat.list.startChat")}</span>}
            preview={match ? highlightMatch(subtitle, search) : subtitle}
          />
        </button>
      </li>
    );
  }

  const exitSearch = () => {
    setSearchActive(false);
    setSearch("");
    setShowAllContacts(false);
    setFilter(listFilter.current);
    restoreScroll.current = null;
    saveSearch({query:"", filter:listFilter.current, pages:1, scrollTop:0});
  };

  return (
    <aside className={`chat-sidebar${searchActive ? " chat-sidebar--searching" : ""}`} aria-label={searchActive ? t("chat.list.searchTitle") : t("chat.list.header")} onClick={() => setContextMenu(null)}>
      <header className="chat-sidebar-header">
        <div className="chat-sidebar-header-row" inert={searchActive}>
          <span className="chat-sidebar-title">{t("chat.list.header")}</span>
          <NewConversationMenu onNewChat={onNewChat} onNewGroup={onNewGroup} onDiscover={onDiscover} onInviteOrPair={onInviteOrPair} onJoinTeam={onJoinTeam}
            onGenerateSkill={distillMode ? undefined : onEnterDistillMode} />
        </div>
        {distillMode && (
          <div className="chat-sidebar-distill-actions">
            <button type="button" className="chat-sidebar-action" onClick={onCancelDistillMode}>
              {t("chat.list.cancel")}
            </button>
            <button
              type="button"
              className="chat-sidebar-action chat-sidebar-action--primary"
              disabled={selectedDistillEligibleCount === 0}
              onClick={onStartDistill}
            >
              {t("chat.list.distillToSkill")}
            </button>
          </div>
        )}
        {distillMode && distillNotice ? (
          <p className="chat-distill-error" role="alert">
            {distillNotice}
          </p>
        ) : null}
        <div className="chat-search-input-row">
        <button type="button" className="chat-search-back" aria-label={t("chat.list.exitSearch")} aria-hidden={!searchActive} disabled={!searchActive} tabIndex={searchActive ? 0 : -1} onClick={exitSearch}>‹</button>
        <input
          ref={searchInputRef}
          type="search"
          role="searchbox"
          className="chat-sidebar-search"
          placeholder={t("chat.list.search")}
          value={search}
          onFocus={() => { if (!searchActive && searchMessages && !distillMode) { listFilter.current = filter; saveSearch({listFilter:filter}); setSearchActive(true); } }}
          onChange={(e) => { restoreScroll.current = null; setSearch(e.target.value); saveSearch({query:e.target.value,filter,pages:1,scrollTop:0}); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape" && searchActive) {
              e.preventDefault();
              exitSearch();
              searchInputRef.current?.blur();
              return;
            }
            if (distillMode || !search.trim() || searchItems.length === 0) return;
            const noModifiers = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
            if (e.key === "ArrowDown" && noModifiers) {
              e.preventDefault();
              setActiveSearchIndex((i) => (i + 1) % searchItems.length);
            } else if (e.key === "ArrowUp" && noModifiers) {
              e.preventDefault();
              setActiveSearchIndex((i) => (i - 1 + searchItems.length) % searchItems.length);
            } else if (e.key === "Enter" && noModifiers && effectiveSearchIndex >= 0) {
              e.preventDefault();
              searchItems[effectiveSearchIndex]?.activate();
            }
          }}
        />
        {!searchActive && !search && !distillMode && <kbd className="chat-search-shortcut" aria-hidden="true">{shortcutLabel}</kbd>}
        {searchActive && search && <button type="button" className="chat-search-clear" aria-label={t("chat.list.clearSearch")} onClick={() => { restoreScroll.current = null; setSearch(""); saveSearch({query:"",filter,pages:1,scrollTop:0}); searchInputRef.current?.focus(); }}>×</button>}
        </div>

      </header>
      {contextMenu ? (() => {
        const targetConversation =
          searchConversations.find((c) => c.id === contextMenu.conversationId) ??
          conversations.find((c) => c.id === contextMenu.conversationId);
        if (!targetConversation) return null;
        return (
          <SidebarRowContextMenu
            conversation={targetConversation}
            anchor={{ x: contextMenu.x, y: contextMenu.y }}
            allowPin={targetConversation.id !== personalConversationId}
            onTogglePin={onTogglePin}
            onToggleMute={onToggleMute}
            onMarkRead={onMarkRead}
            onEnterDistillMode={onEnterDistillMode}
            onClose={() => setContextMenu(null)}
          />
        );
      })() : null}
      {joinRequestsEntry}
      {!searchActive && personalAgentEntry}
      <div className="chat-sidebar-filters" role="tablist">
        {visibleFilters.map((key) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={`chat-sidebar-filter${filter === key ? " chat-sidebar-filter--active" : ""}`}
            onClick={() => { restoreScroll.current = null; setFilter(key); saveSearch({query:search,filter:key,pages:1,scrollTop:0}); if (searchActive) searchInputRef.current?.focus(); }}
          >
            {t(FILTER_LABEL[key])}
          </button>
        ))}
      </div>
      <ul ref={listRef} className="chat-sidebar-list" onScroll={event => { if (search.trim() && !searchLoading) saveSearch({scrollTop:event.currentTarget.scrollTop}); }}>
        {searchActive && !search.trim() ? <li className="chat-search-hint">{t('chat.list.searchHint')}</li> : null}
        {search.trim() && searchMessages && !distillMode && filtered.length > 0 ? <li className="chat-search-heading">{t('chat.list.conversationResults')}</li> : null}
        {!searchActive && !distillMode && filter === "all" && savedChats.map(chat => (
          <li key={chat.conversation_id}><button type="button" className="chat-sidebar-row" onClick={() => onSelect(chat.conversation_id)}>
            <span className="chat-sidebar-row-title">{chat.title}</span></button></li>
        ))}
        {(filter !== "all" || !savedChats.length) && filtered.length === 0 && !searchActive && matchedContacts.length === 0 && unchattedColleagues.length === 0 ? (
          <li className="chat-sidebar-empty">{search.trim() ? t('chat.list.noConversationResults') : emptyLabel ?? t("chat.list.empty")}</li>
        ) : (
          (searchActive && !search.trim() ? [] : filtered).map((c) => {
            const active = c.id === activeConversationId;
            const kind = classifyConversationKind(c);
            const distillUnavailableKey = distillMode ? getDistillConversationUnavailableKey(c) : null;
            const crossGateway = Boolean(
              selectedDistillSourceNodeId
              && c.source_node_id
              && c.source_node_id !== selectedDistillSourceNodeId
            );
            const distillUnavailableReason = crossGateway
              ? t("chat.list.differentGateway")
              : distillUnavailableKey
              ? t(`chat.list.${distillUnavailableKey}`)
              : null;
            const distillDisabled = distillUnavailableReason !== null;
            const distillSelected = isDistillConversationEligible(c)
              && selectedDistillConversationIds.has(c.id);
            const agentParticipant = c.participants.find((p) => p.type === "agent");
            const agentRow = agentParticipant
              ? agents?.find((a) => a.agent_id === agentParticipant.id)
              : null;
            const agentStatus = kind === "direct-agent" && agentParticipant
              ? (agentRow?.status ?? null)
              : null;
            const agentDisabled = kind === "direct-agent" && agentRow?.displayStatus === "disabled";
            const preview = previews.get(c.id) ?? "";
            const highlight = searchActive && !distillMode;
            const draftPreview = !active && !highlight ? draftPreviews?.get(c.id) : undefined;
            const itemKey = search.trim() && !distillMode ? `conv:${c.id}` : undefined;
            const keyboardActive = Boolean(itemKey && itemKey === activeSearchKey);
            const sidebarAudio = !active ? conversationAudioMap?.get(c.id) : undefined;
            const content = <ChatRowSummary chat={c} selfUserId={selfUserId} agentStatus={agentStatus} agentDisabled={agentDisabled}
              preview={preview} draftPreview={draftPreview} query={highlight ? search : ""} reason={distillMode ? distillUnavailableReason : null}
              hasFailedSend={failedSendConversationIds.has(c.id)} sidebarAudio={sidebarAudio} />;
            return (
              <li key={c.id}>
                {distillMode ? (
                  <label
                    className={`chat-sidebar-row chat-sidebar-row--selectable${active ? " chat-sidebar-row--active" : ""}${distillDisabled ? " chat-sidebar-row--disabled" : ""}`}
                    aria-disabled={distillDisabled ? "true" : undefined}
                  >
                    <input
                      type="checkbox"
                      className="chat-sidebar-check"
                      checked={distillSelected}
                      disabled={distillDisabled}
                      onChange={() => onToggleDistillConversation?.(c.id)}
                    />
                    {content}
                  </label>
                ) : (
                  <button
                    type="button"
                    className={`chat-sidebar-row${active ? " chat-sidebar-row--active" : ""}${keyboardActive ? " chat-sidebar-row--keyboard-active" : ""}`}
                    data-search-item-key={itemKey}
                    aria-selected={keyboardActive ? "true" : undefined}
                    onClick={() => onSelect(c.id)}
                    onContextMenu={(event) => {
                      if (
                        !hasSidebarContextActions(c, {
                          allowPin: c.id !== personalConversationId,
                          hasPin: Boolean(onTogglePin),
                          hasMute: Boolean(onToggleMute),
                          hasMarkRead: Boolean(onMarkRead),
                          hasDistill: Boolean(onEnterDistillMode),
                        })
                      ) {
                        setContextMenu(null);
                        return;
                      }
                      event.preventDefault();
                      event.stopPropagation();
                      setContextMenu({ conversationId: c.id, x: event.clientX, y: event.clientY });
                    }}
                    aria-current={active ? "true" : undefined}
                  >
                    {content}
                  </button>
                )}
              </li>
            );
          })
        )}
        {matchedContacts.length > 0 && !distillMode ? <>
          <li className="chat-search-heading">{t("chat.list.contactResults")}</li>
          {visibleMatchedContacts.map((contact) => {
            const subtitle = contact.kind === "human"
              ? (contact.username ? `@${contact.username}` : t("chat.contacts.person"))
              : [contact.owner_display_name, contact.role === "personal" ? t("pa.label") : contact.node_name].filter(Boolean).join(" · ");
            return startChatRow(contact, "contact", subtitle);
          })}
          {!showAllContacts && matchedContacts.length > CONTACT_PREVIEW_LIMIT ? (
            <li>
              <button type="button" className="chat-search-more" onClick={() => setShowAllContacts(true)}>
                {t("chat.list.showAllContacts", { count: matchedContacts.length })}
              </button>
            </li>
          ) : null}
        </> : null}
        {unchattedColleagues.length > 0 ? <>
          <li className="chat-search-heading">{t("chat.list.teamColleagues")}</li>
          {unchattedColleagues.slice(0, UNCHATTED_COLLEAGUES_LIMIT).map((colleague) => {
            const pa = contacts?.find((c) => c.kind === "agent" && c.role === "personal" && (c.owner_user_id ?? c.owner_id) === colleague.user_id);
            const subtitle = [colleague.username ? `@${colleague.username}` : t("chat.contacts.person"), pa ? t("chat.contacts.hasAssistant", { name: pa.display_name }) : null].filter(Boolean).join(" · ");
            return startChatRow(colleague, "colleague", subtitle);
          })}
          {unchattedColleagues.length > UNCHATTED_COLLEAGUES_LIMIT && onOpenPeopleDirectory ? (
            <li>
              <button type="button" className="chat-search-more" onClick={onOpenPeopleDirectory}>
                {t("chat.list.openPeopleDirectory", { count: totalColleaguesCount })}
              </button>
            </li>
          ) : null}
        </> : null}
        {search.trim() && searchMessages && !distillMode ? <>
          {searchResult && searchResult.messages.length > 0 ? <li className="chat-search-heading">{t('chat.list.messageResults')}</li> : null}
          {searchResult?.messages.map(message => {
            const chat = searchConversations.find(c => c.id === message.conversation_id);
            const itemKey = `msg:${message.message_id}`;
            const keyboardActive = itemKey === activeSearchKey;
            return <li key={message.message_id}>
            <button
              type="button"
              className={`chat-sidebar-row chat-search-result${keyboardActive ? " chat-sidebar-row--keyboard-active" : ""}`}
              data-search-item-key={itemKey}
              aria-selected={keyboardActive ? "true" : undefined}
              onClick={() => message.thread_root_message_id
                ? onSelectMessage?.(message.conversation_id, message.message_id, message.thread_root_message_id)
                : onSelectMessage?.(message.conversation_id, message.message_id)}
            >
              <span className="chat-sidebar-row-avatar"><ConversationAvatar chat={chat} selfUserId={selfUserId} size={36} groupLabel={t("chat.list.filters.group")} /></span>
              <span className="chat-sidebar-row-body"><span className="chat-sidebar-row-title-line"><span className="chat-sidebar-row-title">{message.conversation_name}</span><span className="chat-sidebar-row-time">{formatSearchDate(message.created_at)}</span></span>
                <span className="chat-search-snippet">{message.sender_name}: {highlightMatch(message.snippet, search)}</span></span>
            </button>
          </li>; })}
          {searchLoading ? <li className="chat-sidebar-empty" role="status">{t('chat.list.searchLoading')}</li> : null}
          {searchError ? <li className="chat-sidebar-empty" role="alert">{t('chat.list.searchError')} <button type="button" onClick={() => searchResult?.next_cursor ? loadMore() : setRetrySearch(n => n + 1)}>{t('chat.list.retrySearch')}</button></li> : null}
          {!searchLoading && !searchError && searchResult && !searchResult.messages.length && filtered.length === 0 && matchedContacts.length === 0 ? <li className="chat-search-empty">{t('chat.list.noSearchResults')}</li> : null}
          {!searchLoading && !searchError && searchResult?.next_cursor ? <li><button type="button" className="chat-search-more" onClick={loadMore}>{t('chat.list.loadMore')}</button></li> : null}
        </> : null}
      </ul>
    </aside>
  );
}

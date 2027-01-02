import { contactMatcher } from "@nano/product-contracts/im-chat-http";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "../../../i18n";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { AgentCreatePage } from "../../settings/agents/agent-create-page";
import { accountEnabled, useAuthStore } from "../../auth/auth-store";
import { listContacts, type Contact } from "../contacts-api";
import { Avatar, contactPresenceStatus } from "./avatar";
import { resolveContactStatus } from "../agent-presence";
import { isImeComposing } from "../ime-guard";

type ContactFilter = "all" | "human" | "agent";

export function NewChatModal({ onClose, onSelect, initialQuery = "" }: {
  onClose(): void;
  onSelect(contact: Contact): Promise<void | false>;
  initialQuery?: string;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const mobile = useIsMobile();
  const user = useAuthStore(s => s.user);
  const self = user?.id;
  const [q, setQ] = useState(initialQuery);
  const [creating, setCreating] = useState(false);
  const [createdId, setCreatedId] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const canCreate = accountEnabled(user) && Boolean(user?.owned_node_ids?.length);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const [kindFilter, setKindFilter] = useState<ContactFilter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const directory = useQuery({
    queryKey: ["contacts", self],
    queryFn: ({signal}) => listContacts("", undefined, signal),
  });
  // The account query publishes only complete directories. Keep server search
  // available while the first read is incomplete or has failed.
  const remoteQ = directory.data === undefined ? q : "";
  const search = useQuery({
    queryKey: ["contacts", self, "search", remoteQ],
    queryFn: ({signal}) => listContacts(remoteQ, undefined, signal),
    enabled: Boolean(remoteQ),
    gcTime: 0,
  });
  const query = remoteQ ? search : directory;

  useEffect(() => {
    if (creating) return;
    function onKeyDown(e: KeyboardEvent) {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, creating]);

  const { people, agents, publicPaByOwner } = useMemo(() => {
    const matches = (query.data ?? []).filter(contactMatcher(q));
    const items = matches.filter(c => c.user_id !== self);
    const paMap = new Map<string, Contact>();
    for (const item of matches) {
      if (item.kind === "agent" && item.role === "personal") {
        const ownerKey = item.owner_user_id ?? item.owner_id;
        if (ownerKey) paMap.set(ownerKey, item);
      }
    }
    const visibleItems = kindFilter === "all" ? items : items.filter(c => c.kind === kindFilter);
    return {
      people: visibleItems.filter(c => c.kind === "human"),
      agents: visibleItems.filter(c => c.kind === "agent"),
      publicPaByOwner: paMap
    };
  }, [query.data, self, kindFilter, q]);

  async function select(contact: Contact) {
    setBusy(true);
    setError("");
    try {
      if (await onSelect(contact) === false) {
        setError(zh ? "这个聊天暂不可用，请重试或选择其他联系人。" : "Chat unavailable. Retry or choose another contact.");
      }
    } catch {
      setError(t("chat.contacts.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function findCreatedAgent(id: string) {
    setBusy(true);
    setError("");
    const result = await directory.refetch();
    if (!active.current || self !== useAuthStore.getState().user?.id) return;
    const contact = result.isSuccess && result.data.find(c => c.kind === "agent" && c.agent_id === id);
    if (contact) {
      setCreatedId("");
      await select(contact);
    } else {
      setBusy(false);
      setError(zh ? "助手已创建，暂时无法在联系人中找到。" : "Assistant created. Could not find it in contacts yet.");
    }
  }

  function renderContactRow(c: Contact) {
    const pa = c.kind === "human" ? publicPaByOwner.get(c.user_id) : undefined;
    const isDisabledAgent = c.kind === "agent" && resolveContactStatus(c) === "disabled";
    const meta = c.kind === "human"
      ? [c.username ? `@${c.username}` : t("chat.contacts.person"), pa ? t("chat.contacts.hasAssistant", { name: pa.display_name }) : null].filter(Boolean).join(" · ")
      : [c.owner_display_name, c.role === "personal" ? t("pa.label") : c.node_name].filter(Boolean).join(" · ");
    return (
      <li key={c.user_id}>
        <button type="button" className="chat-modal-agent" disabled={busy} onClick={() => void select(c)}>
          <Avatar id={c.user_id} size={34} status={c.kind === "agent" ? contactPresenceStatus(c) : c.status} />
          <span className="chat-modal-agent-body">
            <span className="chat-modal-agent-topline">
              <strong className="chat-modal-agent-name">{c.display_name}</strong>
              {isDisabledAgent && <span className="im-agent-lifecycle-badge">{t("chat.identityCard.disabledBadge")}</span>}
            </span>
            <span className="chat-modal-agent-meta">{meta}</span>
          </span>
        </button>
      </li>
    );
  }

  const hasVisibleResults = people.length > 0 || agents.length > 0;

  if (creating && canCreate) return <AgentCreatePage fromChat={{
    initialName: q.trim(),
    onCancel: () => setCreating(false),
    onCreated: agent => {
      if (!active.current || self !== useAuthStore.getState().user?.id) return;
      setCreating(false);
      setQ(agent.display_name);
      setCreatedId(agent.agent_id);
      void findCreatedAgent(agent.agent_id);
    },
  }}/>;

  return createPortal(<div className={mobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="chat-modal chat-contacts-modal" role="dialog" aria-modal="true" aria-label={t("chat.contacts.title")}>
      <header className="chat-modal-header"><h2>{t("chat.contacts.title")}</h2><button type="button" className="chat-modal-btn-ghost" onClick={onClose}>{t("common.cancel")}</button></header>
      <div className="chat-modal-body">
        <input ref={searchInput} autoFocus type="search" className="chat-sidebar-search" placeholder={t("chat.contacts.search")} value={q} onChange={e => { setQ(e.target.value); setError(""); setCreatedId(""); }} />
        <div className="chat-contacts-filters" role="tablist" aria-label={t("chat.contacts.title")}>
          {(["all", "human", "agent"] as const).map(key => {
            const label = key === "all" ? t("chat.contacts.filterAll") : key === "human" ? t("chat.contacts.filterPeople") : t("chat.contacts.filterAgents");
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={kindFilter === key}
                className={`chat-sidebar-filter${kindFilter === key ? " chat-sidebar-filter--active" : ""}`}
                onClick={() => setKindFilter(key)}
              >
                {label}
              </button>
            );
          })}
        </div>
        {(query.isError || error) && <p role="alert">
          {error || t("chat.contacts.failed")}
          {(createdId || query.isError) && <button type="button" className="chat-modal-btn-ghost" disabled={busy}
            onClick={() => createdId ? void findCreatedAgent(createdId) : void query.refetch()}>{t("common.retry")}</button>}
        </p>}
        {(query.isPending || busy) && <p role="status">{t("common.loading")}</p>}
        {query.isSuccess && !hasVisibleResults && !busy && !createdId && <>
          <p>{t("chat.contacts.empty")}</p>
          <div className="flex flex-wrap gap-2">
            {q && <button type="button" className="chat-modal-btn-ghost" onClick={() => {
              setQ("");
              searchInput.current?.focus();
            }}>{t("chat.list.clearSearch")}</button>}
            {kindFilter !== "human" && canCreate && <button type="button" className="chat-modal-btn-primary"
              onClick={() => setCreating(true)}>{t("agents.newButton")}</button>}
          </div>
        </>}
        {people.length > 0 && (
          <div className="chat-modal-section">
            {kindFilter === "all" && <p className="chat-modal-section-label">{t("chat.contacts.sectionPeople")}</p>}
            <ul className="chat-modal-agents">{people.map(renderContactRow)}</ul>
          </div>
        )}
        {agents.length > 0 && (
          <div className="chat-modal-section">
            {kindFilter === "all" && people.length > 0 && <p className="chat-modal-section-label">{t("chat.contacts.sectionAgents")}</p>}
            <ul className="chat-modal-agents">{agents.map(renderContactRow)}</ul>
          </div>
        )}
      </div>
    </section>
  </div>, document.body);
}

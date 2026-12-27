import { contactMatcher } from "@nano/product-contracts/im-chat-http";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "../../../i18n";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useAuthStore } from "../../auth/auth-store";
import { listContacts, type Contact } from "../contacts-api";
import { Avatar, contactPresenceStatus } from "./avatar";
import { resolveContactStatus } from "../agent-presence";
import { isImeComposing } from "../ime-guard";

type ContactFilter = "all" | "human" | "agent";

export function NewChatModal({ onClose, onSelect }: { onClose(): void; onSelect(contact: Contact): Promise<void> }) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const self = useAuthStore(s => s.user?.id);
  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState<ContactFilter>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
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
    function onKeyDown(e: KeyboardEvent) {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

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
    setBusy(true); setError(false);
    try { await onSelect(contact); } catch { setError(true); } finally { setBusy(false); }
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

  return <div className={mobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="chat-modal chat-contacts-modal" role="dialog" aria-modal="true" aria-label={t("chat.contacts.title")}>
      <header className="chat-modal-header"><h2>{t("chat.contacts.title")}</h2><button type="button" className="chat-modal-btn-ghost" onClick={onClose}>{t("common.cancel")}</button></header>
      <div className="chat-modal-body">
        <input autoFocus type="search" className="chat-sidebar-search" placeholder={t("chat.contacts.search")} value={q} onChange={e => setQ(e.target.value)} />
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
        {(query.isError || error) && <p role="alert">{t("chat.contacts.failed")}</p>}
        {query.isPending && <p>{t("common.loading")}</p>}
        {query.isSuccess && !hasVisibleResults && <p>{t("chat.contacts.empty")}</p>}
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
  </div>;
}

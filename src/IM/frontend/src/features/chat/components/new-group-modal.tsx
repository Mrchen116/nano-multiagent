import { useEffect, useId, useMemo, useState } from "react";
import { formatUnnamedGroupTitle } from "@nano/product-contracts/client-parity";

import { useAuthStore } from "../../auth/auth-store";
import { useTranslation } from "../../../i18n";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { Avatar, agentAvatarId } from "./avatar";
import { agentStatusLabel, avatarDotForStatus, type AgentDisplayStatus } from "../agent-presence";
import { isImeComposing } from "../ime-guard";

type AgentRow = {
  agent_id: string;
  display_name: string;
  username?: string;
  description?: string;
  node_name?: string | null;
  owner_id?: string;
  collaboration_scope?: "team" | "project" | "owner_only";
} & (
  | { kind?: "agent"; status: AgentDisplayStatus }
  | { kind: "human"; status?: "online" | "offline" | "degraded" }
);

export interface NewGroupModalProps {
  agents: AgentRow[];
  isBusy?: boolean;
  error?: boolean;
  onClose(): void;
  onCreate(payload: { agentIds: string[]; userIds: string[]; name?: string; visibility: "public" | "private" }): void;
}

export function NewGroupModal({ agents, onClose, onCreate, isBusy = false, error = false }: NewGroupModalProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const isMobile = useIsMobile();
  const titleId = useId();
  const nameInputId = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<"public" | "private" | null>(null);
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const user = useAuthStore(s => s.user);
  const personalGroup = selected.length > 0 && agents.filter(a => selected.includes(a.agent_id)).every(a =>
    a.kind === "human" ? a.agent_id === user?.id : Boolean(a.owner_id && a.owner_id === user?.owner_id));
  const hasPrivateAgentSelected = agents.some(a => selected.includes(a.agent_id) && a.kind !== "human" && a.collaboration_scope === "owner_only");
  const hasProjectAgentSelected = agents.some(a => selected.includes(a.agent_id) && a.kind !== "human" && a.collaboration_scope === "project");
  const hasHumanSelected = agents.some(a => selected.includes(a.agent_id) && a.kind === "human");
  const lockPrivate = hasPrivateAgentSelected || hasProjectAgentSelected;
  const effectiveVisibility = lockPrivate ? "private" : visibility ?? (personalGroup ? "private" : "public");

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

  const { humanCandidates, agentCandidates } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const userQ = q.startsWith("@") ? q.slice(1) : q;
    const matched = agents.filter((a) => {
      if (!q) return true;
      if (a.display_name.toLowerCase().includes(q)) return true;
      if (a.kind === "human") {
        if (!a.username || !userQ) return false;
        const uname = a.username.toLowerCase();
        return uname.includes(q) || uname.includes(userQ);
      }
      return `${a.agent_id} ${a.node_name ?? ""}`.toLowerCase().includes(q);
    });
    return {
      humanCandidates: matched.filter((a) => a.kind === "human"),
      agentCandidates: matched.filter((a) => a.kind !== "human")
    };
  }, [agents, search]);
  const orderedAgents = useMemo(
    () => [...agents.filter((a) => a.kind === "human"), ...agents.filter((a) => a.kind !== "human")],
    [agents]
  );

  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }

  function handleCreate() {
    if (selected.length === 0) return;
    const trimmed = name.trim();
    onCreate({
      visibility: effectiveVisibility,
      agentIds: orderedAgents.filter(a => selected.includes(a.agent_id) && a.kind !== "human").map(a => a.agent_id),
      userIds: orderedAgents.filter(a => selected.includes(a.agent_id) && a.kind === "human").map(a => a.agent_id),
      ...(trimmed ? { name: trimmed } : {}),
    });
  }

  const selectedMembers = orderedAgents.filter((a) => selected.includes(a.agent_id));
  const previewGroupName = selectedMembers.length > 0
    ? formatUnnamedGroupTitle([
        ...(user?.display_name?.trim() ? [user.display_name] : []),
        ...selectedMembers.map((a) => a.display_name),
      ])
    : "";

  function renderCandidateRow(a: AgentRow) {
    const on = selected.includes(a.agent_id);
    const isHuman = a.kind === "human";
    const isPrivateAgent = !isHuman && a.collaboration_scope === "owner_only";
    const isProjectAgent = !isHuman && a.collaboration_scope === "project";
    const disabled = !on && ((isHuman && hasPrivateAgentSelected) || (isPrivateAgent && hasHumanSelected));
    return (
      <li key={a.agent_id}>
        <label
          className={`chat-modal-agent${on ? " chat-modal-agent--on" : ""}`}
          style={{
            padding: "11px 12px",
            minHeight: 52,
            borderRadius: 12,
            opacity: disabled ? 0.55 : 1,
            cursor: disabled ? "not-allowed" : "pointer",
            background: on ? "var(--im-accent-soft)" : "var(--im-surface)",
            border: on ? "1px solid var(--im-accent-border)" : "1px solid var(--im-border)"
          }}
        >
          <input
            type="checkbox"
            checked={on}
            disabled={disabled}
            onChange={() => { if (!disabled) toggle(a.agent_id); }}
            aria-label={a.display_name}
            style={{ width: 16, height: 16, accentColor: "var(--im-accent)", flexShrink: 0 }}
          />
          <Avatar
            id={isHuman ? a.agent_id : agentAvatarId(a.agent_id)}
            size={30}
            status={isHuman ? a.status : avatarDotForStatus(a.status)}
          />
          <span className="chat-modal-agent-body">
            <span className="chat-modal-agent-topline">
              <span className="chat-modal-agent-name">{a.display_name}</span>
              {(isPrivateAgent || isProjectAgent) && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    padding: "1px 7px",
                    borderRadius: 99,
                    flexShrink: 0,
                    background: "var(--im-surface-2)",
                    color: "var(--im-text-muted)",
                    border: "1px solid var(--im-border)"
                  }}
                >
                  {t(isPrivateAgent ? "agents.form.behavior.ownerOnlyShort" : "agents.form.behavior.projectShort")}
                </span>
              )}
              {!isHuman && a.status && (
                <span
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    padding: "2px 8px",
                    borderRadius: 99,
                    flexShrink: 0,
                    background: a.status === "online" ? "var(--im-success-soft)" : a.status === "degraded" ? "#fef3c7" : "var(--im-surface-2)",
                    color: a.status === "online" ? "var(--im-success-text)" : a.status === "degraded" ? "#92400e" : "var(--im-text-muted)"
                  }}
                >
                  {a.status === "online" || a.status === "degraded" || a.status === "offline"
                    ? t(`chat.newGroup.${a.status}`)
                    : agentStatusLabel(a.status, zh)}
                </span>
              )}
            </span>
            <span className="chat-modal-agent-meta">
              {disabled ? (
                <span className="chat-modal-agent-id">
                  {isHuman ? t("chat.newGroup.disabledHumanForPrivateAgent") : t("chat.newGroup.disabledPrivateAgentForHuman")}
                </span>
              ) : isHuman ? (
                <span className="chat-modal-agent-id">{a.username ? `@${a.username}` : t("chat.contacts.person")}</span>
              ) : (
                <>
                  <span className="chat-modal-agent-id" title={a.agent_id}>{a.agent_id}</span>
                  {a.node_name && <span className="chat-modal-agent-node" title={a.node_name}>{a.node_name}</span>}
                </>
              )}
            </span>
          </span>
        </label>
      </li>
    );
  }

  const inner = (
    <>
      <header className="chat-modal-header" style={{ background: "var(--im-surface)" }}>
        {isMobile && (
          <div className="chat-modal-sheet-handle">
            <div className="chat-modal-sheet-handle-bar" />
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div>
            <h2 id={titleId} style={{ margin: 0, fontSize: 16, fontWeight: 800, color: "var(--im-text)", letterSpacing: "-0.02em" }}>
              {t("chat.newGroup.title")}
            </h2>
            <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--im-text-muted)" }}>
              {t("chat.newGroup.subtitle")}
            </p>
          </div>
          {!isMobile && (
            <button
              type="button"
              onClick={onClose}
              style={{
                background: "transparent",
                border: "1px solid var(--im-border)",
                borderRadius: 8,
                padding: "5px 12px",
                font: "inherit",
                fontSize: 12,
                fontWeight: 600,
                color: "var(--im-text-muted)",
                cursor: "pointer"
              }}
            >
              ✕
            </button>
          )}
        </div>
      </header>
      <div className="chat-modal-body">
        {error && <p role="alert">{t("chat.contacts.failed")}</p>}
        <label className="chat-modal-section-label">{t("tasks.visibility")}<select value={effectiveVisibility} disabled={lockPrivate} onChange={e => setVisibility(e.target.value as "public" | "private")}><option value="public">{t("tasks.public")}</option><option value="private">{t("tasks.private")}</option></select></label>
        {hasPrivateAgentSelected
          ? <p className="group-settings-meta" style={{ margin: "-2px 0 8px" }}>{t("chat.newGroup.privateAgentScope")}</p>
          : hasProjectAgentSelected
            ? <p className="group-settings-meta" style={{ margin: "-2px 0 8px" }}>{t("chat.newGroup.projectAgentScope")}</p>
            : null}
        <p className="chat-modal-section-label">{t("chat.newGroup.sectionAgents")}</p>
        <input type="search" className="chat-sidebar-search" aria-label={t("chat.contacts.search")} placeholder={t("chat.contacts.search")} value={search} onChange={e => setSearch(e.target.value)} />
        {humanCandidates.length > 0 && (
          <div className="chat-modal-section">
            {agentCandidates.length > 0 && <p className="chat-modal-section-label">{t("chat.newGroup.sectionPeople")}</p>}
            <ul className="chat-modal-agents">{humanCandidates.map(renderCandidateRow)}</ul>
          </div>
        )}
        {agentCandidates.length > 0 && (
          <div className="chat-modal-section">
            {humanCandidates.length > 0 && <p className="chat-modal-section-label">{t("chat.newGroup.sectionMyAgents")}</p>}
            <ul className="chat-modal-agents">{agentCandidates.map(renderCandidateRow)}</ul>
          </div>
        )}
        <label htmlFor={nameInputId} className="chat-modal-section-label">
          {t("chat.newGroup.groupName")}
        </label>
        <input
          id={nameInputId}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={previewGroupName || t("chat.newGroup.groupNamePlaceholder")}
          className="chat-modal-name-input"
        />
      </div>
      <footer
        className="chat-modal-footer"
        style={{
          background: "var(--im-surface)",
          paddingBottom: isMobile ? "calc(12px + env(safe-area-inset-bottom, 0px))" : "12px"
        }}
      >
        {!isMobile && (
          <button type="button" className="chat-modal-btn-ghost" onClick={onClose}>
            {t("chat.newGroup.cancel")}
          </button>
        )}
        <button
          type="button"
          className="chat-modal-btn-primary"
          disabled={selected.length === 0 || isBusy}
          onClick={handleCreate}
          style={{ flex: isMobile ? 1 : undefined }}
        >
          {t("chat.newGroup.create")}{selected.length > 0 ? ` (${selected.length})` : ""}
        </button>
      </footer>
    </>
  );

  if (isMobile) {
    return (
      <div
        className="chat-modal-bottom-sheet"
        onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <div className="chat-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
          {inner}
        </div>
      </div>
    );
  }

  return (
    <div className="chat-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="chat-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {inner}
      </div>
    </div>
  );
}

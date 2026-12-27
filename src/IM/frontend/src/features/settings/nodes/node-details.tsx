import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { Avatar, agentAvatarId } from "../../chat/components/avatar";
import { getOnboarding } from "../../onboarding/onboarding-api";
import type { NodeSettingsProfile } from "../im-settings-api";
import { BrowserPairingSection } from "./browser-pairing-section";
import { computerName, computerVersion, isComputerOnline, lastSeenTime, NodeStatus } from "./node-display";
import { NodeRuntimeSettingsSection } from "./node-runtime-settings-section";
import { NodeIcon } from "./node-surface";
import { NodeUpdatePanel, nodeUpdateNeedsRecovery, nodeUpdateSwitching } from "./node-update-panel";

/** Full-width unified details view for a remote node (also mounted standalone in保活 tests). */
export function NodeDetails({
  node,
  pending,
  error,
  save,
  resetError,
  defaultPairBrowserOpen,
  onOpenRecovery,
}: {
  node: NodeSettingsProfile;
  pending: boolean;
  error: boolean;
  save(alias: string): Promise<unknown>;
  resetError(): void;
  defaultPairBrowserOpen?: boolean;
  onOpenRecovery?(nodeId: string): void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const userId = useAuthStore((s) => s.user?.id);
  const query = useQuery({ queryKey: ["onboarding", userId], queryFn: getOnboarding });

  const name = computerName(node, t("computers.unnamed"));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [empty, setEmpty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const canManage = isComputerOnline(node);
  const offline = node.status !== "online" && !nodeUpdateSwitching(node.update) && !nodeUpdateNeedsRecovery(node.update);
  const agents = query.data?.agents?.filter((a) => a.node_id === node.node_id) ?? [];
  const versionText = computerVersion(node);
  const lastSeenSummary = node.last_heartbeat_at
    ? lastSeenTime(node.last_heartbeat_at, i18n.language)
    : t("computers.noConnection");

  return (
    <div data-testid="node-detail-remote">
      {/* Hero Identity Strip */}
      <header className="nodes-detail-hero">
        <div className="nodes-detail-hero-left">
          <div className={`nodes-detail-hero-icon${canManage ? " online" : ""}`}>
            <NodeIcon name="computer" />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="nodes-detail-hero-title-row">
              <h1>{name}</h1>
              <NodeStatus node={node} />
              {!editing && canManage && (
                <button
                  type="button"
                  className="nodes-rename-trigger"
                  onClick={() => {
                    setDraft(name);
                    setEditing(true);
                    setEmpty(false);
                    setSaved(false);
                    resetError();
                  }}
                >
                  {t("computers.rename")}
                </button>
              )}
              {!editing && saved && (
                <span className="nodes-inline-saved" role="status">
                  ✓ {t("computers.saved")}
                </span>
              )}
            </div>
            {editing && (
              <form
                className="nodes-rename-form"
                style={{ marginTop: 10 }}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!canManage || pending) return;
                  if (!draft.trim()) {
                    setEmpty(true);
                    return;
                  }
                  void save(draft.trim())
                    .then(() => {
                      setEditing(false);
                      setSaved(true);
                    })
                    .catch(() => {
                      /* Mutation retains error and draft input. */
                    });
                }}
              >
                <input
                  id="computer-name"
                  className="nodes-input"
                  autoFocus
                  value={draft}
                  disabled={pending}
                  aria-label={t("computers.name")}
                  aria-invalid={empty || error}
                  aria-describedby={empty || error ? "computer-name-error" : undefined}
                  onFocus={(event) => event.target.select()}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setEmpty(false);
                    resetError();
                  }}
                />
                <button className="nodes-btn primary sm" disabled={pending || !canManage}>
                  {t(pending ? "settings.nodes.saving" : "computers.saveName")}
                </button>
                <button
                  className="nodes-btn sm"
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setEditing(false);
                    resetError();
                  }}
                >
                  {t("common.cancel")}
                </button>
                {(empty || error) && (
                  <p id="computer-name-error" className="nodes-field-error" role="alert">
                    {t(empty ? "computers.nameRequired" : "computers.saveFailed")}
                  </p>
                )}
              </form>
            )}
            <div className="nodes-detail-hero-meta">
              <span>{t(nodeUpdateNeedsRecovery(node.update) ? "computers.lastVersion" : "settings.nodes.version")} {versionText}</span>
              <span>{t("computers.lastOnline")} {lastSeenSummary}</span>
            </div>
          </div>
        </div>
        <div className="nodes-detail-hero-actions">
          {canManage ? (
            <Link
              className="nodes-btn primary sm"
              to={`/settings/nodes/${encodeURIComponent(node.node_id)}/agents/new`}
            >
              <NodeIcon name="plus" />
              {t("computers.createAssistant")}
            </Link>
          ) : offline && onOpenRecovery ? (
            <button
              type="button"
              className="nodes-btn primary sm"
              onClick={() => onOpenRecovery(node.node_id)}
            >
              {t("computers.reconnectAction")}
            </button>
          ) : (
            <button type="button" className="nodes-btn sm" disabled>
              <NodeIcon name="plus" />
              {t("computers.createAssistant")}
            </button>
          )}
        </div>
      </header>

      {/* Contextual Update / Offline Banners */}
      {node.update && (
        <div className="nodes-detail-update-wrap">
          <NodeUpdatePanel
            nodeId={node.node_id}
            update={node.update}
            variant="detail"
            onInstructions={onOpenRecovery ? () => onOpenRecovery(node.node_id) : undefined}
          />
        </div>
      )}

      {!canManage && (
        <div className="nodes-banner warn">
          <div className="nodes-banner-copy">
            <strong>{offline ? text("节点当前离线", "Node is offline") : text("节点正在维护或更新中", "Node is updating")}</strong>
            <p>{t(offline ? "computers.offlineManage" : "computers.updateManage")}</p>
          </div>
          {offline && onOpenRecovery && (
            <button type="button" className="nodes-btn sm" onClick={() => onOpenRecovery(node.node_id)}>
              {t("computers.reconnectAction")}
            </button>
          )}
        </div>
      )}

      {/* Browser Integration */}
      {canManage && (
        <section className="nodes-card nodes-browser-card">
          <BrowserPairingSection
            variant="drawer"
            nodeId={node.node_id}
            computerName={name}
            online={canManage}
            defaultExpanded={defaultPairBrowserOpen}
          />
        </section>
      )}

      {/* Execution Engines & Safety Review Model */}
      <NodeRuntimeSettingsSection
        nodeId={node.node_id}
        canManage={canManage}
        offline={offline}
        returnTo={`/settings/nodes/${encodeURIComponent(node.node_id)}`}
      />

      {/* Assistants on this node */}
      <section className="nodes-card">
        <div className="nodes-card-head">
          <h2 className="nodes-card-title">
            {t("computers.assistantsHere")}
            {query.data ? `（${agents.length}）` : ""}
          </h2>
        </div>
        {query.isPending ? (
          <div className="nodes-flat-row">
            <span className="nodes-flat-sub">{t("common.loading")}</span>
          </div>
        ) : query.isError && query.data === undefined ? (
          <div className="nodes-flat-row">
            <span className="nodes-flat-sub">{t("computers.assistantsFailed")}</span>
            <button type="button" className="nodes-btn sm" onClick={() => void query.refetch()}>
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <>
            {query.isError && (
              <div className="nodes-flat-row" role="status">
                <span className="nodes-flat-sub">{t("computers.assistantsFailed")}</span>
                <button type="button" className="nodes-btn sm" onClick={() => void query.refetch()}>
                  {t("common.retry")}
                </button>
              </div>
            )}
            {agents.length > 0 ? (
              <div>
                {agents.map((agent) => (
                  <Link
                    key={agent.agent_id}
                    className="nodes-assistant-row"
                    to={`/settings/agents/${encodeURIComponent(agent.agent_id)}`}
                  >
                    <Avatar id={agentAvatarId(agent.agent_id)} size={32} />
                    <span className="nodes-flat-copy">
                      <span className="nodes-flat-title">{agent.display_name}</span>
                    </span>
                    <NodeIcon name="next" />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="nodes-flat-row">
                <span className="nodes-flat-sub">{t("computers.noAssistants")}</span>
              </div>
            )}
          </>
        )}
      </section>

      {/* Collapsible Advanced & Diagnostics */}
      <section className="nodes-card">
        <button
          type="button"
          className="nodes-disclosure-head"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
        >
          <div>
            <div className="nodes-card-title">{text("高级与诊断", "Advanced & diagnostics")}</div>
            <div className="nodes-card-sub">{t("computers.diagnostics")}</div>
          </div>
          <span className="nodes-disclosure-toggle">
            {advancedOpen ? text("收起 ▴", "Collapse ▴") : text("展开 ▾", "Expand ▾")}
          </span>
        </button>
        {advancedOpen && (
          <div className="nodes-disclosure-body">
            <div className="nodes-kv-group">
              <div className="nodes-kv-row">
                <span className="nodes-kv-key">{t("computers.id")}</span>
                <code className="nodes-kv-val">{node.node_id}</code>
              </div>
              <div className="nodes-kv-row">
                <span className="nodes-kv-key">{t("settings.nodes.version")}</span>
                <code className="nodes-kv-val">{node.update?.current?.version || node.version || "—"}</code>
              </div>
              <div className="nodes-kv-row">
                <span className="nodes-kv-key">{t("settings.nodes.heartbeat")}</span>
                <span className="nodes-kv-val">
                  {node.last_heartbeat_at ? new Date(node.last_heartbeat_at).toLocaleString(i18n.language) : "—"}
                </span>
              </div>
              <div className="nodes-kv-row">
                <span className="nodes-kv-key">{t("computers.connectionLog")}</span>
                <code className="nodes-kv-val" data-testid={`node-last-error-${node.node_id}`}>
                  {node.last_error || t("computers.noError")}
                </code>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

import { useState } from "react";
import { Link } from "react-router-dom";
import type { NodeSettingsProfile } from "../features/settings/im-settings-api";
import { DesktopLocalNodeDetailSections } from "./desktop-local-node-detail-sections";
import { useDesktopLocalNode } from "./use-desktop-local-node";
import "../features/settings/nodes/nodes-page.css";
import "./desktop.css";

/**
 * Compatibility standalone wrapper for the Desktop local node (now rendered inside `/settings/nodes/:nodeId`
 * in production; preserved here for direct component tests such as `desktop-local-computer-card.test.tsx`).
 */
export function DesktopLocalComputerCard({
  nodes,
  onSaveAlias,
  aliasSaving,
  aliasError,
  onResetAliasError,
  onOpenRecovery,
  defaultPairBrowserOpen,
}: {
  nodes: NodeSettingsProfile[];
  onSaveAlias(node: NodeSettingsProfile, alias: string): Promise<unknown>;
  aliasSaving: boolean;
  aliasError: boolean;
  onResetAliasError(): void;
  onOpenRecovery?(nodeId: string): void;
  defaultPairBrowserOpen?: boolean;
}) {
  const local = useDesktopLocalNode(nodes);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameEmpty, setRenameEmpty] = useState(false);

  if (!local.isManagedLocal || !local.inspect) return null;

  const { text, matchedNode, displayName, running, online, localStatusLabel, statusTone, canManageRemote, conflictLocked, lifecycleMutation } = local;

  return (
    <section
      className="nodes-local-compat"
      aria-label={text("本机节点", "Local node")}
      data-testid="desktop-local-computer-card"
    >
      <header className="nodes-detail-hero">
        <div className="nodes-detail-hero-left">
          <div style={{ minWidth: 0, flex: 1 }}>
            {renaming && matchedNode && !conflictLocked ? (
              <form
                className="nodes-rename-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!renameDraft.trim()) {
                    setRenameEmpty(true);
                    return;
                  }
                  void onSaveAlias(matchedNode, renameDraft.trim())
                    .then(() => {
                      setRenaming(false);
                      local.setRenamingActive(false);
                    })
                    .catch(() => {});
                }}
              >
                <input
                  className="nodes-input"
                  value={renameDraft}
                  autoFocus
                  disabled={aliasSaving}
                  aria-label={local.t("computers.name")}
                  onChange={(e) => {
                    setRenameDraft(e.target.value);
                    setRenameEmpty(false);
                    onResetAliasError();
                  }}
                />
                <button type="submit" className="nodes-btn primary sm" disabled={aliasSaving}>
                  {aliasSaving ? local.t("settings.nodes.saving") : local.t("common.save")}
                </button>
                <button
                  type="button"
                  className="nodes-btn sm"
                  onClick={() => {
                    setRenaming(false);
                    local.setRenamingActive(false);
                    onResetAliasError();
                  }}
                >
                  {local.t("common.cancel")}
                </button>
                {(renameEmpty || aliasError) && (
                  <p className="nodes-field-error" role="alert">
                    {local.t(renameEmpty ? "computers.nameRequired" : "computers.saveFailed")}
                  </p>
                )}
              </form>
            ) : (
              <div className="nodes-detail-hero-title-row">
                <h2>{displayName}</h2>
                <span className="nodes-chip local">{text("本机节点", "This node")}</span>
                <span className={`nodes-chip ${statusTone}`}>
                  <span className={`nodes-dot ${statusTone}`} />
                  {localStatusLabel}
                </span>
                {canManageRemote && matchedNode && !conflictLocked && (
                  <button
                    type="button"
                    className="nodes-rename-trigger"
                    onClick={() => {
                      setRenameDraft(displayName);
                      setRenameEmpty(false);
                      onResetAliasError();
                      setRenaming(true);
                      local.setRenamingActive(true);
                    }}
                  >
                    {text("重命名", "Rename")}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="nodes-detail-hero-actions">
          {online && matchedNode ? (
            <Link className="nodes-btn primary sm" to={`/settings/nodes/${encodeURIComponent(matchedNode.node_id)}/agents/new`}>
              + {text("新建助手", "New assistant")}
            </Link>
          ) : (
            <button type="button" className="nodes-btn sm" disabled>
              + {text("新建助手", "New assistant")}
            </button>
          )}
          {running ? (
            <>
              <button
                type="button"
                className="nodes-btn sm"
                disabled={lifecycleMutation.isPending}
                onClick={() => lifecycleMutation.mutate({ action: "restart" })}
              >
                {lifecycleMutation.isPending ? text("处理中…", "Working…") : text("重启", "Restart")}
              </button>
              <button
                type="button"
                className="nodes-btn sm"
                disabled={lifecycleMutation.isPending}
                onClick={() => lifecycleMutation.mutate({ action: "stop" })}
              >
                {text("停止", "Stop")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="nodes-btn primary sm"
              disabled={lifecycleMutation.isPending || conflictLocked}
              onClick={() => lifecycleMutation.mutate({ action: "start" })}
            >
              {lifecycleMutation.isPending ? text("启动中…", "Starting…") : text("启动", "Start")}
            </button>
          )}
        </div>
      </header>

      <DesktopLocalNodeDetailSections
        local={local}
        onOpenRecovery={onOpenRecovery}
        defaultPairBrowserOpen={defaultPairBrowserOpen}
      />
    </section>
  );
}

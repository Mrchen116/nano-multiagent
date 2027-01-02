import { Files, ListTodo, PanelRight } from "lucide-react";
import { Link } from "react-router-dom";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { classifyConversationKind } from "../chat-types";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { AgentPermissionModeTrigger } from "./agent-permission-mode-pill";
import { NodeChip } from "./node-chip";
import { nodeUpdateLabel } from "../../settings/nodes/node-update-panel";
import type { MessagePaneProps } from "./message-pane-props";
import { useMessageIdentities } from "./use-message-identities";

interface MessagePaneHeaderOptions {
  conversation: MessagePaneProps["conversation"];
  headerActions: MessagePaneProps["headerActions"];
  nodeName: MessagePaneProps["nodeName"];
  nodeStatus: NonNullable<MessagePaneProps["nodeStatus"]>;
  headerAgentDisplayStatus: MessagePaneProps["headerAgentDisplayStatus"];
  nodeId: MessagePaneProps["nodeId"];
  nodeUpdate: MessagePaneProps["nodeUpdate"];
  isMobile: boolean;
  onBack: MessagePaneProps["onBack"];
  onOpenConfig: MessagePaneProps["onOpenConfig"];
  configOpen?: MessagePaneProps["configOpen"];
  onOpenTasks: MessagePaneProps["onOpenTasks"];
  tasksOpen: MessagePaneProps["tasksOpen"];
  onRename: MessagePaneProps["onRename"];
  configLabel: MessagePaneProps["configLabel"];
  onPreferenceChange: MessagePaneProps["onPreferenceChange"];
  onHide?: MessagePaneProps["onHide"];
  hideDisabled?: MessagePaneProps["hideDisabled"];
  header: ReturnType<typeof useMessageIdentities>["header"];
}

export function MessagePaneHeader({
  conversation, headerActions, nodeName, nodeStatus, headerAgentDisplayStatus, nodeId,
  nodeUpdate, isMobile, onBack, onOpenConfig, configOpen, onOpenTasks, tasksOpen, onRename, configLabel,
  onPreferenceChange, onHide, hideDisabled, header
}: MessagePaneHeaderOptions) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const kind = classifyConversationKind(conversation);
  const isGroup = conversation.type === "group";
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const {
    identityAnchor, openIdentityCard, directAgent, directHuman, humanProfile,
    headerDotStatus, headerAvatar, directSignature,
  } = header;
  return (
    <header className="chat-pane-header">
      {onBack && (
        <button type="button" className="chat-pane-back" onClick={onBack} aria-label="Back">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
            <path d="m12 5-7 7 7 7M5 12h14" />
          </svg>
        </button>
      )}
      {!isMobile && (
        directAgent ? (
          <button
            type="button"
            className="chat-identity-trigger"
            aria-label={t("chat.identityCard.trigger", { name: directAgent.display_name ?? directAgent.id })}
            aria-haspopup="dialog"
            aria-expanded={identityAnchor?.element.dataset.identityAnchor === "header-avatar"}
            data-identity-anchor="header-avatar"
            onClick={event => openIdentityCard(directAgent, event.currentTarget, { inDirectWithPeer: true, placement: "below-start" })}
          >
            {headerAvatar}
          </button>
        ) : humanProfile ? (
          <Link to={humanProfile} className="chat-identity-trigger" tabIndex={-1} aria-hidden="true">
            {headerAvatar}
          </Link>
        ) : (
          headerAvatar
        )
      )}
      <div className="chat-pane-header-body">
        <h2 className="chat-pane-title">
          {humanProfile ? (
            <Link to={humanProfile}>{conversation.title}</Link>
          ) : directAgent ? (
            <button
              type="button"
              className="chat-pane-title-trigger"
              aria-haspopup="dialog"
              aria-expanded={identityAnchor?.element.dataset.identityAnchor === "header-title"}
              data-identity-anchor="header-title"
              onClick={event => openIdentityCard(directAgent, event.currentTarget, { inDirectWithPeer: true, placement: "below-start" })}
            >
              {isMobile && headerDotStatus && (
                <span
                  className={`chat-avatar-status chat-avatar-status--${headerDotStatus}`}
                  style={{ position: "static", display: "inline-block", marginRight: 6, verticalAlign: "middle", border: "none", width: 8, height: 8 }}
                  aria-hidden="true"
                />
              )}
              {conversation.title}
              {headerAgentDisplayStatus === "disabled" && (
                <span className="im-agent-lifecycle-badge" style={{ marginLeft: 6, verticalAlign: "middle" }}>
                  {t("chat.identityCard.disabledBadge")}
                </span>
              )}
            </button>
          ) : (
            conversation.title
          )}
        </h2>
        {humanProfile && directHuman?.signature && (
          <Link to={humanProfile} className="chat-pane-signature" title={directHuman.signature}>{directHuman.signature}</Link>
        )}
        {directAgent && directSignature && (
          <button type="button" className="chat-pane-signature" title={directSignature} aria-haspopup="dialog"
            onClick={event => openIdentityCard(directAgent, event.currentTarget, { inDirectWithPeer: true, placement: "below-start" })}>{directSignature}</button>
        )}
        {isGroup && <div className="chat-pane-header-meta">
          {!conversation.is_observer && onOpenConfig
            ? <button type="button" className="chat-pane-member-count" onClick={onOpenConfig}>{t('chat.groupSettings.memberCount', { count: conversation.participants.length })}<span aria-hidden> ›</span></button>
            : <span className="chat-pane-participants">{t('chat.groupSettings.memberCount', { count: conversation.participants.length })}</span>}
        </div>}
        {kind === "direct-agent" && nodeUpdateLabel(nodeUpdate) && <NodeChip nodeName={nodeName} status={nodeStatus} nodeId={nodeId} update={nodeUpdate} />}
        {isMobile && kind === "direct-agent" && directAgent && !conversation.is_observer && conversation.can_write !== false && (
          <div style={{ marginTop: 3 }}>
            <AgentPermissionModeTrigger agentId={directAgent.id} variant="pill" compact />
          </div>
        )}
      </div>
      {!isMobile && kind === "direct-agent" && directAgent && !conversation.is_observer && conversation.can_write !== false && (
        <AgentPermissionModeTrigger agentId={directAgent.id} variant="pill" />
      )}
      {(() => {
        const canRenameDirect =
          conversation.type === "direct" && !conversation.is_observer && conversation.can_write !== false && Boolean(onRename);
        const directPreferenceChange =
          conversation.type === "direct" && !conversation.is_observer && conversation.is_member !== false
            ? onPreferenceChange
            : undefined;
        const canOpenDirectConfig =
          conversation.type === "direct" && !conversation.is_observer && Boolean(onOpenConfig);
        const canHideDirect =
          conversation.type === "direct" && !conversation.is_hidden && Boolean(onHide);
        const showDirectMenu =
          canRenameDirect || Boolean(directPreferenceChange) || canHideDirect;
        if (showDirectMenu) {
          return (
            <DirectConversationMenu
              key={conversation.id}
              title={conversation.title}
              onRename={canRenameDirect ? onRename : undefined}
              onOpenConfig={canOpenDirectConfig ? onOpenConfig : undefined}
              configLabel={configLabel}
              isPinned={conversation.is_pinned}
              isMuted={conversation.is_muted}
              allowPin={!conversation.is_hidden}
              onPreferenceChange={directPreferenceChange}
              onHide={canHideDirect ? onHide : undefined}
              hideDisabled={hideDisabled}
            />
          );
        }
        return !conversation.is_observer && onOpenConfig ? (
          <button
            type="button"
            className="chat-pane-config chat-pane-config-icon"
            onClick={onOpenConfig}
            aria-pressed={configOpen !== undefined ? Boolean(configOpen) : undefined}
            aria-label={t("chat.messagePane.config")}
            title={t("chat.messagePane.config")}
          >
            {/* Lucide settings v0.468.0; ISC notice in ./avatar.tsx. */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </button>
        ) : null;
      })()}
      {headerActions}
      {artifactWorkspace && (
        <button
          type="button"
          className="chat-pane-config chat-pane-config-icon chat-pane-artifacts-toggle"
          onClick={() => artifactWorkspace.togglePanel()}
          aria-pressed={artifactWorkspace.isOpen}
          aria-label={
            isDesktopClient()
              ? zh
                ? artifactWorkspace.isOpen
                  ? "收起右侧工作台"
                  : "展开右侧工作台"
                : artifactWorkspace.isOpen
                  ? "Close right workspace"
                  : "Open right workspace"
              : zh
                ? artifactWorkspace.isOpen
                  ? "关闭文件工作台"
                  : "打开文件工作台"
                : artifactWorkspace.isOpen
                  ? "Close files panel"
                  : "Open files panel"
          }
          title={
            isDesktopClient()
              ? zh
                ? `${artifactWorkspace.isOpen ? "收起右侧工作台" : "展开右侧工作台"} (${/mac/i.test(navigator.platform || navigator.userAgent) ? "⌘\\" : "Ctrl+\\"})`
                : `${artifactWorkspace.isOpen ? "Close right workspace" : "Open right workspace"} (${/mac/i.test(navigator.platform || navigator.userAgent) ? "⌘\\" : "Ctrl+\\"})`
              : zh
                ? artifactWorkspace.isOpen
                  ? "关闭文件工作台"
                  : "本会话文件与产物"
                : artifactWorkspace.isOpen
                  ? "Close files panel"
                  : "Conversation files & artifacts"
          }
          data-testid="chat-header-artifacts-toggle"
        >
          {isDesktopClient() ? (
            <PanelRight size={19} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Files size={19} strokeWidth={1.7} aria-hidden="true" />
          )}
          {!artifactWorkspace.isOpen && artifactWorkspace.tabs.length > 0 && (
            <span
              className="chat-header-alive-dot"
              data-testid="chat-header-artifacts-alive-dot"
              aria-hidden="true"
            />
          )}
        </button>
      )}
      {onOpenTasks && (
        <button
          type="button"
          className="chat-pane-config chat-pane-config-icon chat-pane-tasks-toggle"
          onClick={onOpenTasks}
          aria-pressed={Boolean(tasksOpen)}
          aria-label={t(tasksOpen ? "tasks.conversationPanel.closeAria" : "tasks.conversationPanel.openAria")}
          title={t(tasksOpen ? "tasks.conversationPanel.closeAria" : "tasks.conversationPanel.openAria")}
          data-testid="chat-header-tasks-toggle"
        >
          <ListTodo size={20} strokeWidth={1.7} aria-hidden="true" />
        </button>
      )}
    </header>
  );
}

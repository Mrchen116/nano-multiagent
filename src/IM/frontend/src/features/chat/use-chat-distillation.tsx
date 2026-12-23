import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../../i18n";
import { createDistillPrompt, type AgentRow } from "./chat-api";
import type { Conversation } from "./chat-types";
import {
  getAgentCapabilities,
  getAgentConfig,
  normalizeAllowlistOptions
} from "../settings/agents/im-agent-config-api";
import { resolveEnabledSkills } from "./components/slash-candidates";
import { isDistillConversationEligible } from "./components/distill-selection";
import type { Contact } from "./contacts-api";

type DistillTargetScope = "agent" | "global";

const DISTILL_SKILL_NAME = "conversation-skill-distiller";

function resolveEnabledTools(
  allowlist: string[],
  capabilityTools: Array<{ name: string; default_on?: boolean }>,
): string[] {
  const allowed = new Set(allowlist);
  return capabilityTools.filter((tool) => allowed.has(tool.name)).map((tool) => tool.name);
}

interface ChatDistillationOptions {
  conversationId: string | undefined;
  setDraftSeed: Dispatch<SetStateAction<{ id: string; conversationId: string; text: string; focusOnly?: boolean; } | null>>;
  conversationsQuery: UseQueryResult<Conversation[]>;
  agentsQuery: UseQueryResult<AgentRow[]>;
  contactsQuery: UseQueryResult<Contact[]>;
  distillAgentIds: Set<string>;
}

export function useChatDistillation({
  conversationId, setDraftSeed, conversationsQuery, agentsQuery, contactsQuery, distillAgentIds
}: ChatDistillationOptions) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const [distillMode, setDistillMode] = useState(false);
  const [selectedDistillConversationIds, setSelectedDistillConversationIds] = useState<Set<string>>(() => new Set());
  const [showDistillDialog, setShowDistillDialog] = useState(false);
  const [distillExecutionAgentId, setDistillExecutionAgentId] = useState("");
  const [distillTargetScope, setDistillTargetScope] = useState<DistillTargetScope>("agent");
  const [distillError, setDistillError] = useState<string | null>(null);
  const [distillNotice, setDistillNotice] = useState<string | null>(null);
  const [distillSubmitting, setDistillSubmitting] = useState(false);
  function canDistillConversation(c: Conversation) { return isDistillConversationEligible(c) && distillAgentIds.has(c.source_agent_id ?? ""); }
  const selectedDistillConversations = useMemo(() => {
    const byId = new Set(selectedDistillConversationIds);
    return (conversationsQuery.data ?? []).filter(
      (c) => byId.has(c.id) && canDistillConversation(c)
    );
  }, [conversationsQuery.data, selectedDistillConversationIds, contactsQuery.data]);

  const selectedDistillSourceNodeId = selectedDistillConversations[0]?.source_node_id ?? null;

  const distillExecutionAgentOptions = useMemo(() => {
    if (!selectedDistillSourceNodeId) return [];
    return (agentsQuery.data ?? [])
      .filter((agent) => agent.node_id === selectedDistillSourceNodeId && distillAgentIds.has(agent.agent_id))
      .map((agent) => ({ agentId: agent.agent_id, displayName: agent.display_name }));
  }, [agentsQuery.data, selectedDistillSourceNodeId, contactsQuery.data]);

  // For direct-agent conversations, surface the agent's owning node (name +
  // online status) and the agent_id used by the ⚙ Config navigation.
  function enterDistillMode(conversationId?: string) {
    setDistillMode(true);
    setDistillError(null);
    setDistillNotice(null);
    if (conversationId) {
      const conversation = (conversationsQuery.data ?? []).find((item) => item.id === conversationId);
      if (!conversation || !canDistillConversation(conversation)) {
        setDistillNotice(t("chat.distill.selectionRequired"));
        return;
      }
      setSelectedDistillConversationIds((prev) => {
        const next = new Set(prev);
        next.add(conversationId);
        return next;
      });
    }
  }

  function cancelDistillMode() {
    setDistillMode(false);
    setSelectedDistillConversationIds(new Set());
    setShowDistillDialog(false);
    setDistillError(null);
    setDistillNotice(null);
  }

  function toggleDistillConversation(conversationId: string) {
    const conversation = (conversationsQuery.data ?? []).find((item) => item.id === conversationId);
    if (!conversation || !canDistillConversation(conversation)) return;
    if (
      selectedDistillSourceNodeId
      && conversation.source_node_id !== selectedDistillSourceNodeId
    ) {
      return;
    }
    setDistillNotice(null);
    setSelectedDistillConversationIds((prev) => {
      const next = new Set(prev);
      if (next.has(conversationId)) next.delete(conversationId);
      else next.add(conversationId);
      return next;
    });
  }

  function openDistillDialog() {
    if (selectedDistillConversations.length === 0) {
      setDistillNotice(t("chat.distill.selectionRequired"));
      return;
    }
    setDistillNotice(null);
    const sourceAgentId = selectedDistillConversations[0]?.source_agent_id;
    const initialExecutionAgent = distillExecutionAgentOptions.find(
      (agent) => agent.agentId === sourceAgentId,
    ) ?? distillExecutionAgentOptions[0];
    setDistillExecutionAgentId(initialExecutionAgent?.agentId ?? "");
    setDistillTargetScope("agent");
    setDistillError(null);
    setShowDistillDialog(true);
  }

  async function getDistillExecutionReadiness(agentId: string): Promise<{
    distillerVisible: boolean;
    skillViewEnabled: boolean;
  }> {
    const [config, capabilities] = await Promise.all([
      getAgentConfig(agentId, "live"),
      getAgentCapabilities(agentId),
    ]);
    const capSkills = normalizeAllowlistOptions(capabilities.skills);
    const capTools = normalizeAllowlistOptions(capabilities.tools);
    return {
      distillerVisible: resolveEnabledSkills(
        config.skills ?? [],
        capSkills,
        config.skills_selection_mode,
      ).some(
        (skill) => skill.name === DISTILL_SKILL_NAME
      ),
      skillViewEnabled: resolveEnabledTools(config.tool_allowlist ?? [], capTools).includes("skill"),
    };
  }

  async function startDistillation() {
    if (!distillExecutionAgentId) return;
    if (selectedDistillConversations.length === 0) {
      setDistillError(t("chat.distill.selectionRequired"));
      setDistillNotice(t("chat.distill.selectionRequired"));
      return;
    }
    setDistillSubmitting(true);
    setDistillError(null);
    try {
      const readiness = await getDistillExecutionReadiness(distillExecutionAgentId);
      if (!readiness.distillerVisible && !readiness.skillViewEnabled) {
        setDistillError(t("chat.distill.requireDistillerAndSkillView"));
        return;
      }
      if (!readiness.distillerVisible) {
        setDistillError(t("chat.distill.requireDistiller"));
        return;
      }
      if (!readiness.skillViewEnabled) {
        setDistillError(t("chat.distill.requireSkillView"));
        return;
      }
      const result = await createDistillPrompt({
        sources: selectedDistillConversations.map((conversation) => ({
          conversationId: conversation.id,
          sourceAgentId: conversation.source_agent_id!,
        })),
        executionAgentId: distillExecutionAgentId,
        targetScope: distillTargetScope,
      });
      const conv = result.conversation;
      queryClient.setQueryData<Conversation[] | undefined>(["chat", "conversations"], (prev) => {
        const rest = (prev ?? []).filter((c) => c.id !== conv.id);
        return [conv, ...rest];
      });
      setDraftSeed({
        id: `distill-${conv.id}-${Date.now()}`,
        conversationId: conv.id,
        text: result.prompt,
      });
      setShowDistillDialog(false);
      setDistillMode(false);
      setSelectedDistillConversationIds(new Set());
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${conv.id}`);
    } catch {
      setDistillError(t("chat.distill.startError"));
    } finally {
      setDistillSubmitting(false);
    }
  }


  const distillDialog = (
    <>
      {showDistillDialog && (
        <div className="chat-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="distill-dialog-title">
          <div className="chat-modal">
            <header className="chat-modal-header">
              <h2 id="distill-dialog-title">{t("chat.distill.title")}</h2>
              <p>{t("chat.distill.subtitle")}</p>
            </header>
            <div className="chat-modal-body">
              {distillExecutionAgentOptions.length > 1 && (
                <section className="chat-modal-section">
                  <p className="chat-modal-section-label">Execution agent</p>
                  <ul className="chat-modal-agents">
                    {distillExecutionAgentOptions.map((agent) => (
                      <li key={agent.agentId}>
                        <label className={`chat-modal-agent${distillExecutionAgentId === agent.agentId ? " chat-modal-agent--on" : ""}`}>
                          <input
                            type="radio"
                            name="distill-execution-agent"
                            checked={distillExecutionAgentId === agent.agentId}
                            onChange={() => setDistillExecutionAgentId(agent.agentId)}
                          />
                          <span className="chat-modal-agent-body">
                            <span className="chat-modal-agent-name">{agent.displayName}</span>
                            <span className="chat-modal-agent-desc">{agent.agentId}</span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {distillExecutionAgentOptions.length === 1 && (
                <section className="chat-modal-section">
                  <p className="chat-modal-section-label">Execution agent</p>
                  <p className="chat-distill-static-agent">
                    {distillExecutionAgentOptions[0]!.displayName}
                  </p>
                </section>
              )}
              <section className="chat-modal-section">
                <p className="chat-modal-section-label">{t("chat.distill.scope")}</p>
                <div className="chat-distill-scope-options">
                  <label className={`chat-distill-scope${distillTargetScope === "agent" ? " chat-distill-scope--on" : ""}`}>
                    <input
                      type="radio"
                      name="distill-target-scope"
                      checked={distillTargetScope === "agent"}
                      onChange={() => setDistillTargetScope("agent")}
                    />
                    <span>Agent</span>
                  </label>
                  <label className={`chat-distill-scope${distillTargetScope === "global" ? " chat-distill-scope--on" : ""}`}>
                    <input
                      type="radio"
                      name="distill-target-scope"
                      checked={distillTargetScope === "global"}
                      onChange={() => setDistillTargetScope("global")}
                    />
                    <span>Global</span>
                  </label>
                </div>
              </section>
              {distillError && (
                <p className="chat-distill-error" role="alert">{distillError}</p>
              )}
            </div>
            <footer className="chat-modal-footer">
              <button type="button" className="chat-modal-btn-ghost" onClick={() => setShowDistillDialog(false)}>
                {t("chat.newGroup.cancel")}
              </button>
              <button
                type="button"
                className="chat-modal-btn-primary"
                disabled={!distillExecutionAgentId || distillSubmitting}
                onClick={() => void startDistillation()}
              >
                {distillSubmitting ? t("chat.distill.starting") : "Start distillation"}
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );

  return {
    distillMode, selectedDistillConversationIds, distillNotice,
    selectedDistillConversations, selectedDistillSourceNodeId, enterDistillMode,
    cancelDistillMode, toggleDistillConversation, openDistillDialog, distillDialog
  };
}

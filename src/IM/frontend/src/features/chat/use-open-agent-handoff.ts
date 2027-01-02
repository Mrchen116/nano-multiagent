import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { createConversation } from "./chat-api";
import { listContacts } from "./contacts-api";

/** Consume `/chat?openAgent=<agent_id>` once (used by OAuth invite registration handoff). */
export function useOpenAgentHandoff(
  isOnlineAuth: boolean,
  membershipStatus: string | undefined,
  search: string,
) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const openAgentHandledRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOnlineAuth || membershipStatus !== "active") return;
    const params = new URLSearchParams(search);
    const targetAgentId = (params.get("openAgent") ?? "").trim();
    if (!targetAgentId || openAgentHandledRef.current === targetAgentId) return;
    openAgentHandledRef.current = targetAgentId;
    let active = true;
    let settled = false;
    const controller = new AbortController();
    void (async () => {
      try {
        const agents = await listContacts("", "agent", controller.signal);
        const matched = agents.find((item) => item.agent_id === targetAgentId);
        if (!active) return;
        if (!matched) {
          settled = true;
          navigate("/chat", { replace: true });
          return;
        }
        const chat = await createConversation({
          type: "direct",
          title: matched.display_name || matched.agent_id || targetAgentId,
          participants: [{ type: "agent", id: matched.agent_id ?? targetAgentId }],
        });
        if (!active) return;
        await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
        settled = true;
        navigate(`/chat/${encodeURIComponent(chat.id)}`, { replace: true });
      } catch {
        if (active) {
          settled = true;
          navigate("/chat", { replace: true });
        }
      }
    })();
    return () => {
      active = false;
      controller.abort();
      if (!settled && openAgentHandledRef.current === targetAgentId) {
        openAgentHandledRef.current = null;
      }
    };
  }, [isOnlineAuth, search, membershipStatus, navigate, queryClient]);
}

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useAuthStore } from "../../auth/auth-store";
import { createConversation, listConversations } from "../chat-api";
import type { Conversation } from "../chat-types";
import { contactActor, type Contact } from "../contacts-api";
import { isForwardTargetWritable, isWritableChatTarget } from "../message-references";
import { NewChatModal } from "./new-chat-modal";

/** Return a newly opened direct chat only once the calling picker can show it. */
export function ChatDestination({purpose, conversations, initialQuery, onClose, onChoose}: {
  purpose: "task" | "forward";
  conversations: readonly Conversation[];
  initialQuery?: string;
  onClose(): void;
  onChoose(id: string): void;
}) {
  const client = useQueryClient();
  const self = useAuthStore(state => state.user?.id);
  const active = useRef(true);
  const [readyId, setReadyId] = useState<string>();
  const eligible = purpose === "forward" ? isForwardTargetWritable : isWritableChatTarget;
  // React Query can resolve a refetch before the parent receives the new list.
  // Wait for that list so its revocation guard never sees a transient missing selection.
  useEffect(() => {
    if (readyId && conversations.some(chat => chat.id === readyId && eligible(chat))) onChoose(readyId);
  }, [readyId, conversations, eligible, onChoose]);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function open(contact: Contact) {
    const current = () => active.current && self === useAuthStore.getState().user?.id;
    setReadyId(undefined);
    const chat = await createConversation({type:"direct", title:contact.display_name, participants:[contactActor(contact)]});
    if (!current()) return;
    const forward = purpose === "forward";
    const chatKey = ["chat","conversations"];
    const taskKey = ["task-write-conversations"];
    const queryKey = forward ? chatKey : taskKey;
    void client.invalidateQueries({queryKey:forward ? taskKey : chatKey});
    // A directory read started before creation cannot confirm this target.
    await client.cancelQueries({queryKey, exact:true});
    const latest = await client.fetchQuery({queryKey, queryFn:listConversations, staleTime:0});
    if (!current()) return;
    const target = latest.find(item => item.id === chat.id);
    if (!target || !eligible(target)) return false;
    setReadyId(target.id);
  }

  return <NewChatModal initialQuery={initialQuery} onSelect={open} onClose={onClose}/>;
}

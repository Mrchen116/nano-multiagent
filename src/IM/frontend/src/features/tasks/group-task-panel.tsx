import { useState } from "react";
import { ConversationTasksPanel } from "./conversation-tasks-panel";
import type { ConversationTaskFilter } from "./conversation-tasks-prefs";

/** Compatibility alias for tests or callers mounting the conversation tasks panel directly. */
export function GroupTaskPanel({
  conversationId,
  canCreate,
  onClose,
}: {
  conversationId: string;
  canCreate?: boolean;
  onClose(): void;
}) {
  const [filter, setFilter] = useState<ConversationTaskFilter>("all");
  return (
    <ConversationTasksPanel
      conversationId={conversationId}
      canCreate={canCreate}
      filter={filter}
      onFilterChange={setFilter}
      onClose={onClose}
    />
  );
}

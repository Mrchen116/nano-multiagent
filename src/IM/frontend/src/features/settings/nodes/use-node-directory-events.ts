import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { subscribeUserStream } from "../../../realtime/user-stream";
import type { NodeSettingsProfile } from "../im-settings-api";

/** Keep the shared device directory in sync with the owner's live connections. */
export function useNodeDirectoryEvents() {
  const client = useQueryClient();
  async function refreshAfterRecovery() {
    const directory = ['settings', 'nodes'];
    await client.invalidateQueries({ queryKey: directory, refetchType: 'none' });
    // Confirm the default catalog in the directory read, independently of opening the chat socket.
    await client.refetchQueries({ queryKey: directory, exact: true, type: 'active' }, {cancelRefetch: false});
    await client.refetchQueries({ queryKey: directory, type: 'active', stale: true,
      predicate: query => query.queryKey.length > directory.length }, {cancelRefetch: false});
  }
  useEffect(() => {
    let previouslyConnected = false;
    return subscribeUserStream({
      onReadContinuity: account => { if (account) previouslyConnected = true; },
      // The initial HTTP reads and initial presence snapshot already cover a new page.
      onRecovery: () => { if (previouslyConnected) void refreshAfterRecovery(); },
      onEvent: event => {
        if (event.eventType === 'node.update_changed') { void client.invalidateQueries({ queryKey: ['settings', 'nodes'], exact: true }); return; }
        if (event.eventType !== 'node.status_changed') return;
        const p = event.payload as Partial<NodeSettingsProfile>;
        if (typeof p.node_id !== 'string' || typeof p.status !== 'string') return;
        // Only live fields change here; an open rename form owns its alias draft.
        const rows = client.getQueryData<NodeSettingsProfile[]>(['settings', 'nodes']);
        const previous = rows?.find(n => n.node_id === p.node_id);
        if (!previous) { void client.invalidateQueries({ queryKey: ['settings', 'nodes'], exact: true }); return; }
        if (previous.status !== p.status) {
          // A directory response started before this transition can still be in flight.
          void client.cancelQueries({ queryKey: ['settings', 'nodes'], exact: true });
          void client.resetQueries({ queryKey: ['settings', 'nodes', p.node_id, 'create-state'] });
        }
        client.setQueryData<NodeSettingsProfile[]>(['settings', 'nodes'], current => current?.map(n => n.node_id !== p.node_id ? n : {
          ...n, status: p.status!,
          last_heartbeat_at: typeof p.last_heartbeat_at === 'string' ? p.last_heartbeat_at : n.last_heartbeat_at,
          last_error: p.last_error === null || typeof p.last_error === 'string' ? p.last_error : n.last_error
        }));
      }
    });
  }, [client]);
}

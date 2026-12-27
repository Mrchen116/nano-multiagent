import { useSyncExternalStore } from "react";

export interface SoloTeamInviteModalState {
  open: boolean;
  agentId: string | null;
}

let state: SoloTeamInviteModalState = { open: false, agentId: null };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

/** Open the unified Solo-to-Team invite dialog from any workspace entry point.
 *
 * Args:
 *   options: Optional contextual digital employee identifier to pre-select and link.
 */
export function openSoloTeamInviteDialog(options?: { agentId?: string | null }): void {
  const normalized = options?.agentId?.trim() || null;
  state = { open: true, agentId: normalized };
  emit();
}

/** Close the unified Solo-to-Team invite dialog and reset its contextual agent binding. */
export function closeSoloTeamInviteDialog(): void {
  if (!state.open && state.agentId === null) return;
  state = { open: false, agentId: null };
  emit();
}

/** Subscribe to the global Solo-to-Team invite dialog state mounted in AppShell. */
export function useSoloTeamInviteModal(): SoloTeamInviteModalState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
    () => state,
  );
}

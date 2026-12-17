import AVATAR_PALETTE from "../../../../../shared/avatar-palette.json";
import { createContext, useContext, useMemo, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AgentAvatarDotStatus, AgentHealthSummary, AgentStatusInput } from "@nano/product-contracts/agent-health";
import { AssistantPortrait } from "./assistant-portrait";
import { markAvatarBlobBroken, useUserAvatarUrl } from "./avatar-blob-store";
import { avatarDotForStatus, resolveAgentStatus, resolveContactStatus } from "../agent-presence";
import type { Contact } from "../contacts-api";
import type { Actor, Conversation } from "../chat-types";

export type AvatarStatus = AgentAvatarDotStatus;

/** Derive avatar presence dot from canonical 6-state Agent status (disabled/stopping/deleted return null). */
export function agentAvatarDot(input: AgentStatusInput): AvatarStatus | null {
  return avatarDotForStatus(resolveAgentStatus(input));
}

/** Derive avatar presence dot from node connectivity and health (prefer `agentAvatarDot` / `contactPresenceStatus` when lifecycle/PA signals exist). */
export function agentPresenceStatus(
  nodeStatus: string | null | undefined,
  health: Pick<AgentHealthSummary, "state"> | null,
): AvatarStatus | null {
  return agentAvatarDot({ node_status: nodeStatus, health });
}

/** Keep the device, health, lifecycle, and PA runtime signals of the same contact together at every avatar entry point. */
export function contactPresenceStatus(
  contact: Contact,
  overrides?: Partial<Pick<AgentStatusInput, "is_deleted" | "lifecycle_disabled" | "lifecycle_stopping" | "runtime_unavailable" | "node_status" | "health">>,
): AvatarStatus | null {
  return avatarDotForStatus(resolveContactStatus(contact, overrides));
}

/** Deterministic color from a curated palette, seeded by the full display name. */
export function colorForAgentSeed(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash << 5) - hash + seed.charCodeAt(i);
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length].background;
}

/** Soft palette backgrounds use dark lettering; explicit colors retain white. */
export function foregroundForAvatar(background: string): string {
  return AVATAR_PALETTE.find((color) => color.background === background)?.foreground ?? "#fff";
}

/** Avatar color for an agent, seeded by display_name (id fallback). */
export function colorForAgent(agent: { display_name?: string | null; agent_id?: string | null }): string {
  return colorForAgentSeed(agent.display_name || agent.agent_id || "");
}

/** Initials for an agent display name. The same name must render the same
 *  initials on every surface (settings list, detail, chat), so the rule lives
 *  here once instead of being copied per call site. */
export function initialsOf(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return "AG";
  return trimmed.slice(0, 2).toUpperCase();
}

// Every mounted surface reads the same account-scoped directory, including portals.
class IdentityDirectory {
  private sources = new Map<ReadonlyMap<string, Actor>, number>();
  private resolved = new Map<string, Actor | undefined>();
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  register(actors: ReadonlyMap<string, Actor>, priority: number) {
    this.sources.set(actors, priority);
    this.resolved.clear();
    this.listeners.forEach(listener => listener());
    return () => {
      this.sources.delete(actors);
      this.resolved.clear();
      this.listeners.forEach(listener => listener());
    };
  }

  get(id: string) {
    if (this.resolved.has(id)) return this.resolved.get(id);
    let result: Actor | undefined;
    let best = -1;
    let bestAvatarVersion: string | null | undefined = undefined;
    let bestAvatarPriority = -1;
    for (const [actors, priority] of this.sources) {
      const actor = actors.get(id);
      if (!actor) continue;
      if (priority >= best) {
        best = priority;
        result = actor;
      }
      if (actor.avatar_version !== undefined && priority >= bestAvatarPriority) {
        bestAvatarPriority = priority;
        bestAvatarVersion = actor.avatar_version;
      }
    }
    if (result && result.avatar_version === undefined && bestAvatarVersion !== undefined) {
      result = { ...result, avatar_version: bestAvatarVersion };
    }
    this.resolved.set(id, result);
    return result;
  }
}

const emptyDirectory = new IdentityDirectory();
const AvatarDirectory = createContext<IdentityDirectory | null>(null);

/** Agent-only APIs use logical IDs. Keep them separate from IM user UUIDs. */
export function agentAvatarId(id: string): string {
  return `agent:${id}`;
}

export function actorAvatarId(actor: Actor): string {
  return actor.avatar_id ?? actor.user_id ?? (actor.type === "agent" ? agentAvatarId(actor.id) : actor.id);
}

export function directAvatarId(chat: Conversation, self: string | null): string {
  const peer = chat.participants.find(actor => actor.type === "agent")
    ?? chat.participants.find(actor => actor.id !== self);
  return peer ? actorAvatarId(peer) : "";
}

/** Resolve ordered [first, second] avatar IDs for 1v1 observer / agent-agent collaborations. */
export function pairAvatarIds(chat: Conversation, self: string | null): [string, string] | null {
  if (chat.type !== "direct") return null;
  if (!chat.is_observer && chat.direct_kind !== "agent-agent") return null;
  const others = chat.participants.filter(
    (actor) => !self || ((actor.user_id ?? actor.id) !== self && actor.id !== self),
  );
  if (others.length < 2) return null;
  return [actorAvatarId(others[0]), actorAvatarId(others[1])];
}

/** Publish already-authorized identity data to every avatar in the account. */
export function AvatarIdentities({ actors, source = "history", children }: {
  actors: Actor[]; source?: "contacts" | "members" | "history" | "names"; children: ReactNode;
}) {
  const parent = useContext(AvatarDirectory);
  const [local] = useState(() => new IdentityDirectory());
  const directory = parent ?? local;
  const entries = useMemo(() => {
    const map = new Map<string, Actor>();
    for (const actor of actors) {
      map.set(actorAvatarId(actor), actor);
      if (actor.type === "agent") map.set(agentAvatarId(actor.id), actor);
    }
    return map;
  }, [actors]);
  useLayoutEffect(() => directory.register(entries, { contacts: 3, members: 2, history: 1, names: 0 }[source]),
    [directory, entries, source]);
  return <AvatarDirectory.Provider value={directory}>{children}</AvatarDirectory.Provider>;
}

/** Illustration for onboarding, public product storytelling, and the create-assistant action before an identity exists. */
export function AssistantIllustration({
  size,
  personal = true,
  variant,
}: {
  size?: number;
  personal?: boolean;
  variant?: number | null;
}) {
  return <AssistantPortrait size={size} personal={personal} variant={variant} />;
}

function AvatarFaceSlot({ id, size, compact = false, cutout = false }: {
  id: string; size: number; compact?: boolean; cutout?: boolean;
}) {
  const directory = useContext(AvatarDirectory) ?? emptyDirectory;
  const actor = useSyncExternalStore(directory.subscribe, () => directory.get(id));
  const name = actor?.display_name || actor?.id || "?";
  const agentId = actor?.type === "agent" ? actor.id : undefined;
  const personal = actor?.role === "personal";
  const isAgent = Boolean(personal || agentId);
  const avatarVariant = actor?.avatar_variant;
  const isExternal = Boolean(actor?.avatar_id?.startsWith("external:"));
  const photoUserId = !isAgent && !isExternal ? (actor?.user_id || actor?.id) : undefined;
  const avatarVersion = !isAgent && !isExternal ? actor?.avatar_version : null;
  const blobUrl = useUserAvatarUrl(photoUserId, avatarVersion);
  const initials = initialsOf(name);
  const bg = colorForAgentSeed(name);
  return (
    <span
      className="chat-avatar-face"
      style={{
        width: size,
        height: size,
        background: isAgent ? "transparent" : bg,
        color: foregroundForAvatar(bg),
        fontWeight: compact ? 650 : 600,
        fontSize: size * (compact ? 0.42 : 0.35),
        letterSpacing: "-0.02em",
        overflow: isAgent ? undefined : "hidden",
      }}
      aria-hidden="true"
    >
      {isAgent ? (
        <AssistantPortrait personal={personal} seed={agentId} variant={avatarVariant} size={size} cutout={cutout} />
      ) : blobUrl ? (
        <img
          src={blobUrl}
          alt=""
          draggable={false}
          onError={() => {
            if (photoUserId && typeof avatarVersion === "string" && avatarVersion) {
              markAvatarBlobBroken(photoUserId, avatarVersion);
            }
          }}
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", borderRadius: "999px" }}
        />
      ) : (
        initials.slice(0, 2).toUpperCase()
      )}
    </span>
  );
}

/** Display an IM identity. An unresolved ID gets a neutral placeholder. */
export function Avatar({ id, size = 32, status }: {
  id: string; size?: number; status?: AvatarStatus | null;
}) {
  const dotSize = size * 0.28;
  return (
    <span className="chat-avatar" style={{ width: size, height: size }}>
      <AvatarFaceSlot id={id} size={size} />
      {status && (
        <span
          className={`chat-avatar-status chat-avatar-status--${status}`}
          aria-label={status}
          style={{
            width: dotSize,
            height: dotSize,
            bottom: 1,
            right: 1,
            borderWidth: 2,
          }}
        />
      )}
    </span>
  );
}

function PairAvatarMember({ id, containerSize, position }: {
  id: string; containerSize: number; position: "back" | "front";
}) {
  const directory = useContext(AvatarDirectory) ?? emptyDirectory;
  const actor = useSyncExternalStore(directory.subscribe, () => directory.get(id));
  const isAgent = Boolean(actor?.role === "personal" || actor?.type === "agent");
  const slotSize = Math.round(containerSize * (isAgent ? 0.72 : 0.62));
  const kindClass = isAgent ? "chat-pair-avatar-item--agent" : "chat-pair-avatar-item--person";
  return (
    <span
      className={`chat-pair-avatar-item chat-pair-avatar-item--${position} ${kindClass}`}
      data-pair-slot={position}
      style={{ width: slotSize, height: slotSize }}
    >
      <AvatarFaceSlot id={id} size={slotSize} compact cutout={position === "front" && isAgent} />
    </span>
  );
}

/** Diagonal dual avatar for 1v1 AI collaborations and read-only observer chats. */
export function PairAvatar({ ids, size = 36 }: { ids: [string, string]; size?: number }) {
  return (
    <span className="chat-pair-avatar" style={{ width: size, height: size }} aria-hidden="true">
      <PairAvatarMember id={ids[0]} containerSize={size} position="back" />
      <PairAvatarMember id={ids[1]} containerSize={size} position="front" />
    </span>
  );
}

/** Unified conversation avatar: group mark, diagonal pair for 1v1 AI collaborations, or single peer. */
export function ConversationAvatar({
  chat,
  selfUserId = null,
  size = 36,
  status,
  groupLabel,
}: {
  chat?: Conversation | null;
  selfUserId?: string | null;
  size?: number;
  status?: AvatarStatus | null;
  groupLabel: string;
}) {
  if (!chat) return <Avatar id="" size={size} status={status} />;
  if (chat.type === "group") return <GroupAvatar groupId={chat.id} size={size} label={groupLabel} />;
  const pair = pairAvatarIds(chat, selfUserId);
  if (pair) return <PairAvatar ids={pair} size={size} />;
  return <Avatar id={directAvatarId(chat, selfUserId)} size={size} status={status} />;
}

/** Group mark shared by the sidebar and chat header. */
export function GroupAvatar({ size = 36, label, groupId }: { size?: number; label: string; groupId: string }) {
  const color = colorForAgentSeed(groupId);
  return (
    <span role="img" aria-label={label} style={{
      width: size, height: size, flexShrink: 0, display: "inline-flex",
      alignItems: "center", justifyContent: "center",
      borderRadius: size * 0.275, background: color, color: foregroundForAvatar(color)
    }}>
      <svg width={size * 0.525} height={size * 0.525} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 21a8 8 0 0 0-16 0" />
        <circle cx="10" cy="8" r="5" />
        <path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" />
      </svg>
    </span>
  );
}

/* Lucide users-round, v0.468.0 — ISC License.
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part
 * of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */

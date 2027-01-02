import { identityRequests } from "@nano/product-contracts/im-identity-http";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import {
  getDesktopSoloNetwork,
  updateDesktopSoloNetwork,
  type DesktopSoloNetworkStatus,
} from "../../desktop/desktop-api";
import { AUTH_CONFIG_QUERY_KEY, useSoloWorkspaceState } from "../../desktop/solo-mode";
import {
  getMe,
  getSoloTeamHosting,
  updateSoloTeamHosting,
  type SoloTeamHostingState,
} from "../auth/auth-api";
import { sendImJson } from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";
import {
  getAgentConfig,
  listAgentSummaries,
  updateAgentConfig,
  type AgentConfig,
} from "../settings/agents/im-agent-config-api";
import { configuredPersonalAgent, usePersonalAgentEntry } from "../settings/agents/personal-agent-entry";

export type InviteNetworkChannel = "tailscale" | "lan";
export type ScopeOption = AgentConfig["collaboration_scope"];

export interface DigitalEmployeeInviteCandidate {
  agentId: string;
  displayName: string;
  subtitle: string;
  scope: ScopeOption;
  nodeOffline: boolean;
  avatarVariant?: number | null;
}

/** Resolve the non-loopback browser origin when managing Solo from a paired non-host client. */
export function resolveBrowserShareOrigin(): string | null {
  if (typeof window === "undefined") return null;
  const origin = window.location.origin;
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|$)/i.test(origin)) return null;
  return origin;
}

/** Resolve the active external origin for the requested channel without falling back to loopback.
 *
 * Args:
 *   network: Latest Desktop host Solo network status.
 *   channel: User-selected connection channel (`tailscale` or `lan`), or null for auto-pick.
 *   isSoloHostDesktop: Whether the Desktop host IPC is available.
 * Returns:
 *   The normalized external share origin, or null when no reachable channel is active.
 */
export function resolveChannelShareOrigin(
  network: DesktopSoloNetworkStatus | undefined,
  channel: InviteNetworkChannel | null,
  isSoloHostDesktop: boolean,
): { origin: string | null; activeChannel: InviteNetworkChannel | null } {
  if (!isSoloHostDesktop) {
    return { origin: resolveBrowserShareOrigin(), activeChannel: null };
  }
  if (!network) return { origin: null, activeChannel: null };
  const tailscaleReady = network.tailscale_enabled && !network.tailscale_error && Boolean(network.tailscale_origin);
  const lanReady = network.lan_enabled && Boolean(network.primary_lan_origin);

  if (channel === "lan") {
    if (lanReady) return { origin: network.primary_lan_origin, activeChannel: "lan" };
    return { origin: null, activeChannel: null };
  }
  if (channel === "tailscale") {
    if (tailscaleReady) return { origin: network.tailscale_origin, activeChannel: "tailscale" };
    return { origin: null, activeChannel: null };
  }
  if (tailscaleReady) return { origin: network.tailscale_origin, activeChannel: "tailscale" };
  if (lanReady) return { origin: network.primary_lan_origin, activeChannel: "lan" };
  return { origin: null, activeChannel: null };
}

/** Build the canonical registration URL from a reachable origin, invite code, optional target agent, and optional display team name. */
export function buildSoloInviteUrl(
  origin: string | null,
  inviteCode: string | null | undefined,
  agentId?: string | null,
  teamName?: string | null,
): string | null {
  if (!origin || !inviteCode) return null;
  const trimmedOrigin = origin.replace(/\/+$/, "");
  let url = `${trimmedOrigin}/register?invite=${encodeURIComponent(inviteCode)}`;
  if (agentId) url += `&agent=${encodeURIComponent(agentId)}`;
  const trimmedTeam = teamName?.trim();
  if (trimmedTeam) url += `&team=${encodeURIComponent(trimmedTeam)}`;
  return url;
}

/** Build the WYSIWYG invitation message shown in the modal and copied to the clipboard. */
export function buildInviteShareMessage(input: {
  teamName: string;
  inviteUrl: string;
  contextAgentName?: string | null;
  publicAgentNames: string[];
  zh: boolean;
}): string {
  const { teamName, inviteUrl, contextAgentName, publicAgentNames, zh } = input;
  if (contextAgentName) {
    return zh
      ? `邀请你加入「${teamName}」，一起使用「${contextAgentName}」：\n${inviteUrl}`
      : `You're invited to join "${teamName}" and chat with "${contextAgentName}":\n${inviteUrl}`;
  }
  if (publicAgentNames.length > 0) {
    const joined = publicAgentNames.join(zh ? "、" : ", ");
    return zh
      ? `邀请你加入「${teamName}」（已开放：${joined}）：\n${inviteUrl}`
      : `You're invited to join "${teamName}" (available: ${joined}):\n${inviteUrl}`;
  }
  return zh
    ? `邀请你加入「${teamName}」：\n${inviteUrl}`
    : `You're invited to join "${teamName}":\n${inviteUrl}`;
}

function normalizeScope(agent: Record<string, unknown>): ScopeOption {
  const raw = agent.collaboration_scope;
  return raw === "team" || raw === "project" || raw === "owner_only" ? raw : "owner_only";
}

function isAgentOffline(agent: Record<string, unknown>): boolean {
  return agent.node_status === "offline";
}

function formatAgentUpgradeError(agentName: string, err: unknown, zh: boolean): string {
  const msg = err instanceof Error ? err.message : "";
  if (/offline|node_offline|409|503/i.test(msg)) {
    return zh
      ? `「${agentName}」所在节点当前离线，请待节点在线后重试。`
      : `"${agentName}" cannot be updated while its node is offline. Bring the node online and retry.`;
  }
  return zh
    ? `公开「${agentName}」失败：${msg || "请稍后重试"}`
    : `Failed to publish "${agentName}": ${msg || "please retry"}`;
}

/** Orchestrate Solo network activation, team naming, hosting lifecycle, and upgrade-only scope widening. */
export function useSoloTeamInvite(open: boolean, zh: boolean) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const { isSoloHostDesktop, isSoloOwnerSession } = useSoloWorkspaceState();

  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const networkQuery = useQuery({
    queryKey: ["desktop", "solo-network"],
    queryFn: getDesktopSoloNetwork,
    enabled: open && isSoloHostDesktop,
    staleTime: 0,
  });

  const hostingQuery = useQuery({
    queryKey: ["solo", "team-hosting", user?.id],
    queryFn: getSoloTeamHosting,
    enabled: open && isSoloOwnerSession,
    staleTime: 0,
  });

  const agentsQuery = useQuery({
    queryKey: ["owned-agent-summaries", user?.id],
    queryFn: ({ signal }) => listAgentSummaries(signal),
    enabled: open && isSoloOwnerSession,
    staleTime: 0,
  });

  const personalQuery = usePersonalAgentEntry();
  const personalBinding = configuredPersonalAgent(personalQuery.data);
  const personalPending = Boolean(personalQuery.isPending);
  const personalAgentId = personalQuery.data?.binding?.agent_id ?? personalBinding?.agent_id ?? null;

  const digitalEmployees = useMemo<DigitalEmployeeInviteCandidate[]>(() => {
    if (personalPending) return [];
    const items = agentsQuery.data ?? [];
    return items
      .filter((item) => item.agent_id !== personalAgentId)
      .map((item) => ({
        agentId: item.agent_id,
        displayName: item.display_name || item.agent_id,
        subtitle: ((item as { signature?: string | null }).signature ?? "").trim(),
        scope: normalizeScope(item),
        nodeOffline: isAgentOffline(item),
        avatarVariant: (item as { avatar_variant?: number | null }).avatar_variant ?? null,
      }));
  }, [agentsQuery.data, personalAgentId, personalPending]);

  const agentsReady = !personalPending && !agentsQuery.isPending && !agentsQuery.isFetching;

  const tailscaleAvailable = Boolean(
    isSoloHostDesktop && networkQuery.data?.tailscale_installed && networkQuery.data?.tailscale_running,
  );

  const refreshAuthoritativeUser = useCallback(async () => {
    try {
      const refreshed = await getMe();
      useAuthStore.getState().replaceUser(refreshed);
    } catch {
      // Retain current user snapshot if background refresh fails transiently.
    }
    window.dispatchEvent(new CustomEvent("crewden:workspaces-updated"));
  }, []);

  const invalidateInviteQueries = useCallback(async (upgradedAgentIds: string[] = []) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: AUTH_CONFIG_QUERY_KEY }),
      queryClient.invalidateQueries({ queryKey: ["solo", "team-hosting"] }),
      queryClient.invalidateQueries({ queryKey: ["owned-agent-summaries"] }),
      queryClient.invalidateQueries({ queryKey: ["contacts"] }),
      queryClient.invalidateQueries({ queryKey: ["public-agents"] }),
      ...upgradedAgentIds.flatMap((id) => [
        queryClient.invalidateQueries({ queryKey: ["settings", "agents", id] }),
        queryClient.invalidateQueries({ queryKey: ["settings", "agents", id, "detail-state"] }),
      ]),
    ]);
  }, [queryClient]);

  const runPrimaryAction = useCallback(async (params: {
    draftTeamName: string;
    preferredChannel: InviteNetworkChannel;
    upgradeAgentIds: string[];
    contextAgentId: string | null;
    onAgentUpgraded: (agentId: string) => void;
  }): Promise<{
    teamName: string;
    inviteUrl: string;
    activeChannel: InviteNetworkChannel | null;
    publicAgentNames: string[];
  } | null> => {
    setError(null);
    const currentTeamName = user?.team?.name?.trim() || "";
    const trimmedName = params.draftTeamName.trim();
    const targetName = trimmedName || currentTeamName || (zh ? "我的团队" : "My team");

    try {
      // Step 1: Persist team name when edited.
      if (trimmedName && trimmedName !== currentTeamName) {
        setBusyStep(zh ? "正在保存团队名称…" : "Saving team name…");
        await sendImJson(identityRequests.updateTeamSettings({ name: trimmedName }));
        await refreshAuthoritativeUser();
      }

      // Step 2: Ensure selected Desktop host network channel is active, inspecting HTTP 200 soft failures.
      let latestNetwork = networkQuery.data;
      let resolved = resolveChannelShareOrigin(
        latestNetwork,
        isSoloHostDesktop ? params.preferredChannel : null,
        isSoloHostDesktop,
      );

      if (isSoloHostDesktop && !resolved.origin) {
        setBusyStep(
          params.preferredChannel === "tailscale"
            ? (zh ? "正在开启 Tailscale 跨网入口…" : "Enabling Tailscale HTTPS…")
            : (zh ? "正在开启局域网访问入口…" : "Enabling local network access…"),
        );
        latestNetwork = await updateDesktopSoloNetwork(
          params.preferredChannel === "tailscale"
            ? { tailscale_enabled: true }
            : { lan_enabled: true },
        );
        queryClient.setQueryData(["desktop", "solo-network"], latestNetwork);

        if (params.preferredChannel === "tailscale") {
          if (latestNetwork.tailscale_error || !latestNetwork.tailscale_origin) {
            throw new Error(
              latestNetwork.tailscale_error
                || (zh ? "Tailscale 跨网入口开启失败，请确认本机 Tailscale 已登录后重试。" : "Failed to enable Tailscale HTTPS. Check that Tailscale is signed in and retry."),
            );
          }
        } else if (!latestNetwork.lan_enabled || !latestNetwork.primary_lan_origin) {
          throw new Error(
            zh
              ? "未能获取可用局域网地址，请检查本机网络连接后重试。"
              : "Could not resolve a reachable local network address. Check your network connection and retry.",
          );
        }
        resolved = resolveChannelShareOrigin(latestNetwork, params.preferredChannel, true);
      }

      if (!resolved.origin) {
        throw new Error(
          zh
            ? "当前尚无对外可达的连接地址，请先在主节点电脑开启连接入口。"
            : "No reachable external address is available. Enable network access on the host computer first.",
        );
      }

      // Step 3: Ensure Solo small-team invite hosting is enabled.
      let latestHosting: SoloTeamHostingState | undefined = hostingQuery.data;
      if (!latestHosting?.invite_enabled || !latestHosting.invite_code) {
        setBusyStep(zh ? "正在开启小团队邀请…" : "Enabling team invitations…");
        latestHosting = await updateSoloTeamHosting({ invite_enabled: true });
        queryClient.setQueryData(["solo", "team-hosting", user?.id], latestHosting);
        await refreshAuthoritativeUser();
      }

      // Step 4: Upgrade each checked non-team digital employee to `team` (upgrade-only, never downgrades).
      const succeededIds: string[] = [];
      const newlyPublicNames: string[] = [];
      for (const agentId of params.upgradeAgentIds) {
        const candidate = digitalEmployees.find((item) => item.agentId === agentId);
        if (!candidate || candidate.scope === "team") continue;
        setBusyStep(
          zh ? `正在公开「${candidate.displayName}」…` : `Publishing "${candidate.displayName}"…`,
        );
        try {
          const current = await getAgentConfig(agentId, "mirror");
          if (current.collaboration_scope !== "team") {
            await updateAgentConfig(agentId, {
              profile_version: current.profile_version,
              display_name: current.display_name,
              description: current.description ?? "",
              features: current.features,
              heartbeat: current.heartbeat,
              skills: current.skills,
              skills_selection_mode: "explicit_denylist",
              tool_allowlist: current.tool_allowlist,
              collaboration_scope: "team",
              confirm_scope_widen: true,
              default_model: current.default_model,
              model_fallbacks: current.model_fallbacks,
              reasoning_effort: current.reasoning_effort,
              approval_mode: current.approval_mode,
              worker_policy: current.worker_policy,
            });
          }
          succeededIds.push(agentId);
          newlyPublicNames.push(candidate.displayName);
          params.onAgentUpgraded(agentId);
        } catch (err) {
          await invalidateInviteQueries(succeededIds);
          throw new Error(formatAgentUpgradeError(candidate.displayName, err, zh));
        }
      }

      await invalidateInviteQueries(succeededIds);

      const inviteUrl = buildSoloInviteUrl(
        resolved.origin,
        latestHosting.invite_code,
        params.contextAgentId,
        targetName,
      );
      if (!inviteUrl) {
        throw new Error(zh ? "生成邀请链接失败，请重试。" : "Failed to generate invite link. Please retry.");
      }

      const publicNames = [
        ...digitalEmployees.filter((item) => item.scope === "team").map((item) => item.displayName),
        ...newlyPublicNames,
      ];
      const uniquePublicNames = Array.from(new Set(publicNames));

      return {
        teamName: targetName,
        inviteUrl,
        activeChannel: resolved.activeChannel,
        publicAgentNames: uniquePublicNames,
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? "操作失败，请重试。" : "Operation failed. Please retry."));
      return null;
    } finally {
      setBusyStep(null);
    }
  }, [
    digitalEmployees,
    hostingQuery.data,
    invalidateInviteQueries,
    isSoloHostDesktop,
    networkQuery.data,
    queryClient,
    refreshAuthoritativeUser,
    user?.id,
    user?.team?.name,
    zh,
  ]);

  const rotateInvite = useCallback(async () => {
    setError(null);
    setBusyStep(zh ? "正在重新生成邀请链接…" : "Generating new invite link…");
    try {
      const updated = await updateSoloTeamHosting({ invite_enabled: true, rotate_invite: true });
      queryClient.setQueryData(["solo", "team-hosting", user?.id], updated);
      await invalidateInviteQueries();
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? "重新生成链接失败，请重试。" : "Failed to regenerate invite link."));
      return null;
    } finally {
      setBusyStep(null);
    }
  }, [invalidateInviteQueries, queryClient, user?.id, zh]);

  const disableInvite = useCallback(async () => {
    setError(null);
    setBusyStep(zh ? "正在关闭新成员邀请…" : "Disabling team invitations…");
    try {
      const updated = await updateSoloTeamHosting({ invite_enabled: false });
      queryClient.setQueryData(["solo", "team-hosting", user?.id], updated);
      await invalidateInviteQueries();
      await refreshAuthoritativeUser();
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : (zh ? "关闭邀请失败，请重试。" : "Failed to disable invitations."));
      return null;
    } finally {
      setBusyStep(null);
    }
  }, [invalidateInviteQueries, queryClient, refreshAuthoritativeUser, user?.id, zh]);

  return {
    isSoloHostDesktop,
    isSoloOwnerSession,
    network: networkQuery.data,
    hosting: hostingQuery.data,
    digitalEmployees,
    agentsReady,
    personalAgentName: personalBinding?.display_name || (zh ? "个人助手" : "Personal assistant"),
    tailscaleAvailable,
    busy: Boolean(busyStep),
    busyStep,
    error,
    clearError: () => setError(null),
    runPrimaryAction,
    rotateInvite,
    disableInvite,
  };
}

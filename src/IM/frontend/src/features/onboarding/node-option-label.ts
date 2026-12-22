import type { TFunction } from "i18next";
import type { OnboardingNode } from "./onboarding-api";

/** Return a compact suffix of a node ID to disambiguate multiple or duplicate-named nodes. */
export function shortNodeIdSuffix(nodeId: string, length = 6): string {
  return nodeId.length > length ? nodeId.slice(-length) : nodeId;
}

/** Return the localized status label for an onboarding or settings node. */
export function localizedNodeStatus(status: string, t: TFunction): string {
  if (status === "online") return t("settings.nodes.statusOnline");
  if (status === "degraded") return t("settings.nodes.statusDegraded");
  return t("settings.nodes.statusOffline");
}

/**
 * Format a node selector option label.
 *
 * When multiple nodes exist, include localized online/offline status and a short
 * node ID suffix so duplicate node names and node availability are immediately clear.
 */
export function formatNodeOptionLabel(
  node: Pick<OnboardingNode, "node_id" | "node_name" | "alias" | "status">,
  allNodes: readonly Pick<OnboardingNode, "node_id" | "node_name" | "alias" | "status">[],
  t: TFunction,
): string {
  const baseName = node.alias || node.node_name;
  if (allNodes.length <= 1) return baseName;
  return `${baseName} · ${localizedNodeStatus(node.status, t)} (${shortNodeIdSuffix(node.node_id)})`;
}

/** Prefer the requested node when it is online; otherwise prefer any online node before falling back. */
export function selectPreferredNode<T extends Pick<OnboardingNode, "node_id" | "status">>(
  nodes: readonly T[] | undefined,
  preferredNodeId?: string | null,
): T | undefined {
  if (!nodes?.length) return undefined;
  const preferred = preferredNodeId ? nodes.find((n) => n.node_id === preferredNodeId) : undefined;
  const firstOnline = nodes.find((n) => n.status === "online");
  return (preferred?.status === "online" ? preferred : undefined)
    ?? firstOnline
    ?? preferred
    ?? nodes[0];
}

import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {useQuery, useQueryClient} from "@tanstack/react-query";
import {subscribeUserStream} from "../../../realtime/user-stream";
import {applyAgentStatusEvent} from "./agent-status-ws-consumer";
import {getAgentDetailState, type AgentDetailState} from "./im-agent-config-api";

export type CapabilityCatalogStatus =
  | "current"
  | "refreshing"
  | "timeout_retrying"
  | "timeout_exhausted"
  | "failed";

const TIMEOUT_RETRY_DELAYS_MS = [3_000, 8_000] as const;

/** Keep the settings read generation separate from saved configuration and form drafts. */
export function useAgentSettingsState(agentId: string) {
  const client = useQueryClient();
  const generation = useRef(0);
  const streamAvailable = useRef(true);
  const initialRead = useRef(true);
  const initialRecovery = useRef(true);
  const [streamReady, setStreamReady] = useState(true);
  const [timeoutRetryCount, setTimeoutRetryCount] = useState(0);
  const [timeoutRetryScheduled, setTimeoutRetryScheduled] = useState(false);
  const prefix = ["settings", "agents", agentId];
  const key = [...prefix, "detail-state"];
  const saved = useQuery({
    queryKey: [...prefix, "saved"],
    queryFn: ({signal}) => getAgentDetailState(agentId, signal, "saved"),
    staleTime: 0,
    retry: false,
  });
  const models = useQuery({
    queryKey: [...prefix, "models"],
    queryFn: ({signal}) => {
      const refresh = forceModelsRefreshRef.current;
      forceModelsRefreshRef.current = false;
      return refresh ? getAgentDetailState(agentId, signal, "models", true) : getAgentDetailState(agentId, signal, "models");
    },
    staleTime: 0,
    retry: false,
  });
  const lastLiveCaps = useRef<AgentDetailState["capabilities"] | null>(null);
  const forceRefreshRef = useRef(false);
  const forceModelsRefreshRef = useRef(false);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({signal}) => {
      const started = generation.current;
      const refresh = forceRefreshRef.current;
      forceRefreshRef.current = false;
      const result = refresh ? await getAgentDetailState(agentId, signal, false, true) : await getAgentDetailState(agentId, signal);
      if (signal.aborted || generation.current !== started) throw new DOMException("Superseded settings read", "AbortError");
      if (result.liveCapabilities) {
        lastLiveCaps.current = result.capabilities;
      }
      return result;
    },
    staleTime: 0,
    retry: false,
    refetchInterval: state => state.state.data?.pendingOperation ? 5_000
      : state.state.data?.config.signature_source === "auto" && streamReady ? 30_000 : false,
  });
  useEffect(() => {
    lastLiveCaps.current = null;
    setTimeoutRetryCount(0);
    setTimeoutRetryScheduled(false);
  }, [agentId]);
  useEffect(() => {
    const prefix = ["settings", "agents", agentId];
    const invalidate = async () => {
      initialRead.current = false;
      generation.current += 1;
      setTimeoutRetryCount(0);
      setTimeoutRetryScheduled(false);
      await client.cancelQueries({queryKey: prefix});
      client.setQueryData<AgentDetailState>([...prefix, "detail-state"], current => current ? {...current, ready: false} : current);
      await client.invalidateQueries({queryKey: prefix});
    };
    return subscribeUserStream({
      onEvent: event => {
        if (event.eventType === "agent.status_changed" && event.payload.agent_id === agentId) {
          initialRead.current = false;
          generation.current += 1;
        }
        applyAgentStatusEvent(client, event);
      },
      onRecovery: async () => {
        const first = initialRecovery.current;
        initialRecovery.current = false;
        // Initial stream sync is not a node reconnect. The in-flight API read
        // already fences identity/version at completion; join it instead of
        // cancelling it and locking a freshly obtained draft a second time.
        if (first && streamAvailable.current && client.getQueryState(key)?.fetchStatus === 'fetching') {
          await client.invalidateQueries({queryKey:key},{cancelRefetch:false});
          return;
        }
        await invalidate();
      },
      onConnectionStatus: status => {
        const available = status === null;
        if (available === streamAvailable.current) return;
        initialRead.current = false;
        streamAvailable.current = available;
        setStreamReady(available);
        generation.current += 1;
        setTimeoutRetryCount(0);
        setTimeoutRetryScheduled(false);
        void client.cancelQueries({queryKey: prefix});
        client.setQueryData<AgentDetailState>([...prefix, "detail-state"], current => current ? {...current, ready: false} : current);
        if (available) void client.invalidateQueries({queryKey: prefix});
      },
    });
  }, [agentId, client]);

  const rawData = query.data ?? models.data ?? saved.data;
  const mergedData = useMemo<AgentDetailState | undefined>(() => {
    if (!rawData) return undefined;
    if (rawData.liveCapabilities) return rawData;
    // Preserve last confirmed live capabilities while an online node is settling or refreshing
    // so controls never blink read-only or flash a full-page banner between rapid commits.
    if (
      rawData.config.node_status === "online" &&
      lastLiveCaps.current &&
      (rawData.pendingOperation || query.isFetching)
    ) {
      return {
        ...rawData,
        liveCapabilities: true,
        liveModelsReady: true,
        capabilities: lastLiveCaps.current,
      };
    }
    const modelSource = (query.data?.liveModelsReady ? query.data : undefined)
      ?? (models.data?.liveModelsReady ? models.data : undefined)
      ?? (saved.data?.liveModelsReady ? saved.data : undefined);
    if (!modelSource || modelSource === rawData) return rawData;
    return {
      ...rawData,
      liveModelsReady: true,
      capabilities: {
        ...rawData.capabilities,
        model_options: modelSource.capabilities.model_options,
        platform_default_model: modelSource.capabilities.platform_default_model,
        tool_approval_model: modelSource.capabilities.tool_approval_model,
        ...(modelSource.capabilities.worker_runtimes ? { worker_runtimes: modelSource.capabilities.worker_runtimes } : {}),
        ...(modelSource.capabilities.main_runtimes ? { main_runtimes: modelSource.capabilities.main_runtimes } : {}),
      },
    };
  }, [rawData, query.data, query.isFetching, models.data, saved.data]);

  const nodeState = streamReady ? mergedData?.config.node_status ?? "unknown" : "unknown";
  const connectionReadOnly = nodeState !== "online";
  const isCatalogTimeout = nodeState === "online"
    && !mergedData?.pendingOperation
    && !mergedData?.ready
    && query.data?.display.error?.code === "timeout";

  useEffect(() => {
    if (query.data?.ready) {
      setTimeoutRetryCount(0);
      setTimeoutRetryScheduled(false);
      return;
    }
    if (!isCatalogTimeout || query.isFetching || timeoutRetryCount >= TIMEOUT_RETRY_DELAYS_MS.length) {
      if (!isCatalogTimeout || timeoutRetryCount >= TIMEOUT_RETRY_DELAYS_MS.length) {
        setTimeoutRetryScheduled(false);
      }
      return;
    }
    const delayMs = TIMEOUT_RETRY_DELAYS_MS[timeoutRetryCount]!;
    setTimeoutRetryScheduled(true);
    const timer = window.setTimeout(() => {
      setTimeoutRetryScheduled(false);
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      setTimeoutRetryCount(count => count + 1);
      void query.refetch();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [isCatalogTimeout, query.data?.ready, query.isFetching, timeoutRetryCount, query.refetch]);

  const retryCapabilities = useCallback(() => {
    setTimeoutRetryCount(0);
    setTimeoutRetryScheduled(false);
    forceRefreshRef.current = true;
    forceModelsRefreshRef.current = true;
    void client.invalidateQueries({queryKey: ["settings", "agents", agentId]});
  }, [agentId, client]);

  const [refreshingPermissions, setRefreshingPermissions] = useState(false);
  const refreshCapabilitiesNow = useCallback(async () => {
    setRefreshingPermissions(true);
    try {
      const fresh = await getAgentDetailState(agentId, undefined, false, true);
      if (fresh.liveCapabilities) {
        lastLiveCaps.current = fresh.capabilities;
      }
      client.setQueryData<AgentDetailState>(["settings", "agents", agentId, "detail-state"], fresh);
    } finally {
      setRefreshingPermissions(false);
    }
  }, [agentId, client]);

  const savedDraftCurrent = !!saved.data && initialRead.current && saved.isFetchedAfterMount && !saved.isFetching &&
    !saved.data?.display.error && saved.data?.config.profile_version === mergedData?.config.profile_version;
  const denied = [401,403,404].includes((query.error as {status?:number}|null)?.status ?? 0);
  const basicReadOnly = denied || connectionReadOnly || !!mergedData?.pendingOperation;
  const capabilitiesReadOnly = denied || connectionReadOnly || (!mergedData?.ready && !mergedData?.liveCapabilities);
  const liveModelsReady = Boolean(mergedData?.liveModelsReady);
  // Keep legacy `readOnly` aligned with basicReadOnly when online with live models or saved draft,
  // while capability-dependent controls explicitly enforce `capabilitiesReadOnly`.
  const readOnly = basicReadOnly || (!mergedData?.ready && !liveModelsReady && !savedDraftCurrent);
  const capabilityStatus: CapabilityCatalogStatus = mergedData?.ready || (mergedData?.liveCapabilities && !!mergedData?.pendingOperation)
    ? "current"
    : isCatalogTimeout && (timeoutRetryScheduled || (query.isFetching && timeoutRetryCount > 0))
      ? "timeout_retrying"
      : query.isFetching
        ? "refreshing"
        : isCatalogTimeout
          ? "timeout_exhausted"
          : "failed";
  // Top page banner only reports full-page blockers (offline, unknown, denied, or full read failure).
  // An active pendingOperation with liveCapabilities is surfaced inline on the specific control instead.
  const allLiveReadsFailed = !query.isFetching && !models.isFetching && !mergedData?.ready && !liveModelsReady;
  const reason = nodeState === "offline" ? "offline"
    : nodeState !== "online" ? "unknown"
    : mergedData?.pendingOperation && !mergedData?.liveCapabilities ? "pending"
    : denied ? "failed"
    : allLiveReadsFailed ? "failed"
    : (!mergedData?.ready && !liveModelsReady && !savedDraftCurrent)
      ? (query.isFetching || models.isFetching ? "refreshing" : "failed")
    : null;
  return {
    streamReady,
    query: {...query, data: mergedData, isLoading: query.isLoading && saved.isLoading && models.isLoading},
    nodeState,
    connectionReadOnly,
    basicReadOnly,
    capabilitiesReadOnly,
    liveModelsReady,
    capabilityStatus,
    retryCapabilities,
    refreshCapabilitiesNow,
    refreshingPermissions,
    readOnly,
    reason,
  };
}

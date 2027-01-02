import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { ScopedDesktopLocalInspect } from "./desktop-local-inspect";
import { shouldUpgradeStatusSnapshotToDetail } from "./desktop-local-node-helpers";

/**
 * State controller for upgrading a fresh status-only local-node snapshot to full detail.
 * The flag is tied to the confirmed snapshot: it clears once a full detail snapshot is
 * committed, or when a cancelled full-detail fetch resolves late so one retry can run.
 */
export function useLocalDetailUpgradeController() {
  const requestedRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const [retryTick, setRetryTick] = useState(0);
  const beginFetch = useCallback(() => {
    fetchSeqRef.current += 1;
    return fetchSeqRef.current;
  }, []);
  const isStaleFetch = useCallback(
    (token: number, fetchStatus: string | undefined) => token !== fetchSeqRef.current || fetchStatus !== "fetching",
    [],
  );
  const notifyCancelledDetailFetch = useCallback(() => {
    requestedRef.current = false;
    setRetryTick((tick) => tick + 1);
  }, []);
  return { requestedRef, retryTick, beginFetch, isStaleFetch, notifyCancelledDetailFetch };
}

/** Run the one-shot detail upgrade effect when a detail mount reuses a status-only snapshot. */
export function useLocalDetailUpgrade(input: {
  scope: "status" | "detail";
  data: ScopedDesktopLocalInspect | undefined;
  fetching: boolean;
  controller: ReturnType<typeof useLocalDetailUpgradeController>;
  nextFetchModeRef: MutableRefObject<"full" | "poll">;
  refetch: () => unknown;
}) {
  const { scope, data, fetching, controller, nextFetchModeRef, refetch } = input;
  const needed =
    scope === "detail" &&
    !fetching &&
    !controller.requestedRef.current &&
    shouldUpgradeStatusSnapshotToDetail(data);
  useEffect(() => {
    if (!needed || controller.requestedRef.current) return;
    controller.requestedRef.current = true;
    nextFetchModeRef.current = "full";
    void refetch();
  }, [needed, controller.requestedRef, controller.retryTick, nextFetchModeRef, refetch]);
}

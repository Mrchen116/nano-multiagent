import { compareWorkerRuntimes, type WorkerRuntime } from "@nano/product-contracts/worker-runtimes";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

export type RuntimeSlot = "engines" | "guardrail";

export interface RuntimeSnapshot {
  runtimes: WorkerRuntime[];
  approvalModel: string;
}

export interface InstantRuntimeSlotState<T> {
  pendingOverride?: T;
  error: string | null;
  uncertain: boolean;
  reconciling: boolean;
  failedTarget?: T;
}

const EMPTY_ENGINES_SLOT: InstantRuntimeSlotState<WorkerRuntime[]> = {
  error: null,
  uncertain: false,
  reconciling: false,
};

const EMPTY_GUARDRAIL_SLOT: InstantRuntimeSlotState<string> = {
  error: null,
  uncertain: false,
  reconciling: false,
};

function sameRuntimeLists(a: readonly WorkerRuntime[], b: readonly WorkerRuntime[]): boolean {
  const left = [...new Set(a)].sort(compareWorkerRuntimes);
  const right = [...new Set(b)].sort(compareWorkerRuntimes);
  return left.length === right.length && left.every((rt, idx) => rt === right[idx]);
}

/**
 * Shared classifier for runtime-settings save errors where the target node/host
 * may already have committed the change (timeouts, dropped receipts, 503 bridge receipt lost).
 */
export function isUncertainInstantSaveError(err: unknown, status: number | null, code: string | null): boolean {
  if (
    code === "runtime_settings_timeout" ||
    code === "runtime_settings_bridge_timeout" ||
    code === "runtime_settings_bridge_receipt_lost" ||
    status === 408 ||
    status === 504
  ) {
    return true;
  }
  if (status !== null) return false;
  if (err instanceof Error) {
    const match = err.message.match(/\b([45]\d{2})\b/);
    if (match) {
      const parsed = Number(match[1]);
      return parsed === 408 || parsed === 504;
    }
  }
  // Network/transport errors without an explicit HTTP status (e.g. TypeError: Failed to fetch).
  return true;
}

export interface InstantRuntimeMutationInput {
  target: RuntimeSlot;
  runtimes?: WorkerRuntime[];
  approvalModel?: string;
}

export interface UseInstantRuntimeControllerOptions<TResponse> {
  queryKey: readonly unknown[];
  scopeKey: string;
  serverSnapshot: RuntimeSnapshot;
  mutateFn: (input: InstantRuntimeMutationInput) => Promise<TResponse>;
  extractSnapshot: (res: TResponse) => RuntimeSnapshot;
  applySuccessToCache: (res: TResponse) => void;
  refetchSnapshot: () => Promise<RuntimeSnapshot | null>;
  isUncertainError: (err: unknown) => boolean;
  formatRejectionError: (err: unknown, target: RuntimeSlot, actualSnapshot: RuntimeSnapshot) => string;
  formatNotAppliedError: (target: RuntimeSlot, actualSnapshot: RuntimeSnapshot) => string;
  formatUncertainChecking: (target: RuntimeSlot) => string;
  formatUncertainFailed: (target: RuntimeSlot) => string;
  appliedLabel: string;
  onSettledSuccess?: (res: TResponse, input: InstantRuntimeMutationInput) => void;
}

/**
 * Single-source-of-truth controller for instant node runtime settings (engines + guardrail).
 * Eliminates `useState + useEffect` cache-mirror dual-writes by deriving displayed values from
 * `pendingOverride ?? serverSnapshot`, cancelling stale queries in `onMutate`, and guarding
 * asynchronous refetch callbacks with a monotonic epoch counter.
 */
export function useInstantRuntimeController<TResponse>(
  options: UseInstantRuntimeControllerOptions<TResponse>,
) {
  const queryClient = useQueryClient();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const epochRef = useRef(0);
  const inFlightRef = useRef(false);
  const [enginesSlot, setEnginesSlot] = useState<InstantRuntimeSlotState<WorkerRuntime[]>>(EMPTY_ENGINES_SLOT);
  const [guardrailSlot, setGuardrailSlot] = useState<InstantRuntimeSlotState<string>>(EMPTY_GUARDRAIL_SLOT);
  const [syncTarget, setSyncTarget] = useState<RuntimeSlot>("engines");
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const enginesSlotRef = useRef(enginesSlot);
  enginesSlotRef.current = enginesSlot;
  const guardrailSlotRef = useRef(guardrailSlot);
  guardrailSlotRef.current = guardrailSlot;

  useEffect(() => {
    epochRef.current += 1;
    setEnginesSlot(EMPTY_ENGINES_SLOT);
    setGuardrailSlot(EMPTY_GUARDRAIL_SLOT);
    setSyncNotice(null);
  }, [options.scopeKey]);

  function siblingOf(target: RuntimeSlot): RuntimeSlot {
    return target === "engines" ? "guardrail" : "engines";
  }

  function releaseCancelledSiblingReconciling(activeTarget: RuntimeSlot) {
    const sibling = siblingOf(activeTarget);
    if (sibling === "engines") {
      setEnginesSlot((prev) =>
        prev.reconciling
          ? {
              ...prev,
              reconciling: false,
              error: prev.uncertain ? optionsRef.current.formatUncertainFailed("engines") : prev.error,
            }
          : prev,
      );
    } else {
      setGuardrailSlot((prev) =>
        prev.reconciling
          ? {
              ...prev,
              reconciling: false,
              error: prev.uncertain ? optionsRef.current.formatUncertainFailed("guardrail") : prev.error,
            }
          : prev,
      );
    }
  }

  function reconcileSiblingWithSnapshot(sibling: RuntimeSlot, actual: RuntimeSnapshot) {
    const latestOpt = optionsRef.current;
    if (sibling === "guardrail") {
      const slot = guardrailSlotRef.current;
      if (!slot.uncertain && !slot.reconciling) return;
      const requested = slot.failedTarget?.trim();
      if (requested === undefined || requested === actual.approvalModel.trim()) {
        setGuardrailSlot(EMPTY_GUARDRAIL_SLOT);
      } else {
        setGuardrailSlot({
          error: latestOpt.formatNotAppliedError("guardrail", actual),
          uncertain: false,
          reconciling: false,
          failedTarget: slot.failedTarget,
        });
      }
    } else {
      const slot = enginesSlotRef.current;
      if (!slot.uncertain && !slot.reconciling) return;
      if (!slot.failedTarget || sameRuntimeLists(slot.failedTarget, actual.runtimes)) {
        setEnginesSlot(EMPTY_ENGINES_SLOT);
      } else {
        setEnginesSlot({
          error: latestOpt.formatNotAppliedError("engines", actual),
          uncertain: false,
          reconciling: false,
          failedTarget: slot.failedTarget,
        });
      }
    }
  }

  const mutation = useMutation({
    onMutate: async (vars: InstantRuntimeMutationInput) => {
      const epoch = ++epochRef.current;
      inFlightRef.current = true;
      // Advancing epochRef invalidates any sibling auto-refetch in flight; release its reconciling lock immediately.
      releaseCancelledSiblingReconciling(vars.target);
      await queryClient.cancelQueries({ queryKey: optionsRef.current.queryKey });
      setSyncTarget(vars.target);
      setSyncNotice(null);
      if (vars.target === "engines") {
        setEnginesSlot((prev) => ({
          ...prev,
          pendingOverride: vars.runtimes,
          error: null,
          uncertain: false,
          reconciling: false,
        }));
      } else {
        setGuardrailSlot((prev) => ({
          ...prev,
          pendingOverride: vars.approvalModel,
          error: null,
          uncertain: false,
          reconciling: false,
        }));
      }
      return { epoch };
    },
    mutationFn: (vars: InstantRuntimeMutationInput) => optionsRef.current.mutateFn(vars),
    onSettled: () => {
      inFlightRef.current = false;
    },
    onSuccess: (res, vars, ctx) => {
      if (ctx && ctx.epoch !== epochRef.current) return;
      const opt = optionsRef.current;
      const actual = opt.extractSnapshot(res);
      opt.applySuccessToCache(res);
      setSyncTarget(vars.target);
      setSyncNotice(opt.appliedLabel);

      if (vars.target === "engines") {
        setEnginesSlot(EMPTY_ENGINES_SLOT);
      } else {
        setGuardrailSlot(EMPTY_GUARDRAIL_SLOT);
      }
      reconcileSiblingWithSnapshot(siblingOf(vars.target), actual);
      opt.onSettledSuccess?.(res, vars);
    },
    onError: (err, vars, ctx) => {
      if (ctx && ctx.epoch !== epochRef.current) return;
      const opt = optionsRef.current;
      setSyncNotice(null);

      if (opt.isUncertainError(err)) {
        const refetchEpoch = epochRef.current;
        if (vars.target === "engines") {
          setEnginesSlot({
            pendingOverride: vars.runtimes,
            error: opt.formatUncertainChecking("engines"),
            uncertain: true,
            reconciling: true,
            failedTarget: vars.runtimes,
          });
        } else {
          setGuardrailSlot({
            pendingOverride: vars.approvalModel,
            error: opt.formatUncertainChecking("guardrail"),
            uncertain: true,
            reconciling: true,
            failedTarget: vars.approvalModel,
          });
        }

        void opt.refetchSnapshot().then((actual) => {
          if (epochRef.current !== refetchEpoch) return;
          const latestOpt = optionsRef.current;
          if (!actual) {
            if (vars.target === "engines") {
              setEnginesSlot((prev) => ({
                ...prev,
                uncertain: true,
                reconciling: false,
                error: latestOpt.formatUncertainFailed("engines"),
              }));
            } else {
              setGuardrailSlot((prev) => ({
                ...prev,
                uncertain: true,
                reconciling: false,
                error: latestOpt.formatUncertainFailed("guardrail"),
              }));
            }
            return;
          }

          if (vars.target === "engines") {
            const matched = vars.runtimes ? sameRuntimeLists(actual.runtimes, vars.runtimes) : true;
            if (matched) {
              setEnginesSlot(EMPTY_ENGINES_SLOT);
              setSyncTarget("engines");
              setSyncNotice(latestOpt.appliedLabel);
            } else {
              setEnginesSlot({
                error: latestOpt.formatNotAppliedError("engines", actual),
                uncertain: false,
                reconciling: false,
                failedTarget: vars.runtimes,
              });
            }
          } else {
            const requested = (vars.approvalModel ?? "").trim();
            const matched = actual.approvalModel.trim() === requested;
            if (matched) {
              setGuardrailSlot(EMPTY_GUARDRAIL_SLOT);
              setSyncTarget("guardrail");
              setSyncNotice(latestOpt.appliedLabel);
            } else {
              setGuardrailSlot({
                error: latestOpt.formatNotAppliedError("guardrail", actual),
                uncertain: false,
                reconciling: false,
                failedTarget: vars.approvalModel,
              });
            }
          }
          reconcileSiblingWithSnapshot(siblingOf(vars.target), actual);
        });
        return;
      }

      // Definite server rejection: drop only this slot's pendingOverride so derived value reverts cleanly.
      if (vars.target === "engines") {
        setEnginesSlot({
          error: opt.formatRejectionError(err, "engines", opt.serverSnapshot),
          uncertain: false,
          reconciling: false,
          failedTarget: vars.runtimes,
        });
      } else {
        setGuardrailSlot({
          error: opt.formatRejectionError(err, "guardrail", opt.serverSnapshot),
          uncertain: false,
          reconciling: false,
          failedTarget: vars.approvalModel,
        });
      }
    },
  });

  async function recheckSlot(target: RuntimeSlot) {
    const refetchEpoch = ++epochRef.current;
    releaseCancelledSiblingReconciling(target);
    if (target === "engines") {
      setEnginesSlot((prev) => ({ ...prev, reconciling: true }));
    } else {
      setGuardrailSlot((prev) => ({ ...prev, reconciling: true }));
    }
    const actual = await optionsRef.current.refetchSnapshot();
    if (epochRef.current !== refetchEpoch) return;
    if (actual) {
      if (target === "engines") {
        setEnginesSlot(EMPTY_ENGINES_SLOT);
      } else {
        setGuardrailSlot(EMPTY_GUARDRAIL_SLOT);
      }
      reconcileSiblingWithSnapshot(siblingOf(target), actual);
      return;
    }
    if (target === "engines") {
      setEnginesSlot((prev) => ({
        ...prev,
        reconciling: false,
        uncertain: true,
        error: optionsRef.current.formatUncertainFailed("engines"),
      }));
    } else {
      setGuardrailSlot((prev) => ({
        ...prev,
        reconciling: false,
        uncertain: true,
        error: optionsRef.current.formatUncertainFailed("guardrail"),
      }));
    }
  }

  function resetTransient() {
    epochRef.current += 1;
    void queryClient.cancelQueries({ queryKey: optionsRef.current.queryKey });
    setEnginesSlot(EMPTY_ENGINES_SLOT);
    setGuardrailSlot(EMPTY_GUARDRAIL_SLOT);
    setSyncNotice(null);
  }

  return {
    runtimes: enginesSlot.pendingOverride ?? options.serverSnapshot.runtimes,
    approvalModel: guardrailSlot.pendingOverride ?? options.serverSnapshot.approvalModel,
    enginesSlot,
    guardrailSlot,
    isPending: mutation.isPending,
    inFlightRef,
    syncTarget,
    setSyncTarget,
    syncNotice,
    setSyncNotice,
    submitEngines: (nextRuntimes: WorkerRuntime[]) =>
      mutation.mutate({ target: "engines", runtimes: nextRuntimes }),
    submitGuardrail: (nextApproval: string) =>
      mutation.mutate({ target: "guardrail", approvalModel: nextApproval }),
    recheckSlot,
    resetTransient,
  };
}

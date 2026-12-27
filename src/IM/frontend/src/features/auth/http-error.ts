import { readWireError } from "@nano/product-contracts/im-http-error";
import { i18n } from "../../i18n";

/** Read business errors without exposing an intermediary's HTML error page. */
export async function readHttpError(response: Response) {
  const body = await response.json().catch(() => null);
  const rejection = readWireError(body);
  return {
    detail: rejection?.message?.trim() ? rejection.message : i18n.t("httpErrors.responseUnavailable", { status: response.status }),
    code: rejection?.code ?? null,
    runtime: rejection && "runtime" in rejection && typeof rejection.runtime === "string" ? rejection.runtime : null,
    runtimeDisplayName:
      rejection && "runtime_display_name" in rejection && typeof rejection.runtime_display_name === "string"
        ? rejection.runtime_display_name
        : null,
    agentId: rejection?.agent_id ?? null,
    blocks: rejection?.blocks ?? [],
    operationId: rejection && "operation_id" in rejection && typeof rejection.operation_id === "string" ? rejection.operation_id : null,
    changedKeys:
      rejection && "changed_keys" in rejection && Array.isArray(rejection.changed_keys)
        ? rejection.changed_keys.filter((item): item is string => typeof item === "string")
        : [],
    reason:
      rejection && "reason" in rejection && (rejection.reason === "applying" || rejection.reason === "waiting_idle")
        ? rejection.reason
        : null,
    startedAt: rejection && "started_at" in rejection && typeof rejection.started_at === "string" ? rejection.started_at : null,
  };
}

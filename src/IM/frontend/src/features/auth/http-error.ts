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
    agentId: rejection?.agent_id ?? null,
    blocks: rejection?.blocks ?? [],
  };
}

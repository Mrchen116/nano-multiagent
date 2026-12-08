import {
  chatCredentialRequestSchema,
  type ChatCredentialRequest,
  type CredentialHandoffEnvelope,
} from "@nano/product-contracts/credential-requests";
import { chatRequest } from "@nano/product-contracts/im-chat-http";
import { readWireError } from "@nano/product-contracts/im-http-error";
import { authFetch } from "../auth/auth-fetch";

export class CredentialRequestHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly credentialRequest?: ChatCredentialRequest;

  constructor(
    message: string,
    options: { status: number; code: string | null; credentialRequest?: ChatCredentialRequest },
  ) {
    super(message);
    this.name = "CredentialRequestHttpError";
    this.status = options.status;
    this.code = options.code;
    this.credentialRequest = options.credentialRequest;
  }
}

function extractAuthoritativeCard(body: unknown): ChatCredentialRequest | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  const detail = record.detail && typeof record.detail === "object"
    ? (record.detail as Record<string, unknown>)
    : record;
  const candidate = detail.credential_request ?? record.credential_request;
  if (!candidate) return undefined;
  const parsed = chatCredentialRequestSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

async function runCredentialRequest(
  request: { path: string; init: RequestInit; decode(value: unknown): { credential_request: ChatCredentialRequest } },
): Promise<{ credential_request: ChatCredentialRequest }> {
  const response = await authFetch(request.path, request.init);
  if (!response.ok) {
    const raw = await response.json().catch(() => null);
    const wire = readWireError(raw);
    const credentialRequest = extractAuthoritativeCard(raw);
    const detail = wire?.message?.trim() || `Request failed (${response.status})`;
    throw new CredentialRequestHttpError(detail, {
      status: response.status,
      code: wire?.code ?? null,
      credentialRequest,
    });
  }
  return request.decode(await response.json());
}

/** Submit a client-sealed protected credential envelope directly to IM's independent endpoint. */
export function submitCredentialRequest(
  requestId: string,
  input: { credential_key_id: string; envelope: CredentialHandoffEnvelope },
): Promise<{ credential_request: ChatCredentialRequest }> {
  return runCredentialRequest(
    chatRequest("submitCredentialRequest", {
      params: { request_id: requestId },
      body: input,
    }),
  );
}

/** Cancel a pending protected credential card without sending any chat message. */
export function cancelCredentialRequest(
  requestId: string,
): Promise<{ credential_request: ChatCredentialRequest }> {
  return runCredentialRequest(
    chatRequest("cancelCredentialRequest", {
      params: { request_id: requestId },
      body: {},
    }),
  );
}

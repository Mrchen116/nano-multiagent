import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatCredentialRequest } from "@nano/product-contracts";
import { CredentialRequestCard } from "./components/credential-request-card";
import { sealCredentialHandoffEnvelope } from "./credential-handoff-crypto";
import { CredentialRequestHttpError, submitCredentialRequest } from "./credential-requests-api";
import { applyWsEvent, emptyConversationState } from "./chat-stream-reducer";
import { useAuthStore } from "../auth/auth-store";

vi.mock("./credential-requests-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credential-requests-api")>();
  return {
    ...actual,
    submitCredentialRequest: vi.fn(),
    cancelCredentialRequest: vi.fn(),
  };
});

const vectorsPath = resolve(__dirname, "../../../../shared/credential-handoff-vectors.json");
const vectorFile = JSON.parse(readFileSync(vectorsPath, "utf8")) as {
  vectors: Array<{
    name: string;
    node_public_key_base64: string;
    credential_key_id: string;
    aad: { owner_id: string; node_id: string; agent_id: string; consumer_id: string; credential_slot: string; request_id: string };
    plaintext_values: Record<string, string>;
    ephemeral_private_seed_hex: string;
    salt_base64: string;
    nonce_base64: string;
    envelope: {
      version: 1;
      algorithm: "X25519-HKDF-SHA256-AES-256-GCM";
      ephemeral_public_key: string;
      salt: string;
      nonce: string;
      ciphertext: string;
    };
  }>;
};

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function base64ToBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, "base64"));
}

function makeCard(overrides: Partial<ChatCredentialRequest> = {}): ChatCredentialRequest {
  return {
    request_id: "cred_test_1",
    owner_id: "o1",
    agent_id: "agent-1",
    node_id: "node-1",
    consumer_id: "mcp.amap",
    credential_slot: "api_key",
    delivery_mode: "mcp",
    requester_display_name: "Personal Assistant",
    target_display: "MCP (amap) · https://mcp.amap.com/mcp",
    privacy_notice_kind: "host_only",
    title: "高德地图 API Key",
    description: "配置高德官方 MCP 的 Web 服务 Key",
    official_url: "https://lbs.amap.com/",
    fields: [{ key: "api_key", label: "Web 服务 Key", placeholder: "输入 Key", secret: true }],
    status: "pending",
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    resolved_at: null,
    credential_key_id: vectorFile.vectors[0]!.credential_key_id,
    credential_public_key: vectorFile.vectors[0]!.node_public_key_base64,
    ...overrides,
  };
}

describe("Web CredentialRequestCard & cross-language crypto vectors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      user: { id: "u1", owner_id: "o1", username: "owner", display_name: "Owner" } as never,
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("matches every cross-language X25519-HKDF-SHA256-AES-256-GCM test vector byte-for-byte", () => {
    for (const c of vectorFile.vectors) {
      const sealed = sealCredentialHandoffEnvelope(c.node_public_key_base64, c.plaintext_values, c.aad, {
        ephemeralPrivateKey: hexToBytes(c.ephemeral_private_seed_hex),
        salt: base64ToBytes(c.salt_base64),
        nonce: base64ToBytes(c.nonce_base64),
      });
      expect(sealed, c.name).toEqual(c.envelope);
    }
  });

  it("renders requester identity, non-truncating target_display, and 3-tier plain-language privacy notices", () => {
    const mcp = render(<CredentialRequestCard request={makeCard()} trustedOrigin={true} />);
    expect(screen.getByTestId("credential-requester-name").textContent).toContain("Personal Assistant");
    expect(screen.getByTestId("credential-target-display").textContent).toContain("https://mcp.amap.com/mcp");
    expect(screen.getByTestId("credential-security-note").getAttribute("data-privacy-kind")).toBe("host_only");
    mcp.unmount();

    const cli = render(
      <CredentialRequestCard
        request={makeCard({
          request_id: "cred_cli_1",
          delivery_mode: "cli",
          privacy_notice_kind: "controlled_cli",
          requester_display_name: "Coder Agent",
          target_display: "CLI (env: CTRIP_API_KEY) · node /opt/skills/nano-pa-ecosystem/scripts/ctrip-query.mjs",
        })}
        trustedOrigin={true}
      />,
    );
    expect(screen.getByTestId("credential-requester-name").textContent).toContain("Coder Agent");
    expect(screen.getByTestId("credential-target-display").textContent).toContain("ctrip-query.mjs");
    expect(screen.getByTestId("credential-security-note").getAttribute("data-privacy-kind")).toBe("controlled_cli");
    cli.unmount();
  });

  it("hard-blocks submission on insecure non-HTTPS origins", () => {
    render(<CredentialRequestCard request={makeCard()} trustedOrigin={false} />);
    expect(screen.getByTestId("credential-insecure-origin-banner")).toBeInTheDocument();
    expect(screen.getByTestId("credential-submit-cred_test_1")).toBeDisabled();
    expect(screen.getByTestId("credential-input-api_key")).toBeDisabled();
  });

  it("preserves input on 422 retry and converges cleanly on 409 terminal conflict", async () => {
    const user = userEvent.setup();
    const converged: ChatCredentialRequest[] = [];
    const card = makeCard();
    vi.mocked(submitCredentialRequest)
      .mockRejectedValueOnce(
        new CredentialRequestHttpError("无效 Key", {
          status: 422,
          code: "credential_verification_failed",
          credentialRequest: card,
        }),
      )
      .mockRejectedValueOnce(
        new CredentialRequestHttpError("Already verified on another device", {
          status: 409,
          code: "credential_request_verified",
          credentialRequest: { ...card, status: "verified", resolved_at: new Date().toISOString() },
        }),
      );

    render(<CredentialRequestCard request={card} trustedOrigin={true} onConverged={(u) => converged.push(u)} />);
    const input = screen.getByTestId("credential-input-api_key") as HTMLInputElement;
    await user.type(input, "secret-key-123456");
    await user.click(screen.getByTestId("credential-submit-cred_test_1"));

    await waitFor(() => expect(screen.getByTestId("credential-error-alert").textContent).toContain("无效 Key"));
    expect(input.value).toBe("secret-key-123456");

    await user.click(screen.getByTestId("credential-submit-cred_test_1"));
    await waitFor(() => expect(screen.queryByTestId("credential-input-api_key")).not.toBeInTheDocument());
    expect(converged.at(-1)?.status).toBe("verified");
  });

  it("merges credential_requests in applyWsEvent on message.created and message.completed", () => {
    const pendingCard = makeCard();
    const verifiedCard = makeCard({ status: "verified", resolved_at: new Date().toISOString() });
    const afterCreate = applyWsEvent(
      { ...emptyConversationState, conversation_id: "c1" },
      {
        type: "message.created",
        conversation_id: "c1",
        message_id: "m1",
        sender_user_id: "a1",
        sender_type: "agent",
        content: "请填写凭据",
        tool_calls: [],
        token_usage: null,
        delivery_status: "completed",
        created_at: new Date().toISOString(),
        credential_requests: [pendingCard],
      },
    );
    expect(afterCreate.messages[0]?.credential_requests?.[0]?.status).toBe("pending");

    const afterComplete = applyWsEvent(afterCreate, {
      type: "message.completed",
      conversation_id: "c1",
      message_id: "m1",
      content: "请填写凭据",
      token_usage: null,
      credential_requests: [verifiedCard],
    });
    expect(afterComplete.messages[0]?.credential_requests?.[0]?.status).toBe("verified");
  });
});

import { afterEach, expect, it, vi } from "vitest";
import { authFetch } from "../../auth/auth-fetch";
import { createReplyKey, credentialTarget } from "../../node-secrets";
import { eventSecretAad } from "@nano/product-contracts/event-sources";
import { createAgentEventSource, updateAgentEventSource, startGmailOAuth, type EventSourceView } from "./event-sources-api";

vi.mock("../../auth/auth-fetch", () => ({ authFetch: vi.fn() }));
vi.mock("../../node-secrets", async importActual => ({
  ...await importActual<typeof import("../../node-secrets")>(),
  credentialTarget: vi.fn(),
}));

const plugin = {
  source_type: "local_plugin" as const, display_name: "listener", secret: { TOKEN: "synthetic-listener-secret" },
  config: { command: "node", args: ["监听.js"], cwd: "/test" },
};
const source: EventSourceView = {
  source_id: "source", node_id: "node", agent_id: "pa", source_type: "local_plugin", display_name: "listener",
  config: plugin.config, source_revision: 5, secret_revision: 2, enabled: true, secret_configured: true, created_at: "", updated_at: "",
  observed: { observed_revision: 5, runtime_state: "running", rejected_count: 0 },
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("encrypts creates and replacements even without subtle or randomUUID, and never sends the plaintext fallback on failure", async () => {
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  const key = createReplyKey();
  const target = {
    mode: "sealed" as const, public_key: key.publicKey, owner_id: "owner", node_id: "node",
    node_epoch: 3, key_id: "key", connection_id: "connection", challenge: "challenge",
  };
  vi.mocked(credentialTarget).mockResolvedValue(target);
  vi.mocked(authFetch).mockImplementation(async () => Response.json({ source }));
  const draft = { nodeId: "node" };
  await createAgentEventSource("pa", plugin, draft);
  await updateAgentEventSource("pa", "source", { ...plugin, expected_revision: 5, secret_mode: "replace" }, source);
  expect(authFetch).toHaveBeenCalledTimes(2);
  for (const [path, init] of vi.mocked(authFetch).mock.calls) {
    expect(path).toMatch(/\/sealed-v2$/);
    expect(init?.body).not.toContain(plugin.secret.TOKEN);
    const body = JSON.parse(init!.body as string);
    const aad = eventSecretAad({
      node_id: "node", owner_id: "owner", source_id: body.source_id ?? "source", agent_id: "pa",
      secret_revision: init?.method === "POST" ? 1 : 3, source_type: "local_plugin",
    }, "key", plugin.config);
    expect(key.open("event-source", body.envelope, aad)).toEqual(plugin.secret);
  }
  vi.mocked(authFetch).mockRejectedValueOnce(new Error("Disconnected"));
  await expect(createAgentEventSource("pa", plugin, draft)).rejects.toThrow("Disconnected");
  expect(authFetch).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(vi.mocked(authFetch).mock.calls)).not.toContain(plugin.secret.TOKEN);
  vi.mocked(credentialTarget).mockRejectedValueOnce(new Error("No recipient"));
  await expect(createAgentEventSource("pa", plugin, draft)).rejects.toThrow("No recipient");
  expect(authFetch).toHaveBeenCalledTimes(3);
});

it("routes only a confirmed legacy listener to the old endpoint and starts Gmail on its own negotiated route", async () => {
  vi.mocked(credentialTarget).mockResolvedValueOnce(null);
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ source }));
  await createAgentEventSource("pa", plugin, { nodeId: "node" });
  expect(vi.mocked(authFetch).mock.calls[0]![1]!.body).toContain(plugin.secret.TOKEN);
  vi.mocked(credentialTarget).mockResolvedValueOnce({
    mode: "sealed", public_key: "test", owner_id: "owner", node_id: "node",
    node_epoch: 3, key_id: "key", connection_id: "connection", challenge: "challenge",
  });
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({
    node_online: true, node_id: "node", agent_id: "pa", sources: [{ ...source, source_type: "gmail" }],
  })).mockResolvedValueOnce(Response.json({ authorize_url: "https://example.invalid/", state: "test" }));
  await startGmailOAuth("pa", "source");
  expect(vi.mocked(authFetch).mock.calls[2]![0]).toMatch(/\/oauth\/gmail\/start-sealed$/);
});

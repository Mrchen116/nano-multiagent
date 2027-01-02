import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
const fetch = vi.hoisted(() => vi.fn());
vi.mock("../auth/auth-fetch", () => ({ authFetch: fetch }));
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { BindConfirmPage } from "./bind-confirm-page";
import { bindingTargetKey } from "../onboarding/binding-target";
import { TEST_AUTH_USER } from "../../test/render-router";
import { useAuthStore } from "../auth/auth-store";
function page(url: string) {
  return render(withMemoryRouter(createTestQueryClient(), <BindConfirmPage />, { initialEntries: [url] }));
}
describe("local device acceptance", () => {
  it("uses the fragment in POST and waits for terminal confirmation", async () => {
    fetch.mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node",node_name:"Device",is_transfer:true,history_transferred:true,agents:["a","b"],state:"awaiting_account"})}).mockResolvedValue({ok:true,json:async()=>({node_id:"node",node_name:"Device",is_transfer:true,history_transferred:true,agents:["a","b"],state:"awaiting_local_confirmation"})});
    page("/bind/confirm#token=secret");
    await waitFor(()=>expect(screen.getByRole("button",{name:"Accept complete device"})).toBeEnabled());
    await userEvent.click(screen.getByRole("button",{name:"Accept complete device"}));
    expect(fetch).toHaveBeenCalledWith("/im/v1/device-binding/accept", expect.objectContaining({body:JSON.stringify({browser_token:"secret"})}));
    expect(await screen.findByRole("status")).toHaveTextContent("local Gateway terminal");
    expect(screen.getByText("Agents: a, b")).toBeInTheDocument();
  });
  it("does not consume legacy query tokens and offers recovery exits instead of infinite loading", () => {
    page("/bind/confirm?token=legacy");
    expect(screen.getByRole("button",{name:"Connect this node"})).toBeDisabled();
    expect(screen.queryByText(/Loading node details/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Link invalid or expired/i)).toBeInTheDocument();
    expect(screen.getByRole("link",{name:"Connection guide"})).toHaveAttribute("href","/onboarding");
    expect(screen.getByRole("link",{name:"Back to home"})).toHaveAttribute("href","/chat");
  });
  it("stops loading and exposes recovery actions when inspect fails for an expired link", async () => {
    fetch.mockResolvedValueOnce({ok:false,status:410,json:async()=>({detail:"expired"})});
    page("/bind/confirm#token=expired-token");
    expect(await screen.findByText(/Link invalid or expired/i)).toBeInTheDocument();
    expect(screen.queryByText(/Loading node details/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link",{name:"Connection guide"})).toBeInTheDocument();
    expect(screen.getByRole("link",{name:"Back to home"})).toBeInTheDocument();
    expect(screen.getByRole("link",{name:/Switch account/i})).toBeInTheDocument();
  });
  it("preserves progress, retry, and cancel (decline) when status refresh transiently returns 503 after acceptance (03)", async () => {
    const user = userEvent.setup();
    fetch
      .mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node-1",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_account"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node-1",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_local_confirmation"})})
      .mockResolvedValueOnce({ok:false,status:503,json:async()=>({detail:"temporarily unavailable"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({state:"cancelled"})});

    render(
      withMemoryRouter(
        createTestQueryClient(),
        <Routes>
          <Route path="/bind/confirm" element={<BindConfirmPage />} />
          <Route path="/chat" element={<div data-testid="chat-home">Chat</div>} />
        </Routes>,
        { initialEntries: ["/bind/confirm#token=live-token"] },
      ),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect this node" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Connect this node" }));

    // Transient 503 on post-accept status refresh must NOT collapse into invalid-link state or hide Cancel.
    expect(await screen.findByTestId("bind-poll-error")).toBeInTheDocument();
    expect(screen.getByText("Work Mac")).toBeInTheDocument();
    expect(screen.queryByText(/switch accounts above/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();

    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    expect(cancelBtn).toBeEnabled();
    await user.click(cancelBtn);
    expect(fetch).toHaveBeenCalledWith(
      "/im/v1/device-binding/decline",
      expect.objectContaining({ body: JSON.stringify({ browser_token: "live-token" }) }),
    );
    expect(await screen.findByTestId("chat-home")).toBeInTheDocument();
  });
  it("exits waiting state into expired recovery when post-accept status refresh returns backend HTTP 409 (B)", async () => {
    const user = userEvent.setup();
    fetch
      .mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node-1",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_account"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node-1",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_local_confirmation"})})
      .mockResolvedValueOnce({ok:false,status:409,json:async()=>({detail:"binding operation invalid or expired"})});

    page("/bind/confirm#token=expiring-token");
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect this node" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Connect this node" }));

    // HTTP 409 invalid/expired must stop waiting immediately, hide Cancel, and offer recovery links without contradictory prompts.
    expect(await screen.findByRole("link", { name: "Connection guide" })).toHaveAttribute("href", "/onboarding");
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/chat");
    expect(screen.queryByTestId("bind-poll-error")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for confirmation on this computer/i)).not.toBeInTheDocument();
  });
  it("shows Switch account exit when inspect returns 409 receiving account already fixed (B)", async () => {
    fetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>({detail:"receiving account already fixed"})});
    page("/bind/confirm#token=other-account-token");
    expect(await screen.findByText(/locked to another account/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Switch account/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Connection guide" })).toBeInTheDocument();
  });
  it("classifies structured { code, message } device-binding 409 errors without relying on English message substrings", async () => {
    const user = userEvent.setup();
    fetch
      .mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node-1",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_account"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({node_id:"node-1",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_local_confirmation"})})
      .mockResolvedValueOnce({ok:false,status:409,json:async()=>({detail:{code:"binding_invalid_or_expired",message:"任意自定义错误文案"}})});

    const first = page("/bind/confirm#token=structured-expired");
    await waitFor(() => expect(screen.getByRole("button", { name: "Connect this node" })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Connect this node" }));
    expect(await screen.findByText(/Link unavailable/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Connection guide" })).toHaveAttribute("href", "/onboarding");
    expect(screen.queryByTestId("bind-poll-error")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    first.unmount();

    fetch.mockResolvedValueOnce({ok:false,status:409,json:async()=>({detail:{code:"binding_account_locked",message:"任意锁账户文案"}})});
    page("/bind/confirm#token=structured-locked");
    expect(await screen.findByText(/locked to another account/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Switch account/i })).toBeInTheDocument();
  });
  it("returns the confirmed computer to the signed-in account's setup", async () => {
    useAuthStore.getState().setSession({access_token:"test",user:{...TEST_AUTH_USER, }});
    fetch.mockResolvedValue({ok:true,json:async()=>({node_id:"confirmed-device",node_name:"Device",is_transfer:false,history_transferred:false,agents:[],state:"committed"})});
    page("/bind/confirm#token=accepted");
    await screen.findByRole("link",{name:"Continue model and assistant setup"});
    expect(localStorage.getItem(bindingTargetKey(TEST_AUTH_USER.id))).toBe("confirmed-device");
  });
  it("uses team copy on remote team, local crew copy on solo instance, and private space copy on transfer", async () => {
    fetch.mockResolvedValueOnce({ok:true,json:async()=>({node_id:"remote-node",node_name:"Work Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_account"})});
    const remoteRender = page("/bind/confirm#token=remote");
    expect(await screen.findByText(/This node will connect to your team/i)).toBeInTheDocument();
    expect(screen.queryByText(/local crew/i)).not.toBeInTheDocument();
    remoteRender.unmount();

    setDesktopBootContextForTest({
      imOrigin: "http://127.0.0.1:18011",
      contextEpoch: 1,
      platform: "darwin-arm64",
      workspaceMode: "solo",
      storageKey: "solo-local",
      soloAvailable: true,
      soloStartupState: "ready",
    });
    try {
      fetch.mockResolvedValueOnce({ok:true,json:async()=>({node_id:"solo-node",node_name:"Solo Mac",is_transfer:false,history_transferred:false,agents:[],state:"awaiting_account"})});
      const soloRender = page("/bind/confirm#token=solo");
      expect(await screen.findByText(/This node will connect to your local crew/i)).toBeInTheDocument();
      soloRender.unmount();
    } finally {
      setDesktopBootContextForTest(undefined);
    }

    fetch.mockResolvedValueOnce({ok:true,json:async()=>({node_id:"remote-node",node_name:"Work Mac",is_transfer:true,history_transferred:true,agents:[],state:"awaiting_account"})});
    const transferRender = page("/bind/confirm#token=transfer");
    expect(await screen.findByText(/recipient’s private space/i)).toBeInTheDocument();
    transferRender.unmount();
  });
});
afterEach(() => setDesktopBootContextForTest(undefined));

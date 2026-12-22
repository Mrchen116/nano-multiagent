import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  it("does not consume legacy query tokens", () => {
    page("/bind/confirm?token=legacy");
    expect(screen.getByRole("button",{name:"Connect this node"})).toBeDisabled();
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

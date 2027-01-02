import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient, withMemoryDataRouter, withMemoryRouter } from "../../../test/query-providers";
import { useAuthStore } from "../../auth/auth-store";
import { AgentDeletionCard, AgentDeletionDialog, AgentDeletionStatus, useAgentDeletion } from "./agent-deletion";
import { AgentLifecycleChatNotice } from "./agent-lifecycle";
import { PersonalAgentEntry } from "./personal-agent-entry";
import { useState } from "react";

vi.mock("../../../realtime/user-stream", () => ({ subscribeUserStream: () => () => {} }));

afterEach(() => {
  vi.unstubAllGlobals();
});

function DeletionHarness({ agentId, name, online, personal }: { agentId: string; name: string; online: boolean; personal?: boolean }) {
  const deletion = useAgentDeletion(agentId, true, true);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <AgentDeletionStatus deletion={deletion} online={online} />
      <AgentDeletionCard deletion={deletion} online={online} personal={personal} onOpenDelete={() => setOpen(true)} />
      <AgentDeletionDialog open={open} onOpenChange={setOpen} deletion={deletion} name={name} online={online} personal={personal} />
    </div>
  );
}

describe("feat-1216 deletion UX and PA recovery", () => {
  it("supports one-step stop-and-delete for running PA with unpin/recreate notice and stop->cleanup progress", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "owner-1", owner_id: "owner-1" } as never });
    let state: Record<string, unknown> = {
      agent_id: "pa_1",
      eligible: true,
      requires_stop: true,
      revision: 1,
      profile_version: 2,
      workspace: { path: "/Users/owner/pa_1", witness: "w-pa" },
    };
    const posts: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      if (String(url).endsWith("/deletion") && init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        state = {
          ...state,
          eligible: false,
          requires_stop: undefined,
          operation: { operation_id: "op-pa-1", state: "stopping", delete_workspace: false },
        };
        return Response.json(state, { status: 202 });
      }
      return Response.json(state);
    }));

    const client = createTestQueryClient();
    const user = userEvent.setup();
    render(withMemoryDataRouter(client, <DeletionHarness agentId="pa_1" name="Xiaoman" online personal />));
    try {
      const btn = await screen.findByRole("button", { name: "Delete assistant" });
      await waitFor(() => expect(btn).toBeEnabled());
      await user.click(btn);
      const dialog = screen.getByRole("dialog", { name: "Stop and permanently delete Xiaoman?" });
      expect(dialog).toHaveTextContent(/automatically stop running tasks/i);
      expect(dialog).toHaveTextContent(/unpinned and kept as read-only history/i);
      await user.click(within(dialog).getByRole("button", { name: "Confirm stop and permanent deletion" }));
      expect(await screen.findByText("Stopping running tasks…")).toBeVisible();
      expect(posts).toHaveLength(1);
    } finally {
      useAuthStore.setState({ user: original });
    }
  });

  it("keeps Delete assistant visible with clear reasons when computer is offline or needs upgrade", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "owner-1", owner_id: "owner-1" } as never });
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({ agent_id: "pa_1", eligible: false, reason: "node_upgrade_required", revision: 1, profile_version: 1 }),
    ));

    const client = createTestQueryClient();
    render(withMemoryDataRouter(client, <DeletionHarness agentId="pa_1" name="Xiaoman" online personal />));
    try {
      const btn = await screen.findByRole("button", { name: "Delete assistant" });
      expect(btn).toBeVisible();
      expect(btn).toBeDisabled();
      expect(await screen.findByText("Update the computer to enable deletion.")).toBeVisible();
    } finally {
      useAuthStore.setState({ user: original });
    }
  });

  it("shows Create personal assistant card in directory when PA binding is null and hides it on read error", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "owner-1", owner_id: "owner-1" } as never });
    const client = createTestQueryClient();
    const { rerender } = render(
      withMemoryDataRouter(
        client,
        <PersonalAgentEntry
          state={{ binding: null, policy: null, creation: null }}
          failed={false}
          search=""
          isMobile={false}
          onRetry={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
    try {
      expect(screen.getByRole("button", { name: "Create personal assistant" })).toBeVisible();
      rerender(
        withMemoryDataRouter(
          client,
          <PersonalAgentEntry
            state={undefined}
            failed
            search=""
            isMobile={false}
            onRetry={vi.fn()}
            onSelect={vi.fn()}
          />,
        ),
      );
      expect(screen.queryByRole("button", { name: "Create personal assistant" })).toBeNull();
    } finally {
      useAuthStore.setState({ user: original });
    }
  });

  it("renders read-only subtitle on AgentLifecycleChatNotice when agent is deleted", () => {
    const client = createTestQueryClient();
    render(withMemoryDataRouter(client, <AgentLifecycleChatNotice agentId="pa_1" name="Xiaoman" deleted />));
    expect(screen.getByText(/History is kept read-only/)).toBeVisible();
  });

  it("enables Create personal assistant in PersonalAgentDialog once nodes load asynchronously", async () => {
    const { PersonalAgentDialog } = await import("../../personal-agent/personal-agent-dialog");
    const original = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "owner-1", owner_id: "owner-1" } as never });
    vi.stubGlobal("fetch", vi.fn(async () =>
      Response.json({
        revision: "1",
        services: [],
        models: [{ provider: "openai", model: "openai:gpt-5", display_name: "GPT-5" }],
        catalog: [],
        main_runtimes: [],
        default_model: "openai:gpt-5",
        workspace_base: "/Users/owner/workspaces",
      }),
    ));
    const client = createTestQueryClient();
    const { rerender } = render(
      withMemoryRouter(
        client,
        <PersonalAgentDialog state={{ binding: null, policy: null }} nodes={[]} onClose={vi.fn()} onCreated={vi.fn()} />,
      ),
    );
    try {
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByRole("button", { name: "Create personal assistant" })).toBeDisabled();
      rerender(
        withMemoryRouter(
          client,
          <PersonalAgentDialog
            state={{ binding: null, policy: null }}
            nodes={[{ node_id: "node-1", node_name: "My Mac", status: "online" }]}
            onClose={vi.fn()}
            onCreated={vi.fn()}
          />,
        ),
      );
      await waitFor(() =>
        expect(within(dialog).getByRole("button", { name: "Create personal assistant" })).toBeEnabled(),
      );
    } finally {
      useAuthStore.setState({ user: original });
    }
  });

  it("renders stop and cleanup failure banners and submits /deletion/retry in place", async () => {
    const original = useAuthStore.getState().user;
    useAuthStore.setState({ user: { id: "owner-1", owner_id: "owner-1" } as never });
    let state: Record<string, unknown> = {
      agent_id: "ag-1",
      eligible: false,
      revision: 2,
      profile_version: 1,
      operation: {
        operation_id: "op-fail-1",
        state: "failed",
        failure_stage: "stop",
        delete_workspace: false,
        error_detail: "stop timed out",
      },
    };
    const retries: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      if (String(url).endsWith("/deletion/retry") && init?.method === "POST") {
        retries.push(JSON.parse(String(init.body)));
        state = {
          ...state,
          operation: {
            operation_id: "op-fail-1",
            state: "failed",
            failure_stage: "cleanup",
            delete_workspace: false,
            error_detail: "disk busy",
          },
        };
        return Response.json(state);
      }
      return Response.json(state);
    }));

    const client = createTestQueryClient();
    const user = userEvent.setup();
    render(withMemoryDataRouter(client, <DeletionHarness agentId="ag-1" name="Ops" online />));
    try {
      expect(await screen.findByText("Could not delete assistant; it remains usable")).toBeVisible();
      await user.click(within(screen.getByTestId("agent-deletion-status")).getByRole("button", { name: "Retry deletion" }));
      expect(await screen.findByText("Deletion incomplete; assistant is unavailable")).toBeVisible();
      expect(screen.getByRole("button", { name: "Retry cleanup" })).toBeVisible();
      expect(retries).toEqual([{ operation_id: "op-fail-1" }]);
    } finally {
      useAuthStore.setState({ user: original });
    }
  });
});

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { formatUnnamedGroupTitle, type UnnamedGroupMemberName } from "@nano/product-contracts/client-parity";
import groupTitleVectors from "../../../../../shared/group-title-vectors.json";

import { useAuthStore } from "../../auth/auth-store";
import { testAuthUser } from "../../../test/auth-user";
import { i18n } from "../../../i18n";
import { NewGroupModal, type NewGroupModalProps } from "./new-group-modal";

const AGENTS: NewGroupModalProps["agents"] = [
  { agent_id: "agent-a", display_name: "Assistant", status: "online", description: "Coding partner" },
  { agent_id: "agent-b", display_name: "Planner", status: "online", description: "Sprint planner" },
  { agent_id: "agent-c", display_name: "Reviewer", status: "online", description: "Reviewer" }
];

describe("NewGroupModal", () => {
  it("defaults a group with only owned assistants to private and permits an explicit public choice", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    useAuthStore.getState().setSession({access_token:"test",user:testAuthUser("owner","owner","Owner")});
    render(<NewGroupModal agents={[{ agent_id: "personal", display_name: "My assistant", status: "online", owner_id: "owner" }]}
      onClose={() => {}} onCreate={onCreate} />);
    await user.click(screen.getByLabelText("My assistant"));
    expect(screen.getByLabelText("Visibility")).toHaveValue("private");
    expect(screen.getByLabelText("Visibility")).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(onCreate).toHaveBeenCalledWith({ agentIds: ["personal"], userIds: [], visibility: "private" });
    await user.selectOptions(screen.getByLabelText("Visibility"), "public");
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(onCreate).toHaveBeenLastCalledWith({ agentIds: ["personal"], userIds: [], visibility: "public" });
  });
  it.each(["en", "zh"])("shows machine identity and translated presence in %s", async (locale) => {
    await act(async () => { await i18n.changeLanguage(locale); });
    try {
      render(<NewGroupModal agents={[
        { agent_id: "a", display_name: "Assistant", node_name: "mac-mini", status: "online" },
        { agent_id: "b", display_name: "Planner", node_name: "macbook-air", status: "offline" }
      ]} onClose={() => {}} onCreate={() => {}} />);
      expect(screen.getByText("mac-mini")).toBeVisible();
      expect(screen.getByText("macbook-air")).toBeVisible();
      expect(screen.getByText(locale === "en" ? "online" : "在线")).toBeVisible();
      expect(screen.getByText(locale === "en" ? "offline" : "离线")).toBeVisible();
    } finally {
      await act(async () => { await i18n.changeLanguage("en"); });
    }
  });
  it("Create is disabled until at least one agent is selected", async () => {
    const user = userEvent.setup();
    render(<NewGroupModal agents={AGENTS} onClose={() => {}} onCreate={() => {}} />);
    const create = screen.getByRole("button", { name: /Create group/ });
    expect(create).toBeDisabled();
    await user.click(screen.getByLabelText(/Assistant/));
    expect(create).toBeEnabled();
  });

  it("invokes onCreate with selected agent ids and the trimmed group name", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    render(<NewGroupModal agents={AGENTS} onClose={() => {}} onCreate={onCreate} />);
    await user.click(screen.getByLabelText(/Assistant/));
    await user.click(screen.getByLabelText(/Planner/));
    expect(screen.getByLabelText("Visibility")).toHaveValue("public");
    await user.selectOptions(screen.getByLabelText("Visibility"), "private");
    await user.type(screen.getByLabelText(/Group name/), "  Sprint  ");
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(onCreate).toHaveBeenCalledWith({ agentIds: ["agent-a", "agent-b"], userIds: [], visibility: "private", name: "Sprint" });
  });

  it("previews dynamic unnamed group titles with creator first, truncates 4+ members with 等, and omits name when blank or whitespace-only", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    useAuthStore.getState().setSession({ access_token: "test", user: testAuthUser("u-self", "zhangsan", "张三") });
    render(
      <NewGroupModal
        agents={[
          { agent_id: "u-b", display_name: "李四", username: "lisi", kind: "human" },
          { agent_id: "u-c", display_name: "王五", username: "wangwu", kind: "human" },
          { agent_id: "agent-a", display_name: "规划助手", kind: "agent", status: "online" },
        ]}
        onClose={() => {}}
        onCreate={onCreate}
      />
    );
    const input = screen.getByLabelText(/Group name/);
    expect(input).toHaveAttribute("placeholder", "Auto-generated from participants");
    await user.click(screen.getByLabelText("规划助手"));
    expect(input).toHaveAttribute("placeholder", "张三、规划助手");
    await user.click(screen.getByLabelText("李四"));
    // Humans are ordered before agents so preview and submitted participants match.
    expect(input).toHaveAttribute("placeholder", "张三、李四、规划助手");
    await user.click(screen.getByLabelText("王五"));
    expect(input).toHaveAttribute("placeholder", "张三、李四、王五等");
    await user.type(input, "   ");
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(onCreate).toHaveBeenCalledWith({
      agentIds: ["agent-a"],
      userIds: ["u-b", "u-c"],
      visibility: "public",
    });
  });

  it("matches all shared group-title golden vectors via browser-safe client-parity subpath", () => {
    const cases = groupTitleVectors.cases as Array<{
      id: string;
      creator_id: string | null;
      fallback?: string;
      members: UnnamedGroupMemberName[];
      expected: string;
    }>;
    expect(cases.length).toBeGreaterThanOrEqual(8);
    for (const tc of cases) {
      expect(
        formatUnnamedGroupTitle(tc.members, {
          creatorId: tc.creator_id,
          ...(tc.fallback !== undefined ? { fallback: tc.fallback } : {}),
        }),
        tc.id,
      ).toBe(tc.expected);
    }
  });

  it("invokes onClose when Cancel is clicked", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<NewGroupModal agents={AGENTS} onClose={onClose} onCreate={() => {}} />);
    await user.click(screen.getByRole("button", { name: /Cancel/ }));
    expect(onClose).toHaveBeenCalled();
  });

  it("groups human colleagues first and displays @username instead of internal UUIDs", async () => {
    const user = userEvent.setup();
    render(
      <NewGroupModal
        agents={[
          { agent_id: "agent-a", display_name: "Assistant", kind: "agent", node_name: "mac-mini", status: "online" },
          { agent_id: "uuid-9999-hidden", display_name: "Lin Xia", username: "linxia", kind: "human" }
        ]}
        onClose={() => {}}
        onCreate={() => {}}
      />
    );
    expect(screen.getByText("People")).toBeVisible();
    expect(screen.getByText("My Agents")).toBeVisible();
    expect(screen.getByText("@linxia")).toBeVisible();
    expect(screen.queryByText("uuid-9999-hidden")).toBeNull();
    await user.type(screen.getByRole("searchbox"), "@linxia");
    expect(screen.getByLabelText("Lin Xia")).toBeVisible();
    expect(screen.queryByLabelText("Assistant")).toBeNull();
  });

  it("enforces mutual exclusion between private (owner_only) agents and human teammates and locks visibility to private", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    render(
      <NewGroupModal
        agents={[
          { agent_id: "u-colleague", display_name: "Lin Xia", username: "linxia", kind: "human" },
          { agent_id: "priv-agent", display_name: "Secret Writer", kind: "agent", status: "online", collaboration_scope: "owner_only" },
          { agent_id: "team-agent", display_name: "Public Planner", kind: "agent", status: "online", collaboration_scope: "team" }
        ]}
        onClose={() => {}}
        onCreate={onCreate}
      />
    );
    expect(screen.getByText("Private")).toBeVisible();
    // Selecting a private agent locks visibility to private and disables human teammates, while allowing same-owner team agents.
    await user.click(screen.getByLabelText("Secret Writer"));
    expect(screen.getByLabelText("Visibility")).toHaveValue("private");
    expect(screen.getByLabelText("Visibility")).toBeDisabled();
    expect(screen.getByLabelText("Lin Xia")).toBeDisabled();
    expect(screen.getByText("Unavailable while a private assistant is selected")).toBeVisible();
    expect(screen.getByLabelText("Public Planner")).toBeEnabled();

    // Unselecting the private agent and selecting a human teammate disables the private agent.
    await user.click(screen.getByLabelText("Secret Writer"));
    expect(screen.getByLabelText("Lin Xia")).toBeEnabled();
    await user.click(screen.getByLabelText("Lin Xia"));
    expect(screen.getByLabelText("Secret Writer")).toBeDisabled();
    expect(screen.getByText("Unavailable while a teammate is selected")).toBeVisible();
    await user.click(screen.getByLabelText("Public Planner"));
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(onCreate).toHaveBeenCalledWith({
      agentIds: ["team-agent"],
      userIds: ["u-colleague"],
      visibility: "public",
    });
  });

  it("locks visibility to private when a project agent is selected while keeping human teammates selectable", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    render(
      <NewGroupModal
        agents={[
          { agent_id: "u-colleague", display_name: "Lin Xia", username: "linxia", kind: "human" },
          { agent_id: "proj-agent", display_name: "Alpha Analyst", kind: "agent", status: "online", collaboration_scope: "project" }
        ]}
        onClose={() => {}}
        onCreate={onCreate}
      />
    );
    expect(screen.getByText("Project")).toBeVisible();
    await user.click(screen.getByLabelText("Alpha Analyst"));
    expect(screen.getByLabelText("Visibility")).toHaveValue("private");
    expect(screen.getByLabelText("Visibility")).toBeDisabled();
    expect(screen.getByText(/Groups with a project assistant stay private/)).toBeVisible();
    // Human teammates remain selectable with a project assistant!
    expect(screen.getByLabelText("Lin Xia")).toBeEnabled();
    await user.click(screen.getByLabelText("Lin Xia"));
    await user.click(screen.getByRole("button", { name: /Create group/ }));
    expect(onCreate).toHaveBeenCalledWith({
      agentIds: ["proj-agent"],
      userIds: ["u-colleague"],
      visibility: "private",
    });
  });
});

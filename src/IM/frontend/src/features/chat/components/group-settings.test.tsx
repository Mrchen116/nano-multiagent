import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import { GroupSettings, type GroupSettingsProps } from "./group-settings";

const MEMBERS: GroupSettingsProps["members"] = [
  { id: "user-1", userId: "user-1", type: "user", displayName: "Alex", isSelf: true, isCreator: true },
  { id: "planner", userId: "uuid-planner", type: "agent", displayName: "Planner", isSelf: false, isCreator: false, status: "online" },
  { id: "writer", userId: "uuid-writer", type: "agent", displayName: "Writer", isSelf: false, isCreator: false, status: "offline" }
];

const ADDABLE: GroupSettingsProps["addableAgents"] = [
  { agentId: "reviewer", displayName: "Reviewer", status: "online" }
];

function renderSettings(overrides: Partial<GroupSettingsProps> = {}) {
  const props: GroupSettingsProps = {
    title: "Research Squad",
    members: MEMBERS,
    addableAgents: ADDABLE,
    isMobile: false,
    onClose: vi.fn(),
    onRename: vi.fn(),
    onAddParticipants: vi.fn(),
    onRemoveParticipant: vi.fn(),
    onDissolve: vi.fn(),
    onSelectMember: vi.fn(),
    ...overrides
  };
  render(<GroupSettings {...props} />);
  return props;
}

describe("GroupSettings (desktop drawer)", () => {
  it("lists every member with the creator tag on self", () => {
    renderSettings();
    expect(screen.getByText("Alex")).toBeInTheDocument();
    expect(screen.getByText("Planner")).toBeInTheDocument();
    expect(screen.getByText("Writer")).toBeInTheDocument();
    // The self/creator row is tagged.
    expect(screen.getByText(/Creator/i)).toBeInTheDocument();
  });

  it("clicking any agent or human member calls onSelectMember with member and anchor element", async () => {
    const user = userEvent.setup();
    const props = renderSettings();
    await user.click(screen.getByText("Planner"));
    expect(props.onSelectMember).toHaveBeenCalledWith(MEMBERS[1], expect.any(HTMLButtonElement));
  });

  it("rename: empty name disables save; a new name calls onRename trimmed", async () => {
    const user = userEvent.setup();
    const props = renderSettings();
    await user.click(screen.getByRole("button", { name: /Rename/i }));
    const input = screen.getByLabelText(/Group name/i);
    await user.clear(input);
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
    await user.type(input, "  New Name  ");
    const save = screen.getByRole("button", { name: /^Save$/i });
    expect(save).toBeEnabled();
    await user.click(save);
    expect(props.onRename).toHaveBeenCalledWith("New Name");
  });

  it("add members: lists addable agents, selecting + confirming calls onAddParticipants", async () => {
    const user = userEvent.setup();
    const props = renderSettings();
    await user.click(screen.getByRole("button", { name: /Add members/i }));
    await user.click(screen.getByLabelText("Reviewer"));
    await user.click(screen.getByRole("button", { name: /^Add/i }));
    expect(props.onAddParticipants).toHaveBeenCalledWith(["reviewer"]);
  });

  it("add members: empty candidate set shows an empty state", async () => {
    const user = userEvent.setup();
    renderSettings({ addableAgents: [] });
    await user.click(screen.getByRole("button", { name: /Add members/i }));
    expect(screen.getByText(/No members available to add/i)).toBeInTheDocument();
  });

  it("remove: confirming passes the participant's user_id (not agent id)", async () => {
    const user = userEvent.setup();
    const props = renderSettings();
    await user.click(screen.getByRole("button", { name: "Remove Planner" }));
    await user.click(screen.getByRole("button", { name: /^Remove$/i }));
    expect(props.onRemoveParticipant).toHaveBeenCalledWith("uuid-planner");
  });

  it("dissolve: requires a confirm then calls onDissolve", async () => {
    const user = userEvent.setup();
    const props = renderSettings();
    await user.click(screen.getByRole("button", { name: /Dissolve group/i }));
    expect(props.onDissolve).not.toHaveBeenCalled();
    // A confirm affordance appears; clicking it dissolves.
    const confirm = screen.getByTestId("group-settings-dissolve-confirm");
    await user.click(within(confirm).getByRole("button", { name: /Dissolve group/i }));
    expect(props.onDissolve).toHaveBeenCalled();
  });

  // round-1 fix #1: a failed write must be visible inside the panel (the global
  // toast is hidden behind the scrim), and the user's pending action is preserved.
  it("surfaces an inline error when a remove fails and keeps the confirm open", async () => {
    const user = userEvent.setup();
    const onRemoveParticipant = vi.fn().mockRejectedValue(new Error("network boom"));
    renderSettings({ onRemoveParticipant });
    await user.click(screen.getByRole("button", { name: "Remove Planner" }));
    await user.click(screen.getByRole("button", { name: /^Remove$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/network boom/i);
    // The confirm stays so the user can retry.
    expect(screen.getByText(/Remove this member/i)).toBeInTheDocument();
  });

  // round-1 fix #4: a failed add keeps the selection (it is only cleared on success).
  it("keeps the selection and shows an error when add fails", async () => {
    const user = userEvent.setup();
    const onAddParticipants = vi.fn().mockRejectedValue(new Error("add failed"));
    renderSettings({ onAddParticipants });
    await user.click(screen.getByRole("button", { name: /Add members/i }));
    await user.click(screen.getByLabelText("Reviewer"));
    await user.click(screen.getByRole("button", { name: /^Add/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/add failed/i);
    expect(screen.getByLabelText("Reviewer")).toBeChecked();
  });

  // round-1 fix #3: an agent member with a null user_id must not render a clickable
  // remove (it would key the delete on nothing → silent no-op).
  it("does not render a remove affordance for an agent member with null user_id", () => {
    renderSettings({
      members: [
        { id: "user-1", userId: "user-1", type: "user", displayName: "Alex", isSelf: true, isCreator: true },
        { id: "ghost", userId: null, type: "agent", displayName: "Ghost", isSelf: false, isCreator: false, status: "offline" }
      ]
    });
    expect(screen.getByText("Ghost")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove Ghost" })).not.toBeInTheDocument();
  });
});

describe("GroupSettings (mobile fullscreen)", () => {
  it("renders members and a back affordance on mobile", () => {
    const props = renderSettings({ isMobile: true });
    expect(screen.getByText("Planner")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Back/i })).toBeInTheDocument();
    // onClose drives the back navigation.
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

it("lets an authorized member switch visibility and freezes controls for read-only history", async () => {
  const change = vi.fn().mockResolvedValue(undefined);
  const { unmount } = render(<GroupSettings title="History" members={MEMBERS} addableAgents={ADDABLE} isMobile={false} visibility="public" canChangeVisibility onVisibilityChange={change} onClose={vi.fn()} onRename={vi.fn()} onAddParticipants={vi.fn()} onRemoveParticipant={vi.fn()} onDissolve={vi.fn()} onSelectMember={vi.fn()} />);
  await userEvent.selectOptions(screen.getByRole("combobox", { name: "Visibility" }), "private");
  expect(change).toHaveBeenCalledWith("private");
  unmount();
  renderSettings({readOnly:true,visibility:"private",canChangeVisibility:true});
  expect(screen.getByRole("combobox", { name: "Visibility" })).toBeDisabled();
  expect(screen.getByRole("button", { name: /Rename/i })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Add members/i })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Dissolve/i })).not.toBeInTheDocument();
});
it("does not grant visibility changes from group creator identity alone", () => {
  renderSettings({visibility:"public",canChangeVisibility:false});
  expect(screen.getByRole("combobox", { name: "Visibility" })).toBeDisabled();
});

 it('exposes pin and mute as labelled switches with unchanged preference actions', async () => {
  const change = vi.fn().mockResolvedValue(undefined);
  renderSettings({onPreferenceChange:change,isPinned:false,isMuted:true});
  expect(screen.getByRole('switch', {name:'Mute chat'})).toBeChecked();
  await userEvent.click(screen.getByRole('switch', {name:'Pin chat'}));
  expect(change).toHaveBeenCalledWith({is_pinned:true});
  await userEvent.click(screen.getByRole('switch', {name:'Mute chat'}));
  expect(change).toHaveBeenCalledWith({is_muted:false});
});

it("keeps human members in the header avatar cluster, shows @username and agent owner subtitle, and opens unified card on member click", async () => {
  const user = userEvent.setup();
  const onSelectMember = vi.fn();
  const members: GroupSettingsProps["members"] = [
    { id: "user-1", userId: "user-1", type: "user", displayName: "Alex", username: "alex", isSelf: true, isCreator: true },
    { id: "user-2", userId: "user-2", type: "user", displayName: "Lin Xia", username: "linxia", isSelf: false, isCreator: false },
    { id: "planner", userId: "uuid-planner", type: "agent", displayName: "Planner", subtitle: "Online · Managed by Lin Xia", isSelf: false, isCreator: false, status: "online" }
  ];
  const { container } = render(
    <GroupSettings
      title="Product Sync"
      members={members}
      addableAgents={[]}
      isMobile={false}
      onClose={vi.fn()}
      onRename={vi.fn()}
      onAddParticipants={vi.fn()}
      onRemoveParticipant={vi.fn()}
      onDissolve={vi.fn()}
      onSelectMember={onSelectMember}
    />
  );
  // Cluster shows all 3 actual members rather than excluding humans when an Agent is present.
  expect(container.querySelectorAll(".group-settings-cluster .chat-avatar")).toHaveLength(3);
  expect(screen.getByText("@linxia")).toBeVisible();
  expect(screen.getByText("Online · Managed by Lin Xia")).toBeVisible();
  await user.click(screen.getByText("Lin Xia"));
  expect(onSelectMember).toHaveBeenCalledWith(members[1], expect.any(HTMLButtonElement));
  await user.click(screen.getByText("Planner"));
  expect(onSelectMember).toHaveBeenCalledWith(members[2], expect.any(HTMLButtonElement));
});

it("filters addable colleagues and agents by name or @username while preserving prior selections", async () => {
  const user = userEvent.setup();
  const onAddParticipants = vi.fn().mockResolvedValue(undefined);
  renderSettings({
    onAddParticipants,
    addableAgents: [
      { agentId: "u-lin", type: "user", displayName: "Lin Xia", username: "linxia" },
      { agentId: "u-zhou", type: "user", displayName: "Zhou Yu", username: "zhouyu" },
      { agentId: "release-sre", type: "agent", displayName: "Release SRE", status: "online" }
    ]
  });
  await user.click(screen.getByRole("button", { name: /Add members/i }));
  const search = screen.getByRole("searchbox", { name: /Find people or Agents/i });

  await user.type(search, "@lin");
  expect(screen.getByLabelText("Lin Xia")).toBeVisible();
  expect(screen.queryByLabelText("Zhou Yu")).toBeNull();
  await user.click(screen.getByLabelText("Lin Xia"));

  await user.clear(search);
  await user.type(search, "sre");
  expect(screen.getByLabelText("Release SRE")).toBeVisible();
  await user.click(screen.getByLabelText("Release SRE"));

  await user.clear(search);
  await user.type(search, "nonexistent");
  expect(screen.getByText("No contacts found")).toBeVisible();

  await user.click(screen.getByRole("button", { name: /Add \(2\)/i }));
  expect(onAddParticipants).toHaveBeenCalledWith(["u-lin", "release-sre"]);
});

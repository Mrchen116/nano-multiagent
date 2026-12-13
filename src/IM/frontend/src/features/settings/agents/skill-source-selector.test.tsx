import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import { vi } from "vitest";

import { SkillSourceSelector } from "./skill-source-selector";

const options = [
  { name: "local-a", description: "", source_group: "workspace" as const },
  { name: "local-b", description: "", source_group: "workspace" as const },
  { name: "global-a", description: "", source_group: "global" as const },
];

describe("skill source selector", () => {
  it("renders empty denylist as all selected and first edit adds the disabled skill", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SkillSourceSelector
        testId="skills"
        label="Skills"
        selected={[]}
        selectionMode="explicit_denylist"
        options={options}
        onChange={onChange}
      />,
    );
    expect(screen.queryByText("local-a")).toBeNull();
    await user.click(screen.getByRole("button", {name:"Manage skills"}));
    expect(screen.getByTestId("skills-mode")).toHaveTextContent("3 / 3 enabled");
    expect(screen.getByRole("button", { name: "local-a" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "local-a" }));
    expect(onChange).toHaveBeenCalledWith(
      ["local-a"],
      "explicit_denylist",
    );
  });

  it("reports mixed group state and preserves disabled names outside the group", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SkillSourceSelector
        testId="skills"
        label="Skills"
        selected={["local-b", "global-a", "hidden-disabled"]}
        selectionMode="explicit_denylist"
        options={options}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("button", {name:"Manage skills"}));
    const group = screen.getByRole("checkbox", { name: /workspace.*1\/2/i });
    expect(group).toHaveAttribute("aria-checked", "mixed");
    await user.click(group);
    expect(onChange).toHaveBeenCalledWith(
      ["global-a", "hidden-disabled"],
      "explicit_denylist",
    );
  });

  it("clears an all-selected group without removing other or hidden disabled names", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SkillSourceSelector
        testId="skills"
        label="Skills"
        selected={["hidden-disabled"]}
        selectionMode="explicit_denylist"
        options={options}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("button", {name:"Manage skills"}));
    const group = screen.getByRole("checkbox", { name: /workspace.*2\/2/i });
    expect(group).toHaveAttribute("aria-checked", "true");
    await user.click(group);
    expect(onChange).toHaveBeenCalledWith(
      ["hidden-disabled", "local-a", "local-b"],
      "explicit_denylist",
    );
  });

  it("falls back to legacy locations when source_group is absent", async () => {
    render(
      <SkillSourceSelector
        testId="skills"
        label="Skills"
        selected={["workspace-old", "global-old", "compat-old"]}
        selectionMode="explicit_denylist"
        workspaceRoot="/srv/agent"
        options={[
          { name: "workspace-old", description: "", location: "/srv/agent/.claude/skills/workspace-old/SKILL.md" },
          { name: "global-old", description: "", default_on: true, location: "/home/u/.nanoassistant/skills/global-old/SKILL.md" },
          { name: "compat-old", description: "", location: "/home/u/.codex/skills/compat-old/SKILL.md" },
        ]}
        onChange={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole("button", {name:"Manage skills"}));
    expect(screen.getByRole("checkbox", { name: /workspace.*0\/1/i })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: /global.*0\/1/i })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: /compatibility.*0\/1/i })).toBeVisible();
  });
});

it('keeps new skills selected and persists only disabled names, including hidden ones', async () => {
  const user = userEvent.setup(); const onChange = vi.fn();
  render(<SkillSourceSelector testId="denylist" label="Skills" selected={['local-a', 'hidden-disabled']} selectionMode="explicit_denylist" options={options} onChange={onChange} />);
  await user.click(screen.getByRole("button", {name:"Manage skills"}));
  expect(screen.getByRole('button', {name: 'local-a'})).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', {name: 'local-b'})).toHaveAttribute('aria-pressed', 'true');
  await user.click(screen.getByRole('button', {name: 'local-b'}));
  expect(onChange).toHaveBeenCalledWith(['local-a', 'hidden-disabled', 'local-b'], 'explicit_denylist');
});

it("does not present unconfirmed inherited skill state as enabled", async () => {
  render(<SkillSourceSelector testId="skills" label="Skills" selected={[]} selectionMode="explicit_denylist" options={[{name: "old-skill", description: "", source_group: "global", enabled: null}]} readOnly onChange={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", {name:"View skills"}));
  expect(screen.getByText("old-skill")).toBeVisible();
  expect(screen.queryByRole("button", {name:"old-skill"})).toBeNull();
  expect(screen.getByRole("checkbox")).toHaveAttribute("aria-checked", "mixed");
  expect(screen.getByText("—/1")).toBeInTheDocument();
});

it("filters skills without changing totals, bulk selection, or hidden choices", async () => {
  const user = userEvent.setup(), onChange = vi.fn();
  render(<SkillSourceSelector testId="skills" label="Skills" selected={["local-b"]}
    selectionMode="explicit_denylist" options={[...options,{name:"pdf",description:"Read documents"}]} onChange={onChange}/>);
  await user.click(screen.getByRole("button", {name:"Manage skills"}));
  await user.type(screen.getByRole("searchbox"),"document");
  expect(screen.getByTestId("skills-mode")).toHaveTextContent("3 / 4 enabled");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText("local-a")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("button", {name: "pdf"})).toHaveAccessibleDescription("Read documents");
  await user.click(screen.getByRole("button", {name: "pdf"}));
  expect(onChange).toHaveBeenCalledWith(["local-b","pdf"],"explicit_denylist");
});

it("filters by source and enabled state without changing the draft", async () => {
  const user = userEvent.setup(), onChange = vi.fn();
  render(<SkillSourceSelector testId="skills" label="Skills" selected={["local-b"]}
    selectionMode="explicit_denylist" options={options} onChange={onChange}/>);
  await user.click(screen.getByRole("button", {name:"Manage skills"}));
  await user.selectOptions(screen.getByRole("combobox", {name:"Skill source"}), "workspace");
  expect(screen.queryByText("global-a")).toBeNull();
  expect(screen.getByText("local-b")).toBeVisible();
  await user.click(screen.getByRole("button", {name:"Enabled only"}));
  expect(screen.queryByText("local-b")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText("local-a")).toBeVisible();
  await user.click(screen.getByRole("button", {name:"Collapse"}));
  expect(screen.getByTestId("skills-mode")).toHaveTextContent("2 / 3 enabled");
  expect(onChange).not.toHaveBeenCalled();
});

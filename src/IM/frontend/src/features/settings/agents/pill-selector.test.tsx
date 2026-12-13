import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { PillSelector } from "./pill-selector";

it("collapses tools by default, keeps sibling labelAction separate, and renders active workspace tools when expanded", async () => {
  const onChange = vi.fn();
  const onToggleOption = vi.fn();
  const onManagePlugins = vi.fn();
  render(
    <PillSelector
      testId="tools"
      label="Tools"
      labelAction={<button type="button" onClick={onManagePlugins}>Manage plugins →</button>}
      selected={["plugin_manager"]}
      fixed={["inbox"]}
      onChange={onChange}
      onToggleOption={onToggleOption}
      options={[
        { name: "plugin_manager" },
        { name: "read" },
        { name: "inbox" },
        { name: "expense_summary", source_group: "workspace", enabled: true },
      ]}
    />,
  );
  const toggle = screen.getByTestId("tools-toggle");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId("tools-count")).toHaveTextContent("3 / 4");
  expect(screen.queryByRole("button", { name: "Manage plugins →" })).toBeNull();
  expect(screen.queryByTestId("tools")).not.toBeInTheDocument();
  await userEvent.click(toggle);
  await userEvent.click(screen.getByRole("button", { name: "Manage plugins →" }));
  expect(onManagePlugins).toHaveBeenCalledTimes(1);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await userEvent.type(screen.getByRole("searchbox"), "expense");
  expect(screen.queryByRole("button", { name: "read" })).toBeNull();
  expect(screen.getByRole("button", { name: "expense_summary" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(screen.getByRole("button", { name: "expense_summary" }));
  expect(onToggleOption).toHaveBeenCalledWith(expect.objectContaining({ name: "expense_summary", source_group: "workspace" }), false);
  expect(onChange).not.toHaveBeenCalled();
});

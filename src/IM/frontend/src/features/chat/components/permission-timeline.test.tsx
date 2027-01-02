import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import type { PermissionRequest } from "../chat-types";
import { PermissionCard, type PermissionCardProps } from "./permission-card";

const worker = { workerId: "w12", label: "整理说明", runtime: "antigravity", runtime_display_name: "Antigravity" };
const request: PermissionRequest = {
  request_id: "p", status: "pending", worker, tool_name: "edit_file", action_kind: "edit",
  tool_input: { kind: "edit", input: { Path: "D:\\work\\README.md" } },
  options: [{ id: "allow_once" }, { id: "deny" }],
};

function card(overrides: Partial<PermissionRequest> = {}, options: Partial<NonNullable<PermissionCardProps["timeline"]>> = {}) {
  return {
    request: { ...request, ...overrides } as PermissionRequest,
    standalone: true,
    conversationId: "c", messageId: "m", onResolved: vi.fn(), fetchFn: vi.fn(),
    timeline: { expanded: false, onToggle: vi.fn(), grouped: false, time: "13:24", onConfirmed: vi.fn(), ...options },
  };
}

beforeEach(() => setLanguage("zh"));
afterEach(async () => { await act(async () => setLanguage("en")); });

it("keeps the short target on the result row and separates source, scope, and original summary when opened", async () => {
  const props = card({ status: "resolved", decision: "timed_out" });
  const view = render(<PermissionCard {...props} />);
  const toggle = screen.getByRole("button", { name: /已超时.*未执行.*修改.*README.md/, expanded: false });
  expect(screen.queryByText(worker.label)).toBeNull();
  expect(screen.queryByText(/D:\\work/)).toBeNull();
  toggle.focus();
  await userEvent.keyboard("{Enter}");
  expect(props.timeline.onToggle).toHaveBeenCalledOnce();
  props.timeline.expanded = true;
  view.rerender(<PermissionCard {...props} />);
  expect(screen.getByText(worker.label)).toBeVisible();
  expect(screen.getByText("Antigravity")).toBeVisible();
  expect(screen.getByText("D:\\work\\README.md")).toBeVisible();
  expect(screen.getByText(/未包含具体改动/)).toBeVisible();
  expect(screen.queryByTestId("permission-tool-input")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "技术详情", expanded: false }));
  expect(screen.getByTestId("permission-tool-name")).toHaveTextContent("edit_file");
  expect(screen.getByText("w12")).toBeVisible();
  expect(JSON.parse(screen.getByTestId("permission-tool-input").textContent!)).toEqual(request.tool_input);
  props.timeline.expanded = false;
  view.rerender(<PermissionCard {...props} />);
  props.timeline.grouped = true;
  props.request.decision = "allow_once";
  props.timeline.expanded = true;
  view.rerender(<PermissionCard {...props} />);
  expect(screen.getByRole("button", { name: /修改.*README.md.*13:24/, expanded: true })).toBeVisible();
  expect(screen.queryByText(worker.label)).toBeNull();
  expect(screen.queryByTestId("permission-tool-input")).toBeNull();
});

it("shows every distinct file and keeps conflicting locations separate from the original tool input", async () => {
  const tool_input = { files: ["/web/a.ts", "/web/b.ts", "/web/a.ts"], reason: "Edit both files" };
  const props = card({ tool_name: "item/fileChange/requestApproval", action_kind: undefined, tool_input });
  const view = render(<PermissionCard {...props} />);
  expect(screen.getByTestId("permission-title")).toHaveTextContent(/变更.*2 个文件/);
  expect(screen.getByText("/web/a.ts")).toBeVisible();
  expect(screen.getByText("/web/b.ts")).toBeVisible();
  expect(screen.getByText("Edit both files")).toBeVisible();
  view.rerender(<PermissionCard {...props} request={{ ...props.request, locations: ["/web/c.ts"] }} />);
  expect(screen.getByText("申请位置").nextElementSibling).toHaveTextContent("/web/c.ts");
  expect(screen.getByText("参数路径").nextElementSibling).toHaveTextContent("/web/b.ts");
  await userEvent.click(screen.getByTestId("permission-details-toggle"));
  expect(screen.getByTestId("permission-details-body")).toHaveTextContent("/web/c.ts");
  expect(JSON.parse(screen.getByTestId("permission-tool-input").textContent!)).toEqual(tool_input);
});

it("uses explicit ACP actions, does not claim a main session as a dispatch, and preserves unknown resources", async () => {
  const props = card({
    worker: { ...worker, isMainAgent: true, runtime: "acp:demo", runtime_display_name: "示例 ACP" },
    tool_name: "fs_patch_v2", action_kind: "delete", locations: ["/draft/obsolete.md"], tool_input: undefined,
  });
  const view = render(<PermissionCard {...props} />);
  expect(screen.getByTestId("permission-title")).toHaveTextContent(/删除.*obsolete.md/);
  expect(screen.getByText("示例 ACP")).toBeVisible();
  expect(screen.queryByText(worker.label)).toBeNull();
  await userEvent.click(screen.getByTestId("permission-details-toggle"));
  expect(screen.queryByText(worker.workerId)).toBeNull();
  expect(screen.queryByTestId("permission-tool-input")).toBeNull();
  view.rerender(<PermissionCard {...card({
    tool_name: "archive_lookup", action_kind: "other", action_title: "查询归档记录",
    tool_input: { kind: "other", input: { resource: "design/approval-v2" } },
    question: "查询归档记录：design/approval-v2",
  })} />);
  expect(screen.getByTestId("permission-title")).toHaveTextContent("查询归档记录");
  expect(screen.getByText("design/approval-v2")).toBeVisible();
  expect(screen.queryByTestId("permission-description")).toBeNull();
});

it.each([
  ["run_command", { input: { CommandLine: "echo '<b>ok</b>'", toolSummary: "Print text" } }, "echo '<b>ok</b>'"],
  ["Bash", { command: "git status", reason: "Print text" }, "git status"],
  ["item/commandExecution/requestApproval", { command: "pnpm test", reason: "Print text", cwd: "/repo" }, "pnpm test"],
] as const)("distinguishes actual command text from the description on %s", async (tool_name, tool_input, command) => {
  const props = card({ tool_name, action_kind: undefined, tool_input, request_reason: "Print text" });
  render(<PermissionCard {...props} />);
  expect(screen.getByTestId("permission-title")).toHaveTextContent("申请执行命令");
  expect(screen.getByText("Print text")).toBeVisible();
  expect(screen.getByText("命令").nextElementSibling).toHaveTextContent(command);
  if ("cwd" in tool_input) expect(screen.getByText("工作目录").nextElementSibling).toHaveTextContent(tool_input.cwd);
  await userEvent.click(screen.getByTestId("permission-details-toggle"));
  expect(props.fetchFn).not.toHaveBeenCalled();
  expect(JSON.parse(screen.getByTestId("permission-tool-input").textContent!)).toEqual(tool_input);
});

it("keeps arguments separate and never promotes an engine title to command text", async () => {
  await act(async () => setLanguage("en"));
  const props = card({ action_kind: undefined, tool_name: "execCommandApproval", tool_input: { command: ["cat", "a b"] } });
  const view = render(<PermissionCard {...props} />);
  expect(screen.getByText("cat")).toBeVisible();
  expect(screen.getByText("a b")).toBeVisible();
  expect(screen.queryByText("cat a b")).toBeNull();
  view.rerender(<PermissionCard {...props} request={{
    ...props.request, action_kind: "execute", action_title: "Check workspace", tool_input: { toolSummary: "Check workspace" },
  }} />);
  expect(screen.getByText("Check workspace")).toBeVisible();
  expect(screen.getByText(/command text.*not provided/i)).toBeVisible();
});

it("keeps the denial note through a failed POST and reports only the confirmed request to the timeline", async () => {
  const props = card({ tool_name: "Write", action_kind: undefined, tool_input: { file_path: "/doc.md" }, expires_at: Date.now() + 240000 });
  props.fetchFn.mockResolvedValueOnce(new Response("permission_decision_failed", { status: 409 }))
    .mockResolvedValueOnce(Response.json({ request_id: "p", status: "resolved", decision: "deny", decided_by: "owner" }));
  render(<PermissionCard {...props} />);
  expect(screen.getByTestId("permission-expiry")).toBeVisible();
  expect(screen.getByText(/未包含写入内容/)).toBeVisible();
  await userEvent.click(screen.getByTestId("permission-reason-toggle"));
  await userEvent.type(screen.getByRole("textbox"), "先暂停");
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("先暂停");
  expect(props.timeline.onConfirmed).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "拒绝" }));
  const status = within(await screen.findByRole("status"));
  expect(props.fetchFn.mock.calls[1]![1].body).toContain("先暂停");
  expect(status.queryByTestId("permission-decision-reason")).toBeNull();
  expect(props.timeline.onConfirmed).toHaveBeenCalledExactlyOnceWith("p");
});

it("keeps a submitted response out of allowed results, respects read-only mode and follows the actual result", async () => {
  const props = card();
  const view = render(<PermissionCard {...props} readOnly />);
  expect(screen.queryByRole("button", { name: "允许本次" })).toBeNull();
  view.rerender(<PermissionCard {...props} />);
  props.fetchFn.mockResolvedValue(Response.json({ request_id: "p", status: "submitted", decision: "allow_once" }));
  await userEvent.click(screen.getByRole("button", { name: "允许本次" }));
  expect(await screen.findByRole("status")).toHaveTextContent("等待设备确认");
  expect(screen.queryByRole("button", { name: "允许本次" })).toBeNull();
  expect(props.timeline.onConfirmed).not.toHaveBeenCalled();
  view.rerender(<PermissionCard {...card({ status: "invalidated", reason: "agent_disabled" })} />);
  expect(screen.getByTestId("permission-status-badge")).toHaveTextContent(/已取消.*未执行/);
});

it("does not recycle the trigger or an unsent draft as an actual denial note", async () => {
  const trigger = "Outside the working directory";
  const props = card({ reason: trigger, request_reason: trigger });
  props.fetchFn.mockResolvedValue(Response.json({ request_id: "p", status: "resolved", decision: "deny", decided_by: "owner" }));
  const view = render(<PermissionCard {...props} />);
  await userEvent.click(screen.getByTestId("permission-reason-toggle"));
  await userEvent.type(screen.getByRole("textbox"), "unsent");
  await userEvent.click(screen.getByRole("button", { name: "允许本次" }));
  await screen.findByRole("status");
  expect(screen.getByTestId("permission-status-badge")).toHaveTextContent("已拒绝");
  expect(screen.queryByTestId("permission-decision-reason")).toBeNull();
  props.timeline.expanded = true;
  view.rerender(<PermissionCard {...props} />);
  expect(screen.getByTestId("permission-description")).toHaveTextContent(trigger);
  expect(screen.queryByText("unsent")).toBeNull();
});

it("does not turn an ACP execution directory into a file or report conflicting paths as two targets", () => {
  const props = card({tool_input:{kind:"edit",input:{cwd:"/repo"}}});
  const view = render(<PermissionCard {...props}/>);
  expect(screen.getByTestId("permission-title")).not.toHaveTextContent("repo");
  expect(screen.getByText("工作目录").nextElementSibling).toHaveTextContent("/repo");
  expect(screen.getByTestId("permission-target")).toHaveTextContent("未提供文件路径");
  view.rerender(<PermissionCard {...props} request={{...props.request,locations:["/draft/README.md"],tool_input:{path:"/review/README.md"}}}/>);
  expect(screen.getByTestId("permission-title")).toHaveTextContent("位置不一致");
  expect(screen.getByTestId("permission-title")).not.toHaveTextContent("2 个文件");
});

it("never uses an engine description as the command on the collapsed row", () => {
  render(<PermissionCard {...card({status:"resolved",decision:"allow_once",action_kind:"execute",tool_name:"run_command",
    tool_input:{input:{toolSummary:"Check release",cwd:"/repo"}}})}/>);
  expect(screen.getByTestId("permission-title")).not.toHaveTextContent("Check release");
  expect(screen.getByTestId("permission-title")).toHaveTextContent("未提供命令文本");
});

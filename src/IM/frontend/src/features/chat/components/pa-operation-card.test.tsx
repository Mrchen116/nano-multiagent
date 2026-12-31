import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PaOperationCard } from "@nano/product-contracts/im-personal-http";
import { i18n } from "../../../i18n";
import { completedMessage, testConversation } from "../../../test/chat-records";
import { MessageContents } from "./message-contents";
import { OperationOwner } from "./pa-operation-card";

const card: PaOperationCard = {
  operation_ref: "pa-op", revision: 2, action: "team.assemble", status: "pending",
  title: "组建发布团队", summary: "在工作电脑创建 3 位助手", impact: "小雨将能读写已有目录 /Projects/design",
  steps: [{ label: "小雨 · 设计师", value: "出图", status: "未创建" }],
  details: [{ label: "完整职责", value: "交付交互稿" }], confirm_label: "确认创建并建群",
  expires_at: "2099-01-01T00:00:00Z", actions: ["confirm", "cancel"],
};
const fetcher = vi.fn<typeof fetch>();
const owner = { conversationId: "private", agentId: "pa", updated: vi.fn() };
beforeEach(async () => {
  await i18n.changeLanguage("zh");
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

function mount(operation: PaOperationCard, props: { group?: boolean; readOnly?: boolean; detached?: boolean } = {}) {
  const message = completedMessage({ id: "card", sender: { id: "pa", type: "agent" }, conversation_id: "private",
    content: "请核对", pa_operation: operation });
  return render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter>
      <OperationOwner.Provider value={props.detached ? null : owner}>
        <MessageContents message={message} isGroup={Boolean(props.group)} readOnly={props.readOnly}
          onSend={async () => {}} onNavigateMessage={() => {}} />
      </OperationOwner.Provider>
    </MemoryRouter>
  </QueryClientProvider>);
}

it("keeps the access scope visible, expands details and submits only this revision and choice", async () => {
  const completed = { ...card, status: "completed", actions: [], result_conversation_id: "release", revision: 3 };
  fetcher.mockResolvedValueOnce(Response.json(card)).mockResolvedValueOnce(Response.json(completed))
    .mockResolvedValueOnce(Response.json(testConversation("release", "发布", "u", { type: "group",
      participants: [{ id: "a", type: "agent", display_name: "小雨" }] })));
  mount(card);
  expect(screen.getByText(card.impact)).toBeVisible();
  expect(screen.getByText("交付交互稿")).not.toBeVisible();
  fireEvent.click(screen.getByText("查看配置和完整职责"));
  expect(screen.getByText("交付交互稿")).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "确认创建并建群" }));
  expect(await screen.findByText("已完成")).toBeVisible();
  const [path, init] = fetcher.mock.calls[1]!;
  expect(String(path)).toMatch(/\/im\/v1\/pa\/operations\/pa-op\/decision$/);
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({ revision: 2, decision: "confirm" });
  expect(owner.updated).toHaveBeenCalledWith("card", completed);
  expect(screen.getByText("打开群聊")).toHaveAttribute("href", "/chat/release");
  fireEvent.click(screen.getByText("查看群成员"));
  expect(await screen.findByText("小雨")).toBeVisible();
});

it("rechecks a conflict once and retires both decisions", async () => {
  fetcher.mockResolvedValueOnce(Response.json(card)).mockResolvedValueOnce(Response.json({}, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...card, revision: 3, status: "stale", actions: [] }));
  mount(card);
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  expect(await screen.findByText("需要重新确认")).toBeVisible();
  expect(screen.queryByText("取消")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it.each([{ group: true }, { readOnly: true }, { detached: true }])("keeps a copy read-only %j", props => {
  mount(card, props);
  expect(screen.getByText(card.title)).toBeVisible();
  expect(screen.queryByText("确认创建并建群")).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it("retires expired decisions without a user action", () => {
  mount({ ...card, expires_at: "2000-01-01T00:00:00Z" });
  expect(screen.getByText("已过期")).toBeVisible();
  expect(screen.queryByText("确认创建并建群")).toBeNull();
});

it("offers only verification or stopping when a step is uncertain", async () => {
  const lost: PaOperationCard = { ...card, status: "unknown", actions: ["resume", "cancel"], expires_at: null };
  fetcher.mockResolvedValueOnce(Response.json(lost))
    .mockResolvedValueOnce(Response.json({ ...lost, status: "stopped", revision: 3, actions: [] }));
  mount(lost);
  expect(await screen.findByText("核实后继续")).toBeVisible();
  expect(screen.queryByText("确认创建并建群")).toBeNull();
  fireEvent.click(screen.getByText("到此为止"));
  expect(await screen.findByText("已停止后续步骤")).toBeVisible();
});

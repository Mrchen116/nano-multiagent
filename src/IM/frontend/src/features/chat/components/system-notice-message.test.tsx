import { testConversation } from "../../../test/chat-records";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../../../i18n";
import type { Conversation, Message } from "../chat-types";
import { conversationPreview } from "./conversation-preview";
import { canReplyMessage } from "./message-actions";
import { pane } from "./message-pane-test-fixture";

const conversation: Conversation = testConversation("group-1", "SpecLab", "user-1", {
  participants: [
    { type: "user", id: "user-1" },
    { type: "agent", id: "product", display_name: "Renamed Product" },
  ],
  participant_ids: ["user-1", "product"],
  type: "group",
  direct_kind: null,
});

function notice(overrides: Partial<Message> = {}): Message {
  return {
    id: "notice-1",
    conversation_id: conversation.id,
    sender: { type: "system", id: "system" },
    sender_user_id: "system",
    sender_type: "system",
    content: "legacy fallback",
    attachments: [],
    delivery_status: "completed",
    created_at: "2026-01-01T00:00:01Z",
    permission_requests: [],
    system_notice: {
      kind: "self_evolution_review",
      source_agent_id: "product",
      source_agent_display_name: "SpecLab Product",
      updated_targets: ["memory"],
    },
    ...overrides,
  };
}

function renderNotice(message: Message, isDirectChat = false) {
  return render(
    <MemoryRouter>
      {pane(conversation, { messages: [message], isDirectChat, selfUserId: "user-1" })}
    </MemoryRouter>,
  );
}

async function changeLanguage(language: "en" | "zh") {
  await act(async () => {
    await i18n.changeLanguage(language);
  });
}

afterEach(async () => {
  await changeLanguage("en");
});

describe("structured system notice", () => {
  it.each([
    ["zh", false, ["skills"], "· SpecLab Product · 后台自进化：技能已更新"],
    ["zh", false, ["memory"], "· SpecLab Product · 后台自进化：记忆已更新"],
    ["zh", false, ["skills", "memory"], "· SpecLab Product · 后台自进化：技能与记忆已更新"],
    ["zh", true, ["skills"], "· 后台自进化：技能已更新"],
    ["zh", true, ["memory"], "· 后台自进化：记忆已更新"],
    ["zh", true, ["memory", "skills"], "· 后台自进化：技能与记忆已更新"],
    ["en", false, ["skills"], "· SpecLab Product · Background self-evolution: skills updated"],
    ["en", false, ["memory"], "· SpecLab Product · Background self-evolution: memory updated"],
    ["en", false, ["memory", "skills"], "· SpecLab Product · Background self-evolution: skills and memory updated"],
    ["en", true, ["skills"], "· Background self-evolution: skills updated"],
    ["en", true, ["memory"], "· Background self-evolution: memory updated"],
    ["en", true, ["skills", "memory"], "· Background self-evolution: skills and memory updated"],
  ] as const)(
    "renders %s direct=%s targets=%j from the stored snapshot",
    async (language, isDirectChat, updatedTargets, expected) => {
      await changeLanguage(language);
      const view = renderNotice(
        notice({
          system_notice: {
            kind: "self_evolution_review",
            source_agent_id: "product",
            source_agent_display_name: "SpecLab Product",
            updated_targets: [...updatedTargets],
          },
        }),
        isDirectChat,
      );
      expect(screen.getByText(expected)).toBeTruthy();
      expect(
        view.container.querySelector(".chat-bubble-system")?.textContent,
      ).not.toContain("Renamed Product");
    },
  );

  it("shows agent attribution only in a group and reacts to language changes", async () => {
    await changeLanguage("zh");
    const view = renderNotice(notice());
    expect(
      screen.getByText("· SpecLab Product · 后台自进化：记忆已更新"),
    ).toBeTruthy();

    await changeLanguage("en");
    expect(
      screen.getByText(
        "· SpecLab Product · Background self-evolution: memory updated",
      ),
    ).toBeTruthy();
    view.unmount();

    await changeLanguage("zh");
    renderNotice(notice(), true);
    expect(screen.getByText("· 后台自进化：记忆已更新")).toBeTruthy();
  });

  it("falls back to stored content for unknown sidecars", async () => {
    await changeLanguage("zh");
    renderNotice(
      notice({
        system_notice: {
          kind: "future_notice",
          source_agent_id: "product",
          source_agent_display_name: "SpecLab Product",
          updated_targets: ["memory"],
        },
      }),
    );
    expect(screen.getByText("legacy fallback")).toBeTruthy();
  });

  it("falls back to stored content for malformed live sidecars", async () => {
    await changeLanguage("zh");
    renderNotice(
      notice({
        system_notice: {
          kind: "self_evolution_review",
          source_agent_id: null,
          source_agent_display_name: 123,
          updated_targets: ["memory"],
        } as unknown as NonNullable<Message["system_notice"]>,
      }),
    );

    expect(screen.getByText("legacy fallback")).toBeTruthy();
  });

  it("uses the stored operator name, the current participant ID and a main-line locator without bubble actions", async () => {
    await changeLanguage("zh");
    const item = notice({
      sender: conversation.participants[1]!,
      sender_type: "agent",
      content: "林 新建了[清单](/tasks/g?scope=n&node=n)",
      system_notice: { kind: "task_graph", actor: { type: "agent", id: "product" }, actor_display_name: "林", title: "清单" },
    });
    const {container} = renderNotice(item);
    const row = container.querySelector("#chat-message-notice-1.chat-bubble-system");
    expect(row).toHaveAttribute("data-message-id", item.id);
    expect(row?.textContent).toContain("林 新建了清单");
    expect(canReplyMessage(item)).toBe(false);
    fireEvent.contextMenu(row!);
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(screen.getByRole("button", {name: "查看林的名片"}));
    expect(await screen.findByRole("dialog", {name: /Renamed Product/})).toBeVisible();
  });

  it("does not infer an operator from a legacy name or add a sender prefix in the sidebar", () => {
    const item = notice({system_notice:{kind:"task_graph"}, content:"Renamed Product：[清单](/tasks/g?scope=n&node=n)"});
    renderNotice(item);
    expect(document.querySelector(".chat-system-actor-chip")).toBeNull();
    expect(conversationPreview({...conversation, last_message_preview: item.content, last_message_sender_name:"PA",
      last_message_system_notice:item.system_notice}, i18n.t)).toBe("Renamed Product：清单");
  });

  it("hides raw actor IDs in task_graph notices and opens a profile card on actor or mention click", async () => {
    await changeLanguage("zh");
    const richConversation: Conversation = {
      ...conversation,
      participants: [
        { type: "user", id: "u_5mguhd", user_id: "u_5mguhd", display_name: "Test User" },
        { type: "agent", id: "pa_75ec7e281fe6", user_id: "u_pa", display_name: "PA · 个人助手", role: "personal" },
      ],
    };
    const view = render(
      <MemoryRouter>
        {pane(richConversation, {
          messages: [
            notice({
              id: "task-notice-1",
              content:
                'Test User \\(u\\_5mguhd\\)：[起草速查表](/tasks/tg_1?scope=n1&node=n1)，待办。<mention type="user" target_id="u_pa"/>',
              system_notice: {
                kind: "task_graph",
                actor: { type: "user", id: "u_5mguhd" },
                graph_id: "tg_1",
                node_id: "n1",
                scope_id: "n1",
              },
            }),
          ],
          selfUserId: "u_5mguhd",
        })}
      </MemoryRouter>,
    );

    const sysText = view.container.querySelector(".chat-bubble-system")?.textContent ?? "";
    expect(sysText).not.toContain("u_5mguhd");
    expect(sysText).not.toContain("pa_75ec7e281fe6");

    // Click operator name -> opens unified self identity card without leaking raw user_id
    await userEvent.click(screen.getByRole("button", { name: "查看Test User的名片" }));
    const userDialog = await screen.findByRole("dialog", { name: /Test User/ });
    expect(userDialog.textContent).toContain("本人");
    expect(userDialog.textContent).not.toContain("u_5mguhd");

    // Click @mention chip -> switches to PA identity card without leaking raw agent_id
    await userEvent.click(screen.getByText("@PA · 个人助手"));
    const agentDialog = await screen.findByRole("dialog", { name: /PA · 个人助手/ });
    expect(agentDialog.textContent).not.toContain("pa_75ec7e281fe6");
  });

  it("renders event_source_alert with a clickable in-app SPA link and clean sidebar preview", async () => {
    await changeLanguage("zh");
    const alertContent =
      '外部事件源「Nano 仓库新增 GitHub Issue」运行异常（gh exited with code 1: Post "https://api.github.com/graphql": EOF）。请前往[事件源设置页](/settings/agents/nano-manager?view=events)检查或重试。';
    const item = notice({
      id: "event-alert-1",
      content: alertContent,
      system_notice: {
        kind: "event_source_alert",
        source_id: "src-1",
        agent_id: "nano-manager",
        runtime_state: "error",
        error_code: "plugin_crashed",
        settings_url: "/settings/agents/nano-manager?view=events",
      },
    });

    const router = createMemoryRouter(
      [
        {
          path: "/chat/group-1",
          element: pane(conversation, { messages: [item], isDirectChat: true, selfUserId: "user-1" }),
        },
        {
          path: "/settings/agents/:agentId",
          element: <div data-testid="agent-events-destination">Agent Events Destination</div>,
        },
      ],
      { initialEntries: ["/chat/group-1"] },
    );

    render(<RouterProvider router={router} />);

    const link = screen.getByRole("link", { name: "事件源设置页" });
    expect(link).toHaveAttribute("href", "/settings/agents/nano-manager?view=events");
    expect(link).not.toHaveAttribute("target", "_blank");

    await userEvent.click(link);
    expect(await screen.findByTestId("agent-events-destination")).toBeVisible();
    expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
      "/settings/agents/nano-manager?view=events",
    );

    // Sidebar preview unwraps the in-app Markdown link without leaking raw brackets or path.
    expect(
      conversationPreview(
        {
          ...conversation,
          type: "direct",
          last_message_preview: alertContent,
          last_message_system_notice: item.system_notice,
        },
        i18n.t,
      ),
    ).toBe(
      '外部事件源「Nano 仓库新增 GitHub Issue」运行异常（gh exited with code 1: Post "https://api.github.com/graphql": EOF）。请前往事件源设置页检查或重试。',
    );
  });
});

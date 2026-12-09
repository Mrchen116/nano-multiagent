import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router-dom";
import remarkGfm from "remark-gfm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../desktop/desktop-context";
import { DesktopRouteAttentionLayout } from "../../desktop/use-desktop-unsaved-form";
import { useAuthStore } from "../auth/auth-store";
import { AttachmentPreviewModal } from "../chat/attachments/attachment-preview-modal";
import { serializeMessageBody } from "../chat/components/message-content-policy";
import { MessageImage, protectedResourceUrl } from "../chat/components/message-image";
import { MessagePane } from "../chat/components/message-pane";
import { Link as OpenUiLink } from "../chat/interactive/open-intelligent-ui/components/text";
import { inline as openUiInline } from "../chat/interactive/open-intelligent-ui/components/markdown";
import { linkUrl, webUrl } from "../chat/interactive/open-intelligent-ui/components/style";
import { remarkStripBareUrlTrailingPunctuation } from "./in-app-im-link";
import { TaskGraphLink } from "../tasks/task-graph-link";
import type { Message } from "../chat/chat-types";

const openDesktopExternalMock = vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve());
const reportDesktopAttentionMock = vi.fn<(...args: unknown[]) => Promise<Record<string, unknown>>>(() => Promise.resolve({}));

vi.mock("../../desktop/desktop-api", () => ({
  openDesktopExternal: (...args: unknown[]) => openDesktopExternalMock(...args),
  reportDesktopAttention: (...args: unknown[]) => reportDesktopAttentionMock(...args),
}));

function makeDesktopBoot(platform: "darwin-arm64" | "win32-x64") {
  return {
    imOrigin: "https://im.nanoim.win",
    contextEpoch: 1,
    platform,
    seedReady: true,
    seedError: null,
    hostLogPath: "/tmp/crewden.log",
    pendingServerSwitch: null,
    deepLinkError: null,
    hasStoredSession: true,
    cachedUser: null,
  };
}

function LocationProbe() {
  const loc = useLocation();
  return (
    <div data-testid="loc">
      {loc.pathname}
      {loc.search}
      {loc.state && typeof loc.state === "object" && "sourceReturnUrl" in loc.state
        ? `|return=${String((loc.state as { sourceReturnUrl?: string }).sourceReturnUrl)}`
        : ""}
    </div>
  );
}

describe("bugfix-911 M1 integration: Web & Desktop (macOS/Windows) in-app IM links", () => {
  beforeEach(() => {
    openDesktopExternalMock.mockClear();
    reportDesktopAttentionMock.mockClear();
    useAuthStore.setState({
      user: {
        id: "user-1",
        username: "tester",
        display_name: "Tester",
        owner_id: "owner-1",
        role: "member",
      } as never,
      accessToken: "test-token",
    });
  });

  afterEach(() => {
    setDesktopBootContextForTest(null);
    vi.restoreAllMocks();
  });

  it.each(["darwin-arm64", "win32-x64"] as const)(
    "navigates Desktop (%s) in-app routes via React Router, preserves public href, and forwards modifiers/non-app paths externally",
    async (platform) => {
      setDesktopBootContextForTest(makeDesktopBoot(platform));
      const queryClient = new QueryClient();
      const router = createMemoryRouter(
        [
          {
            element: <DesktopRouteAttentionLayout />,
            children: [
              {
                path: "/chat/pa",
                element: (
                  <div>
                    <LocationProbe />
                    <TaskGraphLink href="https://im.nanoim.win/chat/c_a3lezz">
                      https://im.nanoim.win/chat/c_a3lezz
                    </TaskGraphLink>
                    <TaskGraphLink href="https://im.nanoim.win/settings/agents/family-health-assistant">
                      https://im.nanoim.win/settings/agents/family-health-assistant
                    </TaskGraphLink>
                    <TaskGraphLink href="https://im.nanoim.win/chat/c_hist?message_id=m_99">
                      原话
                    </TaskGraphLink>
                    <a href="/about">关于我们</a>
                    <a href="https://other-im.example.com/chat/c_other">外站IM</a>
                    <a href="https://im.nanoim.win/settings/nodes/node-1/agents/new">新建节点助手</a>
                  </div>
                ),
              },
              { path: "/chat/:id", element: <LocationProbe /> },
              { path: "/settings/agents/:id", element: <LocationProbe /> },
              { path: "/settings/nodes/:nodeId/agents/new", element: <LocationProbe /> },
            ],
          },
        ],
        { initialEntries: ["/chat/pa"] },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // Bare URL starts with fallback label and keeps canonical public href (not loopback).
      const chatLink = screen.getByRole("link", { name: "Open chat" });
      expect(chatLink).toHaveAttribute("href", "https://im.nanoim.win/chat/c_a3lezz");
      expect(chatLink).toHaveAttribute("title", "https://im.nanoim.win/chat/c_a3lezz");
      expect(chatLink).toHaveAttribute("data-im-bare-url", "https://im.nanoim.win/chat/c_a3lezz");

      // Hydrating real production React Query cache keys updates friendly labels without refetching.
      act(() => {
        queryClient.setQueryData(["chat", "conversations"], [
          { id: "c_a3lezz", title: "家庭健康助手" },
        ]);
        queryClient.setQueryData(["contacts", "user-1"], [
          { id: "contact-1", agent_id: "family-health-assistant", display_name: "家庭健康助手" },
        ]);
      });

      await waitFor(() => {
        expect(screen.getByRole("link", { name: "家庭健康助手" })).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "家庭健康助手 · Settings" })).toBeInTheDocument();
      });

      // Modifier click (Cmd on macOS / Ctrl on Windows) is NOT hijacked by in-app SPA router.
      const modifier = platform === "darwin-arm64" ? { metaKey: true } : { ctrlKey: true };
      fireEvent.click(screen.getByRole("link", { name: "家庭健康助手" }), modifier);
      expect(screen.getByTestId("loc")).toHaveTextContent("/chat/pa");
      expect(openDesktopExternalMock).not.toHaveBeenCalled();

      // Relative non-app path `/about` is rebased onto `imOrigin` and sent to OS browser.
      fireEvent.click(screen.getByRole("link", { name: "关于我们" }));
      expect(openDesktopExternalMock).toHaveBeenCalledWith("https://im.nanoim.win/about");
      openDesktopExternalMock.mockClear();

      // Cross-server IM link opens externally without switching servers.
      fireEvent.click(screen.getByRole("link", { name: "外站IM" }));
      expect(openDesktopExternalMock).toHaveBeenCalledWith("https://other-im.example.com/chat/c_other");
      openDesktopExternalMock.mockClear();

      // Unhandled plain anchor for known route `/settings/nodes/node-1/agents/new` navigates in-app via DesktopRouteAttentionLayout.
      fireEvent.click(screen.getByRole("link", { name: "新建节点助手" }));
      await waitFor(() => {
        expect(screen.getByTestId("loc")).toHaveTextContent("/settings/nodes/node-1/agents/new");
      });
      expect(openDesktopExternalMock).not.toHaveBeenCalled();
    },
  );

  it("renders agent and human bare current-IM links cleanly, preserves sourceReturnUrl and real copy URL", async () => {
    setDesktopBootContextForTest(makeDesktopBoot("darwin-arm64"));
    const queryClient = new QueryClient();
    queryClient.setQueryData(["chat", "conversations"], [{ id: "c_a3lezz", title: "家庭健康助手" }]);
    queryClient.setQueryData(["contacts", "user-1"], [
      { id: "c1", agent_id: "family-health-assistant", display_name: "家庭健康助手" },
    ]);

    const agentMessage: Message = {
      id: "m-agent",
      conversation_id: "c-pa",
      sender: { type: "agent", id: "pa", display_name: "Personal Agent" },
      content: [
        "- 聊天：https://im.nanoim.win/chat/c_a3lezz。",
        "- 设置：https://im.nanoim.win/settings/agents/family-health-assistant",
        "参考（[原话](https://im.nanoim.win/chat/c_hist?message_id=m_42)）和 `https://im.nanoim.win/chat/c_a3lezz`",
      ].join("\n"),
      created_at: "2026-12-09T10:00:00Z",
      delivery_status: "completed",
    } as Message;

    const humanMessage: Message = {
      id: "m-human",
      conversation_id: "c-pa",
      sender: { type: "user", id: "user-1", display_name: "Tester" },
      content: "看看这个：https://im.nanoim.win/chat/c_a3lezz。",
      created_at: "2026-12-09T10:01:00Z",
      delivery_status: "sent",
    } as Message;

    const router = createMemoryRouter(
      [
        {
          path: "/chat/c-pa",
          element: (
            <div>
              <LocationProbe />
              <MessagePane
                conversation={{
                  id: "c-pa",
                  type: "direct",
                  title: "Personal Agent",
                  participants: [],
                } as never}
                messages={[agentMessage, humanMessage]}
                selfUserId="user-1"
                mentionCandidates={[]}
                onSend={vi.fn()}
              />
            </div>
          ),
        },
        { path: "/chat/:id", element: <LocationProbe /> },
      ],
      { initialEntries: ["/chat/c-pa"] },
    );

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    // Trailing CJK punctuation is stripped from bare URLs on both agent and human messages.
    const friendlyChatLinks = screen.getAllByRole("link", { name: "家庭健康助手" });
    expect(friendlyChatLinks.length).toBe(2);
    for (const el of friendlyChatLinks) {
      expect(el).toHaveAttribute("href", "https://im.nanoim.win/chat/c_a3lezz");
      expect(el).not.toHaveAttribute("target", "_blank");
    }

    // Named in-app link keeps original label and has NO external arrow indicator.
    const sourceLink = screen.getByRole("link", { name: "原话" });
    expect(sourceLink).toHaveAttribute("href", "https://im.nanoim.win/chat/c_hist?message_id=m_42");
    expect(sourceLink.querySelector(".im-md-link-indicator")).toBeNull();

    // Inline code remains untouched.
    expect(container.querySelector("code")?.textContent).toBe("https://im.nanoim.win/chat/c_a3lezz");

    // Whole-message copy restores real canonical URLs without 127.0.0.1 leakage.
    const agentBody = container.querySelector('[data-history-message="m-agent"]') as HTMLElement;
    const copied = serializeMessageBody(agentBody);
    expect(copied).toContain("https://im.nanoim.win/chat/c_a3lezz");
    expect(copied).toContain("https://im.nanoim.win/settings/agents/family-health-assistant");
    expect(copied).toContain("原话 (https://im.nanoim.win/chat/c_hist?message_id=m_42)");
    expect(copied).not.toContain("127.0.0.1");

    // Clicking named source link navigates in-app with sourceReturnUrl preserved.
    fireEvent.click(sourceLink);
    await waitFor(() => {
      expect(screen.getByTestId("loc")).toHaveTextContent("/chat/c_hist?message_id=m_42|return=/chat/c-pa");
    });
  });

  it("normalizes Desktop imOrigin protected media to loopback absolute URL and handles invalidation without throwing", async () => {
    setDesktopBootContextForTest(makeDesktopBoot("darwin-arm64"));
    const normalized = protectedResourceUrl(
      "https://im.nanoim.win/im/v1/conversations/c_1/images/img_1",
    );
    expect(normalized).toBe(`${window.location.origin}/im/v1/conversations/c_1/images/img_1`);
    expect(
      protectedResourceUrl("https://evil.example.com/im/v1/conversations/c_1/images/img_1"),
    ).toBeNull();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Blob(["ok"], { type: "image/png" }), { status: 200 }),
    );
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:test-img");
    URL.revokeObjectURL = vi.fn();

    try {
      render(
        <MessageImage
          src="https://im.nanoim.win/im/v1/conversations/c_1/images/img_1"
          alt="chart"
        />,
      );
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
      expect(() => {
        window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "c_1" }));
      }).not.toThrow();
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("proxies Desktop imOrigin same-origin attachment preview and closes modal on in-app link click", async () => {
    setDesktopBootContextForTest(makeDesktopBoot("win32-x64"));
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("查看 [助手设置](https://im.nanoim.win/settings/agents/a1)", {
        status: 200,
        headers: { "Content-Type": "text/markdown" },
      }),
    );
    const onOpenChange = vi.fn();

    const router = createMemoryRouter(
      [
        {
          path: "/chat/c1",
          element: (
            <div>
              <LocationProbe />
              <AttachmentPreviewModal
                open
                onOpenChange={onOpenChange}
                href="https://im.nanoim.win/files/notes.md"
                fileName="notes.md"
                kind="markdown"
              />
            </div>
          ),
        },
        { path: "/settings/agents/:id", element: <LocationProbe /> },
      ],
      { initialEntries: ["/chat/c1"] },
    );

    render(<RouterProvider router={router} />);

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "助手设置" })).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      `${window.location.origin}/files/notes.md`,
      expect.any(Object),
    );

    fireEvent.click(screen.getByRole("link", { name: "助手设置" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => {
      expect(screen.getByTestId("loc")).toHaveTextContent("/settings/agents/a1");
    });
  });

  it("keeps open-intelligent-ui webUrl strict for images while linkUrl permits safe relative paths and default no-provider links stay native", () => {
    expect(webUrl("/im/v1/conversations/c1/images/i1")).toBeNull();
    expect(webUrl("https://example.com/pic.png")).toBe("https://example.com/pic.png");
    expect(linkUrl("/chat/c_1")).toBe("/chat/c_1");
    expect(linkUrl("//evil.example.com/x")).toBeNull();
    expect(linkUrl("javascript:alert(1)")).toBeNull();

    // Without InteractiveLinkContext provider (iOS WKWebView bundle), links keep native target="_blank".
    const { container } = render(
      <div>
        {openUiInline("[打开](/chat/c_1)")}
        <OpenUiLink.component
          props={{ text: "任务", url: "/tasks/tg_1" }}
          renderNode={() => null}
        />
      </div>,
    );
    const links = container.querySelectorAll("a.iui-link");
    expect(links.length).toBe(2);
    expect(links[0]).toHaveAttribute("href", "/chat/c_1");
    expect(links[0]).toHaveAttribute("target", "_blank");
    expect(links[1]).toHaveAttribute("href", "/tasks/tg_1");
    expect(links[1]).toHaveAttribute("target", "_blank");
  });

  it("strips trailing CJK punctuation and curly quotes from bare current-IM URLs in Task/Work ReactMarkdown", async () => {
    setDesktopBootContextForTest(makeDesktopBoot("darwin-arm64"));
    const queryClient = new QueryClient();
    queryClient.setQueryData(["chat", "conversations"], [{ id: "c_a3lezz", title: "家庭健康助手" }]);

    const router = createMemoryRouter(
      [
        {
          path: "/tasks/tg_1",
          element: (
            <div>
              <LocationProbe />
              <ReactMarkdown
                remarkPlugins={[remarkGfm, remarkStripBareUrlTrailingPunctuation]}
                components={{ a: TaskGraphLink }}
              >
                {"原会话：https://im.nanoim.win/chat/c_a3lezz。详情见“https://im.nanoim.win/chat/c_a3lezz”"}
              </ReactMarkdown>
            </div>
          ),
        },
        { path: "/chat/:id", element: <LocationProbe /> },
      ],
      { initialEntries: ["/tasks/tg_1"] },
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const links = screen.getAllByRole("link", { name: "家庭健康助手" });
    expect(links).toHaveLength(2);
    for (const el of links) {
      expect(el).toHaveAttribute("href", "https://im.nanoim.win/chat/c_a3lezz");
    }
    fireEvent.click(links[0]!);
    await waitFor(() => {
      expect(screen.getByTestId("loc")).toHaveTextContent("/chat/c_a3lezz");
    });
  });
});

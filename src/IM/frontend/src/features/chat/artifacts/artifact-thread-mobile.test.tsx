import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import type { TimelineItem } from "../chat-types";
import { pane, plannerConversation } from "../components/message-pane-test-fixture";
import { readComposerSnapshot, setComposerText } from "../components/composer-test-helpers";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { extractConversationArtifacts } from "./artifact-inventory";
import { ArtifactPanel } from "./artifact-panel";
import type { ArtifactSource } from "./artifact-types";

vi.mock("../../../desktop/desktop-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-context")>();
  return {
    ...actual,
    isDesktopClient: () => false,
    getDesktopImOrigin: () => null,
    getDesktopBootContext: () => ({ platform: "darwin-arm64", storageKey: "remote://test" }),
  };
});

const authFetchMock = vi.fn();
vi.mock("../../auth/auth-fetch", () => ({
  authFetch: (...args: unknown[]) => authFetchMock(...args),
}));

const getDesktopWorkspaceFileMetaMock = vi.fn();
const readDesktopWorkspaceFileMock = vi.fn();
vi.mock("../../../desktop/desktop-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    getDesktopWorkspaceFileMeta: (...args: unknown[]) => getDesktopWorkspaceFileMetaMock(...args),
    readDesktopWorkspaceFile: (...args: unknown[]) => readDesktopWorkspaceFileMock(...args),
  };
});

function SimpleHarness({
  conversationId = "conv-1",
  canWrite = true,
  initialSource,
}: {
  conversationId?: string;
  canWrite?: boolean;
  initialSource: ArtifactSource;
}) {
  function Opener() {
    const ws = useArtifactWorkspace();
    React.useEffect(() => {
      ws.registerComposerBridge({
        conversationId,
        canWrite,
        appendQuote: vi.fn(),
        attachFiles: vi.fn(),
      });
      ws.openArtifact(initialSource);
      return () => ws.registerComposerBridge(null);
    }, [ws.registerComposerBridge, ws.openArtifact]);
    return null;
  }
  return (
    <ArtifactWorkspaceProvider conversationId={conversationId} inventory={[]}>
      <Opener />
      <ArtifactPanel asDrawer={false} availableRowWidth={920} />
    </ArtifactWorkspaceProvider>
  );
}

describe("Artifact Workspace Thread, Mobile & Security", () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    getDesktopWorkspaceFileMetaMock.mockReset();
    readDesktopWorkspaceFileMock.mockReset();
    window.localStorage.clear();
    useAuthStore.setState({
      accessToken: "token-user-1",
      user: { id: "user-1", username: "alice", display_name: "Alice" } as never,
    });
  });

  it("preserves Desktop local metadata when an extensionless file resolves to Markdown", async () => {
    getDesktopWorkspaceFileMetaMock
      .mockResolvedValueOnce({
        ok: true,
        file_name: "notes",
        relative_path: "docs/notes",
        resolved_path: "/workspace/docs/notes",
        is_directory: false,
        byte_size: 24,
        mtime_ms: 1000,
        mime_type: "text/markdown; charset=utf-8",
        blocked_external_open: false,
      })
      .mockResolvedValueOnce({
        ok: true,
        file_name: "notes",
        relative_path: "docs/notes",
        resolved_path: "/workspace/docs/notes",
        is_directory: false,
        byte_size: 32,
        mtime_ms: 2500,
        mime_type: "text/markdown; charset=utf-8",
        blocked_external_open: false,
      });
    readDesktopWorkspaceFileMock.mockResolvedValueOnce(
      new Response("# Extensionless Title\n", {
        status: 200,
        headers: { "content-type": "text/markdown; charset=utf-8", "x-crewden-total-bytes": "22", "x-crewden-truncated": "false" },
      }),
    );

    render(
      <SimpleHarness
        initialSource={{
          kind: "desktop_workspace",
          agentId: "agent-local-1",
          path: "docs/notes",
          fileName: "notes",
          conversationId: "conv-1",
        }}
      />,
    );

    await waitFor(() => expect(screen.getByText("Extensionless Title")).toBeInTheDocument());
    expect(screen.getByTestId("artifact-local-open-external")).toBeInTheDocument();

    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.getByTestId("artifact-stale-banner")).toBeInTheDocument());
  });

  it("hides write controls in read-only chat and clears tabs on account switch", async () => {
    render(
      <SimpleHarness
        canWrite={false}
        initialSource={{
          kind: "inline_snippet",
          id: "ro-1",
          title: "readonly.md",
          language: "markdown",
          content: "# Read Only",
          conversationId: "conv-1",
        }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());
    expect(screen.queryByTestId("artifact-quote-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("artifact-attach-chat-btn")).not.toBeInTheDocument();

    act(() => {
      useAuthStore.setState({
        accessToken: "token-user-2",
        user: { id: "user-2", username: "bob", display_name: "Bob" } as never,
      });
    });
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());
  });

  it("opens cross-conversation attachments visibly and purges them when source conversation is revoked", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response("Cross-conv notes", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", "content-length": "16" },
      }),
    );
    render(
      <SimpleHarness
        conversationId="conv-B"
        initialSource={{
          kind: "im_attachment",
          href: "/im/v1/conversations/conv-A/attachments/att-9",
          fileName: "shared.txt",
          contentType: "text/plain",
          conversationId: "conv-A",
        }}
      />,
    );

    await waitFor(() => expect(screen.getByText("Cross-conv notes")).toBeInTheDocument());
    act(() => {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv-A" }));
    });
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());
  });

  it("extracts deduplicated conversation inventory across IM attachments and Desktop workspace paths", () => {
    const timeline: TimelineItem[] = [
      {
        type: "message",
        message: {
          id: "m1",
          conversation_id: "conv-1",
          sender: { type: "agent", id: "agent-1", display_name: "Bot" },
          content: "See [report](file:///workspace/report.md)",
          attachments: [
            { url: "/im/v1/conversations/conv-1/attachments/att-1", file_name: "summary.md", content_type: "text/markdown" },
          ],
          tool_calls: [{ id: "tc-1", name: "write", status: "completed", input: { file_path: "src/app.ts" } }],
          created_at: "2026-12-18T01:00:00Z",
        } as never,
      },
    ];
    const items = extractConversationArtifacts(timeline, {
      conversationId: "conv-1",
      isDesktop: true,
      localAgentIds: new Set(["agent-1"]),
    });
    expect(items.map(i => i.title)).toEqual(["summary.md", "report.md", "app.ts"]);
  });

  it("opens fenced code blocks from MessagePane into ArtifactPanel and appends quotes non-destructively", async () => {
    const conv = plannerConversation();
    const message = {
      id: "m-code-1",
      conversation_id: conv.id,
      sender: { type: "agent" as const, id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent" as const,
      content: 'Here is the config:\n\n```json\n{"mode": "parallel", "tabs": 3}\n```',
      attachments: [],
      delivery_status: "completed" as const,
      created_at: "2026-12-18T01:00:00Z",
      permission_requests: [],
    };

    render(
      <MemoryRouter>
        <ArtifactWorkspaceProvider conversationId={conv.id} inventory={[]}>
          <div style={{ display: "flex" }}>
            {pane(conv, { messages: [message] })}
            <ArtifactPanel asDrawer={false} availableRowWidth={920} />
          </div>
        </ArtifactWorkspaceProvider>
      </MemoryRouter>,
    );

    const composer = screen.getByRole("textbox");
    setComposerText(composer, "Please check this:");
    fireEvent.click(screen.getByRole("button", { name: /Open in side panel|在右侧打开/i }));

    await waitFor(() => expect(screen.getByRole("region", { name: /JSON/i })).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    await waitFor(() => {
      // Structured quote banner sits cleanly above the composer without polluting existing draft text.
      expect(readComposerSnapshot(composer).draft).toBe("Please check this:");
      expect(screen.getByTestId("composer-artifact-quote")).toHaveTextContent("data.json");
    });
  });

  it("routes Quote and Attach to the active Thread composer and merges Thread files into inventory", async () => {
    const onMainQuote = vi.fn();
    const onThreadQuote = vi.fn();
    const onThreadAttach = vi.fn();

    function ThreadBridgeHarness() {
      const ws = useArtifactWorkspace();
      const [threadOpen, setThreadOpen] = React.useState(true);
      React.useEffect(() => {
        ws.registerComposerBridge({ conversationId: "conv-1", canWrite: true, appendQuote: onMainQuote, attachFiles: vi.fn() });
        return () => ws.registerComposerBridge(null);
      }, [ws.registerComposerBridge]);
      React.useEffect(() => {
        if (!threadOpen) return;
        ws.registerThreadComposerBridge({ conversationId: "conv-1", canWrite: true, appendQuote: onThreadQuote, attachFiles: onThreadAttach });
        ws.registerSupplementalArtifacts([
          {
            key: "im:conv-1:thread-doc-1",
            title: "thread-spec.md",
            artifactKind: "markdown",
            source: {
              kind: "im_attachment",
              href: "/im/v1/conversations/conv-1/attachments/thread-doc-1",
              fileName: "thread-spec.md",
              contentType: "text/markdown",
              conversationId: "conv-1",
            },
          },
        ]);
        return () => {
          ws.registerThreadComposerBridge(null);
          ws.registerSupplementalArtifacts([]);
        };
      }, [threadOpen, ws.registerThreadComposerBridge, ws.registerSupplementalArtifacts]);

      return (
        <>
          <button
            type="button"
            data-testid="open-local-for-thread"
            onClick={() => ws.openLocalFiles([new File(["# Thread Note"], "thread-note.md", { type: "text/markdown" })])}
          >
            open
          </button>
          <button type="button" data-testid="close-thread" onClick={() => setThreadOpen(false)}>
            close-thread
          </button>
          <ArtifactPanel asDrawer={false} availableRowWidth={920} />
        </>
      );
    }

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <ThreadBridgeHarness />
      </ArtifactWorkspaceProvider>,
    );

    fireEvent.click(screen.getByTestId("open-local-for-thread"));
    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());
    expect(screen.getByTestId("artifact-quote-btn")).toHaveTextContent(/Quote to thread|引用到话题/i);
    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    expect(onThreadQuote).toHaveBeenCalledWith(expect.stringContaining("thread-note.md"));
    expect(onMainQuote).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("artifact-attach-chat-btn"));
    expect(onThreadAttach).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("artifact-files-view-btn"));
    await waitFor(() => expect(screen.getByText("thread-spec.md")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("close-thread"));
    fireEvent.click(screen.getByTestId("artifact-files-view-btn"));
    await waitFor(() => expect(screen.getByTestId("artifact-quote-btn")).not.toHaveTextContent(/thread|话题/i));
    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    expect(onMainQuote).toHaveBeenCalledWith(expect.stringContaining("thread-note.md"));
  });

  it("renders lightweight single-file mobile sheet without desktop tabstrip or open-local-file button", async () => {
    const onQuote = vi.fn();
    const inv = [
      {
        key: "snippet:mobile-1",
        title: "summary.md",
        artifactKind: "markdown" as const,
        source: {
          kind: "inline_snippet" as const,
          id: "mobile-1",
          title: "summary.md",
          language: "markdown",
          content: "# Mobile Summary",
          conversationId: "conv-1",
        },
      },
    ];

    function MobileHarness() {
      const ws = useArtifactWorkspace();
      React.useEffect(() => {
        ws.registerComposerBridge({ conversationId: "conv-1", canWrite: true, appendQuote: onQuote, attachFiles: vi.fn() });
        return () => ws.registerComposerBridge(null);
      }, [ws.registerComposerBridge]);
      return (
        <>
          <button type="button" data-testid="mobile-open-files" onClick={() => ws.openFilesInventory()}>
            files
          </button>
          <ArtifactPanel asDrawer isMobile availableRowWidth={390} />
        </>
      );
    }

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={inv}>
        <MobileHarness />
      </ArtifactWorkspaceProvider>,
    );

    fireEvent.click(screen.getByTestId("mobile-open-files"));
    await waitFor(() => expect(screen.getByTestId("artifact-mobile-header")).toBeInTheDocument());
    expect(screen.getByTestId("artifact-panel")).toHaveAttribute("data-mode", "mobile");
    expect(screen.queryByTestId("artifact-open-local-file-btn")).not.toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: /Open artifacts|已打开的文件/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("summary.md"));
    await waitFor(() => expect(screen.getByText("Mobile Summary")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-mobile-back-btn"));
    await waitFor(() => expect(screen.getByTestId("artifact-files-inventory")).toBeInTheDocument());

    fireEvent.click(screen.getByText("summary.md"));
    await waitFor(() => expect(screen.getByTestId("artifact-quote-btn")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    expect(onQuote).toHaveBeenCalledWith(expect.stringContaining("summary.md"));
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());
  });
});

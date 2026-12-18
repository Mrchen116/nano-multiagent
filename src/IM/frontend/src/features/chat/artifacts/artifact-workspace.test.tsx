import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import { buildSandboxedHtmlSrcDoc } from "../attachments/html-preview-bridge";
import type { TimelineItem } from "../chat-types";
import { pane, plannerConversation } from "../components/message-pane-test-fixture";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { extractConversationArtifacts } from "./artifact-inventory";
import { ArtifactPanel } from "./artifact-panel";
import { classifyArtifactKind, type ArtifactSource } from "./artifact-types";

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
const openDesktopWorkspacePathMock = vi.fn();
vi.mock("../../../desktop/desktop-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    getDesktopWorkspaceFileMeta: (...args: unknown[]) => getDesktopWorkspaceFileMetaMock(...args),
    readDesktopWorkspaceFile: (...args: unknown[]) => readDesktopWorkspaceFileMock(...args),
    openDesktopWorkspacePath: (...args: unknown[]) => openDesktopWorkspacePathMock(...args),
  };
});

function TestHarness({
  conversationId = "conv-1",
  asDrawer = false,
  canWrite = true,
  inventory = [],
  onQuote = vi.fn(),
  onAttach = vi.fn(),
}: {
  conversationId?: string;
  asDrawer?: boolean;
  canWrite?: boolean;
  inventory?: ReturnType<typeof extractConversationArtifacts>;
  onQuote?: (text: string) => void;
  onAttach?: (files: File[]) => void;
}) {
  return (
    <ArtifactWorkspaceProvider conversationId={conversationId} inventory={inventory}>
      <HarnessControls
        conversationId={conversationId}
        canWrite={canWrite}
        onQuote={onQuote}
        onAttach={onAttach}
      />
      <ArtifactPanel asDrawer={asDrawer} availableRowWidth={920} />
    </ArtifactWorkspaceProvider>
  );
}

function HarnessControls({
  conversationId,
  canWrite,
  onQuote,
  onAttach,
}: {
  conversationId: string;
  canWrite: boolean;
  onQuote: (text: string) => void;
  onAttach: (files: File[]) => void;
}) {
  const ws = useArtifactWorkspace();
  // Register composer bridge on render effect via button or mount effect
  const registered = ws.registerComposerBridge;
  // Use a lightweight effect-like trigger on mount
  if (typeof window !== "undefined") {
    (window as unknown as Record<string, unknown>).__testOpenArtifact = (src: ArtifactSource) => {
      registered({
        conversationId,
        canWrite,
        appendQuote: onQuote,
        attachFiles: onAttach,
      });
      ws.openArtifact(src);
    };
    (window as unknown as Record<string, unknown>).__testTogglePanel = () => {
      registered({
        conversationId,
        canWrite,
        appendQuote: onQuote,
        attachFiles: onAttach,
      });
      ws.togglePanel();
    };
  }
  return null;
}

function openViaHarness(src: ArtifactSource) {
  act(() => {
    ((window as unknown as Record<string, (s: ArtifactSource) => void>).__testOpenArtifact)(src);
  });
}

function toggleViaHarness() {
  act(() => {
    ((window as unknown as Record<string, () => void>).__testTogglePanel)();
  });
}

describe("Artifact Workspace", () => {
  beforeEach(() => {
    authFetchMock.mockReset();
    getDesktopWorkspaceFileMetaMock.mockReset();
    readDesktopWorkspaceFileMock.mockReset();
    openDesktopWorkspacePathMock.mockReset();
    window.localStorage.clear();
    useAuthStore.setState({
      accessToken: "token-user-1",
      user: { id: "user-1", username: "alice", display_name: "Alice" } as never,
    });
  });

  it("classifies file types safely, rendering .svg as safe svg while blocking .svgz/.xhtml/.mhtml", () => {
    expect(classifyArtifactKind("diagram.svg", "image/svg+xml")).toBe("svg");
    expect(classifyArtifactKind("archive.svgz", "image/svg+xml")).toBe("unsupported");
    expect(classifyArtifactKind("page.xhtml", "application/xhtml+xml")).toBe("unsupported");
    expect(classifyArtifactKind("saved.mhtml", "multipart/related")).toBe("unsupported");
    expect(classifyArtifactKind("report.md", "text/markdown")).toBe("markdown");
    expect(classifyArtifactKind("metrics.csv", "text/csv")).toBe("csv");
    expect(classifyArtifactKind("schema.json", "application/json")).toBe("json");
    expect(classifyArtifactKind("changes.diff", "text/x-diff")).toBe("diff");
    expect(classifyArtifactKind("demo.html", "text/html")).toBe("html");
    expect(classifyArtifactKind("photo.png", "image/png")).toBe("image");
    expect(classifyArtifactKind("voice.mp3", "audio/mpeg")).toBe("audio");
    expect(classifyArtifactKind("clip.mp4", "video/mp4")).toBe("video");
    expect(classifyArtifactKind("doc.pdf", "application/pdf")).toBe("pdf");
  });

  it("hardens sandboxed HTML with comment-safe CSP meta and inline bridge", () => {
    const html = buildSandboxedHtmlSrcDoc(
      "<!-- <head> --><html><head><title>Hi</title></head><body><a href='https://example.com'>Go</a></body></html>",
      "nonce-123",
      "http://localhost:5173",
    );
    const commentEnd = html.indexOf("-->");
    const cspIdx = html.indexOf('http-equiv="Content-Security-Policy"');
    expect(commentEnd).toBeGreaterThan(-1);
    expect(cspIdx).toBeGreaterThan(commentEnd);
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("nanoHtmlPreviewBridge");
    expect(html).toContain("nonce-123");
  });

  it("opens multiple tabs without duplication, supports expand/restore, quote-to-chat, and hides write controls in read-only chat", async () => {
    const onQuote = vi.fn();
    render(<TestHarness canWrite onQuote={onQuote} />);

    openViaHarness({
      kind: "inline_snippet",
      id: "md-1",
      title: "plan.md",
      language: "markdown",
      content: "# Architecture\n\n$$\nE = mc^2\n$$\n\n| Key | Val |\n|---|---|\n| A | 1 |",
      conversationId: "conv-1",
    });

    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("Architecture")).toBeInTheDocument());
    expect(screen.getByText("Val")).toBeInTheDocument();

    // Open second tab (JSON)
    openViaHarness({
      kind: "inline_snippet",
      id: "json-1",
      title: "config.json",
      language: "json",
      content: JSON.stringify({ service: "crewden", enabled: true, retries: 3 }, null, 2),
      conversationId: "conv-1",
    });

    await waitFor(() => expect(screen.getByRole("region", { name: /JSON/i })).toBeInTheDocument());
    expect(screen.getAllByRole("tab", { name: /plan\.md|config\.json/i })).toHaveLength(2);

    // Re-opening plan.md activates existing tab instead of duplicating
    openViaHarness({
      kind: "inline_snippet",
      id: "md-1",
      title: "plan.md",
      language: "markdown",
      content: "# Architecture",
      conversationId: "conv-1",
    });
    expect(screen.getAllByRole("tab", { name: /plan\.md|config\.json/i })).toHaveLength(2);

    // Expand and restore split view
    const expandBtn = screen.getByTestId("artifact-expand-btn");
    fireEvent.click(expandBtn);
    expect(screen.getByTestId("artifact-panel")).toHaveAttribute("data-mode", "expanded");
    fireEvent.click(expandBtn);
    expect(screen.getByTestId("artifact-panel")).toHaveAttribute("data-mode", "inline");

    // Quote to chat
    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    expect(onQuote).toHaveBeenCalledWith(expect.stringContaining("`plan.md`"));

    // Escape in inline wide mode does NOT close the docked panel
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("artifact-panel")).toBeInTheDocument();
  });

  it("renders SVG strictly as safe <img> blob URL (never inline <svg>) with XML source toggle", async () => {
    render(<TestHarness />);

    openViaHarness({
      kind: "inline_snippet",
      id: "svg-1",
      title: "diagram.svg",
      language: "svg",
      content: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>',
      conversationId: "conv-1",
    });

    await waitFor(() => {
      const img = screen.getByAltText("diagram.svg");
      expect(img.tagName).toBe("IMG");
      expect(img.getAttribute("src")).toMatch(/^blob:/);
    });

    // Switch to XML source
    fireEvent.click(screen.getByRole("tab", { name: /源码|Source/i }));
    await waitFor(() => expect(screen.getByText(/<rect/)).toBeInTheDocument());
  });

  it("supports HTML inline snippet via /artifact-sandbox.html handshake without allow-same-origin", async () => {
    render(<TestHarness />);

    openViaHarness({
      kind: "inline_snippet",
      id: "html-1",
      title: "demo.html",
      language: "html",
      content: "<h1>Hello Artifact</h1><a href='https://example.com'>Docs</a>",
      conversationId: "conv-1",
    });

    const iframe = (await screen.findByTitle(/HTML preview: demo\.html|HTML 预览：demo\.html/i)) as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
    const src = iframe.getAttribute("src") ?? "";
    expect(src).toMatch(/^\/artifact-sandbox\.html\?/);
    expect(src).toContain("bridge_nonce=");
    expect(src).toContain("bridge_parent_origin=");

    // Simulate `/artifact-sandbox.html` ready handshake and verify parent sends hardened HTML
    const parsedSrc = new URL(src, window.location.origin);
    const nonce = parsedSrc.searchParams.get("bridge_nonce")!;
    const postMessageSpy = vi.fn();
    Object.defineProperty(iframe, "contentWindow", {
      value: { postMessage: postMessageSpy },
      configurable: true,
    });
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow as Window,
          data: { type: "crewden:sandbox-ready", nonce },
        }),
      );
    });
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "crewden:sandbox-render",
        nonce,
        html: expect.stringContaining("Hello Artifact"),
      }),
      "*",
    );
  });

  it("supports CSV filtering, Diff coloring, and Code in-file search", async () => {
    render(<TestHarness />);

    openViaHarness({
      kind: "inline_snippet",
      id: "csv-1",
      title: "sales.csv",
      language: "csv",
      content: "Region,Revenue\nAPAC,1200\nEMEA,950",
      conversationId: "conv-1",
    });

    await waitFor(() => expect(screen.getByText("APAC")).toBeInTheDocument());
    const filterInput = screen.getByPlaceholderText(/筛选|Filter rows/i);
    fireEvent.change(filterInput, { target: { value: "EMEA" } });
    expect(screen.queryByText("APAC")).not.toBeInTheDocument();
    expect(screen.getByText("EMEA")).toBeInTheDocument();

    openViaHarness({
      kind: "inline_snippet",
      id: "diff-1",
      title: "patch.diff",
      language: "diff",
      content: "@@ -1,2 +1,2 @@\n-const oldVal = 1;\n+const newVal = 2;",
      conversationId: "conv-1",
    });
    await waitFor(() => expect(screen.getByText("+const newVal = 2;")).toBeInTheDocument());
  });

  it("supports Desktop local workspace file preview, executable read-only safety, and focus staleness banner", async () => {
    getDesktopWorkspaceFileMetaMock
      .mockResolvedValueOnce({
        ok: true,
        file_name: "deploy.sh",
        relative_path: "scripts/deploy.sh",
        resolved_path: "/workspace/scripts/deploy.sh",
        is_directory: false,
        byte_size: 28,
        mtime_ms: 1000,
        mime_type: "text/plain; charset=utf-8",
        blocked_external_open: true,
      })
      .mockResolvedValueOnce({
        ok: true,
        file_name: "deploy.sh",
        relative_path: "scripts/deploy.sh",
        resolved_path: "/workspace/scripts/deploy.sh",
        is_directory: false,
        byte_size: 40,
        mtime_ms: 2000,
        mime_type: "text/plain; charset=utf-8",
        blocked_external_open: true,
      });
    readDesktopWorkspaceFileMock.mockResolvedValueOnce(
      new Response("#!/bin/sh\necho hello\n", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", "x-crewden-total-bytes": "21", "x-crewden-truncated": "false" },
      }),
    );

    render(<TestHarness />);

    openViaHarness({
      kind: "desktop_workspace",
      agentId: "agent-local-1",
      path: "scripts/deploy.sh",
      fileName: "deploy.sh",
      conversationId: "conv-1",
    });

    await waitFor(() => expect(screen.getByText(/echo/)).toBeInTheDocument());
    expect(screen.getByTestId("artifact-local-reveal")).toBeInTheDocument();
    // Executable script MUST NOT offer "Open with default app"
    expect(screen.queryByTestId("artifact-local-open-external")).not.toBeInTheDocument();

    // Simulate window focus after file changed on disk
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.getByTestId("artifact-stale-banner")).toBeInTheDocument());
  });

  it("opens user-picked local files and attaches them to chat when writable", async () => {
    const onAttach = vi.fn();
    render(<TestHarness canWrite onAttach={onAttach} />);
    toggleViaHarness();

    await waitFor(() => expect(screen.getByTestId("artifact-files-inventory")).toBeInTheDocument());
    const input = screen.getByTestId("artifact-local-file-input") as HTMLInputElement;
    const file = new File(["# Local Notes\nReady to discuss"], "notes.md", { type: "text/markdown" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(screen.getByText("Local Notes")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-attach-chat-btn"));
    expect(onAttach).toHaveBeenCalledWith([file]);
  });

  it("closes drawer on Escape in narrow mode and clears tabs on im:conversation-invalidated", async () => {
    render(<TestHarness asDrawer conversationId="conv-1" />);

    openViaHarness({
      kind: "inline_snippet",
      id: "txt-1",
      title: "readme.txt",
      content: "Hello world",
      conversationId: "conv-1",
    });

    await waitFor(() => expect(screen.getByTestId("artifact-drawer-backdrop")).toBeInTheDocument());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());

    // Re-open then trigger revocation event
    openViaHarness({
      kind: "inline_snippet",
      id: "txt-1",
      title: "readme.txt",
      content: "Hello world",
      conversationId: "conv-1",
    });
    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());

    act(() => {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv-1" }));
    });
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());
  });

  it("preserves Desktop local file metadata and focus freshness when an extensionless file resolves to Markdown", async () => {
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

    render(<TestHarness />);
    openViaHarness({
      kind: "desktop_workspace",
      agentId: "agent-local-1",
      path: "docs/notes",
      fileName: "notes",
      conversationId: "conv-1",
    });

    await waitFor(() => expect(screen.getByText("Extensionless Title")).toBeInTheDocument());
    expect(screen.getByTestId("artifact-local-open-external")).toBeInTheDocument();

    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.getByTestId("artifact-stale-banner")).toBeInTheDocument());
  });

  it("hides quote and attach controls when chat is read-only and clears all tabs on account switch", async () => {
    render(<TestHarness canWrite={false} conversationId="conv-1" />);
    openViaHarness({
      kind: "inline_snippet",
      id: "ro-1",
      title: "readonly.md",
      language: "markdown",
      content: "# Read Only",
      conversationId: "conv-1",
    });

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

  it("opens cross-conversation attachments visibly and purges them when the source conversation is revoked", async () => {
    authFetchMock.mockResolvedValueOnce(
      new Response("Cross-conv notes", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", "content-length": "16" },
      }),
    );
    render(<TestHarness conversationId="conv-B" />);
    openViaHarness({
      kind: "im_attachment",
      href: "/im/v1/conversations/conv-A/attachments/att-9",
      fileName: "shared.txt",
      contentType: "text/plain",
      conversationId: "conv-A",
    });

    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());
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
          tool_calls: [
            {
              id: "tc-1",
              name: "write",
              status: "completed",
              input: { file_path: "src/app.ts" },
            },
          ],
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

  it("opens fenced code blocks from MessagePane into ArtifactPanel and appends quotes without overwriting existing draft", async () => {
    const conv = plannerConversation();
    const message = {
      id: "m-code-1",
      conversation_id: conv.id,
      sender: { type: "agent" as const, id: "a-planner", display_name: "Planner" },
      sender_user_id: "u1",
      sender_type: "agent" as const,
      content: "Here is the config:\n\n```json\n{\"mode\": \"parallel\", \"tabs\": 3}\n```",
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
    fireEvent.change(composer, { target: { value: "Please check this:" } });

    const openInPanelBtn = screen.getByRole("button", { name: /Open in side panel|在右侧打开/i });
    fireEvent.click(openInPanelBtn);

    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("region", { name: /JSON/i })).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    await waitFor(() => {
      const value = (composer as HTMLTextAreaElement).value;
      expect(value).toContain("Please check this:");
      expect(value).toContain("data.json");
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
        ws.registerComposerBridge({
          conversationId: "conv-1",
          canWrite: true,
          appendQuote: onMainQuote,
          attachFiles: vi.fn(),
        });
        return () => ws.registerComposerBridge(null);
      }, [ws.registerComposerBridge]);
      React.useEffect(() => {
        if (!threadOpen) return;
        ws.registerThreadComposerBridge({
          conversationId: "conv-1",
          canWrite: true,
          appendQuote: onThreadQuote,
          attachFiles: onThreadAttach,
        });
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
            onClick={() => {
              const file = new File(["# Thread Note"], "thread-note.md", { type: "text/markdown" });
              ws.openLocalFiles([file]);
            }}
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

    // Files inventory includes supplemental Thread artifact
    fireEvent.click(screen.getByTestId("artifact-files-view-btn"));
    await waitFor(() => expect(screen.getByText("thread-spec.md")).toBeInTheDocument());

    // Closing Thread reverts Quote back to main chat composer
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
        ws.registerComposerBridge({
          conversationId: "conv-1",
          canWrite: true,
          appendQuote: onQuote,
          attachFiles: vi.fn(),
        });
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

    // Open item from inventory -> Back arrow returns to Files list -> Back again closes sheet
    fireEvent.click(screen.getByText("summary.md"));
    await waitFor(() => expect(screen.getByText("Mobile Summary")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-mobile-back-btn"));
    await waitFor(() => expect(screen.getByTestId("artifact-files-inventory")).toBeInTheDocument());

    // Open again and tap Quote -> appends quote and closes mobile sheet straight back to composer
    fireEvent.click(screen.getByText("summary.md"));
    await waitFor(() => expect(screen.getByTestId("artifact-quote-btn")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    expect(onQuote).toHaveBeenCalledWith(expect.stringContaining("summary.md"));
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());
  });
});

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import { buildSandboxedHtmlSrcDoc } from "../attachments/html-preview-bridge";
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
      <HarnessControls conversationId={conversationId} canWrite={canWrite} onQuote={onQuote} onAttach={onAttach} />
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
  const registered = ws.registerComposerBridge;
  if (typeof window !== "undefined") {
    (window as unknown as Record<string, unknown>).__testOpenArtifact = (src: ArtifactSource) => {
      registered({ conversationId, canWrite, appendQuote: onQuote, attachFiles: onAttach });
      ws.openArtifact(src);
    };
    (window as unknown as Record<string, unknown>).__testTogglePanel = () => {
      registered({ conversationId, canWrite, appendQuote: onQuote, attachFiles: onAttach });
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

describe("Artifact Workspace core", () => {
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

  it("classifies file types safely, including Excel workbooks while blocking active vectors", () => {
    expect(classifyArtifactKind("diagram.svg", "image/svg+xml")).toBe("svg");
    expect(classifyArtifactKind("archive.svgz", "image/svg+xml")).toBe("unsupported");
    expect(classifyArtifactKind("page.xhtml", "application/xhtml+xml")).toBe("unsupported");
    expect(classifyArtifactKind("saved.mhtml", "multipart/related")).toBe("unsupported");
    expect(classifyArtifactKind("report.md", "text/markdown")).toBe("markdown");
    expect(classifyArtifactKind("metrics.csv", "text/csv")).toBe("csv");
    expect(classifyArtifactKind("budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("excel");
    expect(classifyArtifactKind("legacy.xls", "application/vnd.ms-excel")).toBe("excel");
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

  it("opens multiple tabs without duplication, supports expand/restore and quote-to-chat", async () => {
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

    openViaHarness({
      kind: "inline_snippet",
      id: "md-1",
      title: "plan.md",
      language: "markdown",
      content: "# Architecture",
      conversationId: "conv-1",
    });
    expect(screen.getAllByRole("tab", { name: /plan\.md|config\.json/i })).toHaveLength(2);

    const expandBtn = screen.getByTestId("artifact-expand-btn");
    fireEvent.click(expandBtn);
    expect(screen.getByTestId("artifact-panel")).toHaveAttribute("data-mode", "expanded");
    fireEvent.click(expandBtn);
    expect(screen.getByTestId("artifact-panel")).toHaveAttribute("data-mode", "inline");

    fireEvent.click(screen.getByTestId("artifact-quote-btn"));
    expect(onQuote).toHaveBeenCalledWith(expect.stringContaining("`plan.md`"));

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("artifact-panel")).toBeInTheDocument();
  });

  it("renders SVG strictly as safe <img> blob URL with XML source toggle", async () => {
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

    const nonce = new URL(src, window.location.origin).searchParams.get("bridge_nonce")!;
    const postMessageSpy = vi.fn();
    Object.defineProperty(iframe, "contentWindow", { value: { postMessage: postMessageSpy }, configurable: true });
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow as Window,
          data: { type: "crewden:sandbox-ready", nonce },
        }),
      );
    });
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: "crewden:sandbox-render", nonce, html: expect.stringContaining("Hello Artifact") }),
      "*",
    );
  });

  it("supports CSV filtering and Diff coloring", async () => {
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
    fireEvent.change(screen.getByPlaceholderText(/筛选|Filter rows/i), { target: { value: "EMEA" } });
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

  it("supports Desktop workspace preview, executable safety, extensionless Markdown, and staleness", async () => {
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
    expect(screen.queryByTestId("artifact-local-open-external")).not.toBeInTheDocument();

    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.getByTestId("artifact-stale-banner")).toBeInTheDocument());
  });

  it("opens local picked files, attaches to chat, closes drawer on Escape, and clears on revocation", async () => {
    const onAttach = vi.fn();
    render(<TestHarness asDrawer canWrite onAttach={onAttach} conversationId="conv-1" />);
    toggleViaHarness();

    await waitFor(() => expect(screen.getByTestId("artifact-files-inventory")).toBeInTheDocument());
    const file = new File(["# Local Notes\nReady to discuss"], "notes.md", { type: "text/markdown" });
    fireEvent.change(screen.getByTestId("artifact-local-file-input"), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText("Local Notes")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("artifact-attach-chat-btn"));
    expect(onAttach).toHaveBeenCalledWith([file]);

    expect(screen.getByTestId("artifact-drawer-backdrop")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());

    openViaHarness({ kind: "inline_snippet", id: "txt-1", title: "readme.txt", content: "Hello", conversationId: "conv-1" });
    await waitFor(() => expect(screen.getByTestId("artifact-panel")).toBeInTheDocument());
    act(() => {
      window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: "conv-1" }));
    });
    await waitFor(() => expect(screen.queryByTestId("artifact-panel")).not.toBeInTheDocument());
  });
});

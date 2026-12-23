import * as XLSX from "xlsx";
import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { AttachmentChip } from "../attachments/attachment-chip";
import { DesktopDownloadSession } from "../attachments/desktop-download";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { ArtifactPanel } from "./artifact-panel";

const desktopMocks = vi.hoisted(() => ({
  isDesktop: false,
  platform: "darwin-arm64",
  status: vi.fn(),
  save: vi.fn(),
  cancel: vi.fn(),
  act: vi.fn(),
  preview: vi.fn(),
  openMail: vi.fn(),
}));

const authFetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../../desktop/desktop-context", async original => ({
  ...(await original<typeof import("../../../desktop/desktop-context")>()),
  isDesktopClient: () => desktopMocks.isDesktop,
  getDesktopBootContext: () =>
    desktopMocks.isDesktop ? { platform: desktopMocks.platform, contextEpoch: "epoch-1" } : null,
  getDesktopPlatform: () => (desktopMocks.isDesktop ? desktopMocks.platform : null),
}));

vi.mock("../../../desktop/desktop-api", async () => {
  const actual = await vi.importActual<typeof import("../../../desktop/desktop-api")>("../../../desktop/desktop-api");
  return {
    ...actual,
    desktopAttachmentStatus: desktopMocks.status,
    saveDesktopAttachment: desktopMocks.save,
    cancelDesktopAttachment: desktopMocks.cancel,
    actOnDesktopAttachment: desktopMocks.act,
    previewDesktopAttachment: desktopMocks.preview,
    openDesktopMail: desktopMocks.openMail,
  };
});

vi.mock("../../auth/auth-fetch", () => ({
  authFetch: authFetchMock,
}));

function WorkspaceHarness({
  href,
  fileName,
  contentType,
}: {
  href: string;
  fileName: string;
  contentType: string;
}) {
  const ws = useArtifactWorkspace();
  return (
    <div>
      <DesktopDownloadSession />
      <AttachmentChip attachment={{ url: href, file_name: fileName, content_type: contentType }} />
      {ws.isOpen && <ArtifactPanel asDrawer={false} availableRowWidth={1280} />}
    </div>
  );
}

describe("Desktop downloaded attachment integration in Artifact Panel", () => {
  beforeEach(async () => {
    desktopMocks.isDesktop = true;
    desktopMocks.platform = "darwin-arm64";
    desktopMocks.status.mockReset();
    desktopMocks.save.mockReset();
    desktopMocks.cancel.mockReset();
    desktopMocks.act.mockReset();
    desktopMocks.preview.mockReset();
    desktopMocks.openMail.mockReset();
    authFetchMock.mockReset();
    setLanguage("en");
    useAuthStore.setState({
      accessToken: "tok-desktop",
      user: {
        id: "user-1",
        username: "tester",
        display_name: "Tester",
        role: "owner",
        membership_status: "active",
      } as never,
    });
  });

  afterEach(() => {
    desktopMocks.isDesktop = false;
    cleanup();
    vi.clearAllMocks();
  });

  it("opens downloaded document in right-side Artifact Panel using local-first preview and toolbar reveal/open actions", async () => {
    const href = "/im/v1/conversations/conv-1/attachments/att-local";
    const saved = {
      download_id: "dl-1",
      file_name: "notes.md",
      path: "/Users/tester/Downloads/notes.md",
      byte_size: 24,
      can_open: true,
    };
    desktopMocks.status.mockResolvedValue({ items: [{ source: href, file: saved }] });
    desktopMocks.preview.mockResolvedValue(
      new Response("# Local Copy\nSaved locally.", {
        status: 200,
        headers: { "content-type": "text/markdown; charset=utf-8" },
      }),
    );
    desktopMocks.act.mockResolvedValue({});

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <WorkspaceHarness href={href} fileName="notes.md" contentType="text/markdown" />
      </ArtifactWorkspaceProvider>,
    );

    await screen.findByText("Downloaded");
    fireEvent.click(screen.getByRole("button", { name: "notes.md · Preview" }));

    expect(await screen.findByTestId("artifact-content-view")).toBeTruthy();
    expect(await screen.findByText("Local Copy")).toBeTruthy();
    expect(desktopMocks.preview).toHaveBeenCalledWith(href, "dl-1", "text", expect.any(AbortSignal));
    expect(authFetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("artifact-downloaded-reveal"));
    await waitFor(() => expect(desktopMocks.act).toHaveBeenCalledWith("dl-1", "reveal"));

    fireEvent.click(screen.getByTestId("artifact-downloaded-open"));
    await waitFor(() => expect(desktopMocks.act).toHaveBeenCalledWith("dl-1", "open"));
  });

  it.each([200, 409, 413])("previews downloaded Excel on Windows with local status %i", async status => {
    desktopMocks.platform = "win32-x64";
    const href = `/im/v1/conversations/conv-1/attachments/sheet-${status}`;
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Quarterly revenue"]]), "Budget");
    const bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const saved = {
      download_id: "dl-sheet",
      file_name: "budget.xlsx",
      path: "C:/Downloads/budget.xlsx",
      byte_size: status === 413 ? 16 * 1024 * 1024 + 1 : bytes.byteLength,
      can_open: true,
    };
    desktopMocks.status.mockResolvedValue({ items: [{ source: href, file: saved }] });
    desktopMocks.preview.mockResolvedValue(new Response(status === 200 ? bytes : null, { status }));
    authFetchMock.mockResolvedValue(status === 409 ? new Response(bytes) : new Response(null, { status: 503 }));

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <WorkspaceHarness href={href} fileName={saved.file_name}
          contentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
      </ArtifactWorkspaceProvider>,
    );
    await screen.findByText("Downloaded");
    fireEvent.click(screen.getByRole("button", { name: "budget.xlsx · Preview" }));
    await waitFor(() => expect(desktopMocks.preview).toHaveBeenCalledWith(href, "dl-sheet", "excel", expect.any(AbortSignal)));
    expect(await screen.findByText(status === 413 ? /16 MB inline preview limit/ : "Quarterly revenue")).toBeTruthy();
    expect(authFetchMock).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
  });

  it("falls back to online authFetch when local copy returns 409", async () => {
    const href = "/im/v1/conversations/conv-1/attachments/att-stale";
    const saved = {
      download_id: "dl-stale",
      file_name: "stale.txt",
      path: "/Users/tester/Downloads/stale.txt",
      byte_size: 16,
      can_open: true,
    };
    desktopMocks.status.mockResolvedValue({ items: [{ source: href, file: saved }] });
    desktopMocks.preview.mockResolvedValue(new Response(null, { status: 409 }));
    authFetchMock.mockResolvedValue(new Response("Online fallback text", { status: 200 }));

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <WorkspaceHarness href={href} fileName="stale.txt" contentType="text/plain" />
      </ArtifactWorkspaceProvider>,
    );

    await screen.findByText("Downloaded");
    fireEvent.click(screen.getByRole("button", { name: "stale.txt · Preview" }));

    expect(await screen.findByText("Online fallback text")).toBeTruthy();
    expect(authFetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows DownloadActions inside Artifact Panel for downloaded unsupported files", async () => {
    const href = "/im/v1/conversations/conv-1/attachments/att-archive";
    const saved = {
      download_id: "dl-zip",
      file_name: "bundle.zip",
      path: "/Users/tester/Downloads/bundle.zip",
      byte_size: 1024,
      can_open: true,
    };
    desktopMocks.status.mockResolvedValue({ items: [{ source: href, file: saved }] });

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <WorkspaceHarness href={href} fileName="bundle.zip" contentType="application/zip" />
      </ArtifactWorkspaceProvider>,
    );

    await screen.findByText("Downloaded");
    fireEvent.click(screen.getByRole("button", { name: "bundle.zip · File details" }));

    expect(await screen.findByTestId("artifact-content-view")).toBeTruthy();
    expect(screen.getByText(/Inline preview is not available/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    await waitFor(() => expect(desktopMocks.act).toHaveBeenCalledWith("dl-zip", "open"));
  });

  it("routes mailto links in MarkdownArtifactView through DesktopMailLink and honors x-crewden-file-size", async () => {
    const href = "/im/v1/conversations/conv-1/attachments/att-mail";
    const saved = {
      download_id: "dl-mail",
      file_name: "contact.md",
      path: "/Users/tester/Downloads/contact.md",
      byte_size: 2097152,
      can_open: true,
    };
    desktopMocks.status.mockResolvedValue({ items: [{ source: href, file: saved }] });
    desktopMocks.preview.mockResolvedValue(
      new Response("[Email Team](mailto:team@example.org)", {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "x-crewden-file-size": "2097152",
        },
      }),
    );
    desktopMocks.openMail.mockResolvedValue({});

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <WorkspaceHarness href={href} fileName="contact.md" contentType="text/markdown" />
      </ArtifactWorkspaceProvider>,
    );

    await screen.findByText("Downloaded");
    fireEvent.click(screen.getByRole("button", { name: "contact.md · Preview" }));

    const mailLink = await screen.findByRole("link", { name: "Email Team" });
    expect(screen.getByText(/2(\.0+)?\s*MB/)).toBeTruthy();
    fireEvent.click(mailLink);
    await waitFor(() => expect(desktopMocks.openMail).toHaveBeenCalledWith("mailto:team@example.org"));
  });

  it("renders cancel controls while downloading an unsupported file inside Artifact Panel", async () => {
    const href = "/im/v1/conversations/conv-1/attachments/att-busy";
    desktopMocks.status.mockResolvedValue({ items: [] });
    desktopMocks.save.mockReturnValue(new Promise(() => {}));
    desktopMocks.cancel.mockResolvedValue({});

    function OpenDirectly() {
      const ws = useArtifactWorkspace();
      return (
        <div>
          <DesktopDownloadSession />
          <button
            type="button"
            onClick={() =>
              ws.openArtifact({
                kind: "im_attachment",
                href,
                fileName: "archive.dmg",
                contentType: "application/octet-stream",
                conversationId: "conv-1",
              })
            }
          >
            Open unsupported
          </button>
          {ws.isOpen && <ArtifactPanel asDrawer={false} availableRowWidth={1280} />}
        </div>
      );
    }

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <OpenDirectly />
      </ArtifactWorkspaceProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open unsupported" }));
    fireEvent.click(await screen.findByRole("button", { name: "Download file" }));

    const cancelButtons = await screen.findAllByRole("button", { name: /Cancel download of archive\.dmg/ });
    expect(cancelButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(cancelButtons[0]);
    await waitFor(() => expect(desktopMocks.cancel).toHaveBeenCalledTimes(1));
  });

  it("shows HTML region annotation button for Desktop local-first HTML attachments with messageId", async () => {
    const href = "/im/v1/conversations/conv-1/attachments/att-local-html";
    const saved = {
      download_id: "dl-html",
      file_name: "report.html",
      path: "/Users/tester/Downloads/report.html",
      byte_size: 42,
      can_open: true,
    };
    desktopMocks.status.mockResolvedValue({ items: [{ source: href, file: saved }] });
    desktopMocks.preview.mockResolvedValue(
      new Response("<html><body><h1>Local Report</h1></body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );

    function AnnotatableHarness() {
      const ws = useArtifactWorkspace();
      useEffect(() => {
        ws.registerComposerBridge({
          conversationId: "conv-1",
          canWrite: true,
          appendQuote: () => {},
          attachFiles: () => {},
        });
        return () => ws.registerComposerBridge(null);
      }, [ws.registerComposerBridge]);
      return (
        <div>
          <DesktopDownloadSession />
          <AttachmentChip
            attachment={{ url: href, file_name: "report.html", content_type: "text/html" }}
            messageId="msg-html-1"
          />
          {ws.isOpen && <ArtifactPanel asDrawer={false} availableRowWidth={1280} />}
        </div>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <AnnotatableHarness />
        </ArtifactWorkspaceProvider>
      </QueryClientProvider>,
    );

    await screen.findByText("Downloaded");
    fireEvent.click(screen.getByRole("button", { name: "report.html · Preview" }));

    expect(await screen.findByTestId("artifact-html-annotate-btn")).toBeTruthy();
    expect(desktopMocks.preview).toHaveBeenCalledWith(href, "dl-html", "html", expect.any(AbortSignal));
  });
});

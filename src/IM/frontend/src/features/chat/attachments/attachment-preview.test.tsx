import { htmlPreviewBridgeMarker } from "@nano/product-contracts/window-bridge";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { AttachmentChip } from "./attachment-chip";
import {
  attachmentPreviewKind,
  formatByteSize,
  parseDelimitedTable,
  parseProtectedAttachmentParams,
  readBoundedTextPreview,
  TEXT_PREVIEW_MAX_BYTES,
} from "./attachment-preview";
import {
  parseHtmlPreviewExternalLinks,
  validateHtmlPreviewExternalLink,
} from "./html-preview-bridge";

vi.mock("../../auth/auth-fetch", () => ({
  authFetch: vi.fn(),
}));
vi.mock("../../../desktop/desktop-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-context")>();
  return {
    ...actual,
    isDesktopClient: vi.fn(() => false),
  };
});
vi.mock("../../../desktop/desktop-api", () => ({
  openDesktopExternal: vi.fn(),
}));

import { openDesktopExternal } from "../../../desktop/desktop-api";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { authFetch } from "../../auth/auth-fetch";

const mockedAuthFetch = vi.mocked(authFetch);
const mockedIsDesktopClient = vi.mocked(isDesktopClient);
const mockedOpenDesktopExternal = vi.mocked(openDesktopExternal);

describe("attachmentPreviewKind", () => {
  test("classifies markdown, csv/tsv, text/code, pdf, and html/htm for inline preview", () => {
    expect(attachmentPreviewKind("notes.md", "text/markdown")).toBe("markdown");
    expect(attachmentPreviewKind("report.csv", "text/csv")).toBe("csv");
    expect(attachmentPreviewKind("metrics.tsv", "text/tab-separated-values")).toBe("csv");
    expect(attachmentPreviewKind("config.yaml", "text/yaml")).toBe("text");
    expect(attachmentPreviewKind("script.py", "application/octet-stream")).toBe("text");
    expect(attachmentPreviewKind("readme", "text/plain")).toBe("text");
    expect(attachmentPreviewKind("report.pdf", "application/pdf")).toBe("pdf");
    expect(attachmentPreviewKind("page.html", "text/html")).toBe("html");
    expect(attachmentPreviewKind("page.htm", "text/plain")).toBe("html");
    expect(attachmentPreviewKind("report", "text/html; charset=utf-8")).toBe("html");
  });

  test("keeps SVG/XHTML/MHTML, raster images, and binaries out of inline doc preview", () => {
    expect(attachmentPreviewKind("diagram.svg", "image/svg+xml")).toBeNull();
    expect(attachmentPreviewKind("diagram.svg", "text/plain")).toBeNull();
    expect(attachmentPreviewKind("diagram.svgz", "text/html")).toBeNull();
    expect(attachmentPreviewKind("fake.html", "image/svg+xml")).toBeNull();
    expect(attachmentPreviewKind("doc.xhtml", "application/xhtml+xml")).toBeNull();
    expect(attachmentPreviewKind("archive.mhtml", "text/html")).toBeNull();
    expect(attachmentPreviewKind("photo.png", "image/png")).toBeNull();
    expect(attachmentPreviewKind("bundle.zip", "application/zip")).toBeNull();
    expect(attachmentPreviewKind("deck.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBeNull();
    expect(attachmentPreviewKind("blob.bin", "application/octet-stream")).toBeNull();
  });

  test("parses protected attachment params strictly for /attachments/ routes", () => {
    expect(parseProtectedAttachmentParams("/im/v1/conversations/c1/attachments/r1")).toEqual({
      conversation_id: "c1",
      resource_id: "r1",
    });
    expect(parseProtectedAttachmentParams("/im/v1/conversations/c1/images/img1")).toBeNull();
    expect(parseProtectedAttachmentParams("https://evil.example/im/v1/conversations/c1/attachments/r1")).toBeNull();
  });
});

describe("HTML preview external link validation and geometry bounds", () => {
  test("validates only external http(s) links without credentials or internal IM origins", () => {
    expect(validateHtmlPreviewExternalLink("https://example.com/docs", "https://im.example.com/chat/1", null)).toEqual({
      ok: true,
      link: { href: "https://example.com/docs", hostname: "example.com" },
    });
    expect(validateHtmlPreviewExternalLink("http://docs.example.org/a", "https://im.example.com/chat/1", null)).toEqual({
      ok: true,
      link: { href: "http://docs.example.org/a", hostname: "docs.example.org" },
    });
    expect(validateHtmlPreviewExternalLink("javascript:alert(1)", "https://im.example.com/chat/1", null).ok).toBe(false);
    expect(validateHtmlPreviewExternalLink("data:text/html,<h1>x</h1>", "https://im.example.com/chat/1", null).ok).toBe(false);
    expect(validateHtmlPreviewExternalLink("/relative/path", "https://im.example.com/chat/1", null).ok).toBe(false);
    expect(validateHtmlPreviewExternalLink("https://user:pass@example.com/", "https://im.example.com/chat/1", null).ok).toBe(false);
    expect(validateHtmlPreviewExternalLink("https://im.example.com/chat/2", "https://im.example.com/chat/1", null).ok).toBe(false);
    expect(validateHtmlPreviewExternalLink(`https://example.com/${"a".repeat(4100)}`, "https://im.example.com/chat/1", null)).toEqual({
      ok: false,
      reason: "url_too_long",
    });
    expect(validateHtmlPreviewExternalLink("https://example.com/line1\nline2", "https://im.example.com/chat/1", null)).toEqual({
      ok: false,
      reason: "control_chars",
    });
  });

  test("caps links/rects, clamps coordinates, and rejects overlong or control-char hrefs without truncation", () => {
    const huge = Array.from({ length: 80 }, (_, idx) => ({
      href: `https://example.com/${idx}`,
      text: `Link ${idx}`,
      rects: Array.from({ length: 12 }, () => ({ x: -20, y: 10, w: 5000, h: 40 })),
    }));
    const parsed = parseHtmlPreviewExternalLinks(huge, 800, 600);
    expect(parsed).toHaveLength(64);
    expect(parsed![0]!.rects).toHaveLength(8);
    expect(parsed![0]!.rects[0]).toEqual({ x: 0, y: 10, w: 800, h: 40 });
    expect(parseHtmlPreviewExternalLinks([
      { href: `https://example.com/${"a".repeat(4100)}`, text: "too long", rects: [{ x: 0, y: 0, w: 50, h: 20 }] },
      { href: "https://example.com/a\rb", text: "ctrl", rects: [{ x: 0, y: 0, w: 50, h: 20 }] },
      { href: "https://example.com", text: "bad", rects: [{ x: Number.NaN, y: 0, w: 10, h: 10 }] },
    ], 800, 600)).toEqual([]);
  });
});

describe("parseDelimitedTable & readBoundedTextPreview", () => {
  test("parses RFC 4180 CSV with quotes, escaped quotes, and embedded commas/newlines", () => {
    const csv = 'item,note,amount\n"Widget, A","Line 1\nLine ""2""",42\nBeta,Plain,7\n';
    const parsed = parseDelimitedTable(csv, ",");
    expect(parsed.headers).toEqual(["item", "note", "amount"]);
    expect(parsed.rows).toEqual([
      ["Widget, A", 'Line 1\nLine "2"', "42"],
      ["Beta", "Plain", "7"],
    ]);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.rowsTruncated).toBe(false);
  });

  test("truncates large text streams cleanly at line boundary and rejects binary NUL bytes", async () => {
    const line = "row,value\n";
    const big = new TextEncoder().encode(line.repeat(50));
    const res = new Response(big, { headers: { "content-length": String(big.byteLength) } });
    const bounded = await readBoundedTextPreview(res, 64);
    expect(bounded.status).toBe("ok");
    if (bounded.status === "ok") {
      expect(bounded.truncated).toBe(true);
      expect(bounded.totalBytes).toBe(big.byteLength);
      expect(bounded.text.endsWith("row,value")).toBe(true);
    }

    const binRes = new Response(new Uint8Array([0x50, 0x4b, 0x00, 0x04]));
    const bin = await readBoundedTextPreview(binRes, 64);
    expect(bin.status).toBe("binary");
  });

  test("cancels a slow response after receiving the preview prefix", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(TEXT_PREVIEW_MAX_BYTES + 1).fill(97));
      },
      cancel,
    });
    const result = await readBoundedTextPreview(new Response(stream));
    expect(result).toMatchObject({ status: "ok", truncated: true, byteLength: TEXT_PREVIEW_MAX_BYTES });
    expect(cancel).toHaveBeenCalledOnce();
  });

  test("formats byte sizes concisely", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(2 * 1024 * 1024)).toBe("2 MB");
  });
});

describe("AttachmentChip in-page preview modal", () => {
  beforeEach(() => {
    setLanguage("en");
    mockedAuthFetch.mockReset();
    mockedIsDesktopClient.mockReturnValue(false);
    mockedOpenDesktopExternal.mockReset();
    useAuthStore.setState({
      accessToken: "test-token",
      user: { id: "u1", username: "demo", display_name: "Demo", role: "member", owner_id: "u1" } as any,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("opens Markdown preview modal, renders GFM prose without raw HTML, and toggles source", async () => {
    mockedAuthFetch.mockResolvedValueOnce(
      new Response("# Release Notes\n\n- Shipped **attachments**\n\n<script>window.__xss=1</script>\n", {
        status: 200,
        headers: { "content-type": "text/markdown" },
      }),
    );

    render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/c1/attachments/md1",
          content_type: "text/markdown",
          file_name: "release-notes.md",
        }}
      />,
    );

    // Sibling direct-download button exists without nesting inside preview button
    expect(screen.getByRole("button", { name: "Download release-notes.md" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /release-notes\.md.*Preview/i }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Release Notes" })).toBeInTheDocument();
    expect(dialog.querySelector("script")).toBeNull();

    // Switch to raw source view
    await userEvent.click(screen.getByRole("tab", { name: "Source" }));
    expect(screen.getByText("# Release Notes")).toBeInTheDocument();
  });

  test("opens CSV preview modal as a structured table", async () => {
    mockedAuthFetch.mockResolvedValueOnce(
      new Response("region,revenue,growth\nAPAC,12000,+18%\nEMEA,9400,+11%\n", {
        status: 200,
        headers: { "content-type": "text/csv" },
      }),
    );

    render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/c1/attachments/csv1",
          content_type: "text/csv",
          file_name: "q4-metrics.csv",
        }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /q4-metrics\.csv.*Preview/i }));
    expect(await screen.findByRole("columnheader", { name: "region" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "APAC" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "+18%" })).toBeInTheDocument();
  });

  test("shows errors instead of saving an interrupted attachment from the chip or preview", async () => {
    mockedAuthFetch.mockImplementation(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode("prefix")); },
      pull(controller) { controller.error(new Error("connection closed")); },
    })));
    const save = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<AttachmentChip attachment={{
      url: "/im/v1/conversations/c1/attachments/log", content_type: "text/plain", file_name: "server.log",
    }} />);

    await userEvent.click(screen.getByRole("button", { name: "Download server.log" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /server\.log.*Preview/i }));
    expect(await screen.findByText("Unable to load file preview.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Download file" }));
    expect(await screen.findByText("Download failed. Please try again.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });

  test("opens PDF preview modal using a blob iframe and revokes the blob URL on close", async () => {
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost/pdf-preview-1");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    mockedAuthFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    );

    render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/c1/attachments/pdf1",
          content_type: "application/pdf",
          file_name: "design-spec.pdf",
        }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /design-spec\.pdf.*Preview/i }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      const frame = dialog.querySelector("iframe");
      expect(frame).not.toBeNull();
      expect(frame).toHaveAttribute("src", "blob:http://localhost/pdf-preview-1");
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Close preview" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:http://localhost/pdf-preview-1");
  });

  test("keeps SVG and ZIP attachments download-only without opening a preview modal", async () => {
    mockedAuthFetch.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    render(
      <>
        <AttachmentChip
          attachment={{
            url: "/im/v1/conversations/c1/attachments/svg1",
            content_type: "image/svg+xml",
            file_name: "diagram.svg",
          }}
        />
        <AttachmentChip
          attachment={{
            url: "/im/v1/conversations/c1/attachments/zip1",
            content_type: "application/zip",
            file_name: "logs.zip",
          }}
        />
      </>,
    );

    expect(screen.queryByText("Preview")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /diagram\.svg/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockedAuthFetch).toHaveBeenCalledWith(
      expect.stringContaining("/im/v1/conversations/c1/attachments/svg1"),
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
  });

  test("opens sandboxed HTML preview modal, toggles source view cleanly, and renders native external links with Desktop copy fallback", async () => {
    const rawHtml = "<!doctype html><html><body><h1>Dashboard</h1><a href=\"https://example.com/report\">Open</a></body></html>";
    mockedAuthFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/html-preview-url")) {
        return new Response(
          JSON.stringify({
            url: "/im/v1/conversations/c1/attachments/html1/html-preview?preview_token=tok123",
            expires_at: "2026-12-14T20:00:00.000Z",
            byte_size: rawHtml.length,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(rawHtml, { status: 200, headers: { "content-type": "text/html" } });
    });

    render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/c1/attachments/html1",
          content_type: "text/html",
          file_name: "dashboard.html",
        }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /dashboard\.html.*Preview/i }));
    const dialog = await screen.findByRole("dialog");

    let frame: HTMLIFrameElement | null = null;
    await waitFor(() => {
      frame = dialog.querySelector("iframe");
      expect(frame).not.toBeNull();
      expect(frame).toHaveAttribute("sandbox", "allow-scripts");
      expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
      expect(frame?.getAttribute("src")).toContain("/im/v1/conversations/c1/attachments/html1/html-preview?preview_token=tok123");
      expect(frame?.getAttribute("src")).toContain("bridge_nonce=");
    });

    // Simulate iframe onLoad -> capture parent's activate message (nonce + documentEpoch)
    const sentMessages: any[] = [];
    const fakeFrameWindow = {
      postMessage: vi.fn((msg: unknown) => sentMessages.push(msg)),
    } as unknown as Window;
    Object.defineProperty(frame!, "contentWindow", { value: fakeFrameWindow, configurable: true });
    fireEvent.load(frame!);

    expect(sentMessages).toHaveLength(1);
    const { nonce, documentEpoch } = sentMessages[0];
    expect(sentMessages[0][htmlPreviewBridgeMarker]).toBe(1);
    expect(sentMessages[0].type).toBe("activate");

    // Untrusted message with wrong epoch is ignored
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: fakeFrameWindow,
        data: {
          [htmlPreviewBridgeMarker]: 1,
          nonce,
          documentEpoch: "stale-epoch",
          type: "links",
          links: [{ href: "https://stale.example/x", text: "Stale", rects: [{ x: 10, y: 10, w: 80, h: 20 }] }],
        },
      }));
    });
    expect(screen.queryByRole("link", { name: /Open external link Stale/i })).not.toBeInTheDocument();

    // Valid links + unsafe javascript: link -> only safe https: native anchor hotspot is rendered
    act(() => {
      window.dispatchEvent(new MessageEvent("message", {
        source: fakeFrameWindow,
        data: {
          [htmlPreviewBridgeMarker]: 1,
          nonce,
          documentEpoch,
          type: "links",
          links: [
            { href: "https://example.com/report", text: "Open", rects: [{ x: 12, y: 24, w: 90, h: 22 }] },
            { href: "javascript:alert(1)", text: "Evil", rects: [{ x: 12, y: 60, w: 90, h: 22 }] },
          ],
        },
      }));
    });

    const hotspot = await screen.findByRole("link", { name: /Open external link Open/i });
    expect(hotspot).toHaveAttribute("href", "https://example.com/report");
    expect(hotspot).toHaveAttribute("target", "_blank");
    expect(hotspot).toHaveAttribute("rel", "noopener noreferrer");
    expect(hotspot).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(hotspot).toHaveAttribute("title", "https://example.com/report");
    expect(screen.queryByRole("link", { name: /Evil/i })).not.toBeInTheDocument();

    // On Web, native anchor opens without showing any false popup-blocked banner
    expect(screen.queryByTestId("html-preview-external-link-fallback")).not.toBeInTheDocument();

    // On Desktop, failed external browser launch shows neutral fallback banner with Copy link CTA
    mockedIsDesktopClient.mockReturnValue(true);
    mockedOpenDesktopExternal.mockRejectedValueOnce(new Error("launch failed"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await userEvent.click(hotspot);
    expect(mockedOpenDesktopExternal).toHaveBeenCalledWith("https://example.com/report");
    const fallback = await screen.findByTestId("html-preview-external-link-fallback");
    expect(fallback).toHaveTextContent("example.com");
    expect(fallback).toHaveTextContent("https://example.com/report");
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("https://example.com/report");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    mockedIsDesktopClient.mockReturnValue(false);

    // Switching to Source loads raw HTML and hides hotspot overlay without unmounting iframe
    await userEvent.click(screen.getByRole("tab", { name: "Source" }));
    expect(await screen.findByText(/<h1>Dashboard<\/h1>/)).toBeInTheDocument();
    expect(screen.queryByTestId("html-preview-external-link-hotspots")).not.toBeInTheDocument();

    // Switching back to Preview restores the iframe and re-triggers activate resync
    await userEvent.click(screen.getByRole("tab", { name: "Preview" }));
    await waitFor(() => expect(sentMessages.length).toBeGreaterThanOrEqual(2));
  });

  test("degrades oversized HTML (413) cleanly and isolates non-UTF-8 source errors from rendered preview", async () => {
    mockedAuthFetch.mockResolvedValueOnce(new Response(JSON.stringify({ detail: "html preview too large" }), { status: 413 }));
    const { unmount } = render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/c1/attachments/hugehtml",
          content_type: "text/html",
          file_name: "huge.html",
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /huge\.html.*Preview/i }));
    expect(await screen.findByText("This file exceeds the inline preview size limit.")).toBeVisible();
    unmount();

    // Non-UTF-8 source degrades in Source tab without wiping the rendered Preview iframe
    mockedAuthFetch.mockImplementation(async (input) => {
      if (String(input).endsWith("/html-preview-url")) {
        return new Response(
          JSON.stringify({
            url: "/im/v1/conversations/c1/attachments/utf16/html-preview?preview_token=tok2",
            expires_at: "2026-12-14T20:00:00.000Z",
            byte_size: 16,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x00, 0x00]), { status: 200 });
    });
    render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/c1/attachments/utf16",
          content_type: "text/html",
          file_name: "utf16.html",
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /utf16\.html.*Preview/i }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.querySelector("iframe")).not.toBeNull());
    await userEvent.click(screen.getByRole("tab", { name: "Source" }));
    expect(await screen.findByText("This HTML file is not UTF-8 encoded and cannot be shown as source.")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Preview" }));
    expect(dialog.querySelector("iframe")).not.toBeNull();
  });
});

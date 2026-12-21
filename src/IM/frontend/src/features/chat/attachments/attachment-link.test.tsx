import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { AttachmentLink } from "./attachment-link";

describe("WEB-5: AttachmentLink inferred download filename for Markdown links", () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectUrl = URL.createObjectURL;
  const originalRevokeObjectUrl = URL.revokeObjectURL;

  beforeEach(() => {
    setLanguage("zh");
    useAuthStore.setState({
      user: { id: "u-1" } as never,
      accessToken: "tok-test",
      revision: 1,
    });
    URL.createObjectURL = vi.fn(() => "blob:http://localhost/mock-attachment");
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
    vi.restoreAllMocks();
  });

  it("uses inferredName from plain text or nested React children for Web anchor.download when fileName prop is omitted", async () => {
    globalThis.fetch = vi.fn(async () => new Response(new Blob(["docx-bytes"]))) as unknown as typeof fetch;

    const clickedDownloads: string[] = [];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function mockClick(this: HTMLAnchorElement) {
        clickedDownloads.push(this.download);
      });

    const { rerender } = render(
      <AttachmentLink href="/im/v1/conversations/conv-1/attachments/att-900">
        {["季度汇报.docx"]}
      </AttachmentLink>,
    );

    fireEvent.click(screen.getByRole("button", { name: "季度汇报.docx" }));
    await waitFor(() => expect(clickedDownloads).toEqual(["季度汇报.docx"]));

    // Nested inline code / formatted Markdown children: [`archive.zip`](...)
    rerender(
      <AttachmentLink href="/im/v1/conversations/conv-1/attachments/att-901">
        {[
          <code key="code">
            <span>archive.zip</span>
          </code>,
        ]}
      </AttachmentLink>,
    );

    fireEvent.click(screen.getByRole("button", { name: "archive.zip" }));
    await waitFor(() => expect(clickedDownloads).toEqual(["季度汇报.docx", "archive.zip"]));

    // Explicit fileName prop continues to take precedence over display label.
    rerender(
      <AttachmentLink
        href="/im/v1/conversations/conv-1/attachments/att-902"
        fileName="explicit-bundle.tar.gz"
      >
        点击下载压缩包
      </AttachmentLink>,
    );

    fireEvent.click(screen.getByRole("button", { name: "点击下载压缩包" }));
    await waitFor(() =>
      expect(clickedDownloads).toEqual([
        "季度汇报.docx",
        "archive.zip",
        "explicit-bundle.tar.gz",
      ]),
    );

    clickSpy.mockRestore();
  });
});

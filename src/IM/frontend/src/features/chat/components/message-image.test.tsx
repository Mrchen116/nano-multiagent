import { testAuthUser } from "../../../test/auth-user";
import { testConversation } from "../../../test/chat-records";
// Load the renderer before test timers. These tests exercise attachment behavior after mount.
import "../interactive/interactive-card";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import type { Conversation, Message } from "../chat-types";
import { MessagePane } from "./message-pane";

const user = testAuthUser("owner-a", "a", "A");
const imagePath = "/im/v1/conversations/c1/images/image-1";
const conversation = testConversation("c1", "Planner", "owner-a", { created_at: "" }) satisfies Conversation;

function pane(content: string, additions?: Partial<Message>) {
  const message: Message = {
    id: "m1", conversation_id: "c1", sender: { type: "agent", id: "agent-a" },
    sender_user_id: "owner-a", sender_type: "agent", content, attachments: [],
    delivery_status: "completed", created_at: "2026-09-10T00:00:00Z", permission_requests: [], ...additions
  };
  return <MessagePane conversation={conversation} messages={[message]} mentionCandidates={[]} onSend={() => {}} />;
}

describe("inline reply images", () => {
  beforeEach(() => {
    useAuthStore.getState().setSession({ user, access_token: "token-a", });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob(["image"], { type: "image/png" }))));
    const NativeURL = URL;
    vi.stubGlobal("URL", class extends NativeURL {
      static createObjectURL = vi.fn(() => "blob:private-image");
      static revokeObjectURL = vi.fn();
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.getState().clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps a streaming placeholder in place then loads the private image with Bearer without an attachment copy", async () => {
    const view = render(pane("Before\n\n![screenshot](nano-image-pending:0)\n\nAfter"));
    expect(screen.getByRole("status")).toHaveTextContent(/image|图片/i);
    expect(screen.queryByRole("img", { name: "screenshot" })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    view.rerender(pane(`Before\n\n![screenshot](${imagePath})\n\nAfter`));
    const img = await screen.findByRole("img", { name: "screenshot" });
    expect(img).toHaveAttribute("src", "blob:private-image");
    expect(new Headers(vi.mocked(fetch).mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer token-a");
    expect(screen.getAllByRole("img", { name: "screenshot" })).toHaveLength(1);
    expect(view.container.querySelector(".chat-bubble-attachments")).toBeNull();
    expect(screen.getByText("Before").compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(img.compareDocumentPosition(screen.getByText("After")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("waits until a protected thumbnail enters the viewport before fetching it", async () => {
    let enter!: () => void;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: (entries: {isIntersecting: boolean}[]) => void) {
        enter = () => callback([{isIntersecting: true}]);
      }
      observe() {}
      disconnect() {}
    });
    render(pane(`![screenshot](${imagePath})`));
    expect(fetch).not.toHaveBeenCalled();
    act(() => enter());
    expect(await screen.findByRole("img", {name: "screenshot"})).toBeVisible();
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain("?view=thumbnail");
  });

  it("refreshes an expired token through the existing auth flow and retries failed image GET in place", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ user, access_token: "fresh", })))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(new Blob(["image"], { type: "image/png" })));
    render(pane(`![screenshot](${imagePath})`));
    const retry = await screen.findByRole("button", { name: /retry|重试/i });
    expect(new Headers(vi.mocked(fetch).mock.calls[2][1]?.headers).get("Authorization")).toBe("Bearer fresh");
    await userEvent.click(retry);
    expect(await screen.findByRole("img", { name: "screenshot" })).toHaveAttribute("src", "blob:private-image");
    expect(vi.mocked(fetch).mock.calls[3][1]?.method ?? "GET").toBe("GET");
  });

  it("supports image decode failure, enlargement and Escape returning focus", async () => {
    render(pane(`![screenshot](${imagePath})`));
    fireEvent.error(await screen.findByRole("img", { name: "screenshot" }));
    await userEvent.click(screen.getByRole("button", { name: /retry|重试/i }));
    await screen.findByRole("img", { name: "screenshot" });
    const requests = () => vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(requests().filter(url => url.endsWith(imagePath))).toHaveLength(0);
    expect(requests().some(url => url.endsWith(imagePath + "?view=thumbnail"))).toBe(true);
    const trigger = screen.getByRole("button", { name: /enlarge|放大/i });
    await userEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await waitFor(() => expect(requests().filter(url => url.endsWith(imagePath))).toHaveLength(1));
    const close = screen.getByRole("button", { name: /close|关闭/i });
    expect(close.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(close).not.toHaveTextContent(/close|关闭/i);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("keeps an authorized original available on demand when the thumbnail cannot be generated", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, {status:500}));
    render(pane(`![original](${imagePath})`));
    const original = await screen.findByRole("button", {name: /view original|查看原图/i});
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toEqual([expect.stringContaining("?view=thumbnail")]);
    await userEvent.click(original);
    await screen.findByRole("img", {name: "original"});
    expect(String(vi.mocked(fetch).mock.calls.at(-1)?.[0])).toMatch(/images\/image-1$/);
    expect(new Headers(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).get("Authorization")).toBe("Bearer token-a");
  });

  it("revokes displayed blobs on logout and prevents late image responses after unmount", async () => {
    const view = render(pane(`![screenshot](${imagePath})`));
    await screen.findByRole("img", { name: "screenshot" });
    act(() => useAuthStore.getState().clear());
    expect(screen.queryByRole("img", { name: "screenshot" })).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:private-image");
    view.unmount();
    act(() => useAuthStore.getState().setSession({ user, access_token: "a", }));
    let resolve!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }));
    const pending = render(pane(`![screenshot](${imagePath})`));
    const signal = vi.mocked(fetch).mock.lastCall?.[1]?.signal;
    pending.unmount();
    expect(signal?.aborted).toBe(true);
    vi.mocked(URL.createObjectURL).mockClear();
    await act(async () => resolve(new Response(new Blob(["late"]))));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("never carries a prior account's blob into an account switch", async () => {
    const view = render(pane(`![screenshot](${imagePath})`));
    await screen.findByRole("img", { name: "screenshot" });
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
    act(() => useAuthStore.getState().setSession({ user: { ...user, id: "owner-b" }, access_token: "b", }));
    expect(screen.queryByRole("img", { name: "screenshot" })).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:private-image");
    view.unmount();
  });

  it("protects ordinary attachment images and clears an open preview when membership changes", async () => {
    const attachmentPath = "/im/v1/conversations/c1/attachments/resource-1";
    render(pane(`![attachment](${attachmentPath})`));
    await userEvent.click(await screen.findByRole("button", {name:/enlarge/i}));
    expect(screen.getByRole("dialog")).toBeVisible();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status:404}));
    act(() => window.dispatchEvent(new CustomEvent("im:conversation-invalidated",{detail:"c1"})));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("img",{name:"attachment"})).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:private-image");
  });

  it("opens a protected attachment from a historical card and restores the fallback if its image stops rendering", async () => {
    const attachment = { url: imagePath, file_name: "before.png", content_type: "image/png" };
    const interactive = { format: "openui", catalog_version: "nano-iui-1", read_only: true, source: 'root = Col([AttachmentImage(1, "Before change")])' } as const;
    vi.mocked(fetch).mockImplementation(async url => String(url).endsWith("/interaction-state")
      ? Response.json({draft_revision: 0, state: {}, submission_message_id: null})
      : new Response(new Blob(["image"], {type: "image/png"})));
    render(pane("", {attachments: [attachment], interactive}));

    const image = await screen.findByRole("img", {name: "Before change"});
    expect(screen.getByRole("img", {name: "before.png"})).toBeInTheDocument();
    fireEvent.load(image);
    await waitFor(() => expect(screen.queryByRole("img", {name: "before.png"})).not.toBeInTheDocument());
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith(imagePath))
      .every(([, request]) => new Headers(request?.headers).get("Authorization") === "Bearer token-a")).toBe(true);

    const trigger = screen.getByRole("button", {name: /enlarge.*Before change/i});
    fireEvent.keyDown(trigger, {key: "Enter"});
    expect(screen.getByRole("dialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    fireEvent.error(image);
    expect(await screen.findByRole("img", {name: "before.png"})).toBeVisible();
  });

  it("never searches for a missing same-message attachment by its caption", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({draft_revision: 0, state: {}, submission_message_id: null}));
    const interactive = { format: "openui", catalog_version: "nano-iui-1", source: 'root = Col([AttachmentImage(5, "Unpublished screenshot")])' } as const;
    render(pane("", {interactive}));

    expect(await screen.findByText(/Image could not be displayed|加载失败/i)).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("img", {name: "Unpublished screenshot"})).not.toBeInTheDocument();
  });

  it("preserves remote images and code while allowing pending only on image sources", () => {
    render(pane(`![remote](https://example.com${imagePath})\n\n![old](/im/uploads/old.png)\n\n![blocked](javascript:alert)\n\n![data](data:image/png;base64,aGVsbG8=)\n\n[not a link](nano-image-pending:0)\n\n\`![example](nano-image-pending:1)\``));
    expect(screen.getByRole("img", { name: "remote" })).toHaveAttribute("src", `https://example.com${imagePath}`);
    expect(screen.getByRole("img", { name: "old" })).toHaveAttribute("src", "/im/uploads/old.png");
    expect(screen.queryByRole("link", { name: "not a link" })).not.toBeInTheDocument();
    expect(screen.getByText("![example](nano-image-pending:1)").tagName).toBe("CODE");
    expect(fetch).not.toHaveBeenCalled();
    expect(document.querySelector('img[src^="javascript:"], img[src^="data:"], img[src^="nano-image"]')).toBeNull();
  });
});

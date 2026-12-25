import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadColumn } from "./thread-column";
import { useAuthStore } from "../../auth/auth-store";
import { authFetchJson } from "../../auth/auth-fetch";
import {
  flushDoubleRaf,
  installScrollerLayout,
  makeUnreadTestMessage,
  UNREAD_DIRECT_CONV,
} from "./unread-anchor-test-utils";

vi.mock("../../auth/auth-fetch", () => ({ authFetchJson: vi.fn() }));

describe("side thread unread anchor and interruptible back-to-bottom pill", () => {
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useAuthStore.setState({ user: { id: "u-viewer", username: "viewer", display_name: "Viewer", role: "member" } as never });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("anchors side ThreadColumn to first_unread_message_id with quiet divider and interruptible back-to-bottom pill", async () => {
    const root = makeUnreadTestMessage("root-1", "Thread root", { created_at: "2026-12-24T09:59:00Z" });
    const r1 = makeUnreadTestMessage("r1", "Earlier read reply", { created_at: "2026-12-24T10:00:00Z", thread_root_message_id: "root-1" });
    const r2 = makeUnreadTestMessage("r2", "First unread long reply", { created_at: "2026-12-24T10:01:00Z", thread_root_message_id: "root-1" });
    const r3 = makeUnreadTestMessage("r3", "Second unread reply", { created_at: "2026-12-24T10:02:00Z", thread_root_message_id: "root-1" });

    vi.mocked(authFetchJson).mockResolvedValue({
      root,
      following: true,
      next_before: null,
      viewer_last_read_message_id: "r1",
      first_unread_message_id: "r2",
      unread_count: 2,
      items: [
        { type: "message", message: r1 },
        { type: "message", message: r2 },
        { type: "message", message: r3 },
      ],
    });

    const onRead = vi.fn().mockResolvedValue(true);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThreadColumn
          conversation={UNREAD_DIRECT_CONV}
          rootId="root-1"
          selfUserId="u-viewer"
          mentionCandidates={[]}
          isMobile={false}
          onRead={onRead}
          onSent={vi.fn()}
          onClose={vi.fn()}
          renderAvatar={() => null}
          renderBody={(m) => <div>{m.content}</div>}
          renderQuote={(q) => <span>{q.content}</span>}
        />
      </QueryClientProvider>,
    );

    await screen.findByTestId("thread-unread-divider");
    const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLDivElement;
    const layout = installScrollerLayout(
      scroller,
      400,
      [
        { id: "thread-message-root-1", top: 0, height: 120 },
        { id: "thread-message-r1", top: 150, height: 220 },
        { id: "thread-message-r2", top: 410, height: 500 },
        { id: "thread-message-r3", top: 930, height: 250 },
      ],
      { id: "thread-unread-divider", top: 380, height: 24 },
    );

    layout.setScrollTop(368);
    fireEvent.scroll(scroller);
    await flushDoubleRaf();

    const pill = screen.getByTestId("thread-scroll-to-bottom-pill");
    expect(pill).toBeInTheDocument();
    expect(onRead).not.toHaveBeenCalledWith("r3");

    onRead.mockClear();
    fireEvent.click(pill);
    expect(screen.queryByTestId("thread-scroll-to-bottom-pill")).not.toBeInTheDocument();
    expect(onRead).not.toHaveBeenCalledWith("r3");

    fireEvent.wheel(scroller, { deltaY: -100 });
    expect(screen.getByTestId("thread-scroll-to-bottom-pill")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("thread-scroll-to-bottom-pill"));
    layout.setScrollTop(780);
    fireEvent(scroller, new Event("scrollend"));
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("r3"));
  });

  it("keeps side-thread unread top anchor intact after multi-page auto-paging instead of restoring pre-prepend row", async () => {
    const root = makeUnreadTestMessage("root-multi", "Thread root", { created_at: "2026-12-24T09:50:00Z" });
    const rOld1 = makeUnreadTestMessage("r-old-1", "First unread on older page", { created_at: "2026-12-24T10:00:00Z", thread_root_message_id: "root-multi" });
    const rOld2 = makeUnreadTestMessage("r-old-2", "Second unread on older page", { created_at: "2026-12-24T10:01:00Z", thread_root_message_id: "root-multi" });
    const rNew1 = makeUnreadTestMessage("r-new-1", "Latest page reply 1", { created_at: "2026-12-24T10:02:00Z", thread_root_message_id: "root-multi" });
    const rNew2 = makeUnreadTestMessage("r-new-2", "Latest page reply 2", { created_at: "2026-12-24T10:03:00Z", thread_root_message_id: "root-multi" });

    vi.mocked(authFetchJson).mockImplementation(async (url: string) => {
      if (url.includes("before=cursor-1")) {
        return {
          root,
          following: true,
          next_before: null,
          items: [
            { type: "message", message: rOld1 },
            { type: "message", message: rOld2 },
          ],
        };
      }
      return {
        root,
        following: true,
        next_before: "cursor-1",
        viewer_last_read_message_id: null,
        first_unread_message_id: "r-old-1",
        unread_count: 4,
        items: [
          { type: "message", message: rNew1 },
          { type: "message", message: rNew2 },
        ],
      };
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ThreadColumn
          conversation={UNREAD_DIRECT_CONV}
          rootId="root-multi"
          selfUserId="u-viewer"
          mentionCandidates={[]}
          isMobile={false}
          onRead={vi.fn().mockResolvedValue(true)}
          onSent={vi.fn()}
          onClose={vi.fn()}
          renderAvatar={() => null}
          renderBody={(m) => <div>{m.content}</div>}
          renderQuote={(q) => <span>{q.content}</span>}
        />
      </QueryClientProvider>,
    );

    await screen.findByTestId("thread-unread-divider");
    expect(screen.getByText("First unread on older page")).toBeInTheDocument();
    const scroller = container.querySelector(".chat-thread-column .chat-pane-messages") as HTMLDivElement;
    expect(scroller.scrollTop).toBe(0);
  });
});

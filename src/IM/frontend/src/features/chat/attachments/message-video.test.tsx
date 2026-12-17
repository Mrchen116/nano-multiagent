import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../auth/auth-store";
import { AttachmentChip } from "./attachment-chip";
import { ComposerAttachmentCard } from "./composer-attachment-card";
import { formatVideoDuration, MessageVideo, VIDEO_PLAY_EVENT } from "./message-video";
import {
  composerStoreFor,
  editComposerDraft,
  resetComposerStores,
  useComposerDraftPreviews,
} from "../components/composer-draft-store";

const mockAuthFetch = vi.fn();

vi.mock("../../auth/auth-fetch", () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

function DraftPreviewProbe({ labels }: { labels?: { image: string; video?: string; file: string } }) {
  const previews = useComposerDraftPreviews(composerStoreFor("u-1"), labels);
  return <div data-testid="draft-preview">{previews.get("conv-video") ?? ""}</div>;
}

describe("MessageVideo & video attachments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetComposerStores();
    useAuthStore.setState({
      accessToken: "tok-1",
      user: { id: "u-1", username: "alice", display_name: "Alice" } as never,
    });
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn(() => "blob:http://localhost/local-video");
    } else {
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost/local-video");
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("formats video durations cleanly", () => {
    expect(formatVideoDuration(null)).toBe("");
    expect(formatVideoDuration(0)).toBe("");
    expect(formatVideoDuration(0.4)).toBe("0:01");
    expect(formatVideoDuration(12.2)).toBe("0:12");
    expect(formatVideoDuration(125)).toBe("2:05");
    expect(formatVideoDuration(3661)).toBe("1:01:01");
  });

  it("mints video-stream-url, plays inline on click, pauses sibling videos, and opens theater modal", async () => {
    const freshExpiry = new Date(Date.now() + 900_000).toISOString();
    mockAuthFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          url: "/im/v1/conversations/conv-1/attachments/att-1/video-stream?media_token=tok-abc",
          expires_at: freshExpiry,
          byte_size: 2_097_152,
          content_type: "video/mp4",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const playEvents: string[] = [];
    const onPlayEvent = (e: Event) => playEvents.push((e as CustomEvent<string>).detail);
    window.addEventListener(VIDEO_PLAY_EVENT, onPlayEvent);

    try {
      render(
        <AttachmentChip
          attachment={{
            url: "/im/v1/conversations/conv-1/attachments/att-1",
            content_type: "video/mp4",
            file_name: "demo.mp4",
          }}
        />,
      );

      await waitFor(() => {
        expect(mockAuthFetch).toHaveBeenCalledWith(
          "/im/v1/conversations/conv-1/attachments/att-1/video-stream-url",
          expect.objectContaining({ cache: "no-store", redirect: "error" }),
        );
      });

      const videoEl = screen.getByLabelText("demo.mp4") as HTMLVideoElement;
      expect(videoEl.getAttribute("src")).toContain("video-stream?media_token=tok-abc");
      expect(videoEl.controls).toBe(false);

      fireEvent.click(screen.getByRole("button", { name: /^(播放视频|Play video) demo\.mp4$/i }));
      expect(videoEl.controls).toBe(true);
      expect(playEvents.length).toBeGreaterThanOrEqual(1);

      // Opening theater modal pauses inline video and mounts modal player
      fireEvent.click(screen.getByRole("button", { name: /放大播放|Open theater player/i }));
      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeTruthy();
      });
      expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    } finally {
      window.removeEventListener(VIDEO_PLAY_EVENT, onPlayEvent);
    }
  });

  it("re-mints an expired stream token on play and keeps retry enabled on <video> MEDIA_ERR_SRC_NOT_SUPPORTED", async () => {
    const expiredAt = new Date(Date.now() - 10_000).toISOString();
    const freshExpiry = new Date(Date.now() + 900_000).toISOString();
    mockAuthFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "/im/v1/conversations/conv-1/attachments/att-exp/video-stream?media_token=tok-stale",
            expires_at: expiredAt,
            byte_size: 4096,
            content_type: "video/mp4",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "/im/v1/conversations/conv-1/attachments/att-exp/video-stream?media_token=tok-fresh-1",
            expires_at: freshExpiry,
            byte_size: 4096,
            content_type: "video/mp4",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "/im/v1/conversations/conv-1/attachments/att-exp/video-stream?media_token=tok-fresh-2",
            expires_at: freshExpiry,
            byte_size: 4096,
            content_type: "video/mp4",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    render(
      <MessageVideo
        attachment={{
          url: "/im/v1/conversations/conv-1/attachments/att-exp",
          content_type: "video/mp4",
          file_name: "expiring.mp4",
        }}
        name="expiring.mp4"
      />,
    );

    await waitFor(() => {
      const videoEl = screen.getByLabelText("expiring.mp4") as HTMLVideoElement;
      expect(videoEl.getAttribute("src")).toContain("media_token=tok-stale");
    });

    // Clicking play with a stale token automatically re-mints before playback.
    fireEvent.click(screen.getByRole("button", { name: /^(播放视频|Play video) expiring\.mp4$/i }));
    await waitFor(() => {
      const videoEl = screen.getByLabelText("expiring.mp4") as HTMLVideoElement;
      expect(videoEl.getAttribute("src")).toContain("media_token=tok-fresh-1");
    });

    // If the <video> element reports MEDIA_ERR_SRC_NOT_SUPPORTED (code 4, e.g. HTTP 401/5xx), retry stays available.
    const videoEl = screen.getByLabelText("expiring.mp4") as HTMLVideoElement;
    Object.defineProperty(videoEl, "error", { value: { code: 4 }, configurable: true });
    fireEvent.error(videoEl);

    const retryBtn = await screen.findByRole("button", { name: /重试|Retry/i });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      const nextVideo = screen.getByLabelText("expiring.mp4") as HTMLVideoElement;
      expect(nextVideo.getAttribute("src")).toContain("media_token=tok-fresh-2");
    });
  });

  it("shows unsupported-format fallback without retry on server 415 and supports retry on transient network failure", async () => {
    const freshExpiry = new Date(Date.now() + 900_000).toISOString();
    mockAuthFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "unsupported" }), { status: 415 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "boom" }), { status: 500 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            url: "/im/v1/conversations/conv-1/attachments/att-2/video-stream?media_token=tok-retry",
            expires_at: freshExpiry,
            byte_size: 1024,
            content_type: "video/quicktime",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const { unmount } = render(
      <MessageVideo
        attachment={{
          url: "/im/v1/conversations/conv-1/attachments/att-415",
          content_type: "video/mp4",
          file_name: "bad.mp4",
        }}
        name="bad.mp4"
      />,
    );
    await waitFor(() => {
      expect(screen.getByText(/不支持直接播放|cannot play this video format/i)).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /重试|Retry/i })).toBeNull();
    unmount();

    render(
      <MessageVideo
        attachment={{
          url: "/im/v1/conversations/conv-1/attachments/att-2",
          content_type: "video/quicktime",
          file_name: "clip.mov",
        }}
        name="clip.mov"
      />,
    );

    const retryBtn = await screen.findByRole("button", { name: /重试|Retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      const videoEl = screen.getByLabelText("clip.mov") as HTMLVideoElement;
      expect(videoEl.getAttribute("src")).toContain("media_token=tok-retry");
    });
  });

  it("falls back to safe download card for external URLs and stops playback on conversation invalidation", async () => {
    const { unmount } = render(
      <MessageVideo
        attachment={{
          url: "https://external.example/movie.mp4",
          content_type: "video/mp4",
          file_name: "external.mp4",
        }}
        name="external.mp4"
      />,
    );
    expect(mockAuthFetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId("chat-message-video")).toBeNull();
    expect(screen.getByText("external.mp4")).toBeTruthy();
    unmount();

    const freshExpiry = new Date(Date.now() + 900_000).toISOString();
    mockAuthFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          url: "/im/v1/conversations/conv-revoke/attachments/att-9/video-stream?media_token=tok-9",
          expires_at: freshExpiry,
          byte_size: 2048,
          content_type: "video/mp4",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    render(
      <MessageVideo
        attachment={{
          url: "/im/v1/conversations/conv-revoke/attachments/att-9",
          content_type: "video/mp4",
          file_name: "secret.mp4",
        }}
        name="secret.mp4"
      />,
    );
    await waitFor(() => expect(screen.getByLabelText("secret.mp4")).toBeTruthy());
    fireEvent(window, new CustomEvent("im:conversation-invalidated", { detail: "conv-revoke" }));
    await waitFor(() => {
      expect(screen.getByText(/视频加载失败|Unable to load video/i)).toBeTruthy();
    });
  });

  it("keeps non-playable containers (.mkv) download-only in AttachmentChip", () => {
    render(
      <AttachmentChip
        attachment={{
          url: "/im/v1/conversations/conv-1/attachments/att-mkv",
          content_type: "video/x-matroska",
          file_name: "raw.mkv",
        }}
      />,
    );
    expect(screen.queryByTestId("chat-message-video")).toBeNull();
    expect(screen.getByText("raw.mkv")).toBeTruthy();
  });

  it("renders a video preview tile in ComposerAttachmentCard and [视频]/[Video] in draft previews", () => {
    const file = new File([new Uint8Array([0, 1, 2, 3])], "clip.mp4", { type: "video/mp4" });
    render(
      <ComposerAttachmentCard
        item={{ id: "up-1", file, status: "ready" }}
        busy={false}
        retryClock={Date.now()}
        onRemove={() => {}}
        onRetry={() => {}}
      />,
    );
    const previewBtn = screen.getByRole("button", { name: /^(预览待发视频|Preview video) clip\.mp4$/i });
    expect(previewBtn).toBeTruthy();

    editComposerDraft(composerStoreFor("u-1"), "conv-video", {
      pending: [{ url: "/im/v1/conversations/conv-video/attachments/v1", content_type: "video/mp4", file_name: "clip.mp4" }],
    });
    const { rerender } = render(<DraftPreviewProbe labels={{ image: "[图片]", video: "[视频]", file: "[文件]" }} />);
    expect(screen.getByTestId("draft-preview").textContent).toBe("[视频]");

    rerender(<DraftPreviewProbe labels={{ image: "[Image]", video: "[Video]", file: "[File]" }} />);
    expect(screen.getByTestId("draft-preview").textContent).toBe("[Video]");
  });
});

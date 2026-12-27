import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import * as api from "../chat-api";
import { authFetch } from "../../auth/auth-fetch";
import { renderRouter } from "../../../test/render-router";
import { ArtifactContentView } from "./artifact-content-view";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import {
  MAX_ANNOTATION_COMMENT_LENGTH,
  MAX_DRAFTS_PER_ATTACHMENT,
  clearQueuedDraftsForUser,
  loadQueuedDrafts,
  saveQueuedDrafts,
} from "./attachment-annotations";
import { AttachmentAnnotationsPanel } from "./attachment-annotations-panel";

vi.mock("../../auth/auth-fetch", () => ({ authFetch: vi.fn() }));

beforeEach(() => {
  setLanguage("zh");
});

afterEach(() => {
  vi.restoreAllMocks();
  clearQueuedDraftsForUser();
  localStorage.clear();
});

it("updates activeTab host messageId to B without inheriting host A threadRootMessageId or refetching file bytes", async () => {
  vi.spyOn(api, "listAttachmentAnnotations").mockResolvedValue({ items: [], thread_root_message_id: "B" });
  const fileFetchCalls: string[] = [];
  vi.mocked(authFetch).mockImplementation(async (input) => {
    fileFetchCalls.push(String(input));
    return new Response("const x = 1;\n", { headers: { "content-type": "text/plain" } });
  });

  const source = {
    kind: "im_attachment" as const,
    conversationId: "c",
    fileName: "a.ts",
    href: "/im/v1/conversations/c/attachments/f",
    contentType: "text/typescript",
  };

  function HostSwitchHarness() {
    const ws = useArtifactWorkspace();
    return (
      <div>
        <button
          type="button"
          onClick={() => ws.openArtifact({ ...source, messageId: "A", threadRootMessageId: "root-A" })}
        >
          open-A
        </button>
        <button
          type="button"
          onClick={() =>
            ws.openAttachmentAtAnchor({ ...source, messageId: "B" }, { kind: "lines", start: 1, end: 1 })
          }
        >
          jump-B
        </button>
        <span data-testid="tab-msg">
          {ws.activeTab?.source.kind === "im_attachment" ? ws.activeTab.source.messageId : ""}
        </span>
        <span data-testid="tab-root">
          {ws.activeTab?.source.kind === "im_attachment" ? (ws.activeTab.source.threadRootMessageId ?? "none") : ""}
        </span>
        {ws.activeTab && (
          <ArtifactContentView
            tab={ws.activeTab}
            canWrite
            isDrawer={false}
            onQuoteToChat={() => true}
            onAttachFileToChat={() => true}
          />
        )}
      </div>
    );
  }

  renderRouter({
    initialEntries: ["/chat"],
    routes: [
      {
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider conversationId="c" inventory={[]}>
            <HostSwitchHarness />
          </ArtifactWorkspaceProvider>
        ),
      },
    ],
  });

  fireEvent.click(screen.getByText("open-A"));
  await screen.findByText(/const/);
  expect(screen.getByTestId("tab-msg").textContent).toBe("A");
  expect(screen.getByTestId("tab-root").textContent).toBe("root-A");
  const initialFileFetches = fileFetchCalls.filter((u) => u.includes("/attachments/f")).length;
  expect(initialFileFetches).toBe(1);

  fireEvent.click(screen.getByText("jump-B"));
  expect(screen.getByTestId("tab-msg").textContent).toBe("B");
  expect(screen.getByTestId("tab-root").textContent).toBe("none");
  expect(fileFetchCalls.filter((u) => u.includes("/attachments/f")).length).toBe(1);
});

it("rejects >50 drafts per attachment explicitly and never evicts drafts across >50 attachments", () => {
  const fifty = Array.from({ length: MAX_DRAFTS_PER_ATTACHMENT }, (_, n) => ({
    id: String(n),
    anchor: { kind: "lines" as const, start: 1, end: 1 },
    content: "note" + n,
  }));
  expect(saveQueuedDrafts("c:a", fifty, "U")).toMatchObject({ ok: true });
  expect(loadQueuedDrafts("c:a", "U")).toHaveLength(MAX_DRAFTS_PER_ATTACHMENT);

  const fiftyOne = [
    ...fifty,
    { id: "50", anchor: { kind: "lines" as const, start: 1, end: 1 }, content: "note50" },
  ];
  expect(saveQueuedDrafts("c:a", fiftyOne, "U")).toEqual({ ok: false, reason: "limit_exceeded" });
  expect(loadQueuedDrafts("c:a", "U")).toHaveLength(MAX_DRAFTS_PER_ATTACHMENT);

  for (let i = 0; i < 55; i++) {
    expect(saveQueuedDrafts("c:" + i, [fifty[0]!], "U")).toMatchObject({ ok: true });
  }
  expect(loadQueuedDrafts("c:a", "U")).toHaveLength(MAX_DRAFTS_PER_ATTACHMENT);
});

it("intercepts >50 queued drafts and >4000-char comments in panel without losing input and locates oversized batch items", async () => {
  vi.spyOn(api, "listAttachmentAnnotations").mockResolvedValue({ items: [], thread_root_message_id: "m" });
  const send = vi.spyOn(api, "createMessage").mockResolvedValue({ id: "sent" } as never);
  const onQueue = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  const fiftyDrafts = Array.from({ length: MAX_DRAFTS_PER_ATTACHMENT }, (_, idx) => ({
    id: `d-${idx}`,
    anchor: { kind: "lines" as const, start: idx + 1, end: idx + 1 },
    content: `draft-${idx}`,
  }));

  const { rerender } = render(
    <QueryClientProvider client={client}>
      <AttachmentAnnotationsPanel
        conversationId="c"
        messageId="m"
        threadRootMessageId="m"
        attachmentUrl="/r"
        canWrite
        zh
        expanded
        draftAnchor={{ kind: "lines", start: 1, end: 1 }}
        queuedDrafts={fiftyDrafts}
        onQueueDraft={onQueue}
        onClearDraftAnchor={vi.fn()}
        onJumpToAnchor={vi.fn()}
      />
    </QueryClientProvider>,
  );

  const input = screen.getByTestId("artifact-annotation-input") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "第 51 条不该丢失" } });
  fireEvent.click(screen.getByTestId("artifact-annotation-queue-btn"));
  expect(onQueue).not.toHaveBeenCalled();
  expect(input.value).toBe("第 51 条不该丢失");
  expect(screen.getByText(/最多暂存 50 条/)).toBeInTheDocument();

  const overlong = "x".repeat(MAX_ANNOTATION_COMMENT_LENGTH + 5);
  fireEvent.change(input, { target: { value: overlong } });
  expect(screen.getByTestId("artifact-annotation-char-count").textContent).toContain("4005 / 4000");
  fireEvent.click(screen.getByTestId("artifact-annotation-submit"));
  expect(send).not.toHaveBeenCalled();
  expect(input.value).toBe(overlong);
  expect(screen.getByText(/不能超过 4000 字/)).toBeInTheDocument();

  rerender(
    <QueryClientProvider client={client}>
      <AttachmentAnnotationsPanel
        conversationId="c"
        messageId="m"
        threadRootMessageId="m"
        attachmentUrl="/r"
        canWrite
        zh
        expanded
        draftAnchor={null}
        queuedDrafts={[
          { id: "ok-1", anchor: { kind: "lines", start: 2, end: 2 }, content: "ok" },
          { id: "too-long-2", anchor: { kind: "lines", start: 10, end: 10 }, content: overlong },
        ]}
        onQueueDraft={onQueue}
        onClearDraftAnchor={vi.fn()}
        onJumpToAnchor={vi.fn()}
      />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByTestId("artifact-annotations-submit-all"));
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText(/第 2 条（L10，4005 字）/)).toBeInTheDocument();
});

it("isolates temporary floating comments per anchor and restores unsent text when revisiting the original anchor", async () => {
  vi.spyOn(api, "listAttachmentAnnotations").mockResolvedValue({ items: [], thread_root_message_id: "m" });
  const client = new QueryClient();
  const queue = vi.fn();
  const ui = (n: number) => (
    <QueryClientProvider client={client}>
      <AttachmentAnnotationsPanel
        conversationId="c"
        messageId="m"
        attachmentUrl="/r"
        canWrite
        zh
        expanded={false}
        draftAnchor={n ? { kind: "lines", start: n, end: n } : null}
        onQueueDraft={queue}
        onClearDraftAnchor={() => {}}
        onJumpToAnchor={() => {}}
      />
    </QueryClientProvider>
  );

  const r = render(ui(1));
  fireEvent.change(screen.getByTestId("artifact-annotation-input"), { target: { value: "line 1 error" } });
  fireEvent.keyDown(document, { key: "Escape" });
  r.rerender(ui(0));
  r.rerender(ui(20));

  expect((screen.getByTestId("artifact-annotation-input") as HTMLTextAreaElement).value).toBe("");
  fireEvent.click(screen.getByTestId("artifact-annotation-queue-btn"));
  expect(queue).not.toHaveBeenCalled();

  r.rerender(ui(1));
  expect((screen.getByTestId("artifact-annotation-input") as HTMLTextAreaElement).value).toBe("line 1 error");
  fireEvent.click(screen.getByTestId("artifact-annotation-queue-btn"));
  expect(queue).toHaveBeenCalledWith(expect.objectContaining({ start: 1 }), "line 1 error");
});

it("renews an expired protected video stream URL in file panel, restores timestamp, and caps error retry at 1", async () => {
  const path = "/im/v1/conversations/c/attachments/r";
  let mintCount = 0;
  const mint = vi.fn(async () => {
    mintCount += 1;
    return Response.json({
      url: `${path}/video-stream?media_token=${mintCount === 1 ? "stale" : `fresh-${mintCount}`}`,
      expires_at: new Date(Date.now() + (mintCount === 1 ? -1000 : 900_000)).toISOString(),
      byte_size: 512,
      content_type: "video/mp4",
    });
  });
  vi.mocked(authFetch).mockImplementation(mint);

  const tab = {
    key: "im:" + path,
    source: {
      kind: "im_attachment" as const,
      conversationId: "c",
      fileName: "clip.mp4",
      href: path,
      contentType: "video/mp4",
    },
    title: "clip.mp4",
    artifactKind: "video" as const,
    openedAt: Date.now(),
  };

  renderRouter({
    initialEntries: ["/chat"],
    routes: [
      {
        path: "/chat",
        element: (
          <ArtifactContentView
            tab={tab}
            canWrite
            isDrawer={false}
            onQuoteToChat={() => true}
            onAttachFileToChat={() => true}
          />
        ),
      },
    ],
  });

  await waitFor(() => expect(document.querySelector("video")).toBeTruthy());
  const v = document.querySelector("video")!;
  const playSpy = vi.spyOn(v, "play").mockResolvedValue(undefined);
  expect(v.getAttribute("src")).toContain("media_token=stale");

  v.currentTime = 42;
  fireEvent.play(v);
  await waitFor(() => expect(v.getAttribute("src")).toContain("media_token=fresh-2"));
  expect(mint).toHaveBeenCalledTimes(2);

  v.currentTime = 0;
  fireEvent.loadedMetadata(v);
  expect(v.currentTime).toBe(42);
  expect(playSpy).toHaveBeenCalledTimes(1);

  fireEvent.error(v);
  await waitFor(() => expect(v.getAttribute("src")).toContain("media_token=fresh-3"));
  expect(mint).toHaveBeenCalledTimes(3);

  fireEvent.error(v);
  expect(mint).toHaveBeenCalledTimes(3);
});

it("replaces tab source when a second local File instance has identical name, size, and lastModified", () => {
  const { result } = renderHook(() => useArtifactWorkspace(), {
    wrapper: ({ children }) => (
      <ArtifactWorkspaceProvider conversationId="c" inventory={[]}>
        {children}
      </ArtifactWorkspaceProvider>
    ),
  });
  const make = (data: string) => new File([data], "plan.txt", { lastModified: 123, type: "text/plain" });
  const first = make("a");
  const second = make("b");
  act(() => result.current.openLocalFiles([first]));
  act(() => result.current.openLocalFiles([second]));
  const source = result.current.activeTab?.source;
  expect(source?.kind === "local_file" && source.file).toBe(second);
});

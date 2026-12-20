import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage } from "../../../i18n";
import * as api from "../chat-api";
import { authFetch } from "../../auth/auth-fetch";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { ArtifactContentView } from "./artifact-content-view";
import {
  clearQueuedDraftsForUser,
  loadQueuedDrafts,
  removeSentQueuedDrafts,
  saveQueuedDrafts,
} from "./attachment-annotations";
import { renderRouter } from "../../../test/render-router";

vi.mock("../../auth/auth-fetch", () => ({ authFetch: vi.fn() }));

const pdf = vi.hoisted(() => ({ ready: false }));
vi.mock("./pdf-artifact-view", () => ({
  default: () => (pdf.ready ? <div data-pdf-page="7">Target page</div> : <div>Loading pages</div>),
}));

beforeEach(() => {
  setLanguage("zh");
});

afterEach(() => {
  vi.restoreAllMocks();
  clearQueuedDraftsForUser();
  localStorage.clear();
});

const item = { id: "d", anchor: { kind: "lines" as const, start: 1, end: 1 }, content: "old" };
const href = "/im/v1/conversations/c/attachments/r";
const key = `c:m:${href}`;

it("preserves the latest in-memory annotation edit when localStorage hits QuotaExceededError and surfaces quota warning", async () => {
  saveQueuedDrafts(key, [item], "user-1");
  const realStorage = window.localStorage;
  const write = vi.fn(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  const quotaStorage = {
    get length() {
      return realStorage.length;
    },
    clear: () => realStorage.clear(),
    getItem: (k: string) => realStorage.getItem(k),
    key: (idx: number) => realStorage.key(idx),
    removeItem: (k: string) => realStorage.removeItem(k),
    setItem: write,
  } as Storage;
  Object.defineProperty(window, "localStorage", { configurable: true, writable: true, value: quotaStorage });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: quotaStorage });
  try {
    const res = saveQueuedDrafts(key, [{ ...item, content: "updated" }], "user-1");
    expect(write).toHaveBeenCalled();
    expect(res).toMatchObject({ ok: true, quotaExceeded: true });
    expect(loadQueuedDrafts(key, "user-1")[0]?.content).toBe("updated");

    openFile("code.ts");
    fireEvent.click(await screen.findByTestId("artifact-batch-review-btn"));
    expect(await screen.findByText("updated")).toBeInTheDocument();
    expect(screen.getByTestId("artifact-annotations-quota-warning")).toBeInTheDocument();
  } finally {
    Object.defineProperty(window, "localStorage", { configurable: true, writable: true, value: realStorage });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: realStorage });
  }
});

function Harness({ file }: { file: string }) {
  const ws = useArtifactWorkspace();
  const source = {
    kind: "im_attachment" as const,
    conversationId: "c",
    messageId: "m",
    threadRootMessageId: "m",
    fileName: file,
    href,
    contentType: file.endsWith(".pdf") ? "application/pdf" : "text/typescript",
  };
  return (
    <>
      <button
        onClick={() =>
          file.endsWith(".pdf")
            ? ws.openAttachmentAtAnchor(source, { kind: "pdf-page", page: 7 })
            : ws.openArtifact(source)
        }
      >
        open test
      </button>
      <div data-testid="pending">{ws.pendingJump ? "yes" : "no"}</div>
      {ws.activeTab && (
        <ArtifactContentView
          tab={ws.activeTab}
          canWrite
          isDrawer={false}
          onQuoteToChat={() => true}
          onAttachFileToChat={() => true}
        />
      )}
    </>
  );
}

function openFile(file: string) {
  vi.spyOn(api, "listAttachmentAnnotations").mockResolvedValue({ items: [], thread_root_message_id: "m" });
  vi.mocked(authFetch).mockImplementation(
    async () =>
      new Response("content", {
        headers: { "content-type": file.endsWith(".pdf") ? "application/pdf" : "text/plain" },
      }),
  );
  renderRouter({
    initialEntries: ["/chat"],
    routes: [
      {
        path: "/chat",
        element: (
          <ArtifactWorkspaceProvider conversationId="c" inventory={[]}>
            <Harness file={file} />
          </ArtifactWorkspaceProvider>
        ),
      },
    ],
  });
  fireEvent.click(screen.getByText("open test"));
}

it("syncs cross-tab draft edits, blocks blind stale submission until reviewed, and never deletes newer tab edits", async () => {
  saveQueuedDrafts(key, [item], "user-1");
  const send = vi.spyOn(api, "createMessage").mockResolvedValue({ id: "sent" } as never);
  openFile("code.ts");
  fireEvent.click(await screen.findByTestId("artifact-batch-review-btn"));
  await screen.findByText("old");

  const storageKeys = Array.from({ length: window.localStorage.length }, (_, idx) => window.localStorage.key(idx)!);
  const bucket = storageKeys.find((k) => k.includes("annotation-drafts") && k.includes("user-1"))!;
  expect(bucket).toBeTruthy();
  const oldValue = window.localStorage.getItem(bucket);
  const newValue = JSON.stringify({ [key]: [{ ...item, content: "updated in other tab" }] });
  window.localStorage.setItem(bucket, newValue);
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: bucket, newValue, oldValue }),
    );
  });

  expect(loadQueuedDrafts(key, "user-1")[0]?.content).toBe("updated in other tab");
  expect(await screen.findByText("updated in other tab")).toBeInTheDocument();
  expect(screen.getByText(/其他标签页已更新待发批注/)).toBeInTheDocument();

  // First click after cross-tab mutation is intercepted so stale text is never blindly sent.
  fireEvent.click(screen.getByTestId("artifact-annotations-submit-all"));
  expect(send).not.toHaveBeenCalled();
  expect(loadQueuedDrafts(key, "user-1")[0]?.content).toBe("updated in other tab");

  // Also verify conditional removal never deletes a draft whose content changed again in another tab.
  removeSentQueuedDrafts(key, [{ id: "d", content: "old" }], "user-1");
  expect(loadQueuedDrafts(key, "user-1")[0]?.content).toBe("updated in other tab");

  // Second click after reviewing posts the updated text and cleans up matching content.
  fireEvent.click(screen.getByTestId("artifact-annotations-submit-all"));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: "updated in other tab" })),
  );
  await waitFor(() => expect(loadQueuedDrafts(key, "user-1")).toEqual([]));
});

it("waits for a slow PDF page node to mount and flashes it on the very first cross-pane jump", async () => {
  pdf.ready = false;
  openFile("review.pdf");
  await screen.findByText("Loading pages");
  expect(screen.getByTestId("pending").textContent).toBe("yes");

  pdf.ready = true;
  fireEvent.click(screen.getByTestId("artifact-quote-btn"));
  const page = await screen.findByText("Target page");

  await waitFor(() => expect(page.classList.contains("artifact-anchor--flash")).toBe(true));
  expect(screen.getByTestId("pending").textContent).toBe("no");
});

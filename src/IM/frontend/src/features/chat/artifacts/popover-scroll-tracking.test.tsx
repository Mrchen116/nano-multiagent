import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as chatApi from "../chat-api";
import type { AttachmentAnnotationAnchor } from "../chat-types";
import {
  AttachmentAnnotationsPanel,
  type LiveAnchorPosition,
} from "./attachment-annotations-panel";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AttachmentAnnotationsPanel live scroll tracking & offscreen draft recovery", () => {
  it("tracks scroll updates, hides empty compose card offscreen, collapses non-empty draft to edge pill, and recovers on click", () => {
    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({
      thread_root_message_id: "msg-host",
      items: [],
    });
    const onJump = vi.fn();
    const onClear = vi.fn();
    const anchor: AttachmentAnnotationAnchor = {
      kind: "md-section",
      heading_id: "intro",
      heading_title: "Intro",
      quote: "tracked paragraph",
    };

    let liveState: LiveAnchorPosition = {
      rect: { left: 120, top: 180, right: 320, bottom: 210, width: 200, height: 30 },
      inView: true,
    };

    function Harness() {
      const boundaryRef = useRef<HTMLDivElement | null>(null);
      const [rev, setRev] = useState(0);
      const qc = useRef(new QueryClient({ defaultOptions: { queries: { retry: false } } })).current;
      return (
        <QueryClientProvider client={qc}>
          <div ref={boundaryRef} data-testid="panel-boundary">
            <button type="button" data-testid="bump-rev" onClick={() => setRev(n => n + 1)}>
              bump
            </button>
            <AttachmentAnnotationsPanel
              conversationId="conv-1"
              messageId="msg-host"
              attachmentUrl="/im/v1/conversations/conv-1/attachments/doc"
              canWrite
              zh
              expanded={false}
              draftAnchor={anchor}
              draftAnchorRect={liveState.rect}
              boundaryRef={boundaryRef}
              resolveLiveAnchorPosition={() => liveState}
              trackingRevision={rev}
              onClearDraftAnchor={onClear}
              onJumpToAnchor={onJump}
            />
          </div>
        </QueryClientProvider>
      );
    }

    render(<Harness />);
    const composer = screen.getByTestId("artifact-annotation-composer");
    expect(composer).toBeTruthy();

    // Scroll offscreen while compose draft is EMPTY -> composer hides, no edge pill, draftAnchor NOT cleared
    liveState = {
      rect: { left: 120, top: -80, right: 320, bottom: -50, width: 200, height: 30 },
      inView: false,
      edge: "top",
    };
    fireEvent.click(screen.getByTestId("bump-rev"));
    expect(screen.queryByTestId("artifact-annotation-composer")).toBeNull();
    expect(screen.queryByTestId("artifact-draft-edge-pill")).toBeNull();
    expect(onClear).not.toHaveBeenCalled();

    // Scroll back into view -> composer reappears automatically
    liveState = {
      rect: { left: 120, top: 220, right: 320, bottom: 250, width: 200, height: 30 },
      inView: true,
    };
    fireEvent.click(screen.getByTestId("bump-rev"));
    const input = screen.getByTestId("artifact-annotation-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "保留这段未发草稿" } });
    expect(input.value).toBe("保留这段未发草稿");

    // Scroll offscreen with NON-EMPTY draft -> collapses to clickable top edge recovery pill
    liveState = {
      rect: { left: 120, top: -90, right: 320, bottom: -60, width: 200, height: 30 },
      inView: false,
      edge: "top",
    };
    fireEvent.click(screen.getByTestId("bump-rev"));
    expect(screen.queryByTestId("artifact-annotation-composer")).toBeNull();
    const edgePill = screen.getByTestId("artifact-draft-edge-pill");
    expect(edgePill.textContent).toContain("↑");
    expect(edgePill.textContent).toContain("有未发送批注草稿");

    // Pointerdown + click on edge pill must NOT clear draft and MUST jump back to anchor
    act(() => {
      fireEvent.pointerDown(edgePill);
      fireEvent.click(edgePill);
    });
    expect(onClear).not.toHaveBeenCalled();
    expect(onJump).toHaveBeenCalledWith(anchor);

    // After anchor scrolls back into view, draft text is completely intact
    liveState = {
      rect: { left: 120, top: 200, right: 320, bottom: 230, width: 200, height: 30 },
      inView: true,
    };
    fireEvent.click(screen.getByTestId("bump-rev"));
    expect((screen.getByTestId("artifact-annotation-input") as HTMLTextAreaElement).value).toBe("保留这段未发草稿");
  });

  it("hides read-only inspect card when anchor scrolls offscreen and restores it when scrolled back", () => {
    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({
      thread_root_message_id: "msg-host",
      items: [],
    });
    const anchor: AttachmentAnnotationAnchor = { kind: "lines", start: 5, end: 5 };
    let liveState: LiveAnchorPosition = {
      rect: { left: 80, top: 160, right: 280, bottom: 184, width: 200, height: 24 },
      inView: true,
    };

    function InspectHarness() {
      const [rev, setRev] = useState(0);
      const qc = useRef(new QueryClient({ defaultOptions: { queries: { retry: false } } })).current;
      return (
        <QueryClientProvider client={qc}>
          <button type="button" data-testid="bump-inspect" onClick={() => setRev(n => n + 1)}>
            bump
          </button>
          <AttachmentAnnotationsPanel
            conversationId="conv-1"
            messageId="msg-host"
            attachmentUrl="/im/v1/conversations/conv-1/attachments/code"
            canWrite
            zh
            expanded={false}
            draftAnchor={null}
            inspectTarget={{ anchor, rect: liveState.rect! }}
            resolveLiveAnchorPosition={() => liveState}
            trackingRevision={rev}
            onClearDraftAnchor={vi.fn()}
            onCloseInspect={vi.fn()}
            onJumpToAnchor={vi.fn()}
          />
        </QueryClientProvider>
      );
    }

    render(<InspectHarness />);
    expect(screen.getByTestId("artifact-annotation-inspector")).toBeTruthy();

    liveState = {
      rect: { left: 80, top: 900, right: 280, bottom: 924, width: 200, height: 24 },
      inView: false,
      edge: "bottom",
    };
    fireEvent.click(screen.getByTestId("bump-inspect"));
    expect(screen.queryByTestId("artifact-annotation-inspector")).toBeNull();

    liveState = {
      rect: { left: 80, top: 180, right: 280, bottom: 204, width: 200, height: 24 },
      inView: true,
    };
    fireEvent.click(screen.getByTestId("bump-inspect"));
    expect(screen.getByTestId("artifact-annotation-inspector")).toBeTruthy();
  });
});

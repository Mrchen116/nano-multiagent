import { htmlPreviewBridgeMarker, htmlPreviewBridgeScript } from "@nano/product-contracts/window-bridge";
import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { buildSandboxedHtmlSrcDoc } from "./html-preview-bridge";
import { HtmlPreviewFrame, type HtmlPreviewAnnotationController } from "./html-preview-frame";

describe("HtmlPreviewFrame DOM annotation bridge protocol & security invariants", () => {
  it("unifies buildSandboxedHtmlSrcDoc onto htmlPreviewBridgeScript with script-close escaping", () => {
    const html = "<!doctype html><html><head><title>Proto</title></head><body><p>Hello</p></body></html>";
    const built = buildSandboxedHtmlSrcDoc(html, "n</script>1", "https://im.example.com");
    expect(built).toContain("Content-Security-Policy");
    expect(built).toContain("annotate-show");
    expect(built).toContain("annotate-tracked");
    const scriptStart = built.indexOf("<script>");
    const scriptEnd = built.indexOf("</script>", scriptStart);
    expect(scriptStart).toBeGreaterThan(-1);
    expect(scriptEnd).toBeGreaterThan(scriptStart);
    const body = built.slice(scriptStart + "<script>".length, scriptEnd);
    expect(body.toLowerCase()).not.toContain("</script");

    // Verify bridge script syntax parses cleanly via Function constructor
    const rawScript = htmlPreviewBridgeScript({ nonce: "n1", parentOrigin: "https://im.example.com" });
    const inner = rawScript.slice("<script>".length, -"</script>".length);
    expect(() => new Function(inner)).not.toThrow();
  });

  it("replays annotate-mode/show/track on activateDocument, translates iframe rects, and hides external hotspots in element-pick mode", () => {
    const onSelected = vi.fn();
    const onAnchored = vi.fn();
    const onActivated = vi.fn();
    const onTracked = vi.fn();
    const posted: unknown[] = [];

    function Harness({ pickElements }: { pickElements: boolean }) {
      const ctrlRef = useRef<HtmlPreviewAnnotationController | null>(null);
      return (
        <HtmlPreviewFrame
          previewUrl="/im/v1/html-preview/c1/r1"
          fileName="prototype.html"
          active
          zh
          annotateMode={{ elements: pickElements, text: true }}
          annotationMarks={[
            {
              id: "posted-1",
              index: 1,
              variant: "posted",
              target_kind: "element",
              css_selector: "#pane-main > .bubble",
              quote: "本周上线清单",
              label: "div.bubble 本周上线清单",
            },
          ]}
          trackAnnotationId="posted-1"
          controllerRef={ctrlRef}
          onAnnotationSelected={onSelected}
          onAnnotationsAnchored={onAnchored}
          onAnnotationActivated={onActivated}
          onAnnotationTracked={onTracked}
        />
      );
    }

    const { rerender } = render(<Harness pickElements={false} />);
    const iframe = screen.getByTitle("HTML 预览：prototype.html") as HTMLIFrameElement;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");

    const fakeFrameWindow = {
      postMessage: (msg: unknown) => {
        posted.push(msg);
      },
    } as unknown as Window;

    Object.defineProperty(iframe, "contentWindow", { value: fakeFrameWindow, configurable: true });
    iframe.getBoundingClientRect = () =>
      ({ left: 300, top: 80, right: 900, bottom: 680, width: 600, height: 600, x: 300, y: 80, toJSON() {} }) as DOMRect;

    // Simulate iframe load -> activates document and replays mode, show, track
    act(() => {
      iframe.dispatchEvent(new Event("load"));
    });

    const activateMsg = posted.find(
      (m): m is Record<string, unknown> => Boolean(m && typeof m === "object" && (m as Record<string, unknown>).type === "activate"),
    );
    expect(activateMsg).toBeDefined();
    const nonce = activateMsg!.nonce as string;
    const epoch = activateMsg!.documentEpoch as string;

    expect(posted.some(m => (m as Record<string, unknown>).type === "annotate-mode")).toBe(true);
    expect(posted.some(m => (m as Record<string, unknown>).type === "annotate-show")).toBe(true);
    expect(posted.some(m => (m as Record<string, unknown>).type === "annotate-track")).toBe(true);

    // Emit external link + annotate-anchored + annotate-selected + annotate-activated + annotate-tracked
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeFrameWindow,
          data: {
            [htmlPreviewBridgeMarker]: 1,
            nonce,
            documentEpoch: epoch,
            type: "links",
            links: [{ href: "https://example.com", text: "Docs", rects: [{ x: 10, y: 10, w: 80, h: 20 }] }],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeFrameWindow,
          data: {
            [htmlPreviewBridgeMarker]: 1,
            nonce,
            documentEpoch: epoch,
            type: "annotate-selected",
            target_kind: "text",
            quote: "本周上线清单",
            prefix: "禅 09:40 ",
            suffix: " 已整理完毕",
            headings: ["侧边话题 · 招牌与未读", "竞品多话题切换体验调研"],
            region: "原话题首条消息",
            rect: { x: 20, y: 40, w: 120, h: 24 },
            inView: true,
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeFrameWindow,
          data: {
            [htmlPreviewBridgeMarker]: 1,
            nonce,
            documentEpoch: epoch,
            type: "annotate-anchored",
            results: [{ id: "posted-1", state: "orphaned" }],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeFrameWindow,
          data: {
            [htmlPreviewBridgeMarker]: 1,
            nonce,
            documentEpoch: epoch,
            type: "annotate-activated",
            id: "posted-1",
            rect: { x: 50, y: 60, w: 100, h: 30 },
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          source: fakeFrameWindow,
          data: {
            [htmlPreviewBridgeMarker]: 1,
            nonce,
            documentEpoch: epoch,
            type: "annotate-tracked",
            id: "posted-1",
            state: "attached",
            rect: { x: 15, y: 25, w: 90, h: 22 },
            inView: true,
          },
        }),
      );
    });

    // External hotspots are shown in browsing mode
    expect(screen.getByTestId("html-preview-external-link-hotspots")).toBeTruthy();
    // Iframe-local rect (20, 40) translated by iframe origin (300, 80) -> host (320, 120)
    expect(onSelected).toHaveBeenCalledWith(
      expect.objectContaining({
        target_kind: "text",
        quote: "本周上线清单",
        prefix: "禅 09:40 ",
        headings: ["侧边话题 · 招牌与未读", "竞品多话题切换体验调研"],
        region: "原话题首条消息",
      }),
      expect.objectContaining({ left: 320, top: 120, width: 120, height: 24 }),
    );
    expect(onAnchored).toHaveBeenCalledWith([{ id: "posted-1", state: "orphaned" }]);
    expect(onActivated).toHaveBeenCalledWith(
      "posted-1",
      expect.objectContaining({ left: 350, top: 140, width: 100, height: 30 }),
    );
    expect(onTracked).toHaveBeenCalledWith(
      expect.objectContaining({ id: "posted-1", state: "attached", inView: true }),
      expect.objectContaining({ left: 315, top: 105, width: 90, height: 22 }),
    );

    // Switching to element-pick mode suppresses external link hotspots so links can be annotated instead of navigated
    rerender(<Harness pickElements />);
    expect(screen.queryByTestId("html-preview-external-link-hotspots")).toBeNull();
  });
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactHoverTooltip } from "./artifact-hover-tooltip";

function Harness() {
  const ref = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={ref}>
      <button
        type="button"
        data-testid="btn-pin"
        data-tooltip="图片标点 / 框选批注"
        data-tooltip-hint="点击打点或拖拽框选图片区域写评论"
      >
        Pin
      </button>
      <button
        type="button"
        data-testid="btn-quote"
        data-tooltip="引用到聊天输入框"
      >
        Quote
      </button>
      <ArtifactHoverTooltip containerRef={ref} />
    </div>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ArtifactHoverTooltip", () => {
  it("shows label and hint after short hover delay, switches immediately across neighboring buttons, and hides on leave", () => {
    vi.useFakeTimers();
    render(<Harness />);

    const pinBtn = screen.getByTestId("btn-pin");
    const quoteBtn = screen.getByTestId("btn-quote");

    fireEvent.pointerOver(pinBtn, { pointerType: "mouse" });
    expect(screen.queryByTestId("artifact-hover-tooltip")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(120);
    });
    const tip = screen.getByTestId("artifact-hover-tooltip");
    expect(tip).toHaveTextContent("图片标点 / 框选批注");
    expect(tip).toHaveTextContent("点击打点或拖拽框选图片区域写评论");

    // Moving directly to adjacent toolbar button switches with 0ms warm delay
    fireEvent.pointerOut(pinBtn, { pointerType: "mouse", relatedTarget: quoteBtn });
    expect(screen.getByTestId("artifact-hover-tooltip")).toHaveTextContent("引用到聊天输入框");

    // Leaving toolbar dismisses tooltip
    fireEvent.pointerOut(quoteBtn, { pointerType: "mouse", relatedTarget: document.body });
    expect(screen.queryByTestId("artifact-hover-tooltip")).toBeNull();
  });
});

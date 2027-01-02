import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../../i18n";
import { EmojiPicker } from "../emoji/emoji-picker";
import { AnchoredPortal } from "./anchored-portal";
import { bindAnchoredPopover, bindAnchoredPosition } from "./bind-anchored-popover";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { NewConversationMenu } from "./new-conversation-menu";

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON() {
      return {};
    },
  };
}

function setElementSize(el: HTMLElement, width: number, height: number) {
  Object.defineProperty(el, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(el, "offsetHeight", { configurable: true, value: height });
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue(makeRect(0, 0, width, height));
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
}

describe("bugfix-1220: anchored popover positioning & chat portal convergence", () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
    setViewport(1280, 800);
  });

  afterEach(() => {
    setViewport(originalInnerWidth, originalInnerHeight);
    vi.restoreAllMocks();
  });

  it("clamps above-start/above-end popovers, handles viewport < panel, and flips to the larger vertical side", () => {
    const anchor = document.createElement("button");
    const panel = document.createElement("div");
    document.body.append(anchor, panel);
    setElementSize(panel, 404, 380);

    // Narrow main column (340px) with right-side panel open: opens above trigger at full 404px width
    const cleanupNarrow = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "above-start",
      gap: 10,
      viewportPadding: 12,
      measure: () => makeRect(320, 720, 32, 32),
    });
    expect(panel.style.left).toBe("320px");
    expect(panel.style.top).toBe("330px");
    cleanupNarrow();

    // Right-most thread column near viewport edge: clamped horizontally inside [12, 1280 - 404 - 12]
    const cleanupRightEdge = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "above-start",
      gap: 10,
      viewportPadding: 12,
      measure: () => makeRect(980, 720, 32, 32),
    });
    expect(panel.style.left).toBe("864px");
    expect(panel.style.top).toBe("330px");
    cleanupRightEdge();

    // above-end aligns right edges
    const cleanupAboveEnd = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "above-end",
      gap: 10,
      viewportPadding: 12,
      measure: () => makeRect(500, 720, 40, 32),
    });
    expect(panel.style.left).toBe("136px");
    expect(panel.style.top).toBe("330px");
    cleanupAboveEnd();

    // Short/narrow viewport where viewport < panel clamps cleanly to viewportPadding instead of negative
    setViewport(320, 360);
    const cleanupTight = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "above-start",
      gap: 10,
      viewportPadding: 12,
      measure: () => makeRect(40, 40, 32, 32),
    });
    expect(panel.style.left).toBe("12px");
    expect(panel.style.top).toBe("12px");
    cleanupTight();

    anchor.remove();
    panel.remove();
  });

  it("clamps below-end menus on narrow left edges, flips above bottom edges, and survives inline callback churn before anchor hide", () => {
    const anchor = document.createElement("button");
    const panel = document.createElement("div");
    document.body.append(anchor, panel);
    setElementSize(panel, 220, 180);

    const cleanupLeftClamp = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "below",
      gap: 6,
      viewportPadding: 8,
      measure: () => makeRect(160, 48, 32, 32),
    });
    expect(panel.style.left).toBe("8px");
    expect(panel.style.top).toBe("86px");
    cleanupLeftClamp();

    const cleanupFlipAbove = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "below",
      gap: 6,
      viewportPadding: 8,
      measure: () => makeRect(400, 740, 32, 32),
    });
    expect(panel.style.top).toBe("554px");
    cleanupFlipAbove();

    const onHiddenZero = vi.fn();
    const cleanupZero = bindAnchoredPosition({ current: panel }, anchor, {
      placement: "below",
      measure: () => makeRect(0, 0, 0, 0),
      onAnchorHidden: onHiddenZero,
    });
    expect(onHiddenZero).not.toHaveBeenCalled();
    cleanupZero();

    anchor.remove();
    panel.remove();

    const hiddenSpy = vi.fn();
    let currentRect = makeRect(200, 300, 32, 32);
    function PortalChurnHarness({ tick }: { tick: number }) {
      const btnRef = useRef<HTMLButtonElement | null>(null);
      return (
        <div>
          <button
            ref={el => {
              btnRef.current = el;
              if (el) el.getBoundingClientRect = () => currentRect;
            }}
            type="button"
          >
            Trigger {tick}
          </button>
          <AnchoredPortal anchorRef={btnRef} placement="below" onAnchorHidden={() => hiddenSpy(tick)}>
            Menu
          </AnchoredPortal>
        </div>
      );
    }
    const { rerender } = render(<PortalChurnHarness tick={1} />);
    rerender(<PortalChurnHarness tick={2} />);
    currentRect = makeRect(0, 0, 0, 0);
    window.dispatchEvent(new Event("resize"));
    expect(hiddenSpy).toHaveBeenCalledWith(2);
  });

  it("guards Escape in bindAnchoredPopover during IME composition", () => {
    const anchor = document.createElement("button");
    const panel = document.createElement("div");
    document.body.append(anchor, panel);
    const dismiss = vi.fn();
    const cleanup = bindAnchoredPopover({ current: panel }, anchor, dismiss);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true }));
    expect(dismiss).not.toHaveBeenCalled();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dismiss).toHaveBeenCalledTimes(1);

    cleanup();
    anchor.remove();
    panel.remove();
  });

  it("portals desktop EmojiPicker to document.body, preserves wasVisible across inline onClose churn, and keeps mobile inline", () => {
    const closeSpy = vi.fn();
    let currentRect = makeRect(320, 720, 32, 32);
    function Harness({ isMobile, tick }: { isMobile: boolean; tick: number }) {
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return (
        <div className="chat-pane" data-testid="clipped-pane" style={{ overflow: "hidden", width: 340 }}>
          <button
            ref={el => {
              triggerRef.current = el;
              if (el) el.getBoundingClientRect = () => currentRect;
            }}
            type="button"
          >
            Emoji {tick}
          </button>
          <EmojiPicker
            open
            isMobile={isMobile}
            userId="u-1"
            triggerRef={triggerRef}
            onSelectInlineEmoji={vi.fn()}
            onSelectSticker={vi.fn()}
            onClose={() => closeSpy(tick)}
          />
        </div>
      );
    }

    const { rerender } = render(<Harness isMobile={false} tick={1} />);
    const desktopPicker = screen.getByTestId("emoji-picker");
    expect(desktopPicker.parentElement).toBe(document.body);
    expect(screen.getByTestId("clipped-pane").contains(desktopPicker)).toBe(false);

    rerender(<Harness isMobile={false} tick={2} />);
    currentRect = makeRect(0, 0, 0, 0);
    window.dispatchEvent(new Event("resize"));
    expect(closeSpy).toHaveBeenCalledWith(2);

    rerender(<Harness isMobile tick={3} />);
    const mobilePicker = screen.getByTestId("emoji-picker");
    expect(mobilePicker.classList.contains("chat-emoji-picker--mobile")).toBe(true);
    expect(screen.getByTestId("clipped-pane").contains(mobilePicker)).toBe(true);
  });

  it("portals NewConversationMenu and DirectConversationMenu into document.body outside clipped ancestors", () => {
    const onNewGroup = vi.fn();
    const onOpenConfig = vi.fn();
    render(
      <div data-testid="clipped-host" style={{ overflow: "hidden", width: 216 }}>
        <NewConversationMenu onNewChat={vi.fn()} onNewGroup={onNewGroup} />
        <DirectConversationMenu title="Direct" onOpenConfig={onOpenConfig} />
      </div>,
    );

    const host = screen.getByTestId("clipped-host");
    fireEvent.click(screen.getByTestId("new-conversation-trigger"));
    const createMenu = screen.getByRole("menu", { name: "New conversation" });
    expect(createMenu.parentElement).toBe(document.body);
    expect(host.contains(createMenu)).toBe(false);
    expect(createMenu.classList.contains("chat-conversation-menu-items--create")).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Create group" }));
    expect(onNewGroup).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Conversation menu" }));
    const directMenu = screen.getByRole("menu", { name: "Conversation menu" });
    expect(directMenu.parentElement).toBe(document.body);
    expect(host.contains(directMenu)).toBe(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Agent configuration" }));
    expect(onOpenConfig).toHaveBeenCalledOnce();
  });
});

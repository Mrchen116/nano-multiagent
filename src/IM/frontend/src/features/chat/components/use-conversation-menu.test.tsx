import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "../../../i18n";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { NewConversationMenu } from "./new-conversation-menu";

/**
 * Reproduce desktop macOS WebKit (WKWebView / Safari) mouse clicks on `<button>`:
 * clicking a button does not focus it; unless `mousedown` is prevented, the
 * currently focused menuitem blurs (`document.activeElement` drops to `body`
 * with `relatedTarget: null`) before `mouseup`/`click`.
 */
function clickLikeMacWebKit(target: HTMLElement) {
  const prevActive = document.activeElement;
  fireEvent.pointerDown(target, { button: 0 });
  const mouseDownAllowed = fireEvent.mouseDown(target, { button: 0 });
  if (mouseDownAllowed && prevActive instanceof HTMLElement && prevActive !== document.body) {
    act(() => { prevActive.blur(); });
  }
  fireEvent.pointerUp(target, { button: 0 });
  fireEvent.mouseUp(target, { button: 0 });
  if (target.isConnected) {
    fireEvent.click(target);
  }
}

/**
 * Reproduce mobile/touch WebKit (iOS Safari) taps on `<button>`:
 * `pointerup` fires before compatibility `mousedown`, so a pointer-down flag
 * cleared on `pointerup` cannot guard against `mousedown`-triggered blur.
 */
function tapLikeTouchWebKit(target: HTMLElement) {
  const prevActive = document.activeElement;
  fireEvent.pointerDown(target, { button: 0, pointerType: "touch" });
  fireEvent.pointerUp(target, { button: 0, pointerType: "touch" });
  const mouseDownAllowed = fireEvent.mouseDown(target, { button: 0 });
  if (mouseDownAllowed && prevActive instanceof HTMLElement && prevActive !== document.body) {
    act(() => { prevActive.blur(); });
  }
  fireEvent.mouseUp(target, { button: 0 });
  if (target.isConnected) {
    fireEvent.click(target);
  }
}

describe("useConversationMenu WebKit click, tap & focus dismissal", () => {
  it("invokes NewConversationMenu items under desktop and touch WebKit", () => {
    const onNewChat = vi.fn();
    const onNewGroup = vi.fn();
    const onDiscover = vi.fn();
    render(
      <NewConversationMenu
        onNewChat={onNewChat}
        onNewGroup={onNewGroup}
        onDiscover={onDiscover}
      />
    );

    const trigger = screen.getByRole("button", { name: "New conversation" });

    fireEvent.click(trigger);
    expect(screen.getByRole("menuitem", { name: "New chat" })).toHaveFocus();
    clickLikeMacWebKit(screen.getByRole("menuitem", { name: "Create group" }));
    expect(onNewGroup).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    clickLikeMacWebKit(screen.getByRole("menuitem", { name: "New chat" }));
    expect(onNewChat).toHaveBeenCalledOnce();

    fireEvent.click(trigger);
    tapLikeTouchWebKit(screen.getByRole("menuitem", { name: "Discover public groups" }));
    expect(onDiscover).toHaveBeenCalledOnce();
  });

  it("closes cleanly when clicking or tapping the open trigger again under WebKit", () => {
    render(<NewConversationMenu onNewChat={vi.fn()} onNewGroup={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "New conversation" });

    // Desktop macOS WebKit mouse click on open trigger
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    clickLikeMacWebKit(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Mobile/touch WebKit tap on open trigger (pointerup before compatibility mousedown)
    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    tapLikeTouchWebKit(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("keeps menu focus intact when dragging off the open trigger on WebKit", () => {
    render(
      <div>
        <NewConversationMenu onNewChat={vi.fn()} onNewGroup={vi.fn()} />
        <button type="button">Outside</button>
      </div>
    );
    const trigger = screen.getByRole("button", { name: "New conversation" });
    const outside = screen.getByRole("button", { name: "Outside" });

    fireEvent.click(trigger);
    const prevActive = document.activeElement as HTMLElement;
    fireEvent.pointerDown(trigger, { button: 0 });
    const mouseDownAllowed = fireEvent.mouseDown(trigger, { button: 0 });
    expect(mouseDownAllowed).toBe(false);
    if (mouseDownAllowed) {
      act(() => { prevActive.blur(); });
    }
    fireEvent.pointerUp(outside, { button: 0 });
    fireEvent.mouseUp(outside, { button: 0 });

    const menu = screen.getByRole("menu");
    expect(menu.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("invokes DirectConversationMenu actions and keeps menu focus on checkbox toggle under WebKit", () => {
    const onRename = vi.fn().mockResolvedValue(undefined);
    const onOpenConfig = vi.fn();
    const onPreferenceChange = vi.fn().mockResolvedValue(undefined);
    render(
      <DirectConversationMenu
        title="Original"
        isPinned={false}
        isMuted={false}
        onRename={onRename}
        onOpenConfig={onOpenConfig}
        onPreferenceChange={onPreferenceChange}
      />
    );

    const trigger = screen.getByRole("button", { name: "Conversation menu" });
    fireEvent.click(trigger);

    clickLikeMacWebKit(screen.getByRole("menuitemcheckbox", { name: /Pin chat/ }));
    expect(onPreferenceChange).toHaveBeenCalledWith({ is_pinned: true });
    const menu = screen.getByRole("menu");
    expect(menu.contains(document.activeElement)).toBe(true);
    // Dispatch Escape on activeElement (not directly on menu) to prove focus stayed in menu.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    clickLikeMacWebKit(screen.getByRole("menuitem", { name: "Agent configuration" }));
    expect(onOpenConfig).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("still dismisses on Tab outside, window blur, outside pointerdown, and after secondary-button press", () => {
    render(
      <div>
        <NewConversationMenu onNewChat={vi.fn()} onNewGroup={vi.fn()} />
        <button type="button">Outside</button>
      </div>
    );
    const trigger = screen.getByRole("button", { name: "New conversation" });
    const outside = screen.getByRole("button", { name: "Outside" });

    // Focus moving to an outside element (e.g. Tab) closes the menu.
    fireEvent.click(trigger);
    fireEvent.blur(screen.getByRole("menuitem", { name: "New chat" }), { relatedTarget: outside });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Window blur / Tab to browser chrome (relatedTarget=null) still closes the menu.
    fireEvent.click(trigger);
    act(() => { (document.activeElement as HTMLElement).blur(); });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Right-click (button=2) inside root without pointerup never blocks subsequent Tab-out dismissal.
    fireEvent.click(trigger);
    const firstItem = screen.getByRole("menuitem", { name: "New chat" });
    fireEvent.pointerDown(firstItem, { button: 2 });
    expect(fireEvent.mouseDown(firstItem, { button: 2 })).toBe(true);
    fireEvent.blur(firstItem, { relatedTarget: outside });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Clicking outside root closes the menu.
    fireEvent.click(trigger);
    fireEvent.pointerDown(outside);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

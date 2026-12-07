import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "../../../i18n";
import { DirectConversationMenu } from "./direct-conversation-menu";
import { NewConversationMenu } from "./new-conversation-menu";

/**
 * Reproduce macOS WebKit (WKWebView / Safari) mouse clicks on `<button>` elements:
 * clicking a button does not move keyboard focus onto it; unless `mousedown` is
 * prevented, the previously focused menuitem blurs with `relatedTarget: null`
 * before `mouseup`/`click`, which unmounts the menu if `onBlur` closes eagerly.
 */
function clickLikeMacWebKit(target: HTMLElement) {
  const prevActive = document.activeElement;
  fireEvent.pointerDown(target);
  const mouseDownAllowed = fireEvent.mouseDown(target);
  if (mouseDownAllowed && prevActive instanceof HTMLElement && prevActive !== document.body) {
    fireEvent.blur(prevActive, { relatedTarget: null });
  }
  fireEvent.pointerUp(target);
  fireEvent.mouseUp(target);
  if (target.isConnected) {
    fireEvent.click(target);
  }
}

describe("useConversationMenu WebKit click & focus dismissal", () => {
  it("invokes NewConversationMenu items under macOS WebKit button-click blur", () => {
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
    clickLikeMacWebKit(screen.getByRole("menuitem", { name: "Discover public groups" }));
    expect(onDiscover).toHaveBeenCalledOnce();
  });

  it("closes cleanly when clicking the open menu trigger again under macOS WebKit", () => {
    render(<NewConversationMenu onNewChat={vi.fn()} onNewGroup={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "New conversation" });

    fireEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeInTheDocument();

    clickLikeMacWebKit(trigger);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("invokes DirectConversationMenu actions and preserves focus on checkbox toggle under macOS WebKit", () => {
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
    expect(screen.getByRole("menu")).toBeInTheDocument();
    // Focus stays inside the menu so Escape still dismisses after checkbox toggle.
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    clickLikeMacWebKit(screen.getByRole("menuitem", { name: "Agent configuration" }));
    expect(onOpenConfig).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("still dismisses on keyboard Tab outside, window blur without pointer press, and outside pointerdown", () => {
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

    // Non-pointer blur with relatedTarget=null (e.g. window blur / Tab to browser chrome) still closes.
    fireEvent.click(trigger);
    fireEvent.blur(screen.getByRole("menuitem", { name: "New chat" }), { relatedTarget: null });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Clicking outside root closes the menu.
    fireEvent.click(trigger);
    fireEvent.pointerDown(outside);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

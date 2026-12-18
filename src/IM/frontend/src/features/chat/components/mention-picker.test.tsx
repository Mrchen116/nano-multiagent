import { createRef } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import "../../../i18n";
import type { MentionCandidate } from "../chat-types";
import { AvatarIdentities, colorForAgent } from "./avatar";
import { MentionPicker } from "./mention-picker";

const CANDIDATES: MentionCandidate[] = [
  { user_id: "a-planner", display_name: "Planner", initials: "PL", status: "online" },
  { user_id: "a-coder", display_name: "Coder", initials: "CO", status: "online" },
  { user_id: "a-reviewer", display_name: "Reviewer", initials: "RE", status: "offline" }
];

describe("MentionPicker", () => {
  it("renders all candidates when query is empty", () => {
    render(<MentionPicker candidates={CANDIDATES} query="" onSelect={() => {}} onClose={() => {}} />);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Planner/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Coder/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Reviewer/ })).toBeInTheDocument();
    expect(document.querySelector(".chat-avatar-status")).toBeNull();
  });

  it("filters candidates by prefix match (case-insensitive)", () => {
    render(<MentionPicker candidates={CANDIDATES} query="p" onSelect={() => {}} onClose={() => {}} />);
    expect(screen.getByRole("option", { name: /Planner/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Coder/ })).not.toBeInTheDocument();
  });

  it("renders nothing when no candidate matches", () => {
    const { container } = render(
      <MentionPicker candidates={CANDIDATES} query="zzz" onSelect={() => {}} onClose={() => {}} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("calls onSelect with the chosen candidate when clicked", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<MentionPicker candidates={CANDIDATES} query="" onSelect={onSelect} onClose={() => {}} />);
    await user.click(screen.getByRole("option", { name: /Coder/ }));
    expect(onSelect).toHaveBeenCalledWith(CANDIDATES[1]);
  });

  it("matches display_name substrings, usernames, and agent_ids with prefix priority", () => {
    const rich: MentionCandidate[] = [
      { user_id: "u-1", display_name: "张小明", username: "xiaoming", subtitle: "@xiaoming", initials: "张小", status: "online" },
      { user_id: "u-2", agent_id: "pa_main", display_name: "Personal Assistant", subtitle: "My personal assistant", initials: "PA", status: "online" },
      { user_id: "u-3", display_name: "Assistant Lead", username: "lead", subtitle: "@lead", initials: "AL", status: "online" },
    ];
    const { rerender } = render(<MentionPicker candidates={rich} query="小明" onSelect={() => {}} onClose={() => {}} />);
    expect(screen.getAllByRole("option").map((el) => el.querySelector(".chat-mention-picker-name")?.textContent)).toEqual(["张小明"]);

    rerender(<MentionPicker candidates={rich} query="Assistant" onSelect={() => {}} onClose={() => {}} />);
    expect(screen.getAllByRole("option").map((el) => el.querySelector(".chat-mention-picker-name")?.textContent)).toEqual([
      "Assistant Lead",
      "Personal Assistant",
    ]);

    rerender(<MentionPicker candidates={rich} query="xiaoming" onSelect={() => {}} onClose={() => {}} />);
    expect(screen.getAllByRole("option").map((el) => el.querySelector(".chat-mention-picker-name")?.textContent)).toEqual(["张小明"]);

    rerender(<MentionPicker candidates={rich} query="pa_main" onSelect={() => {}} onClose={() => {}} />);
    expect(screen.getAllByRole("option").map((el) => el.querySelector(".chat-mention-picker-name")?.textContent)).toEqual(["Personal Assistant"]);
  });

  it("supports Tab/Enter confirmation, Shift+Enter/Shift+Tab passthrough, IME 229 guard, mobile Enter passthrough, and scrollIntoView", () => {
    const onSelect = vi.fn();
    const scrollIntoView = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const { rerender } = render(<MentionPicker candidates={CANDIDATES} query="" onSelect={onSelect} onClose={() => {}} />);
      fireEvent.keyDown(window, { key: "ArrowDown" });
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

      // Shift+Enter and Shift+Tab must not trigger selection.
      fireEvent.keyDown(window, { key: "Enter", shiftKey: true });
      fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
      // WebKit IME confirmation keyCode 229 must not trigger selection.
      fireEvent.keyDown(window, { key: "Enter", keyCode: 229 });
      expect(onSelect).not.toHaveBeenCalled();

      // Plain Tab selects currently highlighted candidate (Coder).
      fireEvent.keyDown(window, { key: "Tab" });
      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenLastCalledWith(CANDIDATES[1]);

      // Mobile mode keeps Enter as newline rather than selecting.
      onSelect.mockClear();
      rerender(<MentionPicker candidates={CANDIDATES} query="" isMobile onSelect={onSelect} onClose={() => {}} />);
      fireEvent.keyDown(window, { key: "Enter" });
      expect(onSelect).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  // bugfix-415: avatar color must come from colorForAgent(display_name) — not truncated initials.
  // If Avatar is called without `color`, it falls back to colorForAgentSeed(initials) which uses
  // a 2-char seed and diverges from the canonical display_name-seeded color used everywhere else.
  it("avatar background color matches colorForAgent for each candidate (bugfix-415 regression)", () => {
    render(<AvatarIdentities actors={CANDIDATES.map(c => ({type:"user", id:c.user_id, display_name:c.display_name}))}><MentionPicker candidates={CANDIDATES} query="" onSelect={() => {}} onClose={() => {}} /></AvatarIdentities>);
    const faces = document.querySelectorAll<HTMLElement>(".chat-avatar-face");
    expect(faces).toHaveLength(CANDIDATES.length);
    CANDIDATES.forEach((c, i) => {
      expect(faces[i]!).toHaveStyle({ background: colorForAgent({ display_name: c.display_name, agent_id: c.user_id }) });
    });
  });

  // bugfix-358: handle column (@agent_id) is always shown so the user can verify
  // the wire ID before sending; duplicate display_names are naturally disambiguated
  // by two visible distinct handles.
  describe("handle column always visible (bugfix-358)", () => {
    const UNIQUE_NAMES: MentionCandidate[] = [
      { user_id: "a-alpha", display_name: "Alpha", initials: "AL", status: "online" },
      { user_id: "a-beta", display_name: "Beta", initials: "BE", status: "online" },
    ];

    const DUPLICATE_NAMES: MentionCandidate[] = [
      { user_id: "a-assistant-1", display_name: "助手", initials: "AS", status: "online" },
      { user_id: "a-assistant-2", display_name: "助手", initials: "AS", status: "online" },
      { user_id: "a-unique", display_name: "Unique", initials: "UN", status: "online" },
    ];

    it("renders a handle row for every candidate, even when display_names are unique", () => {
      render(<MentionPicker candidates={UNIQUE_NAMES} query="" onSelect={() => {}} onClose={() => {}} />);
      const handles = document.querySelectorAll(".chat-mention-picker-handle");
      expect(handles).toHaveLength(UNIQUE_NAMES.length);
      expect(handles[0].textContent).toBe("@a-alpha");
      expect(handles[1].textContent).toBe("@a-beta");
    });

    it("renders a handle row for every candidate when duplicates exist, surfacing distinct agent_ids", () => {
      render(<MentionPicker candidates={DUPLICATE_NAMES} query="" onSelect={() => {}} onClose={() => {}} />);
      const handles = document.querySelectorAll(".chat-mention-picker-handle");
      expect(handles).toHaveLength(DUPLICATE_NAMES.length);
      const texts = Array.from(handles).map((el) => el.textContent);
      expect(texts).toContain("@a-assistant-1");
      expect(texts).toContain("@a-assistant-2");
      expect(texts).toContain("@a-unique");
    });

    it("preserves each complete user_id when rendering handle", () => {
      const PREFIXED: MentionCandidate[] = [
        { user_id: "agent_legacy", display_name: "Legacy", initials: "LG", status: "online" },
        { user_id: "agent-modern", display_name: "Modern", initials: "MD", status: "online" },
      ];
      render(<MentionPicker candidates={PREFIXED} query="" onSelect={() => {}} onClose={() => {}} />);
      const handles = Array.from(document.querySelectorAll(".chat-mention-picker-handle")).map(
        (el) => el.textContent
      );
      expect(handles).toContain("@agent_legacy");
      expect(handles).toContain("@agent-modern");
    });

    it("prefers readable subtitle and username over raw user_id when provided", () => {
      const READABLE: MentionCandidate[] = [
        { user_id: "u-lin", display_name: "Lin Xia", username: "linxia", subtitle: "@linxia", initials: "LX", status: "online" },
        { user_id: "u-ag-1", agent_id: "planner", display_name: "Planner", subtitle: "Managed by Lin Xia", initials: "PL", status: "online" },
      ];
      render(<MentionPicker candidates={READABLE} query="" onSelect={() => {}} onClose={() => {}} />);
      const handles = Array.from(document.querySelectorAll(".chat-mention-picker-handle")).map(
        (el) => el.textContent
      );
      expect(handles).toEqual(["@linxia", "Managed by Lin Xia"]);
    });
  });

  describe("unfocused Escape and focus-out dismissal (bugfix-1000)", () => {
    it("dismisses on Escape when a restored picker is open while a sidebar button holds focus, without hijacking Enter/Tab", () => {
      const onSelect = vi.fn();
      const onClose = vi.fn();
      const ownerRef = createRef<HTMLTextAreaElement>();

      // Simulate chat switch: sidebar button receives focus BEFORE the restored picker mounts.
      const { rerender } = render(
        <div>
          <button type="button">Chat A</button>
          <textarea ref={ownerRef} />
        </div>
      );
      const sidebarBtn = screen.getByRole("button", { name: "Chat A" });
      sidebarBtn.focus();

      rerender(
        <div>
          <button type="button">Chat A</button>
          <textarea ref={ownerRef} />
          <MentionPicker
            candidates={CANDIDATES}
            query=""
            ownerInputRef={ownerRef}
            onSelect={onSelect}
            onClose={onClose}
          />
        </div>
      );

      // Recovery contract preserved: mounting while sidebar button is already focused keeps picker open.
      expect(onClose).not.toHaveBeenCalled();

      // Enter/Tab while unfocused must still stay scoped to the owner composer.
      fireEvent.keyDown(sidebarBtn, { key: "Enter" });
      fireEvent.keyDown(sidebarBtn, { key: "Tab" });
      expect(onSelect).not.toHaveBeenCalled();

      // Pressing Escape while unfocused on sidebar button cleanly dismisses the open picker.
      fireEvent.keyDown(sidebarBtn, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("dismisses when focus moves to an external input such as Cmd+K quick search, but stays open when focusing owner or picker option", () => {
      const onSelect = vi.fn();
      const onClose = vi.fn();
      const ownerRef = createRef<HTMLTextAreaElement>();

      render(
        <div>
          <textarea ref={ownerRef} aria-label="Composer" />
          <input aria-label="Quick search" />
          <MentionPicker
            candidates={CANDIDATES}
            query=""
            ownerInputRef={ownerRef}
            onSelect={onSelect}
            onClose={onClose}
          />
        </div>
      );

      // Focusing owner textarea or an option inside the picker must keep the picker open.
      screen.getByRole("textbox", { name: "Composer" }).focus();
      expect(onClose).not.toHaveBeenCalled();

      const option = screen.getByRole("option", { name: /Planner/ });
      option.focus();
      expect(onClose).not.toHaveBeenCalled();

      // Moving focus to an external input (e.g., Cmd+K search modal) dismisses the stale picker.
      screen.getByRole("textbox", { name: "Quick search" }).focus();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("does not hijack Escape already handled by another layer or targeted at a different text input", () => {
      const onClose = vi.fn();
      const ownerRef = createRef<HTMLTextAreaElement>();

      render(
        <div>
          <textarea ref={ownerRef} aria-label="Main composer" />
          <textarea aria-label="Thread composer" />
          <MentionPicker
            candidates={CANDIDATES}
            query=""
            ownerInputRef={ownerRef}
            onSelect={() => {}}
            onClose={onClose}
          />
        </div>
      );

      const threadTextarea = screen.getByRole("textbox", { name: "Thread composer" });
      fireEvent.keyDown(threadTextarea, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();

      const preventedEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      preventedEvent.preventDefault();
      window.dispatchEvent(preventedEvent);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("also dismisses empty-candidates state on unfocused Escape and external focusin", () => {
      const onClose = vi.fn();
      const ownerRef = createRef<HTMLTextAreaElement>();

      render(
        <div>
          <button type="button">Chat A</button>
          <textarea ref={ownerRef} />
          <input aria-label="Search" />
          <MentionPicker
            candidates={[]}
            query=""
            ownerInputRef={ownerRef}
            onSelect={() => {}}
            onClose={onClose}
          />
        </div>
      );

      const sidebarBtn = screen.getByRole("button", { name: "Chat A" });
      fireEvent.keyDown(sidebarBtn, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);

      screen.getByRole("textbox", { name: "Search" }).focus();
      expect(onClose).toHaveBeenCalledTimes(2);
    });
  });

  describe("degraded status badge and global CSS availability (bugfix-1014)", () => {
    it("renders amber .warning badge + degraded avatar dot for degraded agents, neutral badge for offline/disabled, and no badge for online", () => {
      const STATUS_CANDIDATES: MentionCandidate[] = [
        { user_id: "u-a1", agent_id: "a-online", display_name: "Online Bot", initials: "ON", status: "online", displayStatus: "online" },
        { user_id: "u-a2", agent_id: "a-degraded", display_name: "Degraded Bot", initials: "DG", status: "online", displayStatus: "degraded" },
        { user_id: "u-a3", agent_id: "a-offline", display_name: "Offline Bot", initials: "OF", status: "offline", displayStatus: "offline" },
        { user_id: "u-a4", agent_id: "a-disabled", display_name: "Disabled Bot", initials: "DS", status: "online", displayStatus: "disabled" },
      ];
      render(<MentionPicker candidates={STATUS_CANDIDATES} query="" onSelect={() => {}} onClose={() => {}} />);

      const onlineOption = screen.getByRole("option", { name: /Online Bot/ });
      expect(onlineOption.querySelector(".im-agent-lifecycle-badge")).toBeNull();
      expect(onlineOption.querySelector(".chat-avatar-status--online")).toBeInTheDocument();

      const degradedOption = screen.getByRole("option", { name: /Degraded Bot/ });
      const degradedBadge = degradedOption.querySelector(".im-agent-lifecycle-badge");
      expect(degradedBadge).toBeInTheDocument();
      expect(degradedBadge).toHaveClass("warning");
      expect(degradedBadge?.textContent).toMatch(/^(异常|Degraded)$/);
      expect(degradedOption.querySelector(".chat-avatar-status--degraded")).toBeInTheDocument();

      const offlineOption = screen.getByRole("option", { name: /Offline Bot/ });
      const offlineBadge = offlineOption.querySelector(".im-agent-lifecycle-badge");
      expect(offlineBadge).toBeInTheDocument();
      expect(offlineBadge).not.toHaveClass("warning");

      const disabledOption = screen.getByRole("option", { name: /Disabled Bot/ });
      const disabledBadge = disabledOption.querySelector(".im-agent-lifecycle-badge");
      expect(disabledBadge).toBeInTheDocument();
      expect(disabledBadge).not.toHaveClass("warning");
    });

    it("hoists .im-agent-lifecycle-badge and token-based .warning styles into global.css for cold-start chat views", () => {
      const globalCss = readFileSync(resolve(__dirname, "../../../styles/global.css"), "utf8");
      expect(globalCss).toMatch(/\.im-agent-lifecycle-badge\s*\{/);
      expect(globalCss).toMatch(/\.im-agent-lifecycle-badge\.warning\s*\{[\s\S]*var\(--im-warning\)/);
      expect(globalCss).toMatch(/\[data-theme="dark"\]\s+\.im-agent-lifecycle-badge\.warning/);
    });
  });
});

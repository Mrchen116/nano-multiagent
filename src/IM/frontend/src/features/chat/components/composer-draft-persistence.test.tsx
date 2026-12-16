import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import "../../../i18n";
import { AppProviders } from "../../../app/providers";
import { useAuthStore } from "../../auth/auth-store";
import {
  composerStoreFor,
  editComposerDraft,
  forgetComposerConversation,
  forgetComposerUser,
  resetComposerStores,
  threadDraftKey,
  useComposerDraftPreviews,
} from "./composer-draft-store";

describe("Web localStorage draft persistence & useComposerDraftPreviews", () => {
  beforeEach(() => {
    resetComposerStores();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    resetComposerStores();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("persists logged-in Web drafts across reload, excludes anon, and clears on logout or revocation", () => {
    // Anon user must never persist to localStorage.
    const anonStore = composerStoreFor(null);
    editComposerDraft(anonStore, "conv-1", { draft: "anon draft" });
    expect(window.localStorage.length).toBe(0);

    // Logged-in user persists text, mentions, replyTo, and pending attachments (not uploads).
    const store = composerStoreFor("u-1");
    editComposerDraft(store, "conv-1", {
      draft: "@Coder check this",
      draftMentions: [{ label: "@Coder", type: "user", target_id: "u-agent-1", start: 0, end: 6 }],
      pending: [{ url: "/u/doc.pdf", content_type: "application/pdf", file_name: "doc.pdf" }],
      uploads: [
        {
          id: "tmp-1",
          file: new File(["x"], "tmp.txt", { type: "text/plain" }),
          status: "uploading",
        },
      ],
    });
    const key = `crewden:composer-drafts::${window.location.origin}::u-1`;
    expect(window.localStorage.getItem(key)).toContain("@Coder check this");

    // Simulate a fresh page reload without wiping localStorage.
    const saved = window.localStorage.getItem(key)!;
    resetComposerStores();
    window.localStorage.setItem(key, saved);
    const hydrated = composerStoreFor("u-1");
    expect(hydrated.get("conv-1")?.draft).toBe("@Coder check this");
    expect(hydrated.get("conv-1")?.draftMentions).toHaveLength(1);
    expect(hydrated.get("conv-1")?.pending).toHaveLength(1);
    expect(hydrated.get("conv-1")?.uploads).toEqual([]);

    // Revoking conversation removes only that conversation from localStorage.
    forgetComposerConversation(hydrated, "conv-1");
    expect(window.localStorage.getItem(key)).toBeNull();

    // Signing out via auth store clears persisted drafts immediately.
    const store2 = composerStoreFor("u-2");
    editComposerDraft(store2, "conv-2", { draft: "secret" });
    const key2 = `crewden:composer-drafts::${window.location.origin}::u-2`;
    expect(window.localStorage.getItem(key2)).toContain("secret");
    forgetComposerUser("u-2");
    expect(window.localStorage.getItem(key2)).toBeNull();
  });

  it("does not wipe Web localStorage drafts during initial sessionMode='unknown' hydration", () => {
    const key = `crewden:composer-drafts::${window.location.origin}::u-1`;
    window.localStorage.setItem(
      key,
      JSON.stringify({ "conv-1": { draft: "keep me", draftMentions: [], pending: [], slashDismissed: false } }),
    );
    useAuthStore.setState({ user: null, accessToken: null, sessionMode: "unknown", hydrated: false, hydrationError: false });
    const { unmount } = render(
      <AppProviders>
        <div>shell</div>
      </AppProviders>,
    );
    // Transient hydration state update while still `unknown` must NOT wipe drafts.
    act(() => {
      useAuthStore.setState({ hydrationError: true });
    });
    expect(window.localStorage.getItem(key)).toContain("keep me");

    // Explicit sign-out clears drafts.
    act(() => {
      useAuthStore.getState().clear();
    });
    expect(window.localStorage.getItem(key)).toBeNull();
    unmount();
  });

  it("useComposerDraftPreviews ignores thread keys, trims whitespace, and falls back to attachment labels", () => {
    const store = composerStoreFor("u-preview");
    editComposerDraft(store, "conv-text", { draft: "  hello\nworld  " });
    editComposerDraft(store, "conv-blank", { draft: "   \n  " });
    editComposerDraft(store, "conv-img", {
      draft: "",
      pending: [{ url: "/a.png", content_type: "image/png", file_name: "a.png" }],
    });
    editComposerDraft(store, "conv-file", {
      draft: "",
      pending: [{ url: "/a.pdf", content_type: "application/pdf", file_name: "a.pdf" }],
    });
    editComposerDraft(store, threadDraftKey("conv-text", "root-1"), { draft: "thread reply" });

    let latest = new Map<string, string>();
    function Probe() {
      latest = new Map(useComposerDraftPreviews(store, { image: "[Image]", file: "[File]" }));
      return null;
    }
    render(<Probe />);
    expect(latest.get("conv-text")).toBe("hello world");
    expect(latest.has("conv-blank")).toBe(false);
    expect(latest.get("conv-img")).toBe("[Image]");
    expect(latest.get("conv-file")).toBe("[File]");
    expect([...latest.keys()].some((k) => k.startsWith("thread/"))).toBe(false);
  });
});

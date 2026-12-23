import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConversationCompanion,
  loadConversationCompanions,
  NONE_COMPANION,
  saveConversationCompanions,
  setConversationCompanion,
} from "./conversation-companion-state";

describe("conversation-companion-state (per-conversation Slot 3 memory)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("isolates Thread and Conversation Tasks state per conversation and per account", () => {
    let userA = setConversationCompanion({}, "conv-1", { kind: "thread", threadRootId: "m-root-1" });
    userA = setConversationCompanion(userA, "conv-2", { kind: "tasks" });
    saveConversationCompanions("user-a", userA);

    const userB = setConversationCompanion({}, "conv-1", { kind: "tasks" });
    saveConversationCompanions("user-b", userB);

    const loadedA = loadConversationCompanions("user-a");
    expect(getConversationCompanion(loadedA, "conv-1")).toEqual({ kind: "thread", threadRootId: "m-root-1" });
    expect(getConversationCompanion(loadedA, "conv-2")).toEqual({ kind: "tasks" });
    expect(getConversationCompanion(loadedA, "conv-3")).toEqual(NONE_COMPANION);

    const loadedB = loadConversationCompanions("user-b");
    expect(getConversationCompanion(loadedB, "conv-1")).toEqual({ kind: "tasks" });
    expect(getConversationCompanion(loadedB, "conv-2")).toEqual(NONE_COMPANION);
    expect(loadConversationCompanions(null)).toEqual({});
  });

  it("replaces Thread with Tasks mutually exclusively and removes entries when explicitly closed", () => {
    let map = setConversationCompanion({}, "conv-1", { kind: "thread", threadRootId: "m-1" });
    map = setConversationCompanion(map, "conv-1", { kind: "tasks" });
    expect(getConversationCompanion(map, "conv-1")).toEqual({ kind: "tasks" });

    map = setConversationCompanion(map, "conv-1", { kind: "none" });
    expect(getConversationCompanion(map, "conv-1")).toEqual(NONE_COMPANION);
    expect("conv-1" in map).toBe(false);
  });

  it("evicts least-recently-updated conversations (true LRU) rather than oldest-created (FIFO)", () => {
    const nowSpy = vi.spyOn(Date, "now");
    try {
      let map: Record<string, ReturnType<typeof getConversationCompanion>> = {};
      for (let i = 0; i < 60; i += 1) {
        nowSpy.mockReturnValue(1000 + i);
        map = setConversationCompanion(map, `conv-${i}`, { kind: "tasks" });
        saveConversationCompanions("user-lru", map, `conv-${i}`);
      }
      // Touch conv-0 (oldest created) by switching it to a thread -> must NOT be evicted when conv-60 is added!
      nowSpy.mockReturnValue(2000);
      map = setConversationCompanion(map, "conv-0", { kind: "thread", threadRootId: "m-fresh" });
      saveConversationCompanions("user-lru", map, "conv-0");

      nowSpy.mockReturnValue(2001);
      map = setConversationCompanion(map, "conv-60", { kind: "tasks" });
      saveConversationCompanions("user-lru", map, "conv-60");

      const loaded = loadConversationCompanions("user-lru");
      expect(getConversationCompanion(loaded, "conv-0")).toEqual({ kind: "thread", threadRootId: "m-fresh" });
      expect(getConversationCompanion(loaded, "conv-60")).toEqual({ kind: "tasks" });
      expect(getConversationCompanion(loaded, "conv-1")).toEqual(NONE_COMPANION);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

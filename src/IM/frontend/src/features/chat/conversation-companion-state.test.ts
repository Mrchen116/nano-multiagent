import { beforeEach, describe, expect, it } from "vitest";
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
});

import { expect, it } from "vitest";
import type { PaOperationCard } from "@nano/product-contracts/im-personal-http";
import { messageCreatedEvent } from "../../test/chat-records";
import { applyWsEvent, emptyConversationState, toChatWsEvent } from "./chat-stream-reducer";
import { mergeMessageWithExisting } from "./workspace-timeline";
import { canShareMessage } from "./message-references";

const pending: PaOperationCard = {
  operation_ref: "team", action: "team.assemble", revision: 1, status: "pending", actions: ["confirm", "cancel"],
  title: "组建团队", summary: "设计师小雨", details: [{ label: "职责", value: "出图" }],
  impact: "小雨可读写 /Projects/design", expires_at: "2099-01-01T00:00:00Z",
};

it("retains the newest PA decision across live creation, stale events and a late history page", () => {
  const ids = { conversation_id: "c1", message_id: "m1" };
  const payload = messageCreatedEvent({ ...ids, sender_user_id: "agent:pa", content: "请核对", created_at: "2026-12-30T00:00:00Z" });
  const event = toChatWsEvent("message.created", { ...payload, pa_operation: pending });
  const created = applyWsEvent(emptyConversationState, event!);
  const original = created.messages[0]!;
  expect(original.pa_operation).toEqual(pending);
  expect(canShareMessage(original)).toBe(false);
  const cancelled = { ...pending, revision: 2, status: "cancelled", actions: [] };
  const updated = toChatWsEvent("pa.operation.updated", { ...ids, pa_operation: cancelled });
  expect(updated).not.toBeNull();
  const decided = applyWsEvent(created, updated!);
  expect(decided.messages[0]?.pa_operation).toEqual(cancelled);
  const stale = toChatWsEvent("pa.operation.updated", { ...ids, pa_operation: pending });
  const other = toChatWsEvent("pa.operation.updated", { ...ids, pa_operation: { ...pending, operation_ref: "other", revision: 3 } });
  for (const late of [stale, other]) expect(applyWsEvent(decided, late!).messages[0]?.pa_operation).toEqual(cancelled);
  expect(mergeMessageWithExisting(original, decided.messages[0]).pa_operation).toEqual(cancelled);
});

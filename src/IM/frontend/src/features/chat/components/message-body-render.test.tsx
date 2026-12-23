import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

import "../../../i18n";
import { completedMessage } from "../../../test/chat-records";
import type { Message } from "../chat-types";
import { pane, plannerConversation } from "./message-pane-test-fixture";

const bodies = vi.hoisted(() => vi.fn<(id: string) => void>());

// An independently memoized avatar must not hide a full body rerender.
vi.mock("./message-contents", async (load) => {
  const actual = await load<typeof import("./message-contents")>();
  return {
    ...actual,
    MessageContents(props: Parameters<typeof actual.MessageContents>[0]) {
      bodies(props.message.id);
      return <actual.MessageContents {...props} />;
    },
  };
});

it.each([true, false])("updates only new or changed bodies (grouping changes: %s)", (regroup) => {
  bodies.mockClear();
  const chat = plannerConversation();
  const message = (i: number) => completedMessage({
    id: "m" + i,
    conversation_id: chat.id,
    sender: chat.participants[0]!,
    created_at: new Date(Date.UTC(2026, 10, 17, 10, i < 10 && !regroup ? i - 30 : i)).toISOString(),
    content: "Reply **" + i + "**",
  });
  const show = (messages: Message[]) => (
    <MemoryRouter>{pane(chat, { messages })}</MemoryRouter>
  );
  const old = Array.from({ length: 50 }, (_, i) => message(i + 10));
  const view = render(show(old));
  expect(bodies).toHaveBeenCalledTimes(50);

  const page = Array.from({ length: 10 }, (_, i) => message(i));
  bodies.mockClear();
  view.rerender(show([...page, ...old]));
  // The old first row only changes when it loses its repeated sender header.
  const changed = regroup ? [...page, old[0]!] : page;
  expect(bodies.mock.calls.flat()).toEqual(changed.map(m => m.id));

  const next = message(60);
  bodies.mockClear();
  view.rerender(show([...page, ...old, next]));
  expect(bodies.mock.calls.flat()).toEqual([next.id]);

  bodies.mockClear();
  view.rerender(show([...page, ...old, { ...next, content: "Changed reply" }]));
  expect(bodies.mock.calls.flat()).toEqual([next.id]);
  expect(view.getByText("Changed reply")).toBeVisible();
});

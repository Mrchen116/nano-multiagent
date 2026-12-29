import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";

import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { setLanguage } from "../../../i18n";
import type { Conversation } from "../chat-types";
import { composerStoreFor, forgetComposerConversation, resetComposerStores, restoreComposerMembership, subscribeComposerStore, type ComposerSnapshot } from "./composer-draft-store";
import { insertComposerText, readComposerSnapshot, setComposerText } from "./composer-test-helpers";
import type { MessagePaneProps } from "./message-pane";
import { pane, plannerConversation } from "./message-pane-test-fixture";
import { registerDraftHandle, unregisterDraftHandle } from '../interaction-background';

vi.mock("../../settings/agents/im-agent-config-api", async importOriginal => ({
  ...await importOriginal<typeof import("../../settings/agents/im-agent-config-api")>(),
  getAgentRole: vi.fn().mockResolvedValue({content:"",version:null}),
}));

const CONV_A = plannerConversation();

const CONV_B: Conversation = {
  ...CONV_A,
  id: "c2",
  title: "Writer"
};

describe("MessagePane composer drafts are per conversation", () => {
  it("does not carry an unsent draft into another conversation", async () => {
    const user = userEvent.setup();
    const { rerender } = render(pane(CONV_A));
    const composer = screen.getByRole("textbox");
    await user.type(composer, "only for planner");

    rerender(pane(CONV_B));

    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
  });

  it("restores the unsent draft after switching away and back", async () => {
    const user = userEvent.setup();
    const { rerender } = render(pane(CONV_A));
    await user.type(screen.getByRole("textbox"), "only for planner");

    rerender(pane(CONV_B));
    await user.type(screen.getByRole("textbox"), "only for writer");
    rerender(pane(CONV_A));

    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("only for planner");

    rerender(pane(CONV_B));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("only for writer");
  });

  it("keeps pending attachments with the conversation that added them", async () => {
    const uploadAttachment = vi.fn().mockResolvedValue({
      url: "http://im.local/im/uploads/shot.png",
      content_type: "image/png",
      file_name: "shot.png"
    });
    const { rerender } = render(pane(CONV_A, { uploadAttachment }));
    const composer = screen.getByRole("textbox");
    fireEvent.drop(composer.closest("[data-dragging]") as HTMLElement, {
      dataTransfer: { files: [new File(["img"], "shot.png", { type: "image/png" })], types: ["Files"] }
    });
    expect(await screen.findByRole("button", { name: "Remove shot.png" })).toBeInTheDocument();

    rerender(pane(CONV_B, { uploadAttachment }));
    expect(screen.queryByRole("button", { name: "Remove shot.png" })).not.toBeInTheDocument();

    rerender(pane(CONV_A, { uploadAttachment }));
    expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeInTheDocument();
  });

  it("clears the sent conversation's draft after unmount if send later succeeds", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const onSend = vi.fn(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    const store = new Map<string, ComposerSnapshot>();
    const { unmount } = render(pane(CONV_A, { onSend, composerStore: store }));
    await user.type(screen.getByRole("textbox"), "send then leave");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    unmount();

    resolveSend();
    await waitFor(() => {
      expect(store.get(CONV_A.id)?.draft ?? "").toBe("");
    });

    render(pane(CONV_A, { onSend, composerStore: store }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
  });

  it("keeps the optimistic bubble across unmount and clears it when send succeeds", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const onSend = vi.fn(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    const store = new Map<string, ComposerSnapshot>();
    const { unmount } = render(pane(CONV_A, { onSend, composerStore: store }));
    await user.type(screen.getByRole("textbox"), "send then come back");
    await user.keyboard("{Enter}");
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    unmount();

    render(pane(CONV_A, { onSend, composerStore: store }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
    expect(screen.getByText("send then come back")).toBeInTheDocument();
    resolveSend();
    await waitFor(() => {
      expect(screen.queryByText("send then come back")).not.toBeInTheDocument();
    });
  });

  it("keeps another account's editor and send slot independent while an earlier send is pending", async () => {
    let confirm!: () => void;
    const first = vi.fn(() => new Promise<void>(resolve => { confirm = resolve; }));
    const second = vi.fn().mockResolvedValue(undefined);
    const view = render(pane(CONV_A, {selfUserId: "alice", onSend: first}));
    setComposerText(screen.getByRole("textbox"), "Alice's message");
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    view.rerender(pane(CONV_A, {selfUserId: "bob", onSend: second}));
    expect(screen.getByRole("textbox")).toHaveAttribute("contenteditable", "true");
    expect(screen.getByRole("textbox")).not.toHaveAttribute("aria-disabled", "true");
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
    setComposerText(screen.getByRole("textbox"), "Bob's message");
    await act(async () => { confirm(); });
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("Bob's message");
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    await waitFor(() => expect(second).toHaveBeenCalledWith("Bob's message", [], undefined, expect.any(String)));
  });

  it("keeps a completed upload on the conversation that started it", async () => {
    let resolveUpload: (attachment: { url: string; content_type: string; file_name: string }) => void = () => {};
    const uploadAttachment = vi.fn(() => new Promise<{ url: string; content_type: string; file_name: string }>((resolve) => {
      resolveUpload = resolve;
    }));
    const store = new Map<string, ComposerSnapshot>();
    const revisions: Array<[string, string | undefined]> = [];
    const unsubscribe = subscribeComposerStore(store, id => {
      const saved = store.get(id);
      if (saved?.uploads?.[0]) revisions.push([saved.uploads[0].status, saved.revision]);
    });
    const props = {composerStore: store, uploadAttachment};
    const { rerender } = render(pane(CONV_A, props));
    const composer = screen.getByRole("textbox");
    fireEvent.drop(composer.closest("[data-dragging]") as HTMLElement, {
      dataTransfer: { files: [new File(["img"], "shot.png", { type: "image/png" })], types: ["Files"] }
    });
    await waitFor(() => expect(uploadAttachment).toHaveBeenCalledTimes(1));

    rerender(pane(CONV_B, props));
    resolveUpload({
      url: "http://im.local/im/uploads/shot.png",
      content_type: "image/png",
      file_name: "shot.png"
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Remove shot.png" })).not.toBeInTheDocument();
    });

    rerender(pane(CONV_A, props));
    expect(await screen.findByRole("button", { name: "Remove shot.png" })).toBeInTheDocument();
    unsubscribe();
    expect(revisions.map(([status]) => status)).toEqual(["queued", "uploading", "ready"]);
    expect(revisions[1][1]).toBe(revisions[0][1]);
    expect(revisions[2][1]).not.toBe(revisions[0][1]);
  });

  it("restores edits made in the Desktop composer and keeps the same draft revision when dismissing slash", () => {
    setDesktopBootContextForTest({ imOrigin: "https://drafts.test", contextEpoch: 2, platform: "darwin-arm64" });
    try {
      const view = render(pane(CONV_A, {selfUserId: "me"}));
      setComposerText(screen.getByRole("textbox"), "/");
      const revision = composerStoreFor("me").get(CONV_A.id)!.revision;
      expect(revision).toEqual(expect.any(String));
      fireEvent.keyDown(window, {key: "Escape"});
      const key = "crewden:composer-drafts::https://drafts.test::2::me";
      const saved = sessionStorage.getItem(key)!;
      expect(JSON.parse(saved)[CONV_A.id]).toMatchObject({draft: "/", revision, slashDismissed: true});
      view.unmount();
      resetComposerStores();
      sessionStorage.setItem(key, saved);
      render(pane(CONV_A, {selfUserId: "me"}));
      expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("/");
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    } finally { setDesktopBootContextForTest(undefined); }
  });

  it("does not clear text edited while the submitted message waits for its card save", async () => {
    let finish!: () => void;
    const saving = new Promise<void>(resolve => { finish = resolve; });
    const flush = vi.fn(async () => { await saving; return {}; });
    registerDraftHandle(CONV_A.id, 'slow-card', { flush });
    try {
      const send = vi.fn().mockResolvedValue(undefined);
      render(pane(CONV_A, { onSend: send }));
      setComposerText(screen.getByRole('textbox'), 'first submitted text');
      fireEvent.click(screen.getByRole('button', {name: 'Send'}));
      await waitFor(() => expect(flush).toHaveBeenCalled());
      setComposerText(screen.getByRole('textbox'), 'keep this newer draft');
      await act(async () => { finish(); });
      await waitFor(() => expect(send).toHaveBeenCalledWith('first submitted text', [], undefined, expect.any(String)));
      expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe('keep this newer draft');
    } finally { unregisterDraftHandle(CONV_A.id, 'slow-card'); }
  });

  it("lets another conversation keep typing while a send is in flight", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const onSend = vi.fn(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    const { rerender } = render(pane(CONV_A, { onSend }));
    await user.type(screen.getByRole("textbox"), "send from planner");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    rerender(pane(CONV_B, { onSend }));
    const composer = screen.getByRole("textbox");
    expect(composer).toHaveAttribute("contenteditable", "true");
    expect(composer).not.toHaveAttribute("aria-disabled", "true");
    await user.type(composer, "writer can still type");
    expect(readComposerSnapshot(composer).draft).toBe("writer can still type");
    resolveSend();
  });

  it("applies a distill seed to the target conversation only", async () => {
    const user = userEvent.setup();
    const seed = {
      id: "distill-c2",
      conversationId: CONV_B.id,
      text: "/skill:conversation-skill-distiller"
    };
    const { rerender } = render(pane(CONV_A));
    await user.type(screen.getByRole("textbox"), "unrelated planner draft");

    rerender(pane(CONV_A, { draftSeed: seed }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("unrelated planner draft");

    rerender(pane(CONV_B, { draftSeed: seed }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe(
      "/skill:conversation-skill-distiller"
    );

    rerender(pane(CONV_A, { draftSeed: seed }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("unrelated planner draft");
  });

  it("does not apply a leftover distill seed after remounting another conversation", async () => {
    const user = userEvent.setup();
    const store = new Map<string, ComposerSnapshot>();
    const seed = {
      id: "distill-c2",
      conversationId: CONV_B.id,
      text: "/skill:conversation-skill-distiller"
    };
    const { unmount } = render(pane(CONV_A, { composerStore: store }));
    await user.type(screen.getByRole("textbox"), "keep planner draft");
    unmount();

    render(pane(CONV_A, { composerStore: store, draftSeed: seed }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("keep planner draft");
  });

  it("does not clear another conversation's draft when a previous send succeeds", async () => {
    const user = userEvent.setup();
    let resolveSend: () => void = () => {};
    const onSend = vi.fn(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    const { rerender } = render(pane(CONV_A, { onSend }));
    await user.type(screen.getByRole("textbox"), "send from planner");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));

    rerender(pane(CONV_B, { onSend }));
    await user.type(screen.getByRole("textbox"), "keep writer draft");
    resolveSend();

    await waitFor(() => {
      expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("keep writer draft");
    });
    rerender(pane(CONV_A, { onSend }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
  });

  it("keeps a failed optimistic bubble scoped to the original conversation without blocking composer", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn().mockRejectedValue(new Error("send failed"));
    const { rerender } = render(pane(CONV_A, { onSend }));
    await user.type(screen.getByRole("textbox"), "retry later");
    await user.keyboard("{Enter}");
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: /Retry|重试/i })).toBeInTheDocument();

    rerender(pane(CONV_B, { onSend }));
    expect(screen.queryByText("retry later")).not.toBeInTheDocument();
    rerender(pane(CONV_A, { onSend }));
    expect(screen.getByText("retry later")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry|重试/i })).toBeInTheDocument();
  });

  it("restores the draft after the pane unmounts and remounts onto the same store", async () => {
    const user = userEvent.setup();
    const store = new Map<string, ComposerSnapshot>();
    const { unmount } = render(pane(CONV_A, { composerStore: store }));
    await user.type(screen.getByRole("textbox"), "survives leaving the chat");
    unmount();

    render(pane(CONV_A, { composerStore: store }));
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("survives leaving the chat");
  });

  it("restores the draft after remount under StrictMode", async () => {
    const user = userEvent.setup();
    const store = new Map<string, ComposerSnapshot>();
    const { unmount } = render(<StrictMode>{pane(CONV_A, { composerStore: store })}</StrictMode>);
    await user.type(screen.getByRole("textbox"), "survives leaving the chat");
    unmount();

    render(<StrictMode>{pane(CONV_A, { composerStore: store })}</StrictMode>);
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("survives leaving the chat");
  });
});

it("does not restore a removed conversation's draft after unmount or a late upload", async () => {
  const store = new Map<string, ComposerSnapshot>();
  let finishUpload!: (value: {url: string}) => void;
  const uploadAttachment = vi.fn(() => new Promise<{url: string}>(resolve => { finishUpload = resolve; }));
  const view = render(pane(CONV_A, {composerStore: store, uploadAttachment}));
  await userEvent.type(screen.getByRole("textbox"), "private draft");
  const file = new File(["private"], "note.txt", {type:"text/plain"});
  fireEvent.drop(screen.getByRole("textbox").closest("[data-dragging]")!, { dataTransfer:{files:[file],types:["Files"]} });
  await waitFor(() => expect(uploadAttachment).toHaveBeenCalled());
  act(() => forgetComposerConversation(store, CONV_A.id));
  view.unmount();
  await act(async () => { finishUpload({url:"/im/v1/conversations/c1/attachments/r1"}); });
  expect(store.has(CONV_A.id)).toBe(false);
  restoreComposerMembership(store, [CONV_A.id]);
  render(pane(CONV_A, {composerStore:store}));
  expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
});

it("keeps failed files across chats and sends only text without consuming attachments", async () => {
  const user = userEvent.setup();
  const uploadAttachment = vi.fn().mockRejectedValue(new Error("offline"));
  const onSend = vi.fn().mockResolvedValue(undefined);
  const view = render(pane(CONV_A, { uploadAttachment, onSend }));
  await user.type(screen.getByRole("textbox"), "keep my text");
  fireEvent.drop(screen.getByRole("textbox").closest("[data-dragging]") as HTMLElement, {
    dataTransfer: { files: [new File(["img"], "failed.png", { type: "image/png" })], types: ["Files"] }
  });
  expect(await screen.findByRole("button", { name: "Remove failed.png" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Send$/ })).toBeDisabled();
  view.rerender(pane(CONV_B, { uploadAttachment, onSend }));
  expect(screen.queryByText("failed.png")).not.toBeInTheDocument();
  view.rerender(pane(CONV_A, { uploadAttachment, onSend }));
  await user.click(screen.getByRole("button", { name: "Send text only" }));
  await waitFor(() => expect(onSend).toHaveBeenCalledWith("keep my text", [], undefined, expect.any(String)));
  expect(screen.getByRole("button", { name: "Remove failed.png" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send text only" })).toBeDisabled();
  expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
  uploadAttachment.mockResolvedValue({ url: "/im/v1/conversations/c1/attachments/file", content_type: "image/png", file_name: "failed.png" });
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument());
  expect(screen.getByRole("button", { name: /^Send$/ })).toBeEnabled();
});


it("fills a first PA example without sending or replacing an existing draft", async () => {
  setLanguage('en');
  const onSend = vi.fn();
  const client = createTestQueryClient();
  const withGuide = (conversation:Conversation, extra:Partial<MessagePaneProps>={}) => withQueryClient(client, pane(conversation,extra));
  const cooperationAgent = {id:"a-planner",name:"Planner",personal:true,online:true};
  const {rerender,unmount} = render(withGuide(CONV_A, { cooperationAgent, onSend}));
  const example='I have an idea I haven’t quite figured out. Help me think it through. Start by asking what I want to do, one question at a time.';
  await userEvent.click(await screen.findByRole('button',{name:/Untangle an idea/}));
  expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe(example);
  expect(screen.getByRole('textbox')).toHaveFocus();
  expect(onSend).not.toHaveBeenCalled();
  expect(screen.getByRole('button',{name:/Untangle an idea/})).toBeDisabled();
  insertComposerText(screen.getByRole('textbox'), ' Keep Friday free.');
  rerender(withGuide(CONV_B));
  expect(screen.queryByText('Let Planner get to know you')).not.toBeInTheDocument();
  rerender(withGuide(CONV_A,{cooperationAgent,onSend}));
  expect(readComposerSnapshot(screen.getByRole('textbox')).draft).toBe(example+' Keep Friday free.');
  expect(onSend).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button',{name:'Send'}));
  await waitFor(()=>expect(onSend).toHaveBeenCalledTimes(1));
  const sentMessage = {
    id:"first-user-message",conversation_id:CONV_A.id,sender:{type:"user" as const,id:"u1"},
    sender_user_id:"u1",sender_type:"user",content:example,attachments:[],permission_requests:[],
    delivery_status:"pending" as const,created_at:"2026-01-01T00:00:00Z",
  };
  rerender(withGuide(CONV_A,{cooperationAgent,onSend,messages:[sentMessage]}));
  expect(screen.queryByRole('region',{name:'Working agreement'})).not.toBeInTheDocument();
  rerender(withGuide(CONV_B));
  rerender(withGuide(CONV_A,{cooperationAgent,onSend,messages:[sentMessage]}));
  expect(screen.queryByRole('region',{name:'Working agreement'})).not.toBeInTheDocument();
  unmount();client.clear();
});

it("disables cooperation prompts while an attachment is uploading or waiting to retry", async () => {
  setLanguage('en');
  let rejectUpload!: (reason: Error) => void;
  const uploadAttachment = vi.fn(() => new Promise<{url:string}>((_resolve,reject) => { rejectUpload=reject; }));
  const client = createTestQueryClient();
  const {unmount} = render(withQueryClient(
    client,
    pane(CONV_A,{cooperationAgent:{id:"a-planner",name:"Planner",personal:true,online:true},uploadAttachment}),
  ));
  const example=/Untangle an idea/;
  expect(await screen.findByRole('button',{name:example})).toBeEnabled();
  fireEvent.drop(screen.getByRole('textbox').closest('[data-dragging]')!,{
    dataTransfer:{files:[new File(['img'],'first.png',{type:'image/png'})],types:['Files']}
  });
  await waitFor(()=>expect(uploadAttachment).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('button',{name:example})).toBeDisabled();
  await act(async()=>{rejectUpload(new Error('offline'));});
  expect(screen.getByRole('button',{name:'Retry'})).toBeInTheDocument();
  expect(screen.getByRole('button',{name:example})).toBeDisabled();
  await userEvent.click(screen.getByRole('button',{name:'Remove first.png'}));
  expect(screen.getByRole('button',{name:example})).toBeEnabled();
  unmount();client.clear();
});

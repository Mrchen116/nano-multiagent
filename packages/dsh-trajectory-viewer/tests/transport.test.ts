import { encodeTrajectoryValue } from "@nano/product-contracts";
import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import { createReadonlyTransport } from "../src/transport.js";

const dispose: (() => void)[] = [];
afterEach(() => { for (const close of dispose.splice(0)) close(); });

function channel(initialCatalog?: {capturedAt:number;result:unknown}) {
  const { port1, port2 } = new MessageChannel();
  const messages: Record<string, unknown>[] = [];
  const waiting: ((message: Record<string, unknown>) => void)[] = [];
  port2.on("message", (message) => {
    messages.push(message);
    waiting.shift()?.(message);
  });
  const generations: string[] = [];
  const transport = createReadonlyTransport(port1 as unknown as MessagePort, {
    onGenerationChanged: () => { generations.push("reconnect"); },
    initialCatalog,
  });
  dispose.push(() => { transport.dispose(); port1.close(); port2.close(); });
  return {
    transport, messages, generations,
    send: (value: unknown) => port2.postMessage(value),
    nextMessage: () => new Promise<Record<string, unknown>>(resolve => { waiting.push(resolve); }),
    respond: (request: Record<string, unknown>, value: unknown) => {
      port2.postMessage({ type: "result", requestId: request.requestId, value });
    },
    fail: (request: Record<string, unknown>, code: string) => {
      port2.postMessage({ type: "error", requestId: request.requestId, code, message: code });
    },
  };
}

const payload = { args: { request: { address: { kind: "session", sessionId: "selected" } } } };

describe("read-only native viewer transport", () => {
  it("rejects mutations and unknown channels before they can reach the parent", async () => {
    const c = channel();
    for (const endpoint of ["session/prompt", "session/cancel", "session/create", "session/rename", "commands/execute", "settings/set", "unknown/read"]) {
      await expect(c.transport.rpc.call("/api", endpoint, payload)).rejects.toThrow(/read.only/i);
    }
    await expect(c.transport.rpc.call("/rpc", "session/events", payload)).rejects.toThrow(/read.only/i);
    expect(c.messages).toEqual([]);
    const sent = c.nextMessage();
    const params = { args: { request: { ...payload.args.request, throughSeq: 31, beforeSeq: 22, maxMessages: 5 } } };
    const result = c.transport.rpc.call("/api", "session/events", params);
    const request = await sent;
    expect(request).toMatchObject({ type: "call", method: "session/page", params });
    const page = { cursor: 31, records: [{ type: 'event', event: { seq: 21, time: 100, type: 'turn/start', data: { turn: 3 } } }], hasMore: true };
    c.respond(request, { ok: true, value: page });
    await expect(result).resolves.toEqual({ ok: true, value: page });
    const toolStream = c.transport.rpc.open!("/api", "toolResults/watch", { args: { request: { sessionId: "selected", seq: 3 } } }, new AbortController().signal)[Symbol.asyncIterator]();
    const openedToolWatch = c.nextMessage();
    const firstToolFrame = toolStream.next();
    const watchReq = await openedToolWatch;
    expect(watchReq).toMatchObject({ type: "open", method: "toolResults/watch", initialBatch: true });
    c.respond(watchReq, { streamId: "tw1", initialBatch: { frames: [{ available: false }], done: true } });
    await expect(firstToolFrame).resolves.toEqual({ value: { available: false }, done: false });
  });

  it('uses the prepared catalog once, then performs fresh remote reads', async () => {
    const catalog={ok:true,value:{items:[{sessionId:'selected'}]}};
    const c=channel({capturedAt:Date.now(),result:catalog});
    await expect(c.transport.rpc.call('/api','session/list',{args:{request:{}}})).resolves.toEqual(catalog);
    expect(c.messages).toHaveLength(0);
    const sent=c.nextMessage(), fresh=c.transport.rpc.call('/api','session/list',{args:{request:{}}});
    const request=await sent;c.respond(request,{ok:true,value:{items:[]}});
    await expect(fresh).resolves.toEqual({ok:true,value:{items:[]}});
  });

  it.each([{request:{sessionId:'other'}}, {_request:{cursor:'next-page'}}])('does not satisfy a differently scoped request from the prepared catalog: %o', async args => {
    const c=channel({capturedAt:Date.now(),result:{ok:true,value:{items:[{sessionId:'selected'}]}}});
    const sent=c.nextMessage();
    const result=c.transport.rpc.call('/api','session/list',{args});
    const denied=expect(result).rejects.toThrow('scope');
    c.fail(await sent,'scope');await denied;
  });

  it.each(['expired','generation','disposed','aborted'])('does not reuse an invalid initial catalog: %s', async reason => {
    const c=channel({capturedAt:Date.now()-(reason==='expired'?5001:0),result:{ok:true,value:{items:[]}}});
    if(reason==='generation'){
      const sent=c.nextMessage(), changed=c.transport.rpc.call('/api','session/projections',payload);
      const rejected=expect(changed).rejects.toThrow('generation_changed');c.fail(await sent,'generation_changed');await rejected;
    }
    if(reason==='disposed')c.transport.dispose();
    const signal=new AbortController();if(reason==='aborted')signal.abort(new Error('left'));
    if(reason==='disposed'||reason==='aborted'){
      await expect(c.transport.rpc.call('/api','session/list',{args:{request:{}}},signal.signal)).rejects.toThrow();return;
    }
    const sent=c.nextMessage(), result=c.transport.rpc.call('/api','session/list',{args:{request:{}}});
    c.respond(await sent,{ok:true,value:{items:['fresh']}});
    await expect(result).resolves.toEqual({ok:true,value:{items:['fresh']}});
  });

  it("pulls one bounded batch only after native iteration consumes the previous batch", async () => {
    const c = channel();
    const stream = c.transport.rpc.open!("/api", "session/follow", payload, new AbortController().signal)[Symbol.asyncIterator]();
    expect(c.messages).toEqual([]);
    const opened = c.nextMessage();
    const first = stream.next();
    const request = await opened;
    expect(request).toMatchObject({ type: "open", method: "session/follow", params: payload });
    const pulled = c.nextMessage();
    c.respond(request, { streamId: "s1" });
    const pull = await pulled;
    expect(pull).toMatchObject({ type: "next", streamId: "s1" });
    c.respond(pull, { frames: [{ n: 1 }, { n: 2 }], done: false });
    await expect(first).resolves.toEqual({ value: { n: 1 }, done: false });
    await expect(stream.next()).resolves.toEqual({ value: { n: 2 }, done: false });
    expect(c.messages.filter(m => m.type === "next")).toHaveLength(1);
    const nextPull = c.nextMessage();
    const last = stream.next();
    const finalRequest = await nextPull;
    c.respond(finalRequest, { frames: [], done: true });
    await expect(last).resolves.toMatchObject({ done: true });
  });

  it("consumes the initial open batch before issuing another network pull", async () => {
    const c = channel();
    const stream = c.transport.rpc.open!("/api", "session/follow", payload, new AbortController().signal)[Symbol.asyncIterator]();
    const opened = c.nextMessage(), first = stream.next();
    const request = await opened;
    expect(request.initialBatch).toBe(true);
    c.respond(request, { streamId: "fast", initialBatch: { frames: [{ n: 1 }, { n: 2 }], done: false } });
    await expect(first).resolves.toEqual({ value: { n: 1 }, done: false });
    await expect(stream.next()).resolves.toEqual({ value: { n: 2 }, done: false });
    expect(c.messages.filter(m => m.type === "next")).toHaveLength(0);
    const pulled = c.nextMessage(), final = stream.next();
    const pull = await pulled;
    expect(pull).toMatchObject({ type: "next", streamId: "fast" });
    c.respond(pull, { frames: [], done: true });
    await expect(final).resolves.toMatchObject({ done: true });
  });

  it.each([false, true])("reassembles multi-batch native snapshots and large unary pages, initialBatch=%s", async initialBatch => {
    const c = channel();
    const opening = { type: "snapshot", records: [{ text: '历史😀"\\'.repeat(160_000) }] };
    const parts = [...encodeTrajectoryValue(opening)];
    expect(parts.length).toBeGreaterThan(2);
    const stream = c.transport.rpc.open!("/api", "session/follow", payload, new AbortController().signal)[Symbol.asyncIterator]();
    const opened = c.nextMessage(), first = stream.next();
    const open = await opened;
    let pulled = c.nextMessage();
    c.respond(open, { streamId: "large", ...(initialBatch ? { initialBatch: { frames: [parts[0]], done: false } } : {}) });
    let published = false;
    void first.then(() => { published = true; });
    for (let i = initialBatch ? 1 : 0; i < parts.length; i++) {
      const request = await pulled;
      if (i + 1 < parts.length) pulled = c.nextMessage();
      expect(published).toBe(false);
      c.respond(request, { frames: [parts[i]], done: i + 1 === parts.length });
    }
    await expect(first).resolves.toEqual({ value: opening, done: false });
    const released = c.nextMessage();
    await expect(stream.next()).resolves.toMatchObject({ done: true });
    expect(await released).toMatchObject({ type: "abort", streamId: "large" });

    const sent = c.nextMessage();
    const page = c.transport.rpc.call("/api", "session/events", payload);
    const request = await sent;
    const response = { type: "result", requestId: request.requestId, value: { ok: true, value: opening } };
    for (const part of encodeTrajectoryValue(response)) c.send(part);
    await expect(page).resolves.toEqual(response.value);
  });

  it("aborts a pending read and releases its stream without invoking Agent cancellation", async () => {
    const c = channel();
    const abort = new AbortController();
    const stream = c.transport.rpc.open!("/api", "session/control", { args: {} }, abort.signal)[Symbol.asyncIterator]();
    const opened = c.nextMessage();
    const read = stream.next();
    const rejected = expect(read).rejects.toThrow();
    const request = await opened;
    const pulled = c.nextMessage();
    c.respond(request, { streamId: "s1" });
    await pulled;
    const canceled = c.nextMessage();
    abort.abort(new Error("viewer left"));
    expect(await canceled).toMatchObject({ type: "abort", streamId: "s1" });
    await rejected;
    expect(c.messages.some(m => m.method === "session/cancel")).toBe(false);
  });

  it("keeps readiness local and closes its hold when the native generation ends", async () => {
    const c = channel();
    const abort = new AbortController();
    const events = c.transport.rpc.open!("/api", "$events", { args: {} }, abort.signal)[Symbol.asyncIterator]();
    expect((await events.next()).value).toMatchObject({ type: "ready", host: { home: "" } });
    expect(c.messages).toEqual([]);
    const waiting = events.next();
    abort.abort();
    await expect(waiting).resolves.toMatchObject({ done: true });
  });

  it("requests a new native generation on generation_changed instead of reopening within the stream", async () => {
    const c = channel();
    const sent = c.nextMessage();
    const result = c.transport.rpc.call("/api", "session/projections", { args: { request: { sessionId: "selected" } } });
    const failed = expect(result).rejects.toThrow("generation_changed");
    c.fail(await sent, "generation_changed");
    await failed;
    expect(c.generations).toEqual(["reconnect"]);
    expect(c.messages).toHaveLength(1);
  });
});

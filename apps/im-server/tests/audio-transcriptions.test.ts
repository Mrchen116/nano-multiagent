import { registerActiveUser } from './helpers/team-fixture.js';
import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "im-voice-"));
  const app = await createServer({ dbPath: join(dir, "im.db"), publicUrl: "http://localhost" });
  cleanup.push(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const { access_token } = await registerActiveUser(app.im.identity, "voice", "password-123", "Voice");
  const audio = Buffer.from("00000018667479704d344120", "hex");
  const post = (token = access_token, payload = audio, mime = "audio/mp4") => app.inject({
    method: "POST", url: "/im/v1/audio/transcriptions", payload,
    headers: { authorization: `Bearer ${token}`, "content-type": mime },
  });
  return { app, access_token, post, audio };
}

it("transcribes for an ordinary personal account with the IM key and original audio", async () => {
  const { post, audio } = await fixture();
  vi.stubEnv("IM_OPENAI_TRANSCRIPTION_API_KEY", "test-key");
  const upstream = vi.fn<typeof fetch>(async (_url, options) => {
    const form = options!.body as FormData;
    expect(form.get("model")).toBe("gpt-transcribe");
    const clip = form.get("file") as File;
    expect(clip.name).toBe("speech.m4a");
    expect(Buffer.from(await clip.arrayBuffer())).toEqual(audio);
    return Response.json({ text: "  保留原语言。 " });
  });
  vi.stubGlobal("fetch", upstream);
  const result = await post();
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ text: "保留原语言。" });
  expect(upstream).toHaveBeenCalledWith("https://api.openai.com/v1/audio/transcriptions",
    expect.objectContaining({ method: "POST", headers: { Authorization: "Bearer test-key" } }));
});

it("rejects unavailable, unauthenticated, malformed and oversized requests before billing", async () => {
  const { post, audio } = await fixture();
  const upstream = vi.fn(); vi.stubGlobal("fetch", upstream);
  vi.stubEnv("IM_OPENAI_TRANSCRIPTION_API_KEY", "");
  expect((await post()).statusCode).toBe(503);
  vi.stubEnv("IM_OPENAI_TRANSCRIPTION_API_KEY", "test-key");
  expect((await post("invalid")).statusCode).toBe(401);
  expect((await post(undefined, audio, "text/plain")).statusCode).toBe(415);
  expect((await post(undefined, Buffer.from("invalid"))).statusCode).toBe(422);
  expect((await post(undefined, Buffer.alloc(1024 * 1024 + 1))).statusCode).toBe(413);
  expect(upstream).not.toHaveBeenCalled();
});

it("releases the busy slot on failure and bounds each user's upstream calls", async () => {
  const { post } = await fixture();
  vi.stubEnv("IM_OPENAI_TRANSCRIPTION_API_KEY", "test-key");
  let finish!: (response: Response) => void;
  const upstream = vi.fn().mockImplementationOnce(() => new Promise<Response>(res => { finish = res; }))
    .mockImplementation(async () => Response.json({ text: "" }));
  vi.stubGlobal("fetch", upstream);
  const first = post().then(result => result);
  await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1));
  expect((await post()).statusCode).toBe(429);
  finish(new Response("upstream secret", { status: 401 }));
  const error = await first;
  expect(error.statusCode).toBe(502);
  expect(error.body).not.toContain("upstream secret");
  for (let n = 0; n < 5; n++) expect((await post()).statusCode).toBe(422);
  expect((await post()).statusCode).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(6);
});

it("keeps invalid speech distinct from an upstream failure or deadline", async () => {
  const { post } = await fixture();
  vi.stubEnv("IM_OPENAI_TRANSCRIPTION_API_KEY", "test-key");
  const upstream = vi.fn().mockResolvedValueOnce(new Response(null, { status: 400 }))
    .mockRejectedValueOnce(new TypeError("network failure"))
    .mockResolvedValueOnce({ ok: true, json: async () => { throw new Error("body timed out"); } });
  vi.stubGlobal("fetch", upstream);
  expect((await post()).statusCode).toBe(422);
  expect((await post()).statusCode).toBe(502);
  const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
  try { expect((await post()).statusCode).toBe(504); } finally { deadline.mockRestore(); }
});

it("aborts upstream transcription on client disconnect so an immediate retry is not blocked", async () => {
  const { app, access_token, post, audio } = await fixture();
  vi.stubEnv("IM_OPENAI_TRANSCRIPTION_API_KEY", "test-key");
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  let upstreamAborted = false;
  const upstream = vi.fn<typeof fetch>()
    .mockImplementationOnce((_url, options) => new Promise<Response>((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => {
        upstreamAborted = true;
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    }))
    .mockResolvedValueOnce(Response.json({ text: "重录成功。" }));
  vi.stubGlobal("fetch", upstream);

  const clientReq = http.request(`${address}/im/v1/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${access_token}`, "content-type": "audio/mp4" },
  });
  clientReq.on("error", () => {});
  clientReq.end(audio);

  await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1));
  clientReq.destroy();
  await vi.waitFor(() => expect(upstreamAborted).toBe(true));

  const retry = await post();
  expect(retry.statusCode).toBe(200);
  expect(retry.json()).toEqual({ text: "重录成功。" });
});

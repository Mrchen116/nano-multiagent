import type { FastifyInstance } from "fastify";
import { fail, type ImContext } from "./context.js";

/** Transcribe an ephemeral composer clip using the IM operator's OpenAI project. */
export function registerAudioTranscriptions(app: FastifyInstance, ctx: ImContext) {
  const active = new Set<string>();
  app.register(async routes => {
    routes.addContentTypeParser("audio/mp4", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    routes.post("/im/v1/audio/transcriptions", {
      bodyLimit: 1024 * 1024,
      onRequest: async req => { ctx.identity.authenticateRequest(req); },
    }, async (req, reply) => {
      const user = ctx.identity.authenticateRequest(req);
      const key = process.env.IM_OPENAI_TRANSCRIPTION_API_KEY?.trim();
      if (!key) fail(503, "transcription_not_configured");
      if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "audio/mp4") fail(415, "expected_m4a_audio");
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.toString("ascii", 4, 8) !== "ftyp")
        fail(422, "invalid_audio");
      if (active.has(user.id)) fail(429, "transcription_busy");
      ctx.identity.rateLimit(`audio-transcription:${user.id}`, 6, 60);
      active.add(user.id);
      const clientAbort = new AbortController();
      const onClose = () => {
        if (!reply.raw.writableEnded) clientAbort.abort();
      };
      reply.raw.on("close", onClose);
      try {
        const form = new FormData();
        form.set("model", "gpt-transcribe");
        form.set("file", new Blob([new Uint8Array(bytes)], { type: "audio/mp4" }), "speech.m4a");
        const deadline = AbortSignal.timeout(45_000);
        const signal = AbortSignal.any([deadline, clientAbort.signal]);
        const unavailable = (): never => {
          if (clientAbort.signal.aborted) fail(499, "transcription_cancelled");
          return deadline.aborted
            ? fail(504, "transcription_timeout")
            : fail(502, "transcription_unavailable");
        };
        const upstream = await fetch("https://api.openai.com/v1/audio/transcriptions", {
          method: "POST", headers: { Authorization: `Bearer ${key}` },
          body: form, signal, redirect: "error",
        }).catch(unavailable);
        if (clientAbort.signal.aborted) {
          await upstream.body?.cancel();
          return reply.code(499).send({ detail: "transcription_cancelled" });
        }
        if (!upstream.ok) {
          await upstream.body?.cancel();
          if (upstream.status === 400 || upstream.status === 422) fail(422, "invalid_audio");
          fail(502, "transcription_unavailable");
        }
        const result = await upstream.json().catch(unavailable);
        if (typeof result?.text !== "string") fail(502, "transcription_unavailable");
        const text = result.text.trim();
        if (!text) fail(422, "no_speech");
        return reply.header("Cache-Control", "no-store").send({ text });
      } finally {
        reply.raw.off("close", onClose);
        active.delete(user.id);
      }
    });
  });
}

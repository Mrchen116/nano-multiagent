import { expect, it, vi } from "vitest";
import { backgroundRead } from "./background-read";

it("holds auxiliary slots through completion, removes cancelled waiters and recovers a failed slot", async () => {
  const signal = new AbortController().signal;
  const release: Array<() => void> = [];
  const active = Array.from({length: 3}, () =>
    backgroundRead(signal, () => new Promise<void>(resolve => release.push(resolve))));
  const cancelled = new AbortController();
  const staleRead = vi.fn(async () => {});
  const stale = backgroundRead(cancelled.signal, staleRead);
  const fails = vi.fn(async () => { throw new Error("offline"); });
  const failure = backgroundRead(signal, fails);
  const readNext = vi.fn(async () => "ready");
  const next = backgroundRead(signal, readNext);
  cancelled.abort();
  await expect(stale).rejects.toHaveProperty("name", "AbortError");
  expect(release).toHaveLength(3);
  expect(fails).not.toHaveBeenCalled();
  expect(readNext).not.toHaveBeenCalled();
  release.shift()!();
  await expect(failure).rejects.toThrow("offline");
  await expect(next).resolves.toBe("ready");
  expect(staleRead).not.toHaveBeenCalled();
  release.forEach(done => done());
  await Promise.all(active);
});

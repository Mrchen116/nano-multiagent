import { afterEach, expect, it, vi } from "vitest";

import { randomUuid } from "./random-uuid";

afterEach(() => vi.unstubAllGlobals());

it("uses the browser UUID generator when available", () => {
  const randomUUID = vi.fn(() => "e5f26a70-fe73-42c8-863b-c9cf7ee6b282");
  vi.stubGlobal("crypto", { randomUUID });
  expect(randomUuid()).toBe("e5f26a70-fe73-42c8-863b-c9cf7ee6b282");
  expect(randomUUID).toHaveBeenCalledOnce();
});

it("formats fresh Web Crypto bytes as UUID v4 on plain HTTP", () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(0xff));
  vi.stubGlobal("crypto", { getRandomValues });
  expect(randomUuid()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  getRandomValues.mockImplementationOnce(bytes => bytes.fill(0));
  expect(randomUuid()).toBe("00000000-0000-4000-8000-000000000000");
  expect(getRandomValues).toHaveBeenCalledTimes(2);
});

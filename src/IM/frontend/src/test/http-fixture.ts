import { vi } from "vitest";

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;

/** Keep the URL observed at dispatch and the original init, including the caller's AbortSignal. */
export function httpFixture(
  serve: (url: string, init: RequestInit | undefined, input: RequestInfo | URL) => Promise<Response>,
  errors: "reject" | "throw" = "reject",
) {
  const sent: { url: string; init?: RequestInit }[] = [];
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    try {
      const url = String(input);
      sent.push({ url, init });
      return serve(url, init, input);
    } catch (error) {
      if (errors === "throw") throw error;
      return Promise.reject(error);
    }
  });
  return Object.assign(fetch, { sent });
}

/** A case can answer a request or pass its original input through to the existing fixture. */
export function stubHttpOverride(fallback: typeof fetch, answer: Handler) {
  const mock = httpFixture(async (url, init, input) => answer(url, init) ?? fallback(input, init));
  vi.stubGlobal("fetch", mock);
  return mock;
}

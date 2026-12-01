import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { subscribeUserStream } from "../../../realtime/user-stream";
import { useNodeDirectoryEvents } from "./use-node-directory-events";

vi.mock("../../../realtime/user-stream", () => ({subscribeUserStream: vi.fn(() => () => {})}));

it("keeps the first HTTP snapshot and refreshes in the background after a connection break", async () => {
  const client = new QueryClient();
  const refresh = vi.spyOn(client, "refetchQueries");
  renderHook(useNodeDirectoryEvents, {wrapper: ({children}) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>});
  const subscriber = vi.mocked(subscribeUserStream).mock.calls[0][0];
  act(() => { subscriber.onReadContinuity?.(null); subscriber.onRecovery?.(); });
  expect(refresh).not.toHaveBeenCalled();

  act(() => {
    subscriber.onReadContinuity?.("owner");
    subscriber.onReadContinuity?.(null);
    expect(subscriber.onRecovery?.()).toBeUndefined();
  });
  await waitFor(() => expect(refresh).toHaveBeenCalledWith(
    {queryKey:["settings", "nodes"], exact:true, type:"active"}, {cancelRefetch:false},
  ));
});

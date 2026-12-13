import { testAuthUser } from "../test/auth-user";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";

import { useAuthStore } from "../features/auth/auth-store";
import { App } from "./App";
import { PeopleDirectoryPage } from "../features/people/people-directory-page";
import { interactionDraftRecord, noteDraftSaved, resetInteractionBackground } from "../features/chat/interaction-background";
import { AppProviders } from "./providers";
import * as streamModule from "../realtime/user-stream";

const SAMPLE_USER = testAuthUser("user-1", "you", "You");

let capturedQueryClient: QueryClient | null = null;

function QueryClientCapture() {
  capturedQueryClient = useQueryClient();
  return null;
}

describe("App shell", () => {
  beforeEach(() => {
    capturedQueryClient = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      Response.json(String(input).endsWith("/nodes") ? [] : { items: [] })
    );
    localStorage.clear();
    useAuthStore.getState().setSession({
      access_token: "t",
      user: SAMPLE_USER
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
  });

  afterEach(() => {
    resetInteractionBackground();
    vi.restoreAllMocks();
  });

  it("opens People through the app shell without starting a full avatar-directory fetch", async () => {
    vi.spyOn(streamModule, "subscribeUserStream").mockImplementation(() => () => undefined);
    const fetch = vi.mocked(globalThis.fetch).mockImplementation(async input => {
      if (String(input).endsWith("/people/peer")) {
        return Response.json({person:{user_id:"peer",kind:"human",display_name:"Teammate",username:"peer"},agents:[]});
      }
      if (String(input).includes("/im/v1/people")) {
        return Response.json({
          items: [{person:{user_id:"peer",kind:"human",display_name:"Teammate",username:"peer"},agents:[]}],
          next_cursor: "page-two",
        });
      }
      return Response.json({items:[]});
    });
    render(<AppProviders><MemoryRouter initialEntries={["/people"]}>
      <Routes><Route element={<App />}><Route path="/people" element={<PeopleDirectoryPage />} /></Route></Routes>
    </MemoryRouter></AppProviders>);
    expect(await screen.findByTestId("person-row-peer")).toBeVisible();
    await waitFor(() => expect(fetch.mock.calls.some(([input]) => String(input).endsWith("/people/peer"))).toBe(true));
    const requested = fetch.mock.calls.map(([input]) => String(input));
    expect(requested.filter(path => path.includes("/im/v1/people"))).toHaveLength(2);
    expect(requested.some(path => path.includes("/im/v1/contacts"))).toBe(false);
  });

  it("shows shared-stream recovery and clears it when the connection returns", () => {
    const spy = vi.spyOn(streamModule, "subscribeUserStream").mockImplementation(() => () => undefined);
    render(<AppProviders><MemoryRouter><App /></MemoryRouter></AppProviders>);
    act(() => {
      for (const [subscriber] of spy.mock.calls) subscriber.onConnectionStatus?.({ kind: "cooldown", retryAt: Date.now() + 30000 });
    });
    expect(screen.getByRole("status")).not.toHaveTextContent(/\d+/);
    expect(screen.queryByRole("link", { name: /sign in again/i })).not.toBeInTheDocument();
    act(() => {
      for (const [subscriber] of spy.mock.calls) subscriber.onConnectionStatus?.({ kind: "reconnecting", retryAt: Date.now() + 8000 });
    });
    expect(screen.getByRole("button", { name: /retry now|立即重试/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /sign in again/i })).not.toBeInTheDocument();
    act(() => {
      for (const [subscriber] of spy.mock.calls) subscriber.onConnectionStatus?.(null);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("discards this browser's pending card background when navigating out of chat", async () => {
    vi.spyOn(streamModule, "subscribeUserStream").mockImplementation(() => () => undefined);
    resetInteractionBackground(SAMPLE_USER.id);
    const record = interactionDraftRecord("open-chat", "card");
    record.update({ '$body': 'Private edit' }, true);
    const through = "2026-11-09T11:00:00.000Z";
    noteDraftSaved("open-chat", through);
    render(<AppProviders><MemoryRouter initialEntries={["/chat/open-chat"]}><App /></MemoryRouter></AppProviders>);

    fireEvent.click(screen.getByRole("link", { name: /agents|智能体/i }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/open-chat/interaction-background/discard"),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ through }) })));
    expect(record.current).toBe(false);
  });

  it("clears inaccessible chat data after membership changes even off the chat route", async () => {
    const fake = vi.fn(() => ({ onclick: null, close: vi.fn() })) as unknown as typeof Notification & {
      permission: NotificationPermission;
      requestPermission: () => Promise<NotificationPermission>;
    };
    fake.permission = "granted";
    fake.requestPermission = vi.fn(async (): Promise<NotificationPermission> => "granted");
    (globalThis as unknown as { Notification: unknown }).Notification = fake;
    const spy = vi.spyOn(streamModule, "subscribeUserStream").mockImplementation(() => () => undefined);
    render(
      <AppProviders>
        <MemoryRouter>
          <App />
          <QueryClientCapture />
        </MemoryRouter>
      </AppProviders>
    );
    capturedQueryClient!.setQueryData(["chat", "conversations"], [{ id: "removed-chat" }]);
    capturedQueryClient!.setQueryData(["chat", "messages", "removed-chat"], { items: ["private message"] });
    await act(async () => {
      for (const [subscriber] of spy.mock.calls) subscriber.onEvent({eventType:"conversation.membership_changed",payload:{conversation_id:"removed-chat"}});
    });
    await waitFor(() => expect(capturedQueryClient!.getQueryData(["chat", "conversations"])).toEqual([]));
    expect(capturedQueryClient!.getQueryData(["chat", "messages", "removed-chat"])).toBeUndefined();
    spy.mockRestore();
    delete (globalThis as unknown as { Notification?: unknown }).Notification;
  });

  it("keeps cache for same-user refresh and clears it when the authenticated identity changes or leaves", () => {
    render(
      <AppProviders>
        <QueryClientCapture />
      </AppProviders>
    );
    capturedQueryClient!.setQueryData(["chat", "conversations"], ["cached"]);

    act(() => useAuthStore.getState().setTokens({ access_token: "t-2", }));
    expect(capturedQueryClient!.getQueryData(["chat", "conversations"])).toEqual(["cached"]);

    capturedQueryClient!.setQueryData(["settings", "nodes"], ["user-a-node"]);
    act(() => useAuthStore.getState().setSession({
      access_token: "user-b-token",
      user: { ...SAMPLE_USER, id: "user-2", username: "other", owner_id: "user-2" }
    }));

    expect(capturedQueryClient!.getQueryData(["settings", "nodes"])).toBeUndefined();

    capturedQueryClient!.setQueryData(["chat", "conversations"], ["user-b-cache"]);
    act(() => useAuthStore.getState().clear());
    expect(capturedQueryClient!.getQueryData(["chat", "conversations"])).toBeUndefined();
  });
});

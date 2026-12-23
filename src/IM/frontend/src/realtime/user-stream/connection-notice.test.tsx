import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";

import { useAuthStore } from "../../features/auth/auth-store";
import * as authSession from "../../features/auth/auth-session";
import * as userStream from "./index";
import { UserStreamConnectionNotice } from "./connection-notice";

describe("UserStreamConnectionNotice", () => {
  let pushStatus: ((status: userStream.UserStreamConnectionStatus) => void) | null = null;

  beforeEach(() => {
    pushStatus = null;
    useAuthStore.getState().clear();
    vi.spyOn(userStream, "subscribeUserStream").mockImplementation((sub) => {
      pushStatus = sub.onConnectionStatus ?? null;
      return () => {
        pushStatus = null;
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.getState().clear();
  });

  it("renders a lightweight stream reconnecting banner with Retry now and no sign-in link", async () => {
    const retrySpy = vi.spyOn(userStream, "retryUserStreamNow").mockImplementation(() => {});
    render(
      <MemoryRouter>
        <UserStreamConnectionNotice />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    act(() => {
      pushStatus?.({ kind: "reconnecting", retryAt: Date.now() + 8_000 });
    });

    const notice = screen.getByRole("status");
    expect(notice).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    const retryBtn = screen.getByRole("button", { name: /retry now|立即重试/i });
    await userEvent.click(retryBtn);
    expect(retrySpy).toHaveBeenCalledTimes(1);
  });

  it("renders a single unified offline banner without Retry bypass on cooldown or duplicate banners", async () => {
    const retryOfflineSpy = vi.spyOn(authSession, "retryOfflineSessionNow").mockImplementation(() => {});
    useAuthStore.setState({
      sessionMode: "offline_cached",
      offlineRecovering: true,
      offlineRetryAt: Date.now() + 6_000,
    });
    render(
      <MemoryRouter>
        <UserStreamConnectionNotice />
      </MemoryRouter>,
    );
    act(() => {
      pushStatus?.({ kind: "reconnecting", retryAt: Date.now() + 10_000 });
    });

    const notices = screen.getAllByRole("status");
    expect(notices).toHaveLength(1);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /retry now|立即重试/i }));
    expect(retryOfflineSpy).toHaveBeenCalledTimes(1);

    // Switch back to online and emit cooldown: no retry button and no sign-in link.
    act(() => {
      useAuthStore.setState({ sessionMode: "online", offlineRecovering: false, offlineRetryAt: null });
      pushStatus?.({ kind: "cooldown", retryAt: Date.now() + 25_000 });
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();

    expect(screen.getByRole("status")).not.toHaveTextContent(/拒绝|declined/i);
    act(() => pushStatus?.({kind:"cooldown", retryAt: Date.now() + 25_000, policyRejected:true}));
    expect(screen.getByRole("status")).toHaveTextContent(/拒绝|declined/i);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    // Replaced (4009) status shows calm paused notice with a working Retry now button.
    const retrySpy = vi.spyOn(userStream, "retryUserStreamNow").mockImplementation(() => {});
    act(() => {
      pushStatus?.({ kind: "replaced", retryAt: null });
    });
    expect(screen.getByRole("status")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /retry now|立即重试/i }));
    expect(retrySpy).toHaveBeenCalledTimes(1);
  });
});

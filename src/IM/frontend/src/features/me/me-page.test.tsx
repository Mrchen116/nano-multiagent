import { createTestQueryClient, withMemoryRouter } from "../../test/query-providers";
import { testAuthUser } from "../../test/auth-user";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route, Routes } from "react-router-dom";

import { useAuthStore } from "../auth/auth-store";
import { I18N_STORAGE_KEY, setLanguage } from "../../i18n";
import { LoginPage } from "../auth/login-page";
import { settingsNode } from "../../test/agent-settings-fixtures";
import { MePage } from "./me-page";

vi.mock("../settings/im-settings-api", () => ({
  listNodes: vi.fn(async () => [])
}));

const SAMPLE_USER = testAuthUser("user-1", "alex", "Alex Chen");

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}

function renderMe(queryClient = createTestQueryClient()) {
  return render(
    withMemoryRouter(
      queryClient,
      <Routes>
        <Route path="/me" element={<MePage />} />
        <Route path="/settings/account" element={<div data-testid="desktop-account-dest">Account settings</div>} />
        <Route path="/login" element={<LoginPage />} />
      </Routes>,
      { initialEntries: ["/me"] },
    )
  );
}

describe("MePage", () => {
  beforeEach(() => {
    localStorage.clear();
    setLanguage("en");
    setViewportWidth(390);
    useAuthStore.getState().setSession({
      access_token: "t",
      user: SAMPLE_USER
    });
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("shows @username without leaking internal user.id and renders clear user-facing titles and subtitles in EN", () => {
    renderMe();
    expect(screen.getByRole("heading", { name: /me/i })).toBeInTheDocument();
    expect(screen.getByText("Alex Chen")).toBeInTheDocument();
    expect(screen.getByText("@alex")).toBeInTheDocument();
    expect(screen.queryByText("user-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("me-row-account")).toHaveAttribute("href", "/settings/account");
    expect(screen.getByTestId("me-row-general")).toHaveAttribute("href", "/settings/general");
    expect(screen.getByTestId("me-row-nodes")).toHaveAttribute("href", "/settings/nodes");
    expect(screen.getByTestId("me-row-nodes")).toHaveTextContent("Nodes");
    expect(screen.getByTestId("me-row-nodes")).toHaveTextContent(/Connect and manage nodes for your assistants/i);
    expect(screen.getByRole("link", { name: /AI Models & API/i })).toHaveAttribute("href", "/settings/models");
    expect(screen.getByRole("link", { name: /AI Models & API/i })).toHaveTextContent(/AI model providers and API keys/i);
    expect(screen.getByTestId("me-row-policies")).toHaveAttribute("href", "/settings/policies");
    expect(screen.getByTestId("me-row-policies")).toHaveTextContent("Storage capacity");
    expect(screen.getByTestId("me-row-policies")).toHaveTextContent(/Service attachment usage & member quotas/i);
    expect(screen.getByRole("link", { name: /Team members/i })).toHaveAttribute("href", "/settings/company");
    expect(screen.getByRole("button", { name: /sign out/i })).toBeInTheDocument();
  });

  it("counts only owned computers that can accept work", async () => {
    setLanguage("zh");
    useAuthStore.getState().setSession({
      access_token: "t",
      user: { ...SAMPLE_USER, owned_node_ids: ["ready", "recovering"] }
    });
    const client = createTestQueryClient();
    client.setQueryData(["settings", "nodes"], [
      settingsNode({ node_id: "ready" }),
      settingsNode({ node_id: "other" }),
      settingsNode({ node_id: "recovering", update: {
        installation: "managed", current: null, target: null, available: false, reason: "recovery_required", install_command: "",
        operation: { id: "op", state: "recovery_required", cancel_requested: false, relay_gated: true, request_id: "r" }
      } })
    ]);
    renderMe(client);
    expect(await screen.findByText("共 2 个节点 · 1 个在线")).toBeVisible();
  });

  it("gracefully omits @ handle when username is blank without falling back to internal user.id", () => {
    useAuthStore.getState().setSession({
      access_token: "t",
      user: { ...SAMPLE_USER, id: "uuid-secret-999", username: "" }
    });
    renderMe();
    expect(screen.getByText("Alex Chen")).toBeInTheDocument();
    expect(screen.queryByText(/uuid-secret-999/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("me-identity-username")).not.toBeInTheDocument();
  });

  it("redirects desktop viewports away from /me to /settings/account", () => {
    setViewportWidth(1280);
    renderMe();
    expect(screen.getByTestId("desktop-account-dest")).toBeInTheDocument();
    expect(screen.queryByTestId("me-page")).not.toBeInTheDocument();
  });

  it("switching language to 中文 changes visible copy to plain Chinese terms and persists to localStorage", async () => {
    renderMe();
    await userEvent.click(screen.getByRole("button", { name: /^中$/ }));
    expect(screen.getByRole("heading", { name: "我" })).toBeInTheDocument();
    expect(screen.getByTestId("me-row-nodes")).toHaveTextContent("节点");
    expect(screen.getByTestId("me-row-nodes")).toHaveTextContent("连接和管理运行助手的节点");
    expect(screen.getByRole("link", { name: /AI 模型与 API/ })).toHaveTextContent("模型接入与 API 密钥配置");
    expect(screen.getByTestId("me-row-policies")).toHaveTextContent("存储容量");
    expect(screen.getByTestId("me-row-policies")).toHaveTextContent("查看服务附件占用与成员用量");
    expect(screen.getByRole("link", { name: /成员管理/ })).toHaveTextContent("成员审批与团队访问权限");
    expect(localStorage.getItem(I18N_STORAGE_KEY)).toBe("zh");
  });

  it("sign-out clears the auth store and redirects to /login", async () => {
    renderMe();
    await userEvent.click(screen.getByRole("button", { name: /sign out/i }));
    expect(useAuthStore.getState().user).toBeNull();
    expect(screen.getByRole("heading", { name: /welcome back/i })).toBeInTheDocument();
  });

});

/**
 * PermissionCard tests (feat-1208: unified light card, ACP-first human-readable presentation,
 * Scheme A lightweight denial note, and 5 terminal audit states for standalone approvals).
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/auth-fetch", () => ({
  authFetch: vi.fn(),
}));

import "../../../i18n";
import { setLanguage } from "../../../i18n";
import * as authFetchModule from "../../auth/auth-fetch";
import type { PermissionOption, PermissionRequest } from "../chat-types";
import { PermissionCard } from "./permission-card";

const SAMPLE_OPTIONS: PermissionOption[] = [
  { id: "allow_once", label: "Allow once", description: "Allow this single action" },
  { id: "deny", label: "Deny", description: "Block this action" },
  { id: "allow_session", label: "Allow for session", description: "Allow all calls this session" },
];

const SAMPLE_REQUEST: PermissionRequest = {
  request_id: "req-abc",
  tool_name: "bash",
  tool_input: { command: "rm -rf /tmp/old" },
  question: "Allow bash to run this command?",
  options: SAMPLE_OPTIONS,
  status: "pending",
};

describe("PermissionCard — pending state", () => {
  it("renders natural-language title, target summary, options, and collapsed details by default", async () => {
    const user = userEvent.setup();
    render(
      <PermissionCard
        request={SAMPLE_REQUEST}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByTestId("permission-title")).toHaveTextContent("Request to run command");
    expect(screen.getByTestId("permission-target")).toHaveTextContent("rm -rf /tmp/old");
    expect(screen.getByRole("button", { name: /allow once/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /deny/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /allow for session/i })).toBeInTheDocument();

    // Scheme A: denial note input is collapsed behind a lightweight toggle until clicked.
    expect(screen.queryByTestId("permission-reason-input")).not.toBeInTheDocument();
    expect(screen.getByTestId("permission-reason-toggle")).toBeInTheDocument();

    // Raw JSON is hidden by default until user expands details.
    expect(screen.queryByTestId("permission-tool-input")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("permission-details-toggle"));
    expect(screen.getByTestId("permission-tool-input")).toHaveTextContent("rm -rf /tmp/old");
    expect(screen.getByTestId("permission-tool-name")).toHaveTextContent("bash");
  });

  it("localizes known decisions and keeps an unknown backend label", async () => {
    await act(async () => setLanguage("zh"));
    try {
      const request: PermissionRequest = {
        ...SAMPLE_REQUEST,
        options: [
          ...SAMPLE_OPTIONS,
          { id: "allow_always", label: "Always allow", description: "Remember" },
          { id: "some_custom_id", label: "Custom Action", description: "x" },
        ],
      };
      const { container } = render(
        <PermissionCard
          request={request}
          conversationId="conv-1"
          messageId="msg-1"
          onResolved={() => {}}
        />
      );
      const labels = Array.from(container.querySelectorAll(".chat-permission-btn")).map((b) => b.textContent);
      expect(labels).toContain("允许本次");
      expect(labels).toContain("本会话内允许");
      expect(labels).toContain("拒绝");
      expect(labels).toContain("总是允许");
      expect(labels).toContain("Custom Action");
      expect(labels).not.toContain("Allow once");
    } finally {
      await act(async () => setLanguage("en"));
    }
  });

  it("highlights bash description as the readable target and keeps raw params inside details", async () => {
    const user = userEvent.setup();
    const req: PermissionRequest = {
      ...SAMPLE_REQUEST,
      tool_input: { command: "rm hello.py", description: "删除 hello.py", timeout: 5 },
    };
    render(
      <PermissionCard
        request={req}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByTestId("permission-target")).toHaveTextContent("删除 hello.py");
    await user.click(screen.getByTestId("permission-details-toggle"));
    const raw = screen.getByTestId("permission-tool-input").textContent ?? "";
    expect(raw).toContain("rm hello.py");
    expect(raw).toContain("timeout");
  });

  it("disables action buttons when local clock passes expires_at", () => {
    const expiredReq: PermissionRequest = {
      ...SAMPLE_REQUEST,
      expires_at: Date.now() - 5_000,
    };
    render(
      <PermissionCard
        request={expiredReq}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByTestId("permission-expiry")).toHaveTextContent(/Checking expiration/i);
    expect(screen.getByRole("button", { name: /allow once/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /deny/i })).toBeDisabled();
  });
});

describe("PermissionCard — submitting & POST behavior", () => {
  beforeEach(() => {
    vi.mocked(authFetchModule.authFetch).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("disables decision buttons while submitting", async () => {
    const user = userEvent.setup();
    let resolvePost!: (value: Response) => void;
    const mockFetch = vi.fn(
      () =>
        new Promise<Response>((res) => {
          resolvePost = res;
        })
    );

    render(
      <PermissionCard
        request={SAMPLE_REQUEST}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
        fetchFn={mockFetch as unknown as typeof fetch}
      />
    );

    await user.click(screen.getByRole("button", { name: /allow once/i }));
    expect(screen.getByRole("button", { name: /allow once/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /deny/i })).toBeDisabled();
    resolvePost(
      new Response(JSON.stringify({ status: "submitted", request_id: "permission-id", decision: "allow_once" }), {
        status: 200,
      })
    );
  });

  it("calls authFetch by default and reports errors cleanly", async () => {
    const user = userEvent.setup();
    vi.mocked(authFetchModule.authFetch)
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "submitted", request_id: "permission-id", decision: "allow_once" }), {
          status: 200,
        })
      );
    const onResolved = vi.fn();

    render(
      <PermissionCard
        request={SAMPLE_REQUEST}
        conversationId="conv-default-auth"
        messageId="msg-1"
        onResolved={onResolved}
      />
    );

    await user.click(screen.getByRole("button", { name: /allow once/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: /allow once/i }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith("allow_once"));
    const [url, init] = vi.mocked(authFetchModule.authFetch).mock.calls[1]!;
    expect(url).toContain("/im/v1/conversations/conv-default-auth/permissions/req-abc");
    expect((init as RequestInit).method).toBe("POST");
  });
});

describe("PermissionCard — single-thread resolved vs standalone settled audit cards", () => {
  it("hides single-thread embedded card once resolved (folds into ToolCallsPanel)", () => {
    const { container, rerender } = render(
      <PermissionCard
        request={{ ...SAMPLE_REQUEST, request_id: "req-old", status: "resolved", decision: "allow_once" }}
        standalone={false}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(container.querySelector(".chat-permission-card")).toBeNull();

    rerender(
      <PermissionCard
        request={{ ...SAMPLE_REQUEST, request_id: "req-new", status: "pending" }}
        standalone={false}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByRole("button", { name: /allow once/i })).toBeEnabled();
  });

  it.each([
    ["allow_once", "已允许", "Allowed"],
    ["deny", "已拒绝 · 未执行", "Denied · Not run"],
    ["timed_out", "已超时 · 未执行", "Timed out · Not run"],
    ["cancelled", "已取消 · 未执行", "Cancelled · Not run"],
    ["unavailable", "已失效 · 未执行", "Unavailable · Not run"],
  ] as const)("renders compact settled audit card for standalone outcome=%s in zh and en", async (decision, zhLabel, enLabel) => {
    const req: PermissionRequest = {
      request_id: `req-${decision}`,
      tool_name: "write_file",
      action_kind: "edit",
      locations: ["/Users/czj/.nanoassistant/design-council/brief.md"],
      tool_input: { kind: "edit", input: { Path: "/Users/czj/.nanoassistant/design-council/brief.md" } },
      question: 'write_file {"kind":"edit","input":{"Path":"/Users/czj/.nanoassistant/design-council/brief.md"}}',
      status: "resolved",
      decision,
      ...(decision === "deny" ? { decision_reason: "请先留在工作区内" } : {}),
      worker: { workerId: "w-1", label: "设计主席", runtime: "antigravity", runtime_display_name: "Antigravity" },
      options: SAMPLE_OPTIONS,
    };

    await act(async () => setLanguage("zh"));
    const { rerender } = render(
      <PermissionCard
        request={req}
        standalone
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByTestId("permission-title")).toHaveTextContent("申请写入文件");
    expect(screen.getByTestId("permission-status-badge")).toHaveTextContent(zhLabel);
    expect(screen.getByTestId("permission-target")).toHaveTextContent("brief.md");
    expect(screen.queryByTestId("permission-description")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /允许|拒绝/ })).not.toBeInTheDocument();
    if (decision === "deny") {
      expect(screen.getByTestId("permission-decision-reason")).toHaveTextContent("请先留在工作区内");
    }

    await act(async () => setLanguage("en"));
    rerender(
      <PermissionCard
        request={req}
        standalone
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByTestId("permission-title")).toHaveTextContent("Request to write file");
    expect(screen.getByTestId("permission-status-badge")).toHaveTextContent(enLabel);
  });
});

describe("PermissionCard — Scheme A lightweight denial note", () => {
  it("expands single-line note input on toggle, ignores Enter submit, and carries reason only on Deny", async () => {
    const user = userEvent.setup();
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("boom", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "submitted", request_id: "permission-id", decision: "allow_once" }), {
          status: 200,
        })
      );

    render(
      <PermissionCard
        request={SAMPLE_REQUEST}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
        fetchFn={mockFetch as unknown as typeof fetch}
      />
    );

    await user.click(screen.getByTestId("permission-reason-toggle"));
    const input = screen.getByTestId("permission-reason-input");
    await user.type(input, "先别动这个文件{Enter}");
    expect(mockFetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /deny/i }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
    const denyBody = JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string);
    expect(denyBody.decision).toBe("deny");
    expect(denyBody.reason).toBe("先别动这个文件");

    // Subsequent allow must NOT carry stale denial reason.
    await user.click(screen.getByRole("button", { name: /allow once/i }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    const allowBody = JSON.parse((mockFetch.mock.calls[1]![1] as RequestInit).body as string);
    expect(allowBody.decision).toBe("allow_once");
    expect("reason" in allowBody).toBe(false);
  });
});

describe("PermissionCard — invalidated state", () => {
  it.each([
    ["agent_disabled", /Cancelled · Agent disabled/i],
    ["collaboration_scope_restricted", /Cancelled · Access changed/i],
    [undefined, /Unavailable · Not run/i],
  ] as const)("renders read-only invalidated badge for reason=%s with no action buttons", (reason, expectedText) => {
    const req: PermissionRequest = {
      ...SAMPLE_REQUEST,
      status: "invalidated",
      ...(reason ? { reason } : {}),
      tool_input: { command: "rm -rf /tmp/old", description: "Clean temp dir" },
    };
    render(
      <PermissionCard
        request={req}
        conversationId="conv-1"
        messageId="msg-1"
        onResolved={() => {}}
      />
    );
    expect(screen.getByTestId("permission-status-badge")).toHaveTextContent(expectedText);
    expect(screen.getByTestId("permission-target")).toHaveTextContent("Clean temp dir");
    expect(screen.queryByRole("button", { name: /allow|deny/i })).not.toBeInTheDocument();
  });
});

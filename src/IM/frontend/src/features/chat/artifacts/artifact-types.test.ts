import { describe, expect, it } from "vitest";

import type { TimelineItem } from "../chat-types";
import { extractConversationArtifacts } from "./artifact-inventory";
import { canonicalArtifactKey, normalizeDesktopWorkspacePath } from "./artifact-types";

describe("WEB-2: canonicalArtifactKey Windows file:// and backslash normalization", () => {
  it("normalizes Windows drive-letter casing, backslashes, file:// URLs, and trailing slashes to the same canonical key", () => {
    const variants = [
      "C:\\Users\\alice\\ws\\report.md",
      "c:\\Users\\alice\\ws\\report.md",
      "C:/Users/alice/ws/report.md",
      "c:/Users/alice/ws/report.md/",
      "\\\\?\\C:\\Users\\alice\\ws\\report.md",
      "file:///C:/Users/alice/ws/report.md",
      "file:///c:/Users/alice/ws/report.md#L10-L20",
      "file://localhost/C:/Users/alice/ws/report.md",
    ];

    const expected = "desktop:agent-1:c:/Users/alice/ws/report.md";
    for (const rawPath of variants) {
      expect(
        canonicalArtifactKey({
          kind: "desktop_workspace",
          agentId: "agent-1",
          path: rawPath,
        }),
      ).toBe(expected);
    }
  });

  it("decodes percent-encoded CJK/spaces in file:// URLs and normalizes UNC paths without altering POSIX case", () => {
    expect(
      canonicalArtifactKey({
        kind: "desktop_workspace",
        agentId: "agent-1",
        path: "file:///C:/Users/alice/ws/%E5%AD%A3%E5%BA%A6%20report.md",
      }),
    ).toBe(
      canonicalArtifactKey({
        kind: "desktop_workspace",
        agentId: "agent-1",
        path: "C:\\Users\\alice\\ws\\季度 report.md",
      }),
    );

    expect(normalizeDesktopWorkspacePath("\\\\Server\\Share\\docs\\spec.md")).toBe(
      "//server/Share/docs/spec.md",
    );
    expect(normalizeDesktopWorkspacePath("file://Server/Share/docs/spec.md")).toBe(
      "//server/Share/docs/spec.md",
    );
    expect(normalizeDesktopWorkspacePath("file:///Users/alice/Workspace/Readme.md")).toBe(
      "/Users/alice/Workspace/Readme.md",
    );
    expect(normalizeDesktopWorkspacePath("C:\\")).toBe("c:/");
    expect(normalizeDesktopWorkspacePath("file:///C:/")).toBe("c:/");
  });

  it("deduplicates Conversation Files inventory when tool calls emit Windows paths and message content links file:// URLs", () => {
    const timeline: TimelineItem[] = [
      {
        type: "message",
        message: {
          id: "msg-win-1",
          conversation_id: "conv-1",
          sender: { type: "agent", id: "agent-win", display_name: "Builder" },
          sender_user_id: "agent-win",
          sender_type: "agent",
          content: "Updated [report.md](file:///C:/Users/alice/ws/report.md#L1-L5).",
          attachments: [],
          tool_calls: [
            {
              id: "tc-1",
              name: "write_file",
              status: "completed",
              input: {
                path: "C:\\Users\\alice\\ws\\report.md",
                file_path: "c:/Users/alice/ws/report.md",
              },
            },
          ],
          delivery_status: "completed",
          created_at: "2026-12-20T01:00:00Z",
          permission_requests: [],
        },
      },
    ];

    const artifacts = extractConversationArtifacts(timeline, {
      conversationId: "conv-1",
      isDesktop: true,
      localAgentIds: new Set(["agent-win"]),
    });

    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.key).toBe("desktop:agent-win:c:/Users/alice/ws/report.md");
    expect(artifacts[0]?.title).toBe("report.md");
  });
});

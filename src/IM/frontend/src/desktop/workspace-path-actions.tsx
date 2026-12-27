import { isBlockedDesktopOpenPath } from "@nano/product-contracts/desktop-local";
import { useState } from "react";
import { useOptionalArtifactWorkspace } from "../features/chat/artifacts/artifact-context";
import { baseNameFromPath } from "../features/chat/artifacts/artifact-types";
import { useTranslation } from "../i18n";
import { DesktopApiError, openDesktopWorkspacePath } from "./desktop-api";
import { isDesktopClient } from "./desktop-context";
import { useDesktopLocalAgentMap, useWorkspaceAgentId } from "./use-desktop-local-agents";
import "./desktop.css";

function localizeWorkspaceError(err: unknown, zh: boolean): string {
  const code = err instanceof DesktopApiError ? err.code : undefined;
  const raw = err instanceof Error ? err.message : "";
  if (code === "executable_open_blocked" || raw.includes("Executable scripts")) {
    return zh
      ? "可执行脚本或应用仅支持在文件管理器中显示，不支持直接运行。"
      : "Executable files can only be revealed in Finder/Explorer, not launched directly.";
  }
  if (code === "outside_workspace" || raw.includes("outside the Agent workspace")) {
    return zh ? "该路径超出当前助手工作区范围，已拒绝打开。" : "Target path is outside this assistant's workspace.";
  }
  if (code === "path_not_found" || raw.includes("no longer exists")) {
    return zh ? "本机未找到该文件，可能已被移动或删除。" : "File no longer exists on this computer.";
  }
  if (code === "workspace_missing") {
    return zh ? "本机工作区目录不存在。" : "Local workspace directory does not exist.";
  }
  if (code === "foreign_owner" || (err instanceof DesktopApiError && err.status === 403)) {
    return zh ? "当前账号无权直接打开该本机工作区文件。" : "Your account is not authorized to open this local workspace path.";
  }
  return raw || (zh ? "无法打开本地路径" : "Could not open local path");
}

/**
 * Render a local workspace file path inside tool call cards or Work detail views.
 * On Desktop for an Agent belonging to the local node, the path itself is clickable
 * with zero trailing buttons or icons (opening the right-side Artifact Workspace when
 * available, or falling back to OS open/reveal in standalone Settings Work views).
 * On Web or remote-node Agents, renders plain `<code>` or text unchanged.
 */
export function WorkspacePathLink({
  path,
  agentId: explicitAgentId,
  code = false,
}: {
  path: string;
  agentId?: string | null;
  code?: boolean;
}) {
  if (!path.trim()) {
    return null;
  }
  if (!isDesktopClient()) {
    return code ? <code>{path}</code> : <span>{path}</span>;
  }
  return <WorkspacePathLinkInner path={path} explicitAgentId={explicitAgentId} code={code} />;
}

function WorkspacePathLinkInner({
  path,
  explicitAgentId,
  code,
}: {
  path: string;
  explicitAgentId?: string | null;
  code: boolean;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const contextAgentId = useWorkspaceAgentId();
  const agentId = explicitAgentId ?? contextAgentId;
  const localAgents = useDesktopLocalAgentMap();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!agentId || !localAgents.has(agentId)) {
    return code ? <code>{path}</code> : <span>{path}</span>;
  }

  return (
    <>
      <button
        type="button"
        className={code ? "desktop-workspace-path-link desktop-workspace-path-link--code" : "desktop-workspace-path-link"}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          setError(null);
          if (artifactWorkspace) {
            artifactWorkspace.openArtifact({
              kind: "desktop_workspace",
              agentId,
              path,
              fileName: baseNameFromPath(path),
              conversationId: artifactWorkspace.conversationId ?? undefined,
            });
            return;
          }
          const action: "open" | "reveal" = isBlockedDesktopOpenPath(path) ? "reveal" : "open";
          setBusy(true);
          void openDesktopWorkspacePath({ agent_id: agentId, path, action })
            .catch((err) => {
              setError(localizeWorkspaceError(err, zh));
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        {code ? <code>{path}</code> : path}
      </button>
      {error && (
        <span className="desktop-path-feedback" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/** Render a Markdown `file://` link inside Desktop chat messages as a single clean clickable link. */
export function DesktopWorkspaceFileLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  if (isDesktopClient()) {
    try {
      const url = new URL(href);
      if (url.protocol === "file:" && url.pathname) {
        // Decode only for the standalone fallback policy. The host resolves the complete URL on its own OS.
        const blocked = isBlockedDesktopOpenPath(decodeURIComponent(url.pathname));
        return (
          <DesktopWorkspaceFileLinkInner href={href} blocked={blocked}>
            {children}
          </DesktopWorkspaceFileLinkInner>
        );
      }
    } catch {
      // Malformed file links render as plain text.
    }
  }
  return <span className="im-md-link-unsupported">{children}</span>;
}

function DesktopWorkspaceFileLinkInner({
  href,
  blocked,
  children,
}: {
  href: string;
  blocked: boolean;
  children: React.ReactNode;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const agentId = useWorkspaceAgentId();
  const localAgents = useDesktopLocalAgentMap();
  const [error, setError] = useState<string | null>(null);

  if (!agentId || !localAgents.has(agentId)) {
    return <span className="im-md-link-unsupported">{children}</span>;
  }

  const action: "open" | "reveal" = blocked ? "reveal" : "open";

  return (
    <>
      <a
        href={href}
        className="im-md-link"
        onClick={(event) => {
          event.preventDefault();
          setError(null);
          if (artifactWorkspace) {
            artifactWorkspace.openArtifact({
              kind: "desktop_workspace",
              agentId,
              path: href,
              fileName: baseNameFromPath(href),
              conversationId: artifactWorkspace.conversationId ?? undefined,
            });
            return;
          }
          void openDesktopWorkspacePath({ agent_id: agentId, path: href, action }).catch((err) => {
            setError(localizeWorkspaceError(err, zh));
          });
        }}
      >
        {children}
      </a>
      {error && (
        <span className="desktop-path-feedback" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

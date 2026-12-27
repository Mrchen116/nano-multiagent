import { isHtmlAttachment, isVideoAttachment } from "@nano/product-contracts/im-media-http";
import type { WorkerRuntime } from "@nano/product-contracts/worker-runtimes";
import { isRasterImageMime } from "../attachments/attachment-chip";

export type ArtifactKind =
  | "markdown"
  | "html"
  | "svg"
  | "image"
  | "pdf"
  | "excel"
  | "csv"
  | "json"
  | "diff"
  | "code"
  | "audio"
  | "video"
  | "agent_work"
  | "browser"
  | "terminal"
  | "unsupported";

export type SidebarBrowserRuntimeState =
  | "empty"
  | "live"
  | "hibernated"
  | "lazy_restore"
  | "crashed"
  | "error";

export interface SidebarWorkCandidate {
  agentId: string;
  agentName: string;
  canManage?: boolean;
}

export interface AgentWorkArtifactSource {
  kind: "agent_work";
  agentId: string;
  agentName: string;
  sessionId?: string;
  sessionTitle?: string | null;
  sessionRuntime?: WorkerRuntime;
  sessionRuntimeDisplayName?: string | null;
  waitTurnId?: string;
  workHref?: string;
  canManage?: boolean;
}

export type ArtifactSource =
  | {
      kind: "im_attachment";
      href: string;
      fileName: string;
      contentType?: string | null;
      conversationId: string;
      messageId?: string;
      threadRootMessageId?: string;
    }
  | {
      kind: "desktop_workspace";
      agentId: string;
      path: string;
      fileName?: string;
      conversationId?: string;
    }
  | {
      kind: "inline_snippet";
      id: string;
      title: string;
      language?: string;
      content: string;
      conversationId?: string;
    }
  | {
      kind: "local_file";
      id: string;
      file: File;
      fileName: string;
      contentType?: string | null;
    }
  | AgentWorkArtifactSource
  | {
      kind: "browser";
      tabId: string;
      url: string | null;
      title?: string;
      faviconUrl?: string | null;
      runtimeState?: SidebarBrowserRuntimeState;
      errorMessage?: string | null;
      isLoopbackError?: boolean;
      canGoBack?: boolean;
      canGoForward?: boolean;
      zoomPercent?: number;
    }
  | {
      kind: "terminal";
      tabId: string;
      sessionId: string | null;
      agentId?: string | null;
      cwd?: string;
      cwdLabel?: string;
      shellName?: string;
      title?: string;
      exitCode?: number | null;
    };

export interface ArtifactTab {
  key: string;
  title: string;
  subtitle?: string;
  source: ArtifactSource;
  artifactKind: ArtifactKind;
  openedAt: number;
  faviconUrl?: string | null;
  isLoading?: boolean;
  isAudible?: boolean;
  isMuted?: boolean;
}

export interface ConversationArtifactItem {
  key: string;
  title: string;
  subtitle?: string;
  artifactKind: ArtifactKind;
  source: ArtifactSource;
  messageId?: string;
  createdAt?: string;
}

export const AUDIO_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
export const SVG_PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
export const EXCEL_PREVIEW_MAX_BYTES = 16 * 1024 * 1024;

const DOWNLOAD_ONLY_ACTIVE_EXTS = new Set(["svgz", "xhtml", "mhtml", "mht"]);
const DOWNLOAD_ONLY_ACTIVE_MIMES = new Set(["application/xhtml+xml", "multipart/related", "message/rfc822"]);

const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);
const MARKDOWN_MIMES = new Set(["text/markdown", "text/x-markdown"]);

const EXCEL_EXTS = new Set(["xlsx", "xls"]);
const EXCEL_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
]);

const CSV_EXTS = new Set(["csv", "tsv"]);
const CSV_MIMES = new Set(["text/csv", "text/tab-separated-values"]);

const JSON_EXTS = new Set(["json", "jsonl", "ndjson"]);
const JSON_MIMES = new Set(["application/json", "application/x-ndjson"]);

const DIFF_EXTS = new Set(["diff", "patch"]);
const DIFF_MIMES = new Set(["text/x-diff", "text/x-patch"]);

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "ogg", "m4a", "flac", "aac", "opus"]);

const CODE_TEXT_EXTS = new Set([
  "txt", "log", "yaml", "yml", "xml", "toml", "ini", "env", "conf", "cfg", "properties",
  "py", "ts", "tsx", "js", "mjs", "cjs", "jsx", "css", "scss", "less", "sql",
  "sh", "bash", "zsh", "fish", "go", "rs", "java", "kt", "swift",
  "c", "cc", "cpp", "h", "hpp", "cs", "rb", "php", "lua", "r",
  "graphql", "gql", "proto", "dockerfile", "makefile", "gitignore", "editorconfig",
]);

const CODE_TEXT_FILENAMES = new Set(["readme", "license", "makefile", "dockerfile", "procfile", ".env", ".gitignore"]);

const CODE_TEXT_MIMES = new Set([
  "text/plain",
  "text/yaml",
  "application/yaml",
  "application/x-yaml",
  "text/xml",
  "application/xml",
  "text/javascript",
  "application/javascript",
  "text/css",
  "application/toml",
  "text/x-python",
  "text/x-sh",
  "text/x-shellscript",
  "application/sql",
]);

function normalizeMime(contentType?: string | null): string {
  return contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function extractFileExtension(fileName: string): string {
  const base = fileName.split("/").pop()?.split("\\").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot >= base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function baseNameFromPath(path: string): string {
  let clean = path.trim();
  if (/^file:\/\//i.test(clean)) {
    try {
      clean = decodeURIComponent(new URL(clean).pathname);
    } catch {
      // Keep raw string when URL decoding fails.
    }
  }
  clean = clean.replace(/[\\/]+$/, "");
  const leaf = clean.split("/").pop()?.split("\\").pop() ?? clean;
  return leaf || "file";
}

/** Classify any file or snippet into the Artifact Panel's safe renderer kind.
 *
 * Keeps `.svgz`, `.xhtml`, and `.mhtml` download-only/unsupported. Classifies `.svg`
 * strictly as `"svg"` (rendered only via `<img src="blob:...">` + XML source, never
 * inline SVG DOM or HTML iframe).
 */
export function classifyArtifactKind(
  fileName: string,
  contentType?: string | null,
  languageHint?: string | null,
): ArtifactKind {
  const mime = normalizeMime(contentType);
  const ext = extractFileExtension(fileName);
  const lang = languageHint?.trim().toLowerCase() ?? "";
  const base = baseNameFromPath(fileName).toLowerCase();

  if (DOWNLOAD_ONLY_ACTIVE_EXTS.has(ext) || DOWNLOAD_ONLY_ACTIVE_MIMES.has(mime)) {
    return "unsupported";
  }

  if (ext === "svg" || mime === "image/svg+xml" || lang === "svg") return "svg";
  if (isHtmlAttachment(fileName, contentType) || lang === "html" || lang === "htm") return "html";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (EXCEL_EXTS.has(ext) || EXCEL_MIMES.has(mime)) return "excel";
  if (isRasterImageMime(mime) || IMAGE_EXTS.has(ext)) return "image";
  if (isVideoAttachment(fileName, contentType)) return "video";
  if (mime.startsWith("audio/") || AUDIO_EXTS.has(ext)) return "audio";
  if (MARKDOWN_EXTS.has(ext) || MARKDOWN_MIMES.has(mime) || lang === "md" || lang === "markdown" || lang === "mdx") {
    return "markdown";
  }
  if (CSV_EXTS.has(ext) || CSV_MIMES.has(mime) || lang === "csv" || lang === "tsv") return "csv";
  if (JSON_EXTS.has(ext) || JSON_MIMES.has(mime) || lang === "json" || lang === "jsonc" || lang === "jsonl") {
    return "json";
  }
  if (DIFF_EXTS.has(ext) || DIFF_MIMES.has(mime) || lang === "diff" || lang === "patch") return "diff";
  if (
    CODE_TEXT_EXTS.has(ext) ||
    CODE_TEXT_FILENAMES.has(base) ||
    CODE_TEXT_MIMES.has(mime) ||
    mime.startsWith("text/") ||
    Boolean(lang)
  ) {
    return "code";
  }
  return "unsupported";
}

/** Normalize Desktop workspace file paths and `file://` URLs into a canonical key path.
 *
 * Decodes valid `file://` URLs (stripping query/hash and leading slash before
 * Windows `C:/` drive prefixes, while preserving UNC `file://server/share/...`
 * as `//server/share/...`), strips Windows `\\?\` extended-length prefixes,
 * converts `\` separators to `/`, strips non-root trailing slashes, and
 * lowercases Windows drive-letter prefixes (`C:` -> `c:`) and UNC hostnames.
 *
 * Args:
 *   rawPath: Raw filesystem path or `file://` URL from tool call or Markdown link.
 *
 * Returns:
 *   Canonical path string suitable for `desktop_workspace` artifact deduplication.
 */
export function normalizeDesktopWorkspacePath(rawPath: string): string {
  let clean = rawPath.trim();
  if (!clean) return "";
  if (/^file:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      let pathname = parsed.pathname;
      try {
        pathname = decodeURIComponent(pathname);
      } catch {
        // Keep raw pathname when percent-decoding fails.
      }
      const host = parsed.hostname;
      if (host && host.toLowerCase() !== "localhost") {
        clean = `//${host.toLowerCase()}${pathname}`;
      } else {
        clean = pathname.replace(/^\/(?=[A-Za-z]:(?:[\\/]|$))/, "");
      }
    } catch {
      clean = clean
        .replace(/^file:\/\/(?:localhost)?/i, "")
        .replace(/^\/(?=[A-Za-z]:(?:[\\/]|$))/, "");
    }
  }
  clean = clean.replace(/\\/g, "/");
  if (/^\/\/\?\/UNC\//i.test(clean)) {
    clean = `//${clean.slice(8)}`;
  } else if (/^\/\/\?\/(?=[A-Za-z]:(?:\/|$))/.test(clean)) {
    clean = clean.slice(4);
  }
  const isUnc = clean.startsWith("//");
  clean = isUnc
    ? `//${clean.slice(2).replace(/\/+/g, "/")}`
    : clean.replace(/\/+/g, "/");
  if (isUnc) {
    clean = clean.replace(/^\/\/([^/]+)/, (_, host: string) => `//${host.toLowerCase()}`);
  }
  if (!/^(?:\/|[A-Za-z]:\/)$/.test(clean)) {
    clean = clean.replace(/\/+$/, "");
  }
  clean = clean.replace(/^[A-Za-z]:/, (drive) => drive.toLowerCase());
  return clean;
}

/** Derive a stable canonical deduplication key for any ArtifactSource. */
export function canonicalArtifactKey(source: ArtifactSource): string {
  switch (source.kind) {
    case "im_attachment": {
      try {
        const u = new URL(source.href, window.location.origin);
        return `im:${u.pathname}`;
      } catch {
        return `im:${source.href}`;
      }
    }
    case "desktop_workspace":
      return `desktop:${source.agentId}:${normalizeDesktopWorkspacePath(source.path)}`;
    case "inline_snippet":
      return `snippet:${source.id}`;
    case "local_file":
      return `local:${source.id}`;
    case "agent_work":
      return `agent_work:${source.agentId}`;
    case "browser":
      return `browser:${source.tabId}`;
    case "terminal":
      return `terminal:${source.tabId}`;
  }
}

/** Suggest a sensible filename for a fenced code block snippet. */
export function snippetFileName(language?: string, title?: string): string {
  if (title && title.trim()) return title.trim();
  const lang = (language ?? "").trim().toLowerCase();
  const extMap: Record<string, string> = {
    html: "preview.html",
    htm: "preview.html",
    svg: "graphic.svg",
    md: "document.md",
    markdown: "document.md",
    csv: "table.csv",
    tsv: "table.tsv",
    json: "data.json",
    diff: "changes.diff",
    patch: "changes.patch",
    ts: "snippet.ts",
    tsx: "component.tsx",
    typescript: "snippet.ts",
    js: "snippet.js",
    jsx: "component.jsx",
    javascript: "snippet.js",
    py: "script.py",
    python: "script.py",
    rs: "main.rs",
    rust: "main.rs",
    go: "main.go",
    sql: "query.sql",
    css: "styles.css",
    scss: "styles.scss",
    yaml: "config.yaml",
    yml: "config.yml",
    sh: "script.sh",
    bash: "script.sh",
    zsh: "script.zsh",
    shell: "script.sh",
    xml: "document.xml",
    toml: "config.toml",
  };
  return extMap[lang] ?? (lang ? `snippet.${lang}` : "snippet.txt");
}

/** Infer a normalized highlighter language identifier from filename or hint. */
export function inferHighlightLanguage(fileName: string, languageHint?: string | null): string {
  const hint = languageHint?.trim().toLowerCase();
  if (hint) return hint;
  const ext = extractFileExtension(fileName);
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    py: "python",
    rs: "rust",
    go: "go",
    json: "json",
    jsonl: "json",
    ndjson: "json",
    yaml: "yaml",
    yml: "yaml",
    html: "html",
    htm: "html",
    xml: "html",
    svg: "html",
    css: "css",
    scss: "css",
    less: "css",
    sql: "sql",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    fish: "bash",
    diff: "diff",
    patch: "diff",
    md: "markdown",
    markdown: "markdown",
    toml: "yaml",
  };
  return map[ext] ?? "plain";
}

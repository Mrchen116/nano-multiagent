/**
 * Unified current-IM in-app route policy, bare URL punctuation cleaner, and friendly label formatter.
 *
 * Shared by Web, Mobile Web, and Crewden Desktop (macOS darwin-arm64 / Windows win32-x64).
 * Pure module with zero React state or network side effects.
 */

export type InAppImRouteKind =
  | "invitation"
  | "chat_list"
  | "chat_conversation"
  | "tasks_list"
  | "task_detail"
  | "settings_root"
  | "settings_agents_list"
  | "settings_agent_new"
  | "settings_node_agent_new"
  | "settings_agent_detail"
  | "settings_nodes"
  | "settings_node_detail"
  | "settings_usage"
  | "settings_models"
  | "settings_remote_access"
  | "settings_company"
  | "settings_policies"
  | "settings_general"
  | "settings_account"
  | "people"
  | "people_profile"
  | "me"
  | "onboarding"
  | "bind_confirm";

export type InAppImLinkIconKind =
  | "message-square"
  | "list-checks"
  | "bot"
  | "sliders-horizontal"
  | "activity"
  | "webhook"
  | "plug"
  | "laptop"
  | "cpu"
  | "users"
  | "shield"
  | "user-cog"
  | "sparkles"
  | "link";

export interface ResolvedInAppImRoute {
  kind: InAppImRouteKind;
  /** Path + query + hash passed to React Router `navigate()`. */
  appPath: string;
  /** Canonical public URL kept on DOM `href` and clipboard copy (uses `imOrigin` on Desktop). */
  canonicalHref: string;
  entityId?: string;
  nodeId?: string;
  view?: string;
  hasMessageLocation?: boolean;
  threadId?: string;
  pairBrowser?: boolean;
}

export interface InAppLinkEntityLookup {
  conversationTitle(conversationId: string): string | undefined;
  agentName(agentId: string): string | undefined;
}

export interface FriendlyInAppLinkPresentation {
  label: string;
  icon: InAppImLinkIconKind;
  isEntityName: boolean;
}

const TRAILING_PUNCTUATION = new Set([
  "。",
  "，",
  "；",
  "：",
  "！",
  "？",
  "、",
  "）",
  "】",
  "》",
  "」",
  "』",
  "”",
  "’",
  ".",
  ",",
  ";",
  "!",
  "?",
]);

const BARE_URL_RE = /https?:\/\/[^\s<>"'`\u2018\u2019\u201C\u201D\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]+/gi;

function countChar(text: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ch) n++;
  }
  return n;
}

/**
 * Strip trailing Chinese/ASCII sentence punctuation and unbalanced closing brackets from a raw URL.
 */
export function stripTrailingUrlPunctuation(rawUrl: string): { url: string; trailing: string } {
  let end = rawUrl.length;
  while (end > 0) {
    const ch = rawUrl[end - 1]!;
    if (TRAILING_PUNCTUATION.has(ch)) {
      end--;
      continue;
    }
    if (ch === ")" && countChar(rawUrl.slice(0, end), ")") > countChar(rawUrl.slice(0, end), "(")) {
      end--;
      continue;
    }
    if (ch === "]" && countChar(rawUrl.slice(0, end), "]") > countChar(rawUrl.slice(0, end), "[")) {
      end--;
      continue;
    }
    break;
  }
  return {
    url: rawUrl.slice(0, end),
    trailing: rawUrl.slice(end),
  };
}

export type BareUrlTextSegment =
  | { kind: "text"; text: string }
  | { kind: "url"; url: string };

/**
 * Split plain text into ordinary text and bare `http(s)://` URL segments, cleanly handling
 * CJK prefixes like `聊天：https://...` and trailing Chinese/ASCII punctuation.
 */
export function splitBareUrls(text: string): BareUrlTextSegment[] {
  const segments: BareUrlTextSegment[] = [];
  let cursor = 0;
  BARE_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BARE_URL_RE.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const { url } = stripTrailingUrlPunctuation(raw);
    if (!url || !/^https?:\/\/[^/]+/i.test(url)) {
      continue;
    }
    if (start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, start) });
    }
    segments.push({ kind: "url", url });
    cursor = start + url.length;
    BARE_URL_RE.lastIndex = cursor;
  }
  if (cursor < text.length) {
    segments.push({ kind: "text", text: text.slice(cursor) });
  }
  return segments;
}

/** Normalize an optional Desktop `imOrigin` to its lowercase origin string (`https://host[:port]`). */
export function normalizeImOrigin(imOrigin?: string | null): string | null {
  const trimmed = imOrigin?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Check whether a parsed HTTP(S) URL belongs to the current page origin or active Desktop `imOrigin`. */
export function isCurrentImOrigin(
  url: URL,
  currentUrl: string | URL,
  desktopImOrigin?: string | null,
): boolean {
  try {
    const base = typeof currentUrl === "string" ? new URL(currentUrl) : currentUrl;
    const targetOrigin = url.origin.toLowerCase();
    if (targetOrigin === base.origin.toLowerCase()) return true;
    const normalizedDesktop = normalizeImOrigin(desktopImOrigin);
    if (normalizedDesktop && targetOrigin === normalizedDesktop.toLowerCase()) return true;
    return false;
  } catch {
    return false;
  }
}

/** Normalize a link's base URL for public copy/sharing (uses `imOrigin` in Desktop instead of loopback). */
export function getPublicImBaseUrl(
  currentUrl: string | URL,
  desktopImOrigin?: string | null,
): string {
  const normalizedDesktop = normalizeImOrigin(desktopImOrigin);
  if (normalizedDesktop) return `${normalizedDesktop}/`;
  return typeof currentUrl === "string" ? currentUrl : currentUrl.href;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function matchMainAppPath(
  pathname: string,
  searchParams: URLSearchParams,
): Omit<ResolvedInAppImRoute, "appPath" | "canonicalHref"> | null {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const parts = normalizedPath.split("/").filter(Boolean);

  if (parts.length === 1) {
    switch (parts[0]) {
      case "join":
        return searchParams.get("invitation_ref") ? {kind:"invitation"} : null;
      case "chat":
        return { kind: "chat_list" };
      case "tasks":
        return { kind: "tasks_list" };
      case "settings":
        return { kind: "settings_root" };
      case "people":
        return { kind: "people" };
      case "me":
        return { kind: "me" };
      case "onboarding":
        return { kind: "onboarding" };
      default:
        return null;
    }
  }

  if (parts.length === 2) {
    if (parts[0] === "chat") {
      const entityId = decodeSegment(parts[1]!);
      const hasMessageLocation = Boolean(searchParams.get("message_id")?.trim());
      const threadId = searchParams.get("thread")?.trim() || undefined;
      return {
        kind: "chat_conversation",
        entityId,
        hasMessageLocation,
        threadId,
      };
    }
    if (parts[0] === "tasks") {
      return { kind: "task_detail", entityId: decodeSegment(parts[1]!) };
    }
    if (parts[0] === "people") {
      return { kind: "people_profile", entityId: decodeSegment(parts[1]!) };
    }
    if (parts[0] === "bind" && parts[1] === "confirm") {
      return { kind: "bind_confirm" };
    }
    if (parts[0] === "settings") {
      switch (parts[1]) {
        case "agents":
          return { kind: "settings_agents_list" };
        case "nodes":
          return {
            kind: "settings_nodes",
            pairBrowser: searchParams.get("pair_browser") === "1",
          };
        case "usage":
          return { kind: "settings_usage" };
        case "models":
          return { kind: "settings_models" };
        case "remote-access":
          return { kind: "settings_remote_access" };
        case "company":
          return { kind: "settings_company" };
        case "policies":
          return { kind: "settings_policies" };
        case "general":
          return { kind: "settings_general" };
        case "account":
          return { kind: "settings_account" };
        default:
          return null;
      }
    }
    return null;
  }

  if (parts.length === 3 && parts[0] === "settings" && parts[1] === "agents") {
    if (parts[2] === "new") {
      return { kind: "settings_agent_new" };
    }
    return {
      kind: "settings_agent_detail",
      entityId: decodeSegment(parts[2]!),
      view: searchParams.get("view")?.trim() || undefined,
    };
  }

  if (parts.length === 3 && parts[0] === "settings" && parts[1] === "nodes") {
    if (parts[2] === "new") {
      return null;
    }
    return {
      kind: "settings_node_detail",
      nodeId: decodeSegment(parts[2]!),
      pairBrowser: searchParams.get("pair_browser") === "1",
    };
  }

  if (
    parts.length === 4 &&
    parts[0] === "settings" &&
    parts[1] === "nodes" &&
    parts[3] === "new"
  ) {
    return null;
  }

  if (
    parts.length === 5 &&
    parts[0] === "settings" &&
    parts[1] === "nodes" &&
    parts[3] === "agents" &&
    parts[4] === "new"
  ) {
    return {
      kind: "settings_node_agent_new",
      nodeId: decodeSegment(parts[2]!),
    };
  }

  return null;
}

/**
 * Resolve an anchor href into a known current-IM in-app SPA route, or return `null` when it is
 * external, belongs to a different IM server, targets a non-app public/API/download path, or is invalid.
 */
export function resolveInAppImRoute(
  href: string,
  currentUrl: string | URL,
  desktopImOrigin?: string | null,
): ResolvedInAppImRoute | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("?")) return null;

  const lower = trimmed.toLowerCase();
  // Reject non-http(s) explicit schemes (mailto:, file:, javascript:, data:, blob:, tel:, etc.).
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(trimmed) &&
    !lower.startsWith("http://") &&
    !lower.startsWith("https://")
  ) {
    return null;
  }

  let base: URL;
  let resolved: URL;
  try {
    base = typeof currentUrl === "string" ? new URL(currentUrl) : currentUrl;
    if (trimmed.startsWith("//")) {
      resolved = new URL(`${base.protocol}${trimmed}`);
    } else {
      resolved = new URL(trimmed, base);
    }
  } catch {
    return null;
  }

  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
  if (resolved.username || resolved.password) return null;
  if (!isCurrentImOrigin(resolved, base, desktopImOrigin)) return null;

  const matched = matchMainAppPath(resolved.pathname, resolved.searchParams);
  if (!matched) return null;

  const appPath = `${resolved.pathname}${resolved.search}${resolved.hash}`;
  const normalizedDesktop = normalizeImOrigin(desktopImOrigin);
  const isRelativeInput = trimmed.startsWith("/") && !trimmed.startsWith("//");
  const canonicalHref = normalizedDesktop
    ? `${normalizedDesktop}${appPath}`
    : isRelativeInput
      ? appPath
      : resolved.href;

  return {
    ...matched,
    appPath,
    canonicalHref,
  };
}

/**
 * Resolve a Desktop anchor href that should be forwarded to the OS default browser.
 *
 * Returns `null` when the link is an in-app route, hash/system/file/blob/data URL, or malformed.
 * Non-app relative paths on Desktop (e.g. `/about`, `/blog`, `/openapi.json`) are rebased onto
 * `desktopImOrigin` so the loopback WebView never navigates to public pages or 404s.
 */
export function resolveDesktopExternalFallbackUrl(
  href: string,
  currentUrl: string | URL,
  desktopImOrigin?: string | null,
): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (/^(mailto:|tel:|file:|blob:|data:|javascript:)/i.test(trimmed)) return null;

  if (resolveInAppImRoute(trimmed, currentUrl, desktopImOrigin)) return null;

  let base: URL;
  let resolved: URL;
  try {
    base = typeof currentUrl === "string" ? new URL(currentUrl) : currentUrl;
    resolved = trimmed.startsWith("//")
      ? new URL(`${base.protocol}${trimmed}`)
      : new URL(trimmed, base);
  } catch {
    return null;
  }

  if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
  if (resolved.username || resolved.password) return null;

  const normalizedDesktop = normalizeImOrigin(desktopImOrigin);
  if (resolved.origin.toLowerCase() === base.origin.toLowerCase()) {
    // Same loopback origin but NOT an in-app route: rebase onto `imOrigin` if available.
    if (!normalizedDesktop) return null;
    return `${normalizedDesktop}${resolved.pathname}${resolved.search}${resolved.hash}`;
  }

  return resolved.href;
}

function cleanEntityName(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Format a bare current-IM in-app route into its friendly localized label and category icon
 * following the canonical mapping table in bugfix-911 design §2.
 */
export function formatFriendlyInAppLink(
  route: ResolvedInAppImRoute,
  lookup: InAppLinkEntityLookup | null | undefined,
  t: (key: string, params?: Record<string, string>) => string,
): FriendlyInAppLinkPresentation {
  switch (route.kind) {
    case "invitation":
      return {label:t("teamJoin.claimTitle"), icon:"users", isEntityName:false};
    case "chat_list":
      return { label: t("chat.inAppLinks.chatList"), icon: "message-square", isEntityName: false };
    case "chat_conversation": {
      const title = route.entityId ? cleanEntityName(lookup?.conversationTitle(route.entityId)) : undefined;
      if (route.hasMessageLocation) {
        return {
          label: title
            ? t("chat.inAppLinks.chatMessageWithTitle", { title })
            : t("chat.inAppLinks.chatMessage"),
          icon: "message-square",
          isEntityName: Boolean(title),
        };
      }
      if (route.threadId) {
        return {
          label: title
            ? t("chat.inAppLinks.chatThreadWithTitle", { title })
            : t("chat.inAppLinks.chatThread"),
          icon: "message-square",
          isEntityName: Boolean(title),
        };
      }
      return {
        label: title ?? t("chat.inAppLinks.openChat"),
        icon: "message-square",
        isEntityName: Boolean(title),
      };
    }
    case "tasks_list":
      return { label: t("chat.inAppLinks.tasksList"), icon: "list-checks", isEntityName: false };
    case "task_detail":
      return { label: t("chat.inAppLinks.viewTask"), icon: "list-checks", isEntityName: false };
    case "settings_root":
    case "settings_agents_list":
      return { label: t("chat.inAppLinks.agentsList"), icon: "bot", isEntityName: false };
    case "settings_agent_new":
    case "settings_node_agent_new":
      return { label: t("chat.inAppLinks.newAgent"), icon: "bot", isEntityName: false };
    case "settings_agent_detail": {
      const name = route.entityId ? cleanEntityName(lookup?.agentName(route.entityId)) : undefined;
      if (route.view === "work") {
        return {
          label: name
            ? t("chat.inAppLinks.agentWorkWithName", { name })
            : t("chat.inAppLinks.agentWork"),
          icon: "activity",
          isEntityName: Boolean(name),
        };
      }
      if (route.view === "events") {
        return {
          label: name
            ? t("chat.inAppLinks.agentEventsWithName", { name })
            : t("chat.inAppLinks.agentEvents"),
          icon: "webhook",
          isEntityName: Boolean(name),
        };
      }
      if (route.view === "channels") {
        return {
          label: name
            ? t("chat.inAppLinks.agentChannelsWithName", { name })
            : t("chat.inAppLinks.agentChannels"),
          icon: "plug",
          isEntityName: Boolean(name),
        };
      }
      return {
        label: name
          ? t("chat.inAppLinks.agentSettingsWithName", { name })
          : t("chat.inAppLinks.agentSettings"),
        icon: "sliders-horizontal",
        isEntityName: Boolean(name),
      };
    }
    case "settings_nodes":
      return {
        label: route.pairBrowser
          ? t("chat.inAppLinks.pairBrowser")
          : t("chat.inAppLinks.nodes"),
        icon: "laptop",
        isEntityName: false,
      };
    case "settings_node_detail":
      return {
        label: route.pairBrowser
          ? t("chat.inAppLinks.pairBrowser")
          : t("chat.inAppLinks.nodeDetail"),
        icon: "laptop",
        isEntityName: false,
      };
    case "settings_usage":
      return { label: t("chat.inAppLinks.usage"), icon: "activity", isEntityName: false };
    case "settings_models":
      return { label: t("chat.inAppLinks.models"), icon: "cpu", isEntityName: false };
    case "settings_remote_access":
      return { label: t("chat.inAppLinks.remoteAccess"), icon: "laptop", isEntityName: false };
    case "settings_company":
      return { label: t("chat.inAppLinks.company"), icon: "users", isEntityName: false };
    case "settings_policies":
      return { label: t("chat.inAppLinks.policies"), icon: "shield", isEntityName: false };
    case "settings_general":
      return { label: t("chat.inAppLinks.general"), icon: "sliders-horizontal", isEntityName: false };
    case "settings_account":
    case "me":
      return { label: t("chat.inAppLinks.account"), icon: "user-cog", isEntityName: false };
    case "people":
      return { label: t("chat.inAppLinks.people"), icon: "users", isEntityName: false };
    case "people_profile":
      return { label: t("chat.inAppLinks.personProfile"), icon: "users", isEntityName: false };
    case "onboarding":
      return { label: t("chat.inAppLinks.onboarding"), icon: "sparkles", isEntityName: false };
    case "bind_confirm":
      return { label: t("chat.inAppLinks.bindConfirm"), icon: "link", isEntityName: false };
  }
}

const PREVIEW_ORIGIN = "https://im.local";
const IN_APP_TOP_SEGMENTS = ["chat", "tasks", "settings", "people", "me", "onboarding", "bind"] as const;
const TRUNCATED_IN_APP_PREFIX_RE = new RegExp(
  `^\\/(?:${IN_APP_TOP_SEGMENTS.join("|")})(?:\\/|\\?|#|$)`,
);

function isTruncatedInAppOrWebTail(tail: string): boolean {
  if (/^https?:\/\//i.test(tail) || TRUNCATED_IN_APP_PREFIX_RE.test(tail)) return true;
  if (tail.startsWith("/") && tail.length > 1 && !tail.includes("/", 1)) {
    const partial = tail.slice(1);
    return IN_APP_TOP_SEGMENTS.some((seg) => seg.startsWith(partial));
  }
  return false;
}

/**
 * Unwrap Markdown links targeting web URLs or recognized current-IM in-app paths into their
 * visible label for plain-text previews (including truncated tails such as sidebar previews).
 */
export function unwrapPreviewMarkdownLinks(text: string): string {
  const unwrappedComplete = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)\)/g,
    (match, label: string, href: string) => {
      if (/^https?:\/\//i.test(href)) return label;
      if (href.startsWith("/") && !href.startsWith("//") && resolveInAppImRoute(href, PREVIEW_ORIGIN)) {
        return label;
      }
      return match;
    },
  );
  return unwrappedComplete.replace(
    /\[([^\]]+)\]\(([^)\n]*)$/g,
    (match, label: string, tail: string) => {
      if (isTruncatedInAppOrWebTail(tail)) {
        return label;
      }
      return match;
    },
  );
}

interface MdastNode {
  type: string;
  url?: string;
  value?: string;
  children?: MdastNode[];
}

/**
 * Remark plugin that detaches trailing Chinese/ASCII punctuation erroneously swallowed by
 * `remark-gfm` bare autolinks (e.g. `请看https://im.nanoim.win/chat/c_1。`).
 */
export function remarkStripBareUrlTrailingPunctuation() {
  return function transform(tree: MdastNode) {
    visitChildren(tree);
  };
}

function visitChildren(parent: MdastNode) {
  const children = parent.children;
  if (!Array.isArray(children)) return;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (
      child.type === "link" &&
      typeof child.url === "string" &&
      child.children?.length === 1 &&
      child.children[0]?.type === "text" &&
      child.children[0].value === child.url
    ) {
      const cjkIdx = child.url.search(/[\u2018\u2019\u201C\u201D\u3000-\u303F\uFF00-\uFFEF\u4E00-\u9FFF]/);
      const rawHead = cjkIdx > 0 ? child.url.slice(0, cjkIdx) : child.url;
      const tailAfterCjk = cjkIdx > 0 ? child.url.slice(cjkIdx) : "";
      const { url, trailing } = stripTrailingUrlPunctuation(rawHead);
      const fullTrailing = `${trailing}${tailAfterCjk}`;
      if (fullTrailing && url) {
        child.url = url;
        child.children[0].value = url;
        const extraNodes: MdastNode[] = [];
        for (const seg of splitBareUrls(fullTrailing)) {
          if (seg.kind === "url") {
            extraNodes.push({
              type: "link",
              url: seg.url,
              children: [{ type: "text", value: seg.url }],
            });
          } else {
            extraNodes.push({ type: "text", value: seg.text });
          }
        }
        children.splice(i + 1, 0, ...extraNodes);
        i += extraNodes.length;
        continue;
      }
    }
    visitChildren(child);
  }
}

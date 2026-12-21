import {
  getDesktopSidebarState,
  openDesktopExternal,
  updateDesktopSidebarPreferences,
  type DesktopSidebarPreferences,
  type DesktopSidebarSearchEngine,
} from "./desktop-api";
import { isDesktopClient } from "./desktop-context";

const DEFAULT_PREFS: DesktopSidebarPreferences = {
  link_open_mode: "sidebar",
  search_engine: "google",
};

const BLOCKED_SCHEMES = new Set([
  "file:",
  "javascript:",
  "data:",
  "blob:",
  "vbscript:",
  "about:",
  "chrome:",
  "edge:",
  "tauri:",
  "asset:",
]);

let cachedPrefs: DesktopSidebarPreferences = { ...DEFAULT_PREFS };
let prefsLoaded = false;
const prefsListeners = new Set<(prefs: DesktopSidebarPreferences) => void>();

export type SidebarLinkOpener = (url: string, options?: { title?: string }) => void;
let activeSidebarLinkOpener: SidebarLinkOpener | null = null;

/** Subscribe to cached Desktop sidebar preference updates. */
export function subscribeDesktopSidebarPreferences(
  listener: (prefs: DesktopSidebarPreferences) => void,
): () => void {
  prefsListeners.add(listener);
  return () => {
    prefsListeners.delete(listener);
  };
}

/** Return the synchronously cached Desktop sidebar preferences (defaults to sidebar + Google until hydrated). */
export function getCachedDesktopSidebarPreferences(): DesktopSidebarPreferences {
  return cachedPrefs;
}

/** Update the local preference cache and notify subscribers. */
export function setCachedDesktopSidebarPreferences(next: DesktopSidebarPreferences): void {
  cachedPrefs = { ...next };
  prefsLoaded = true;
  for (const listener of prefsListeners) {
    listener(cachedPrefs);
  }
}

/** Hydrate Desktop sidebar preferences once from the loopback host. */
export async function ensureDesktopSidebarPreferencesLoaded(): Promise<DesktopSidebarPreferences> {
  if (!isDesktopClient() || prefsLoaded) return cachedPrefs;
  try {
    const state = await getDesktopSidebarState();
    setCachedDesktopSidebarPreferences(state.preferences);
  } catch {
    // Keep defaults if loopback state is unavailable (e.g. unit tests or pre-boot).
  }
  return cachedPrefs;
}

/** Persist updated Desktop sidebar preferences and update the live client cache. */
export async function saveDesktopSidebarPreferences(
  patch: Partial<DesktopSidebarPreferences>,
): Promise<DesktopSidebarPreferences> {
  const reply = await updateDesktopSidebarPreferences(patch);
  setCachedDesktopSidebarPreferences(reply.preferences);
  return reply.preferences;
}

/** Register the active ChatWorkspace sidebar browser opener so external links route into the right pane. */
export function registerDesktopSidebarLinkOpener(opener: SidebarLinkOpener | null): () => void {
  activeSidebarLinkOpener = opener;
  return () => {
    if (activeSidebarLinkOpener === opener) {
      activeSidebarLinkOpener = null;
    }
  };
}

/** Construct a search URL for non-URL address bar keywords using the selected search engine. */
export function buildSidebarSearchUrl(query: string, engine: DesktopSidebarSearchEngine): string {
  const encoded = encodeURIComponent(query.trim());
  switch (engine) {
    case "bing":
      return `https://www.bing.com/search?q=${encoded}`;
    case "duckduckgo":
      return `https://duckduckgo.com/?q=${encoded}`;
    case "baidu":
      return `https://www.baidu.com/s?wd=${encoded}`;
    case "google":
    default:
      return `https://www.google.com/search?q=${encoded}`;
  }
}

export type NormalizedSidebarInput =
  | { kind: "url"; url: string; isSearch: boolean }
  | { kind: "rejected"; reason: string };

/** Classify and normalize address bar input into a navigable http(s) URL, search engine query, or safe rejection. */
export function normalizeSidebarAddressInput(
  rawInput: string,
  engine: DesktopSidebarSearchEngine = cachedPrefs.search_engine,
  zh = true,
): NormalizedSidebarInput {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { kind: "rejected", reason: zh ? "请输入网址或搜索关键词" : "Enter a URL or search query" };
  }

  // Explicit scheme check before auto-completion.
  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  if (schemeMatch) {
    const scheme = `${schemeMatch[1]!.toLowerCase()}:`;
    if (BLOCKED_SCHEMES.has(scheme)) {
      return {
        kind: "rejected",
        reason: zh
          ? `出于安全原因，侧边栏不支持打开 ${scheme} 协议`
          : `For security reasons, the sidebar cannot open ${scheme} URLs`,
      };
    }
    if (scheme === "http:" || scheme === "https:") {
      try {
        const parsed = new URL(trimmed);
        return { kind: "url", url: parsed.toString(), isSearch: false };
      } catch {
        return { kind: "rejected", reason: zh ? "无效的网址格式" : "Invalid URL format" };
      }
    }
    // Check for host:port like `localhost:3000` or `127.0.0.1:5173` (where regex matched `localhost:`).
    const hostPortMatch = trimmed.match(/^(localhost|127(?:\.\d{1,3}){3}|\[::1\]):(\d{1,5})(\/.*|\?.*|#.*)?$/i);
    if (hostPortMatch) {
      try {
        const parsed = new URL(`http://${trimmed}`);
        return { kind: "url", url: parsed.toString(), isSearch: false };
      } catch {
        return { kind: "rejected", reason: zh ? "无效的本机地址格式" : "Invalid localhost URL format" };
      }
    }
    return {
      kind: "rejected",
      reason: zh
        ? `侧边栏仅支持 http(s) 网页地址，无法直接打开 ${scheme}`
        : `The sidebar only supports http(s) URLs and cannot open ${scheme}`,
    };
  }

  // Bare loopback address without scheme (`localhost`, `localhost/path`, `127.0.0.1`, `[::1]:8080`).
  if (/^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i.test(trimmed)) {
    try {
      const parsed = new URL(`http://${trimmed}`);
      return { kind: "url", url: parsed.toString(), isSearch: false };
    } catch {
      return { kind: "rejected", reason: zh ? "无效的本机地址格式" : "Invalid localhost URL format" };
    }
  }

  // Bare public domain / IP without whitespace (e.g. `example.com`, `v2.tauri.app/develop/`).
  if (!/\s/.test(trimmed) && /^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?::\d{1,5})?(?:[/?#].*)?$/.test(trimmed)) {
    try {
      const parsed = new URL(`https://${trimmed}`);
      return { kind: "url", url: parsed.toString(), isSearch: false };
    } catch {
      // Fall through to search engine.
    }
  }

  return {
    kind: "url",
    url: buildSidebarSearchUrl(trimmed, engine),
    isSearch: true,
  };
}

/**
 * Unified Desktop external `http(s)` web link router for chat messages, threads,
 * interactive cards, HTML/Markdown previews, and local terminal web links.
 *
 * Defaults to opening in the active right-side workspace browser tab unless
 * `forceExternal` is set, the user preference is `'external'`, or no chat
 * workspace is currently mounted.
 */
export async function openDesktopWebLink(
  url: string,
  options?: { forceExternal?: boolean; forceSidebar?: boolean; fromTerminal?: boolean; title?: string },
): Promise<"sidebar" | "external"> {
  if (!isDesktopClient()) {
    return "external";
  }
  if (options?.forceExternal || activeSidebarLinkOpener === null) {
    await openDesktopExternal(url);
    return "external";
  }
  if (options?.forceSidebar) {
    activeSidebarLinkOpener(url, { title: options?.title });
    return "sidebar";
  }
  const prefs = prefsLoaded ? cachedPrefs : await ensureDesktopSidebarPreferencesLoaded();
  if (prefs.link_open_mode === "sidebar" && activeSidebarLinkOpener) {
    activeSidebarLinkOpener(url, { title: options?.title });
    return "sidebar";
  }
  await openDesktopExternal(url);
  return "external";
}

/** Reset module state for deterministic Vitest runs. */
export function resetDesktopLinkRouterForTests(): void {
  cachedPrefs = { ...DEFAULT_PREFS };
  prefsLoaded = false;
  activeSidebarLinkOpener = null;
}

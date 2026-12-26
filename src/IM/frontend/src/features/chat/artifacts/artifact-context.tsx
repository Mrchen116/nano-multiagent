import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { closeDesktopSidebarConversation, type DesktopSidebarConversationTabs } from "../../../desktop/desktop-api";
import { getDesktopBootContext, isDesktopClient } from "../../../desktop/desktop-context";
import { registerDesktopSidebarLinkOpener } from "../../../desktop/desktop-link-router";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import type { AttachmentAnnotationAnchor, Conversation } from "../chat-types";
import {
  baseNameFromPath,
  canonicalArtifactKey,
  classifyArtifactKind,
  snippetFileName,
  type ArtifactSource,
  type ArtifactTab,
  type ConversationArtifactItem,
  type SidebarWorkCandidate,
} from "./artifact-types";

export interface PendingArtifactJump {
  tabKey: string;
  anchor: AttachmentAnnotationAnchor;
  nonce: number;
}

export interface ConversationAudioSummary {
  playingCount: number;
  mutedCount: number;
}

export type ArtifactPanelView = "artifact" | "files" | "launcher";

const WIDTH_STORAGE_KEY = "crewden:artifact-panel-width:v1";
const DEFAULT_PANEL_WIDTH = 460;
const MIN_PANEL_WIDTH = 340;
const MAX_PANEL_WIDTH = 960;
const MAX_CLOSED_STACK = 20;

export interface ArtifactQuotePayload {
  label: string;
  excerpt?: string;
  messageId?: string;
  sourceConversationId?: string;
  attachmentUrl?: string;
}

export interface ConversationComposerBridge {
  conversationId: string;
  canWrite: boolean;
  /** Preferred structured quote banner above the composer (matches message quote UX). */
  setArtifactQuote?(quote: ArtifactQuotePayload): void;
  /** Legacy fallback for tests or simple bridges that append plain text. */
  appendQuote(text: string): void;
  attachFiles(files: File[]): void;
}

interface ConversationArtifactState {
  tabs: ArtifactTab[];
  activeKey: string | null;
  isOpen: boolean;
  view: ArtifactPanelView;
  closedStack: ArtifactTab[];
}

const EMPTY_CONV_STATE: ConversationArtifactState = {
  tabs: [],
  activeKey: null,
  isOpen: false,
  view: "artifact",
  closedStack: [],
};

function loadPersistedWidth(): number {
  try {
    const raw = window.localStorage.getItem(WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_PANEL_WIDTH;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= MIN_PANEL_WIDTH && parsed <= MAX_PANEL_WIDTH) {
      return parsed;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return DEFAULT_PANEL_WIDTH;
}

function savePersistedWidth(width: number): void {
  try {
    window.localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // Ignore restricted storage environments.
  }
}

function makeUniqueTabId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeComparableUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return u.toString();
  } catch {
    return raw.trim();
  }
}

function isZhLocale(): boolean {
  if (typeof document !== "undefined" && document.documentElement?.lang) {
    return document.documentElement.lang.toLowerCase().startsWith("zh");
  }
  return false;
}

function defaultBrowserTabTitle(zh = isZhLocale()): string {
  return zh ? "浏览器" : "Browser";
}

function defaultTerminalTabTitle(cwdLabel?: string | null, zh = isZhLocale()): string {
  const prefix = zh ? "终端" : "Terminal";
  return cwdLabel ? `${prefix} · ${cwdLabel}` : prefix;
}

function fallbackTitleForUrl(url: string | null, zh = isZhLocale()): string {
  if (!url) return defaultBrowserTabTitle(zh);
  try {
    const parsed = new URL(url);
    return parsed.host || url;
  } catch {
    return url;
  }
}

export type TabCloseInterceptor = (tab: ArtifactTab) => boolean | Promise<boolean>;

export interface ArtifactWorkspaceContextValue {
  conversationId: string | null;
  activeConversation: Conversation | null;
  onNavigateConversation?: (conversationId: string) => void;
  isOpen: boolean;
  isExpanded: boolean;
  view: ArtifactPanelView;
  panelWidth: number;
  tabs: ArtifactTab[];
  activeTab: ArtifactTab | null;
  inventory: ConversationArtifactItem[];
  workCandidates: SidebarWorkCandidate[];
  defaultTerminalAgentId: string | null;
  canWrite: boolean;
  composerTarget: "chat" | "thread";
  conversationSupportsAnnotations: boolean;
  pendingJump: PendingArtifactJump | null;
  conversationAudioMap: ReadonlyMap<string, ConversationAudioSummary>;
  openArtifact(source: ArtifactSource): void;
  openAgentWork(source: Omit<Extract<ArtifactSource, { kind: "agent_work" }>, "kind">): void;
  openBrowserTab(url: string | null, options?: { title?: string; tabId?: string; lazyRestore?: boolean }): string;
  openTerminalTab(options?: { agentId?: string | null; title?: string }): string;
  openLauncher(): void;
  openAttachmentAtAnchor(
    source: Extract<ArtifactSource, { kind: "im_attachment" }>,
    anchor: AttachmentAnnotationAnchor,
  ): void;
  clearPendingJump(): void;
  openHostThread(rootMessageId: string): void;
  registerThreadOpener(opener: ((rootMessageId: string) => void) | null): void;
  openLocalFiles(files: FileList | File[]): void;
  openFilesInventory(): void;
  togglePanel(): void;
  closePanel(): void;
  setExpanded(expanded: boolean): void;
  toggleExpanded(): void;
  selectTab(key: string): void;
  selectAdjacentTab(delta: 1 | -1): void;
  selectTabByIndex(index: number): void;
  reorderTabs(fromKey: string, toKey: string): void;
  closeTab(key: string, options?: { force?: boolean }): void;
  closeOtherTabs(key: string): void;
  closeRightTabs(key: string): void;
  reopenLastClosedTab(): boolean;
  updateTab(key: string, updater: (tab: ArtifactTab) => ArtifactTab): void;
  updateBrowserTabById(tabId: string, updater: (tab: ArtifactTab) => ArtifactTab): void;
  setTabAudioState(tabId: string, audio: { isAudible: boolean; isMuted: boolean }): void;
  hydratePersistedBrowserTabs(conversations: DesktopSidebarConversationTabs[]): void;
  registerTabCloseInterceptor(interceptor: TabCloseInterceptor | null): () => void;
  setPanelWidth(width: number): void;
  setView(view: ArtifactPanelView): void;
  quoteToChat(text: string, quote?: ArtifactQuotePayload): boolean;
  attachFileToChat(file: File): boolean;
  registerComposerBridge(bridge: ConversationComposerBridge | null): void;
  registerThreadComposerBridge(bridge: ConversationComposerBridge | null): void;
  registerSupplementalArtifacts(items: ConversationArtifactItem[]): void;
}

const ArtifactWorkspaceContext = createContext<ArtifactWorkspaceContextValue | null>(null);

function titleForSource(source: ArtifactSource): string {
  switch (source.kind) {
    case "im_attachment":
      return source.fileName || baseNameFromPath(source.href);
    case "desktop_workspace":
      return source.fileName || baseNameFromPath(source.path);
    case "inline_snippet":
      return snippetFileName(source.language, source.title);
    case "local_file":
      return source.fileName || source.file.name || "file";
    case "agent_work":
      return source.agentName || source.agentId;
    case "browser":
      return source.title?.trim() || fallbackTitleForUrl(source.url);
    case "terminal":
      return source.title?.trim() || defaultTerminalTabTitle(source.cwdLabel);
  }
}

function artifactKindForSource(source: ArtifactSource) {
  switch (source.kind) {
    case "im_attachment":
      return classifyArtifactKind(source.fileName, source.contentType);
    case "desktop_workspace":
      return classifyArtifactKind(source.fileName || baseNameFromPath(source.path), null);
    case "inline_snippet":
      return classifyArtifactKind(snippetFileName(source.language, source.title), null, source.language);
    case "local_file":
      return classifyArtifactKind(source.fileName || source.file.name, source.contentType || source.file.type);
    case "agent_work":
      return "agent_work" as const;
    case "browser":
      return "browser" as const;
    case "terminal":
      return "terminal" as const;
  }
}

function pushClosedTabs(existing: ArtifactTab[], removed: ArtifactTab[]): ArtifactTab[] {
  const restorable = removed.filter(tab => tab.source.kind !== "terminal");
  if (restorable.length === 0) return existing;
  return [...restorable.reverse(), ...existing].slice(0, MAX_CLOSED_STACK);
}

/** Per-(account, conversation) state provider for the side-by-side Artifact Workspace. */
export function ArtifactWorkspaceProvider({
  conversationId,
  activeConversation = null,
  conversationSupportsAnnotations = true,
  inventory,
  workCandidates = [],
  defaultTerminalAgentId = null,
  onNavigateConversation,
  onPanelOpen,
  onTabClosed,
  children,
}: {
  conversationId: string | null;
  activeConversation?: Conversation | null;
  conversationSupportsAnnotations?: boolean;
  inventory: ConversationArtifactItem[];
  workCandidates?: SidebarWorkCandidate[];
  defaultTerminalAgentId?: string | null;
  onNavigateConversation?(conversationId: string): void;
  onPanelOpen?(): void;
  onTabClosed?(tab: ArtifactTab): void;
  children: React.ReactNode;
}) {
  const { i18n: activeI18n } = useTranslation();
  const zhUi = (activeI18n?.language || "").toLowerCase().startsWith("zh");
  const userId = useAuthStore(s =>
    s.accessToken || s.sessionMode === "offline_cached" ? s.user?.id : undefined,
  );
  const desktopStorageKey = getDesktopBootContext()?.storageKey ?? "";
  const accountKey = `${userId ?? ""}:${desktopStorageKey}`;
  const desktop = isDesktopClient();

  const [byConversation, setByConversation] = useState<Record<string, ConversationArtifactState>>({});
  const byConversationRef = useRef(byConversation);
  byConversationRef.current = byConversation;
  const [panelWidth, setPanelWidthState] = useState<number>(loadPersistedWidth);
  const [isExpanded, setIsExpanded] = useState(false);
  const composerBridgeRef = useRef<ConversationComposerBridge | null>(null);
  const threadComposerBridgeRef = useRef<ConversationComposerBridge | null>(null);
  const [bridgeMeta, setBridgeMeta] = useState<{ conversationId: string; canWrite: boolean } | null>(null);
  const [threadBridgeMeta, setThreadBridgeMeta] = useState<{ conversationId: string; canWrite: boolean } | null>(null);
  const [supplementalInventory, setSupplementalInventory] = useState<ConversationArtifactItem[]>([]);
  const [pendingJump, setPendingJump] = useState<PendingArtifactJump | null>(null);
  const jumpNonceRef = useRef(0);
  const threadOpenerRef = useRef<((rootMessageId: string) => void) | null>(null);
  const closeInterceptorRef = useRef<TabCloseInterceptor | null>(null);
  const prevAccountKeyRef = useRef(accountKey);
  const onPanelOpenRef = useRef(onPanelOpen);
  onPanelOpenRef.current = onPanelOpen;
  const onTabClosedRef = useRef(onTabClosed);
  onTabClosedRef.current = onTabClosed;

  // Immediately wipe all open artifact/browser/terminal tabs on logout, account switch, or Desktop server switch.
  useEffect(() => {
    if (prevAccountKeyRef.current !== accountKey) {
      prevAccountKeyRef.current = accountKey;
      setByConversation({});
      setIsExpanded(false);
    }
  }, [accountKey]);

  // Clear affected conversation tabs (both direct buckets and cross-conversation attachment refs) on revocation/dissolution.
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const revokedId = (event as CustomEvent<string>).detail;
      if (typeof revokedId !== "string" || !revokedId) return;
      if (isDesktopClient()) {
        void closeDesktopSidebarConversation(revokedId, "revoked").catch(() => {});
      }
      const activeSnapshot = conversationId ? byConversationRef.current[conversationId] : undefined;
      const activeEmptied = Boolean(
        activeSnapshot &&
          activeSnapshot.tabs.length > 0 &&
          activeSnapshot.tabs.every(t => t.source.kind === "im_attachment" && t.source.conversationId === revokedId),
      );
      setByConversation(prev => {
        let changed = false;
        const next: Record<string, ConversationArtifactState> = {};
        for (const [convKey, convStateEntry] of Object.entries(prev)) {
          if (convKey === revokedId) {
            for (const tab of convStateEntry.tabs) {
              onTabClosedRef.current?.(tab);
            }
            changed = true;
            continue;
          }
          const remaining = convStateEntry.tabs.filter(
            t => !(t.source.kind === "im_attachment" && t.source.conversationId === revokedId),
          );
          if (remaining.length === convStateEntry.tabs.length) {
            next[convKey] = convStateEntry;
            continue;
          }
          changed = true;
          if (remaining.length === 0) {
            next[convKey] = {
              tabs: [],
              activeKey: null,
              isOpen: false,
              view: "files",
              closedStack: [],
            };
          } else {
            const activeStillExists = remaining.some(t => t.key === convStateEntry.activeKey);
            next[convKey] = {
              ...convStateEntry,
              tabs: remaining,
              activeKey: activeStillExists ? convStateEntry.activeKey : remaining[0]!.key,
            };
          }
        }
        return changed ? next : prev;
      });
      if (revokedId === conversationId || activeEmptied) {
        setIsExpanded(false);
      }
    };
    window.addEventListener("im:conversation-invalidated", onInvalidated);
    return () => window.removeEventListener("im:conversation-invalidated", onInvalidated);
  }, [conversationId]);

  // Collapse expanded focus mode and clear stale anchor jumps when switching conversations.
  // Also auto-collapse empty conversations if a launcher/files view was left open with 0 tabs.
  useEffect(() => {
    setIsExpanded(false);
    setPendingJump(null);
    if (!conversationId) return;
    setByConversation(all => {
      const target = all[conversationId];
      if (target && target.tabs.length === 0 && target.isOpen) {
        return {
          ...all,
          [conversationId]: { ...target, isOpen: false },
        };
      }
      return all;
    });
  }, [conversationId]);

  const mergedInventoryRef = useRef<ConversationArtifactItem[]>(inventory);

  const activeConvKey = conversationId ?? "__global__";
  const convState = byConversation[activeConvKey] ?? EMPTY_CONV_STATE;

  const updateCurrent = useCallback(
    (updater: (prev: ConversationArtifactState) => ConversationArtifactState) => {
      setByConversation(all => {
        const current = all[activeConvKey] ?? EMPTY_CONV_STATE;
        const updated = updater(current);
        if (updated === current) return all;
        return { ...all, [activeConvKey]: updated };
      });
    },
    [activeConvKey],
  );

  const openArtifact = useCallback(
    (rawSource: ArtifactSource) => {
      const key = canonicalArtifactKey(rawSource);
      let source = rawSource;
      if (source.kind === "im_attachment" && (!source.messageId || !source.threadRootMessageId)) {
        const requestedMessageId = source.messageId;
        const match = mergedInventoryRef.current.find(item => {
          if (item.key !== key) return false;
          if (!requestedMessageId) return true;
          const itemMessageId =
            item.messageId ?? (item.source.kind === "im_attachment" ? item.source.messageId : undefined);
          return itemMessageId === requestedMessageId;
        });
        const backfilledId =
          source.messageId ??
          match?.messageId ??
          (match?.source.kind === "im_attachment" ? match.source.messageId : undefined);
        const backfilledRoot =
          source.threadRootMessageId ??
          (match?.source.kind === "im_attachment" ? match.source.threadRootMessageId : undefined);
        if (backfilledId !== source.messageId || backfilledRoot !== source.threadRootMessageId) {
          source = {
            ...source,
            ...(backfilledId ? { messageId: backfilledId } : {}),
            ...(backfilledRoot ? { threadRootMessageId: backfilledRoot } : {}),
          };
        }
      }
      const title = titleForSource(source);
      const artifactKind = artifactKindForSource(source);
      const targetConvKey = activeConvKey;

      setByConversation(all => {
        const current = all[targetConvKey] ?? EMPTY_CONV_STATE;
        const existingIdx = current.tabs.findIndex(t => t.key === key);
        let nextTabs: ArtifactTab[];
        if (existingIdx >= 0) {
          const existing = current.tabs[existingIdx]!;
          const existingMessageId = existing.source.kind === "im_attachment" ? existing.source.messageId : undefined;
          const incomingMessageId = source.kind === "im_attachment" ? source.messageId : undefined;
          const existingRootId = existing.source.kind === "im_attachment" ? existing.source.threadRootMessageId : undefined;
          const incomingRootId = source.kind === "im_attachment" ? source.threadRootMessageId : undefined;
          const hostMessageChanged = Boolean(
            incomingMessageId && existingMessageId && incomingMessageId !== existingMessageId,
          );
          let mergedSource: ArtifactSource = source;
          if (existing.source.kind === "im_attachment" && source.kind === "im_attachment") {
            const nextMessageId = incomingMessageId ?? existingMessageId;
            // Never carry over message A's threadRootMessageId when switching the tab host to message B.
            const nextRootId = hostMessageChanged ? incomingRootId : (incomingRootId ?? existingRootId);
            const { messageId: _dropMsg, threadRootMessageId: _dropRoot, ...restImSource } = source;
            mergedSource = {
              ...restImSource,
              ...(nextMessageId ? { messageId: nextMessageId } : {}),
              ...(nextRootId ? { threadRootMessageId: nextRootId } : {}),
            };
          }
          const needsMetaBackfill =
            existing.source.kind === "im_attachment" &&
            mergedSource.kind === "im_attachment" &&
            (existingMessageId !== mergedSource.messageId ||
              existingRootId !== mergedSource.threadRootMessageId ||
              existing.source.conversationId !== mergedSource.conversationId);
          const sameInline =
            existing.source.kind === "inline_snippet" &&
            mergedSource.kind === "inline_snippet" &&
            existing.source.content === mergedSource.content &&
            existing.source.language === mergedSource.language;
          const sameAgentWork =
            existing.source.kind === "agent_work" &&
            mergedSource.kind === "agent_work" &&
            existing.source.agentName === mergedSource.agentName &&
            existing.source.sessionId === mergedSource.sessionId &&
            existing.source.sessionTitle === mergedSource.sessionTitle &&
            existing.source.sessionRuntime === mergedSource.sessionRuntime &&
            existing.source.sessionRuntimeDisplayName === mergedSource.sessionRuntimeDisplayName &&
            existing.source.waitTurnId === mergedSource.waitTurnId &&
            existing.source.workHref === mergedSource.workHref &&
            existing.source.canManage === mergedSource.canManage;
          const sameLocalFile =
            existing.source.kind === "local_file" && mergedSource.kind === "local_file"
              ? existing.source.file === mergedSource.file
              : true;
          const sameNonInline =
            existing.source.kind === mergedSource.kind &&
            mergedSource.kind !== "inline_snippet" &&
            mergedSource.kind !== "agent_work" &&
            !needsMetaBackfill &&
            sameLocalFile;
          // Preserve existing tab object identity on dedupe clicks so active viewers do not re-fetch/reset.
          nextTabs =
            existing.title === title && existing.artifactKind === artifactKind && (sameInline || sameAgentWork || sameNonInline)
              ? current.tabs
              : current.tabs.map((tab, idx) =>
                  idx === existingIdx ? { ...tab, title, source: mergedSource, artifactKind } : tab,
                );
        } else {
          nextTabs = [
            ...current.tabs,
            {
              key,
              title,
              source,
              artifactKind,
              openedAt: Date.now(),
              faviconUrl: source.kind === "browser" ? source.faviconUrl ?? null : undefined,
            },
          ];
        }
        return {
          ...all,
          [targetConvKey]: {
            ...current,
            tabs: nextTabs,
            activeKey: key,
            isOpen: true,
            view: "artifact",
          },
        };
      });
      onPanelOpenRef.current?.();
    },
    [activeConvKey],
  );

  const openAgentWork = useCallback(
    (source: Omit<Extract<ArtifactSource, { kind: "agent_work" }>, "kind">) => {
      openArtifact({ kind: "agent_work", ...source });
    },
    [openArtifact],
  );

  const openBrowserTab = useCallback(
    (url: string | null, options?: { title?: string; tabId?: string; lazyRestore?: boolean }): string => {
      const normalized = url ? normalizeComparableUrl(url) : null;
      const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
      if (normalized) {
        const existing = current.tabs.find(
          t => t.source.kind === "browser" && t.source.url && normalizeComparableUrl(t.source.url) === normalized,
        );
        if (existing && existing.source.kind === "browser") {
          setByConversation(all => {
            const cur = all[activeConvKey] ?? EMPTY_CONV_STATE;
            const nextTabs =
              existing.source.kind === "browser" &&
              (existing.source.runtimeState === "lazy_restore" || existing.source.runtimeState === "hibernated")
                ? cur.tabs.map(t =>
                    t.key === existing.key && t.source.kind === "browser"
                      ? { ...t, source: { ...t.source, runtimeState: "live" as const } }
                      : t,
                  )
                : cur.tabs;
            return {
              ...all,
              [activeConvKey]: {
                ...cur,
                tabs: nextTabs,
                activeKey: existing.key,
                isOpen: true,
                view: "artifact",
              },
            };
          });
          onPanelOpenRef.current?.();
          return existing.source.tabId;
        }
      }
      const tabId = options?.tabId ?? makeUniqueTabId("web");
      openArtifact({
        kind: "browser",
        tabId,
        url: normalized,
        title: options?.title ?? (normalized ? fallbackTitleForUrl(normalized, zhUi) : defaultBrowserTabTitle(zhUi)),
        runtimeState: !normalized ? "empty" : options?.lazyRestore ? "lazy_restore" : "live",
        zoomPercent: 100,
      });
      return tabId;
    },
    [activeConvKey, openArtifact, zhUi],
  );

  const openTerminalTab = useCallback(
    (options?: { agentId?: string | null; title?: string }): string => {
      const tabId = makeUniqueTabId("term");
      const agentId = options?.agentId !== undefined ? options.agentId : defaultTerminalAgentId;
      openArtifact({
        kind: "terminal",
        tabId,
        sessionId: null,
        agentId,
        title: options?.title ?? defaultTerminalTabTitle(null, zhUi),
      });
      return tabId;
    },
    [defaultTerminalAgentId, openArtifact, zhUi],
  );

  const openLauncher = useCallback(() => {
    if (!isDesktopClient()) {
      updateCurrent(prev => ({ ...prev, isOpen: true, view: "files" }));
      onPanelOpenRef.current?.();
      return;
    }
    updateCurrent(prev => ({
      ...prev,
      isOpen: true,
      view: "launcher",
    }));
    onPanelOpenRef.current?.();
  }, [updateCurrent]);

  // Register active conversation's sidebar browser opener with unified Desktop link router.
  useEffect(() => {
    if (!desktop || !conversationId) return;
    return registerDesktopSidebarLinkOpener((url, opts) => {
      openBrowserTab(url, { title: opts?.title });
    });
  }, [desktop, conversationId, openBrowserTab]);

  const openAttachmentAtAnchor = useCallback(
    (source: Extract<ArtifactSource, { kind: "im_attachment" }>, anchor: AttachmentAnnotationAnchor) => {
      const key = canonicalArtifactKey(source);
      openArtifact(source);
      jumpNonceRef.current += 1;
      setPendingJump({ tabKey: key, anchor, nonce: jumpNonceRef.current });
    },
    [openArtifact],
  );

  const clearPendingJump = useCallback(() => {
    setPendingJump(null);
  }, []);

  const registerThreadOpener = useCallback((opener: ((rootMessageId: string) => void) | null) => {
    threadOpenerRef.current = opener;
  }, []);

  const openHostThread = useCallback((rootMessageId: string) => {
    threadOpenerRef.current?.(rootMessageId);
  }, []);

  const openLocalFiles = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      for (const file of files) {
        const id = `${file.name}:${file.size}:${file.lastModified}`;
        openArtifact({
          kind: "local_file",
          id,
          file,
          fileName: file.name,
          contentType: file.type || null,
        });
      }
    },
    [openArtifact],
  );

  const openFilesInventory = useCallback(() => {
    updateCurrent(prev => ({
      ...prev,
      isOpen: true,
      view: "files",
    }));
    onPanelOpenRef.current?.();
  }, [updateCurrent]);

  const closePanel = useCallback(() => {
    setIsExpanded(false);
    updateCurrent(prev => (prev.isOpen ? { ...prev, isOpen: false } : prev));
  }, [updateCurrent]);

  const togglePanel = useCallback(() => {
    const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
    if (current.isOpen) {
      setIsExpanded(false);
      setByConversation(all => {
        const cur = all[activeConvKey] ?? EMPTY_CONV_STATE;
        return cur.isOpen ? { ...all, [activeConvKey]: { ...cur, isOpen: false } } : all;
      });
      return;
    }
    setByConversation(all => {
      const cur = all[activeConvKey] ?? EMPTY_CONV_STATE;
      const nextView: ArtifactPanelView =
        cur.tabs.length > 0 && cur.activeKey ? "artifact" : isDesktopClient() ? "launcher" : "files";
      return {
        ...all,
        [activeConvKey]: {
          ...cur,
          isOpen: true,
          view: nextView,
        },
      };
    });
    onPanelOpenRef.current?.();
  }, [activeConvKey]);

  const selectTab = useCallback(
    (key: string) => {
      updateCurrent(prev => {
        if (!prev.tabs.some(t => t.key === key)) return prev;
        return { ...prev, activeKey: key, view: "artifact", isOpen: true };
      });
    },
    [updateCurrent],
  );

  const selectAdjacentTab = useCallback(
    (delta: 1 | -1) => {
      updateCurrent(prev => {
        if (prev.tabs.length <= 1) return prev;
        const curIdx = prev.activeKey ? prev.tabs.findIndex(t => t.key === prev.activeKey) : 0;
        const base = curIdx >= 0 ? curIdx : 0;
        const nextIdx = (base + delta + prev.tabs.length) % prev.tabs.length;
        return { ...prev, activeKey: prev.tabs[nextIdx]!.key, view: "artifact", isOpen: true };
      });
    },
    [updateCurrent],
  );

  const selectTabByIndex = useCallback(
    (index: number) => {
      if (index < 0) return;
      updateCurrent(prev => {
        const target = prev.tabs[index];
        if (!target) return prev;
        return { ...prev, activeKey: target.key, view: "artifact", isOpen: true };
      });
    },
    [updateCurrent],
  );

  const reorderTabs = useCallback(
    (fromKey: string, toKey: string) => {
      if (fromKey === toKey) return;
      updateCurrent(prev => {
        const fromIdx = prev.tabs.findIndex(t => t.key === fromKey);
        const toIdx = prev.tabs.findIndex(t => t.key === toKey);
        if (fromIdx < 0 || toIdx < 0) return prev;
        const nextTabs = [...prev.tabs];
        const [moved] = nextTabs.splice(fromIdx, 1);
        nextTabs.splice(toIdx, 0, moved!);
        return { ...prev, tabs: nextTabs };
      });
    },
    [updateCurrent],
  );

  const finalizeCloseTab = useCallback(
    (key: string) => {
      const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
      const target = current.tabs.find(t => t.key === key);
      if (!target) return;
      if (current.tabs.length <= 1) {
        setIsExpanded(false);
      }
      onTabClosedRef.current?.(target);
      updateCurrent(prev => {
        const prevIdx = prev.tabs.findIndex(t => t.key === key);
        if (prevIdx === -1) return prev;
        const removed = prev.tabs[prevIdx]!;
        const nextTabs = prev.tabs.filter(t => t.key !== key);
        const nextClosedStack = pushClosedTabs(prev.closedStack, [removed]);
        if (nextTabs.length === 0) {
          return {
            tabs: [],
            activeKey: null,
            isOpen: false,
            view: isDesktopClient() ? "launcher" : "files",
            closedStack: nextClosedStack,
          };
        }
        let nextActive = prev.activeKey;
        if (prev.activeKey === key) {
          const fallback = nextTabs[Math.min(prevIdx, nextTabs.length - 1)]!;
          nextActive = fallback.key;
        }
        return {
          ...prev,
          tabs: nextTabs,
          activeKey: nextActive,
          closedStack: nextClosedStack,
        };
      });
    },
    [activeConvKey, updateCurrent],
  );

  const closeTab = useCallback(
    (key: string, options?: { force?: boolean }) => {
      const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
      const target = current.tabs.find(t => t.key === key);
      if (!target) return;
      if (!options?.force && closeInterceptorRef.current) {
        const result = closeInterceptorRef.current(target);
        if (result instanceof Promise) {
          void result.then(allow => {
            if (allow) finalizeCloseTab(key);
          });
          return;
        }
        if (!result) return;
      }
      finalizeCloseTab(key);
    },
    [activeConvKey, finalizeCloseTab],
  );

  const closeOtherTabs = useCallback(
    (keepKey: string) => {
      const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
      const removed = current.tabs.filter(t => t.key !== keepKey);
      if (removed.length === 0) return;
      const interceptor = closeInterceptorRef.current;
      const finalizeRemaining = (allowedKeys: Set<string>) => {
        if (allowedKeys.size === 0) return;
        const latest = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
        const closing = latest.tabs.filter(t => t.key !== keepKey && allowedKeys.has(t.key));
        for (const tab of closing) {
          onTabClosedRef.current?.(tab);
        }
        updateCurrent(prev => {
          const keep = prev.tabs.find(t => t.key === keepKey);
          if (!keep) return prev;
          const dropped = prev.tabs.filter(t => t.key !== keepKey && allowedKeys.has(t.key));
          const remaining = prev.tabs.filter(t => t.key === keepKey || !allowedKeys.has(t.key));
          return {
            ...prev,
            tabs: remaining,
            activeKey: keep.key,
            view: "artifact",
            closedStack: pushClosedTabs(prev.closedStack, dropped),
          };
        });
      };
      if (!interceptor) {
        finalizeRemaining(new Set(removed.map(t => t.key)));
        return;
      }
      void (async () => {
        const allowed = new Set<string>();
        for (const tab of removed) {
          const ok = await Promise.resolve(interceptor(tab));
          if (ok) allowed.add(tab.key);
        }
        finalizeRemaining(allowed);
      })();
    },
    [activeConvKey, updateCurrent],
  );

  const closeRightTabs = useCallback(
    (anchorKey: string) => {
      const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
      const idx = current.tabs.findIndex(t => t.key === anchorKey);
      if (idx < 0 || idx === current.tabs.length - 1) return;
      const removed = current.tabs.slice(idx + 1);
      const interceptor = closeInterceptorRef.current;
      const finalizeRemaining = (allowedKeys: Set<string>) => {
        if (allowedKeys.size === 0) return;
        const latest = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
        const anchorIdx = latest.tabs.findIndex(t => t.key === anchorKey);
        if (anchorIdx < 0) return;
        const closing = latest.tabs.slice(anchorIdx + 1).filter(t => allowedKeys.has(t.key));
        for (const tab of closing) {
          onTabClosedRef.current?.(tab);
        }
        updateCurrent(prev => {
          const aIdx = prev.tabs.findIndex(t => t.key === anchorKey);
          if (aIdx < 0 || aIdx === prev.tabs.length - 1) return prev;
          const left = prev.tabs.slice(0, aIdx + 1);
          const right = prev.tabs.slice(aIdx + 1);
          const kept = [...left, ...right.filter(t => !allowedKeys.has(t.key))];
          const dropped = right.filter(t => allowedKeys.has(t.key));
          const activeStillExists = kept.some(t => t.key === prev.activeKey);
          return {
            ...prev,
            tabs: kept,
            activeKey: activeStillExists ? prev.activeKey : anchorKey,
            closedStack: pushClosedTabs(prev.closedStack, dropped),
          };
        });
      };
      if (!interceptor) {
        finalizeRemaining(new Set(removed.map(t => t.key)));
        return;
      }
      void (async () => {
        const allowed = new Set<string>();
        for (const tab of removed) {
          const ok = await Promise.resolve(interceptor(tab));
          if (ok) allowed.add(tab.key);
        }
        finalizeRemaining(allowed);
      })();
    },
    [activeConvKey, updateCurrent],
  );

  const reopenLastClosedTab = useCallback((): boolean => {
    const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
    const candidate = current.closedStack.find(t => t.source.kind !== "terminal");
    if (!candidate) return false;
    updateCurrent(prev => {
      const idx = prev.closedStack.findIndex(t => t.source.kind !== "terminal");
      if (idx < 0) return prev;
      const restoredRaw = prev.closedStack[idx]!;
      const nextStack = prev.closedStack.filter((_, i) => i !== idx);
      const restored: ArtifactTab =
        restoredRaw.source.kind === "browser"
          ? {
              ...restoredRaw,
              isAudible: false,
              source: {
                ...restoredRaw.source,
                runtimeState: restoredRaw.source.url ? "live" : "empty",
              },
            }
          : restoredRaw;
      const exists = prev.tabs.some(t => t.key === restored.key);
      const nextTabs = exists ? prev.tabs : [...prev.tabs, restored];
      return {
        ...prev,
        tabs: nextTabs,
        activeKey: restored.key,
        isOpen: true,
        view: "artifact",
        closedStack: nextStack,
      };
    });
    onPanelOpenRef.current?.();
    return true;
  }, [activeConvKey, updateCurrent]);

  const updateTab = useCallback(
    (key: string, updater: (tab: ArtifactTab) => ArtifactTab) => {
      updateCurrent(prev => {
        const idx = prev.tabs.findIndex(t => t.key === key);
        if (idx < 0) return prev;
        const oldTab = prev.tabs[idx]!;
        const nextTab = updater(oldTab);
        if (nextTab === oldTab) return prev;
        const nextTabs = [...prev.tabs];
        nextTabs[idx] = nextTab;
        return { ...prev, tabs: nextTabs };
      });
    },
    [updateCurrent],
  );

  const updateBrowserTabById = useCallback((tabId: string, updater: (tab: ArtifactTab) => ArtifactTab) => {
    const targetKey = `browser:${tabId}`;
    setByConversation(all => {
      let changed = false;
      const next: Record<string, ConversationArtifactState> = {};
      for (const [convKey, convEntry] of Object.entries(all)) {
        const idx = convEntry.tabs.findIndex(t => t.key === targetKey);
        if (idx < 0) {
          next[convKey] = convEntry;
          continue;
        }
        const oldTab = convEntry.tabs[idx]!;
        const updated = updater(oldTab);
        if (updated === oldTab) {
          next[convKey] = convEntry;
          continue;
        }
        changed = true;
        const nextTabs = [...convEntry.tabs];
        nextTabs[idx] = updated;
        next[convKey] = { ...convEntry, tabs: nextTabs };
      }
      return changed ? next : all;
    });
  }, []);

  const setTabAudioState = useCallback(
    (tabId: string, audio: { isAudible: boolean; isMuted: boolean }) => {
      updateBrowserTabById(tabId, tab =>
        tab.isAudible === audio.isAudible && tab.isMuted === audio.isMuted
          ? tab
          : { ...tab, isAudible: audio.isAudible, isMuted: audio.isMuted },
      );
    },
    [updateBrowserTabById],
  );

  const hydratePersistedBrowserTabs = useCallback((conversations: DesktopSidebarConversationTabs[]) => {
    if (conversations.length === 0) return;
    setByConversation(all => {
      const next = { ...all };
      for (const conv of conversations) {
        if (conv.tabs.length === 0) continue;
        const existing = next[conv.conversation_id] ?? EMPTY_CONV_STATE;
        const existingIds = new Set(existing.tabs.map(t => t.key));
        const restoredTabs: ArtifactTab[] = [];
        for (const pt of conv.tabs) {
          const key = `browser:${pt.tab_id}`;
          if (existingIds.has(key)) continue;
          restoredTabs.push({
            key,
            title: pt.title || fallbackTitleForUrl(pt.url),
            source: {
              kind: "browser",
              tabId: pt.tab_id,
              url: pt.url,
              title: pt.title,
              faviconUrl: pt.favicon_url,
              runtimeState: "lazy_restore",
              zoomPercent: 100,
            },
            artifactKind: "browser",
            openedAt: pt.updated_at * 1000,
            faviconUrl: pt.favicon_url,
          });
        }
        if (restoredTabs.length === 0) continue;
        const mergedTabs = [...existing.tabs, ...restoredTabs];
        next[conv.conversation_id] = {
          ...existing,
          tabs: mergedTabs,
          activeKey: existing.activeKey ?? mergedTabs[0]!.key,
        };
      }
      return next;
    });
  }, []);

  const registerTabCloseInterceptor = useCallback((interceptor: TabCloseInterceptor | null) => {
    closeInterceptorRef.current = interceptor;
    return () => {
      if (closeInterceptorRef.current === interceptor) {
        closeInterceptorRef.current = null;
      }
    };
  }, []);

  const setPanelWidth = useCallback((width: number) => {
    const clamped = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(width)));
    setPanelWidthState(clamped);
    savePersistedWidth(clamped);
  }, []);

  const setView = useCallback(
    (view: ArtifactPanelView) => {
      updateCurrent(prev => ({ ...prev, view }));
    },
    [updateCurrent],
  );

  const toggleExpanded = useCallback(() => {
    setIsExpanded(prev => !prev);
  }, []);

  // Workspace keyboard shortcuts (Cmd/Ctrl+\ toggle, Cmd/Ctrl+T launcher on Desktop,
  // Cmd/Ctrl+Shift+T reopen closed non-terminal tab, Ctrl+Tab / Ctrl+Shift+Tab cycle,
  // Cmd/Ctrl+1..9 when focus is inside right panel).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const mod = event.metaKey || event.ctrlKey;

      // Cmd/Ctrl + \ toggles right sidebar anywhere in chat workspace.
      if (mod && !event.shiftKey && !event.altKey && (event.key === "\\" || event.code === "Backslash")) {
        event.preventDefault();
        togglePanel();
        return;
      }

      // Cmd/Ctrl + Shift + T reopens last closed non-terminal tab in active conversation (skip editable fields).
      if (mod && event.shiftKey && !event.altKey && event.key.toLowerCase() === "t") {
        const target = event.target;
        const editable =
          target instanceof HTMLElement &&
          (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
        if (!editable && reopenLastClosedTab()) {
          event.preventDefault();
        }
        return;
      }

      // Cmd/Ctrl + T opens Desktop "打开面板" launcher.
      if (desktop && mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "t") {
        event.preventDefault();
        openLauncher();
        return;
      }

      // Ctrl + Tab / Ctrl + Shift + Tab cycles right-pane tabs when sidebar is open.
      if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
        const cur = byConversationRef.current[activeConvKey];
        if (cur?.isOpen && cur.tabs.length > 1) {
          event.preventDefault();
          selectAdjacentTab(event.shiftKey ? -1 : 1);
        }
        return;
      }

      // Cmd/Ctrl + 1..9 switches right-pane tab when focus is inside the right panel.
      if (mod && !event.shiftKey && !event.altKey && event.key >= "1" && event.key <= "9") {
        const activeEl = document.activeElement;
        if (activeEl instanceof Element && activeEl.closest('[data-testid="artifact-panel"]')) {
          const idx = Number.parseInt(event.key, 10) - 1;
          const cur = byConversationRef.current[activeConvKey];
          if (cur && idx < cur.tabs.length) {
            event.preventDefault();
            selectTabByIndex(idx);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeConvKey, desktop, openLauncher, reopenLastClosedTab, selectAdjacentTab, selectTabByIndex, togglePanel]);

  const registerComposerBridge = useCallback((bridge: ConversationComposerBridge | null) => {
    composerBridgeRef.current = bridge;
    setBridgeMeta(prev => {
      if (!bridge) return prev === null ? prev : null;
      if (prev && prev.conversationId === bridge.conversationId && prev.canWrite === bridge.canWrite) {
        return prev;
      }
      return { conversationId: bridge.conversationId, canWrite: bridge.canWrite };
    });
  }, []);

  const registerThreadComposerBridge = useCallback((bridge: ConversationComposerBridge | null) => {
    threadComposerBridgeRef.current = bridge;
    setThreadBridgeMeta(prev => {
      if (!bridge) return prev === null ? prev : null;
      if (prev && prev.conversationId === bridge.conversationId && prev.canWrite === bridge.canWrite) {
        return prev;
      }
      return { conversationId: bridge.conversationId, canWrite: bridge.canWrite };
    });
  }, []);

  const registerSupplementalArtifacts = useCallback((items: ConversationArtifactItem[]) => {
    setSupplementalInventory(prev => {
      if (prev.length === items.length && prev.every((item, idx) => item.key === items[idx]?.key)) {
        return prev;
      }
      return items;
    });
  }, []);

  const mergedInventory = useMemo(() => {
    if (supplementalInventory.length === 0) return inventory;
    const seen = new Set<string>();
    const out: ConversationArtifactItem[] = [];
    for (const item of [...supplementalInventory, ...inventory]) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      out.push(item);
    }
    return out;
  }, [inventory, supplementalInventory]);
  mergedInventoryRef.current = mergedInventory;

  const conversationAudioMap = useMemo(() => {
    const map = new Map<string, ConversationAudioSummary>();
    for (const [convKey, convEntry] of Object.entries(byConversation)) {
      let playingCount = 0;
      let mutedCount = 0;
      for (const tab of convEntry.tabs) {
        if (tab.source.kind === "browser" && tab.isAudible) {
          if (tab.isMuted) mutedCount += 1;
          else playingCount += 1;
        }
      }
      if (playingCount > 0 || mutedCount > 0) {
        map.set(convKey, { playingCount, mutedCount });
      }
    }
    return map;
  }, [byConversation]);

  const threadActiveForConv = Boolean(threadBridgeMeta && conversationId && threadBridgeMeta.conversationId === conversationId);
  const composerTarget: "chat" | "thread" = threadActiveForConv ? "thread" : "chat";
  const activeBridgeMeta = threadActiveForConv ? threadBridgeMeta : bridgeMeta;

  const canWrite = Boolean(
    activeBridgeMeta &&
      conversationId &&
      activeBridgeMeta.conversationId === conversationId &&
      activeBridgeMeta.canWrite,
  );

  const quoteToChat = useCallback(
    (text: string, quote?: ArtifactQuotePayload): boolean => {
      const threadBridge = threadComposerBridgeRef.current;
      const bridge =
        threadBridge && conversationId && threadBridge.conversationId === conversationId
          ? threadBridge
          : composerBridgeRef.current;
      if (!bridge || !conversationId || bridge.conversationId !== conversationId || !bridge.canWrite) {
        return false;
      }
      if (quote && bridge.setArtifactQuote) {
        bridge.setArtifactQuote(quote);
      } else {
        bridge.appendQuote(text);
      }
      return true;
    },
    [conversationId],
  );

  const attachFileToChat = useCallback(
    (file: File): boolean => {
      const threadBridge = threadComposerBridgeRef.current;
      const bridge =
        threadBridge && conversationId && threadBridge.conversationId === conversationId
          ? threadBridge
          : composerBridgeRef.current;
      if (!bridge || !conversationId || bridge.conversationId !== conversationId || !bridge.canWrite) {
        return false;
      }
      bridge.attachFiles([file]);
      return true;
    },
    [conversationId],
  );

  const activeTab = useMemo(
    () => (convState.activeKey ? convState.tabs.find(t => t.key === convState.activeKey) ?? null : null),
    [convState.activeKey, convState.tabs],
  );

  const value = useMemo<ArtifactWorkspaceContextValue>(
    () => ({
      conversationId,
      activeConversation,
      onNavigateConversation,
      isOpen: convState.isOpen,
      isExpanded,
      view: convState.view,
      panelWidth,
      tabs: convState.tabs,
      activeTab,
      inventory: mergedInventory,
      workCandidates,
      defaultTerminalAgentId,
      canWrite,
      composerTarget,
      conversationSupportsAnnotations,
      pendingJump,
      conversationAudioMap,
      openArtifact,
      openAgentWork,
      openBrowserTab,
      openTerminalTab,
      openLauncher,
      openAttachmentAtAnchor,
      clearPendingJump,
      openHostThread,
      registerThreadOpener,
      openLocalFiles,
      openFilesInventory,
      togglePanel,
      closePanel,
      setExpanded: setIsExpanded,
      toggleExpanded,
      selectTab,
      selectAdjacentTab,
      selectTabByIndex,
      reorderTabs,
      closeTab,
      closeOtherTabs,
      closeRightTabs,
      reopenLastClosedTab,
      updateTab,
      updateBrowserTabById,
      setTabAudioState,
      hydratePersistedBrowserTabs,
      registerTabCloseInterceptor,
      setPanelWidth,
      setView,
      quoteToChat,
      attachFileToChat,
      registerComposerBridge,
      registerThreadComposerBridge,
      registerSupplementalArtifacts,
    }),
    [
      conversationId,
      activeConversation,
      onNavigateConversation,
      convState.isOpen,
      isExpanded,
      convState.view,
      panelWidth,
      convState.tabs,
      activeTab,
      mergedInventory,
      workCandidates,
      defaultTerminalAgentId,
      canWrite,
      composerTarget,
      conversationSupportsAnnotations,
      pendingJump,
      conversationAudioMap,
      openArtifact,
      openAgentWork,
      openBrowserTab,
      openTerminalTab,
      openLauncher,
      openAttachmentAtAnchor,
      clearPendingJump,
      openHostThread,
      registerThreadOpener,
      openLocalFiles,
      openFilesInventory,
      togglePanel,
      closePanel,
      toggleExpanded,
      selectTab,
      selectAdjacentTab,
      selectTabByIndex,
      reorderTabs,
      closeTab,
      closeOtherTabs,
      closeRightTabs,
      reopenLastClosedTab,
      updateTab,
      updateBrowserTabById,
      setTabAudioState,
      hydratePersistedBrowserTabs,
      registerTabCloseInterceptor,
      setPanelWidth,
      setView,
      quoteToChat,
      attachFileToChat,
      registerComposerBridge,
      registerThreadComposerBridge,
      registerSupplementalArtifacts,
    ],
  );

  return <ArtifactWorkspaceContext.Provider value={value}>{children}</ArtifactWorkspaceContext.Provider>;
}

/** Access the active ArtifactWorkspace context, or null when mounted outside ChatWorkspacePage. */
export function useOptionalArtifactWorkspace(): ArtifactWorkspaceContextValue | null {
  return useContext(ArtifactWorkspaceContext);
}

/** Access the active ArtifactWorkspace context (throws if outside provider). */
export function useArtifactWorkspace(): ArtifactWorkspaceContextValue {
  const ctx = useContext(ArtifactWorkspaceContext);
  if (!ctx) throw new Error("useArtifactWorkspace must be used inside ArtifactWorkspaceProvider");
  return ctx;
}

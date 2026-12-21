import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { getDesktopBootContext } from "../../../desktop/desktop-context";
import { useAuthStore } from "../../auth/auth-store";
import type { AttachmentAnnotationAnchor } from "../chat-types";
import {
  baseNameFromPath,
  canonicalArtifactKey,
  classifyArtifactKind,
  snippetFileName,
  type ArtifactSource,
  type ArtifactTab,
  type ConversationArtifactItem,
} from "./artifact-types";

export interface PendingArtifactJump {
  tabKey: string;
  anchor: AttachmentAnnotationAnchor;
  nonce: number;
}

const WIDTH_STORAGE_KEY = "crewden:artifact-panel-width:v1";
const DEFAULT_PANEL_WIDTH = 460;
const MIN_PANEL_WIDTH = 340;
const MAX_PANEL_WIDTH = 960;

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
  view: "artifact" | "files";
}

const EMPTY_CONV_STATE: ConversationArtifactState = {
  tabs: [],
  activeKey: null,
  isOpen: false,
  view: "artifact",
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

export interface ArtifactWorkspaceContextValue {
  conversationId: string | null;
  isOpen: boolean;
  isExpanded: boolean;
  view: "artifact" | "files";
  panelWidth: number;
  tabs: ArtifactTab[];
  activeTab: ArtifactTab | null;
  inventory: ConversationArtifactItem[];
  canWrite: boolean;
  composerTarget: "chat" | "thread";
  conversationSupportsAnnotations: boolean;
  pendingJump: PendingArtifactJump | null;
  openArtifact(source: ArtifactSource): void;
  openAgentWork(source: Omit<Extract<ArtifactSource, { kind: "agent_work" }>, "kind">): void;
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
  closeTab(key: string): void;
  setPanelWidth(width: number): void;
  setView(view: "artifact" | "files"): void;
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
  }
}

/** Per-(account, conversation) state provider for the side-by-side Artifact Workspace. */
export function ArtifactWorkspaceProvider({
  conversationId,
  conversationSupportsAnnotations = true,
  inventory,
  onPanelOpen,
  children,
}: {
  conversationId: string | null;
  conversationSupportsAnnotations?: boolean;
  inventory: ConversationArtifactItem[];
  onPanelOpen?(): void;
  children: React.ReactNode;
}) {
  const userId = useAuthStore(s =>
    s.accessToken || s.sessionMode === "offline_cached" ? s.user?.id : undefined,
  );
  const desktopStorageKey = getDesktopBootContext()?.storageKey ?? "";
  const accountKey = `${userId ?? ""}:${desktopStorageKey}`;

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
  const prevAccountKeyRef = useRef(accountKey);
  const onPanelOpenRef = useRef(onPanelOpen);
  onPanelOpenRef.current = onPanelOpen;

  // Immediately wipe all open artifact tabs on logout, account switch, or Desktop server switch.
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
  useEffect(() => {
    setIsExpanded(false);
    setPendingJump(null);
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
      // Always open inside the currently viewed conversation so cross-conversation forwarded
      // links/attachments open visibly, while keeping source.conversationId for revocation checks.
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
            },
          ];
        }
        return {
          ...all,
          [targetConvKey]: {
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
      const nextView: "artifact" | "files" = cur.tabs.length > 0 && cur.activeKey ? "artifact" : "files";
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

  const closeTab = useCallback(
    (key: string) => {
      const current = byConversationRef.current[activeConvKey] ?? EMPTY_CONV_STATE;
      const idx = current.tabs.findIndex(t => t.key === key);
      if (idx !== -1 && current.tabs.length <= 1) {
        setIsExpanded(false);
      }
      updateCurrent(prev => {
        const prevIdx = prev.tabs.findIndex(t => t.key === key);
        if (prevIdx === -1) return prev;
        const nextTabs = prev.tabs.filter(t => t.key !== key);
        if (nextTabs.length === 0) {
          return {
            tabs: [],
            activeKey: null,
            isOpen: false,
            view: "files",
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
        };
      });
    },
    [activeConvKey, updateCurrent],
  );

  const setPanelWidth = useCallback((width: number) => {
    const clamped = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(width)));
    setPanelWidthState(clamped);
    savePersistedWidth(clamped);
  }, []);

  const setView = useCallback(
    (view: "artifact" | "files") => {
      updateCurrent(prev => ({ ...prev, view }));
    },
    [updateCurrent],
  );

  const toggleExpanded = useCallback(() => {
    setIsExpanded(prev => !prev);
  }, []);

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
      isOpen: convState.isOpen,
      isExpanded,
      view: convState.view,
      panelWidth,
      tabs: convState.tabs,
      activeTab,
      inventory: mergedInventory,
      canWrite,
      composerTarget,
      conversationSupportsAnnotations,
      pendingJump,
      openArtifact,
      openAgentWork,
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
      closeTab,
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
      convState.isOpen,
      isExpanded,
      convState.view,
      panelWidth,
      convState.tabs,
      activeTab,
      mergedInventory,
      canWrite,
      composerTarget,
      conversationSupportsAnnotations,
      pendingJump,
      openArtifact,
      openAgentWork,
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
      closeTab,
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

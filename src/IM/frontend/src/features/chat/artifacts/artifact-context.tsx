import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { getDesktopBootContext } from "../../../desktop/desktop-context";
import { useAuthStore } from "../../auth/auth-store";
import {
  baseNameFromPath,
  canonicalArtifactKey,
  classifyArtifactKind,
  snippetFileName,
  type ArtifactSource,
  type ArtifactTab,
  type ConversationArtifactItem,
} from "./artifact-types";

const WIDTH_STORAGE_KEY = "crewden:artifact-panel-width:v1";
const DEFAULT_PANEL_WIDTH = 460;
const MIN_PANEL_WIDTH = 340;
const MAX_PANEL_WIDTH = 960;

export interface ConversationComposerBridge {
  conversationId: string;
  canWrite: boolean;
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
  openArtifact(source: ArtifactSource): void;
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
  quoteToChat(text: string): boolean;
  attachFileToChat(file: File): boolean;
  registerComposerBridge(bridge: ConversationComposerBridge | null): void;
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
  }
}

/** Per-(account, conversation) state provider for the side-by-side Artifact Workspace. */
export function ArtifactWorkspaceProvider({
  conversationId,
  inventory,
  onPanelOpen,
  children,
}: {
  conversationId: string | null;
  inventory: ConversationArtifactItem[];
  onPanelOpen?(): void;
  children: React.ReactNode;
}) {
  const userId = useAuthStore(s => (s.accessToken ? s.user?.id : undefined));
  const desktopStorageKey = getDesktopBootContext()?.storageKey ?? "";
  const accountKey = `${userId ?? ""}:${desktopStorageKey}`;

  const [byConversation, setByConversation] = useState<Record<string, ConversationArtifactState>>({});
  const [panelWidth, setPanelWidthState] = useState<number>(loadPersistedWidth);
  const [isExpanded, setIsExpanded] = useState(false);
  const composerBridgeRef = useRef<ConversationComposerBridge | null>(null);
  const [bridgeMeta, setBridgeMeta] = useState<{ conversationId: string; canWrite: boolean } | null>(null);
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

  // Clear affected conversation tabs (both active and backgrounded) on revocation/dissolution.
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const revokedId = (event as CustomEvent<string>).detail;
      if (typeof revokedId !== "string" || !revokedId) return;
      setByConversation(prev => {
        if (!(revokedId in prev)) return prev;
        const next = { ...prev };
        delete next[revokedId];
        return next;
      });
      if (revokedId === conversationId) {
        setIsExpanded(false);
      }
    };
    window.addEventListener("im:conversation-invalidated", onInvalidated);
    return () => window.removeEventListener("im:conversation-invalidated", onInvalidated);
  }, [conversationId]);

  // Collapse expanded focus mode when switching conversations so navigation stays natural.
  useEffect(() => {
    setIsExpanded(false);
  }, [conversationId]);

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
    (source: ArtifactSource) => {
      const key = canonicalArtifactKey(source);
      const title = titleForSource(source);
      const artifactKind = artifactKindForSource(source);
      const targetConvKey =
        (source.kind === "im_attachment" || source.kind === "desktop_workspace" || source.kind === "inline_snippet") &&
        source.conversationId
          ? source.conversationId
          : activeConvKey;

      setByConversation(all => {
        const current = all[targetConvKey] ?? EMPTY_CONV_STATE;
        const existingIdx = current.tabs.findIndex(t => t.key === key);
        const nextTabs =
          existingIdx >= 0
            ? current.tabs.map((tab, idx) =>
                idx === existingIdx
                  ? { ...tab, title, source, artifactKind }
                  : tab,
              )
            : [
                ...current.tabs,
                {
                  key,
                  title,
                  source,
                  artifactKind,
                  openedAt: Date.now(),
                },
              ];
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
    setByConversation(all => {
      const current = all[activeConvKey] ?? EMPTY_CONV_STATE;
      if (current.isOpen) {
        setIsExpanded(false);
        return { ...all, [activeConvKey]: { ...current, isOpen: false } };
      }
      const nextView: "artifact" | "files" = current.tabs.length > 0 && current.activeKey ? "artifact" : "files";
      onPanelOpenRef.current?.();
      return {
        ...all,
        [activeConvKey]: {
          ...current,
          isOpen: true,
          view: nextView,
        },
      };
    });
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
      updateCurrent(prev => {
        const idx = prev.tabs.findIndex(t => t.key === key);
        if (idx === -1) return prev;
        const nextTabs = prev.tabs.filter(t => t.key !== key);
        if (nextTabs.length === 0) {
          setIsExpanded(false);
          return {
            tabs: [],
            activeKey: null,
            isOpen: false,
            view: "files",
          };
        }
        let nextActive = prev.activeKey;
        if (prev.activeKey === key) {
          const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)]!;
          nextActive = fallback.key;
        }
        return {
          ...prev,
          tabs: nextTabs,
          activeKey: nextActive,
        };
      });
    },
    [updateCurrent],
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

  const canWrite = Boolean(
    bridgeMeta &&
      conversationId &&
      bridgeMeta.conversationId === conversationId &&
      bridgeMeta.canWrite,
  );

  const quoteToChat = useCallback(
    (text: string): boolean => {
      const bridge = composerBridgeRef.current;
      if (!bridge || !conversationId || bridge.conversationId !== conversationId || !bridge.canWrite) {
        return false;
      }
      bridge.appendQuote(text);
      return true;
    },
    [conversationId],
  );

  const attachFileToChat = useCallback(
    (file: File): boolean => {
      const bridge = composerBridgeRef.current;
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
      inventory,
      canWrite,
      openArtifact,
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
    }),
    [
      conversationId,
      convState.isOpen,
      isExpanded,
      convState.view,
      panelWidth,
      convState.tabs,
      activeTab,
      inventory,
      canWrite,
      openArtifact,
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

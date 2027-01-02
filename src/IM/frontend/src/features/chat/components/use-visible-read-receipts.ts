import { useEffect, useMemo, useRef, type RefObject } from "react";
import { confirmMessageRead } from "../../../realtime/user-stream/read-receipts";
import type { Message } from "../chat-types";

export interface VisibleReadReceiptsOptions {
  containerRef: RefObject<HTMLElement | null>;
  messages: readonly Message[];
  enabled: boolean;
  occluded?: boolean;
}

function isEntryIntersecting(entry: IntersectionObserverEntry): boolean {
  if (!entry.isIntersecting) return false;
  const rect = entry.intersectionRect;
  if (rect && typeof rect.width === "number" && typeof rect.height === "number") {
    return rect.width > 0 && rect.height > 0;
  }
  return true;
}

function isContainerAriaHidden(container: HTMLElement): boolean {
  return Boolean(container.closest('[aria-hidden="true"], [inert]'));
}

function collectGeometryVisible(container: HTMLElement): HTMLElement[] {
  const clip = container.getBoundingClientRect();
  if (clip.width <= 0 || clip.height <= 0) return [];
  const visible: HTMLElement[] = [];
  for (const el of container.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const rect = el.getBoundingClientRect();
    if (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom > clip.top &&
      rect.top < clip.bottom &&
      rect.right > clip.left &&
      rect.left < clip.right
    ) {
      visible.push(el);
    }
  }
  return visible;
}

/**
 * Report per-message read receipts (`status=2`) strictly for `[data-message-id]` rows
 * that intersect the scroll container while the window is visible, focused, and unoccluded.
 */
export function useVisibleReadReceipts({
  containerRef,
  messages,
  enabled,
  occluded = false,
}: VisibleReadReceiptsOptions) {
  const hasTrackableMessages = useMemo(
    () => messages.some(
      message =>
        message.receipts_requested === true
        && typeof message.id === "string"
        && message.id.length > 0
        && !message.id.includes(":relay:"),
    ),
    [messages],
  );
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const message of messages) {
      map.set(message.id, message);
    }
    return map;
  }, [messages]);

  const messagesByIdRef = useRef(messagesById);
  messagesByIdRef.current = messagesById;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const occludedRef = useRef(occluded);
  occludedRef.current = occluded;
  const windowBlurredRef = useRef(false);
  const visibleElementsRef = useRef(new Set<HTMLElement>());
  const observedElementsRef = useRef(new WeakSet<Element>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const flushRef = useRef<() => void>(() => {});

  flushRef.current = () => {
    const container = containerRef.current;
    if (!container || !enabledRef.current || occludedRef.current) return;
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    if (windowBlurredRef.current) return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    if (isContainerAriaHidden(container)) return;

    const candidates =
      observerRef.current !== null
        ? visibleElementsRef.current
        : collectGeometryVisible(container);
    const matched: Message[] = [];
    for (const el of candidates) {
      if (!el.isConnected) {
        visibleElementsRef.current.delete(el);
        continue;
      }
      const id = el.dataset.messageId;
      if (!id || el.hasAttribute("data-approval-members")) continue;
      const message = messagesByIdRef.current.get(id);
      if (message) matched.push(message);
    }
    if (matched.length > 0) {
      confirmMessageRead(matched);
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !hasTrackableMessages) return;

    const visibleElements = visibleElementsRef.current;
    visibleElements.clear();
    const observed = new WeakSet<Element>();
    observedElementsRef.current = observed;

    let observer: IntersectionObserver | null = null;
    let mutations: MutationObserver | null = null;
    let scrollRaf: number | null = null;

    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        entries => {
          for (const entry of entries) {
            const el = entry.target as HTMLElement;
            if (isEntryIntersecting(entry)) {
              visibleElements.add(el);
            } else {
              visibleElements.delete(el);
            }
          }
          flushRef.current();
        },
        { root: container, threshold: 0 },
      );
      observerRef.current = observer;

      const observeNode = (node: Node, add: boolean) => {
        if (!(node instanceof Element)) return;
        const apply = (el: Element) => {
          if (add) {
            if (!observed.has(el)) {
              observed.add(el);
              observer?.observe(el);
            }
          } else {
            observed.delete(el);
            observer?.unobserve?.(el);
            visibleElements.delete(el as HTMLElement);
          }
        };
        if (node.matches("[data-message-id]")) apply(node);
        node.querySelectorAll("[data-message-id]").forEach(apply);
      };

      observeNode(container, true);
      if (typeof MutationObserver !== "undefined") {
        mutations = new MutationObserver(records => {
          for (const record of records) {
            if (record.type === "attributes") {
              const target = record.target as Element;
              observed.delete(target);
              observer?.unobserve?.(target);
              visibleElements.delete(target as HTMLElement);
              if (target.matches("[data-message-id]")) {
                observed.add(target);
                observer?.observe(target);
              }
            } else {
              record.removedNodes.forEach(node => observeNode(node, false));
              record.addedNodes.forEach(node => observeNode(node, true));
            }
          }
        });
        mutations.observe(container, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-message-id"],
        });
      }
    } else {
      observerRef.current = null;
    }

    const onFocus = () => {
      windowBlurredRef.current = false;
      flushRef.current();
    };
    const onBlur = () => {
      windowBlurredRef.current = true;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        flushRef.current();
      }
    };
    const onScrollFallback = () => {
      if (observerRef.current !== null || scrollRaf !== null) return;
      if (typeof requestAnimationFrame === "function") {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = null;
          flushRef.current();
        });
      } else {
        flushRef.current();
      }
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    if (observer === null) {
      container.addEventListener("scroll", onScrollFallback, { passive: true });
    }

    return () => {
      if (scrollRaf !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRaf);
      }
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      container.removeEventListener("scroll", onScrollFallback);
      mutations?.disconnect();
      observer?.disconnect();
      observerRef.current = null;
      visibleElements.clear();
    };
  }, [containerRef, hasTrackableMessages]);

  // Ensure newly rendered message elements are observed and re-evaluated whenever
  // messages, enabled, or occluded state changes.
  useEffect(() => {
    const container = containerRef.current;
    const observer = observerRef.current;
    if (container && observer) {
      const observed = observedElementsRef.current;
      container.querySelectorAll("[data-message-id]").forEach(el => {
        if (!observed.has(el)) {
          observed.add(el);
          observer.observe(el);
        }
      });
    }
    flushRef.current();
  }, [containerRef, messages, enabled, occluded]);
}

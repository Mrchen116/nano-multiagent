import { useCallback, useEffect, useRef, useState } from "react";
import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { DesktopApiError } from "../../desktop/desktop-api";
import {
  getDesktopCapability,
  isDesktopClient,
  isDesktopSoloMode,
} from "../../desktop/desktop-context";
import {
  cancelDesktopOAuth,
  startDesktopOAuthLink,
  startDesktopOAuthLogin,
  type StartDesktopOAuthLinkInput,
  type StartDesktopOAuthLoginInput,
} from "../../desktop/desktop-oauth-api";

export type OAuthClientMode = "none" | "web" | "desktop_relay" | "desktop_unsupported";

export interface DesktopOAuthPendingState {
  provider: OAuthProviderName;
  flowId: string;
}

type LastOAuthAction =
  | { kind: "login"; input: StartDesktopOAuthLoginInput }
  | { kind: "link"; input: StartDesktopOAuthLinkInput };

/** Resolve how OAuth controls should behave for the active Web or Desktop runtime and server capabilities. */
export function resolveOAuthClientMode(
  providers: readonly OAuthProviderName[],
  desktopOAuthSupported?: boolean,
): OAuthClientMode {
  if (providers.length === 0) return "none";
  if (!isDesktopClient()) return "web";
  if (isDesktopSoloMode()) return "none";
  if (desktopOAuthSupported === true && getDesktopCapability("externalOAuth") === true) {
    return "desktop_relay";
  }
  return "desktop_unsupported";
}

/** Manage the waiting, reopen, cancel, and error state of a Desktop external-browser OAuth flow. */
export function useDesktopOAuthFlow() {
  const [pending, setPending] = useState<DesktopOAuthPendingState | null>(null);
  const [startingProvider, setStartingProvider] = useState<OAuthProviderName | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastActionRef = useRef<LastOAuthAction | null>(null);
  const pendingRef = useRef<DesktopOAuthPendingState | null>(null);
  pendingRef.current = pending;

  const clearPending = useCallback(() => {
    setPending(null);
    setStartingProvider(null);
    setError(null);
  }, []);

  useEffect(() => {
    if (!isDesktopClient()) return;
    const onContextUpdated = () => {
      setPending(null);
      setStartingProvider(null);
      setError(null);
      lastActionRef.current = null;
    };
    window.addEventListener(desktopWindowEvents.context, onContextUpdated);
    return () => {
      window.removeEventListener(desktopWindowEvents.context, onContextUpdated);
    };
  }, []);

  const runAction = useCallback(async (action: LastOAuthAction): Promise<boolean> => {
    lastActionRef.current = action;
    setError(null);
    setStartingProvider(action.input.provider);
    try {
      const reply =
        action.kind === "login"
          ? await startDesktopOAuthLogin(action.input)
          : await startDesktopOAuthLink(action.input);
      setPending({ provider: action.input.provider, flowId: reply.flow_id });
      return true;
    } catch (err) {
      setPending(null);
      if (err instanceof DesktopApiError && err.message.trim()) {
        setError(err.message);
      } else if (err instanceof Error && err.message.trim()) {
        setError(err.message);
      } else {
        setError("oauth_open_failed");
      }
      return false;
    } finally {
      setStartingProvider(null);
    }
  }, []);

  const startLogin = useCallback(
    (input: StartDesktopOAuthLoginInput) => runAction({ kind: "login", input }),
    [runAction],
  );

  const startLink = useCallback(
    (input: StartDesktopOAuthLinkInput) => runAction({ kind: "link", input }),
    [runAction],
  );

  const reopen = useCallback(() => {
    const last = lastActionRef.current;
    if (!last) return;
    void runAction(last);
  }, [runAction]);

  const cancel = useCallback(() => {
    const flowId = pendingRef.current?.flowId;
    setPending(null);
    setStartingProvider(null);
    setError(null);
    void cancelDesktopOAuth(flowId).catch(() => {});
  }, []);

  return {
    pending,
    startingProvider,
    error,
    startLogin,
    startLink,
    reopen,
    cancel,
    clearPending,
  };
}
